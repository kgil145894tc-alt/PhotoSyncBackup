import { type MessagingApi, type MessagingScope } from '@/services/messaging/api';
import { MESSAGE_MAX_LENGTH, MESSAGE_OUTBOX_LIMIT, type MessagingCapability, type MessagingConversation, type MessagingDisplayMessage, type MessagingMessage, type MessagingPendingMessage, type MessagingStorage } from '@/types/messaging';

export type MessagingThread = {
  messages: MessagingDisplayMessage[]; isLoading: boolean; isRefreshing: boolean; isLoadingMore: boolean;
  error: string | null; storageError: string | null; hasMore: boolean; before: number | null;
  initialDraft: string; draftLoaded: boolean;
};
export const EMPTY_MESSAGING_THREAD: MessagingThread = {
  messages: [], isLoading: true, isRefreshing: false, isLoadingMore: false, error: null,
  storageError: null, hasMore: false, before: null, initialDraft: '', draftLoaded: false,
};
type Inbox = { items: MessagingConversation[]; isLoading: boolean; isRefreshing: boolean; error: string | null; hasMore: boolean; cursor: string | null };
type Capability = { enabled: boolean; loading: boolean; error: string | null; role: 'admin' | 'client' | null };
type Dependencies = {
  api: MessagingApi; openStorage: () => Promise<MessagingStorage>; hasRecovery: (accountId: string) => Promise<boolean>;
  hasData: (accountId: string) => Promise<boolean>;
  withWorkerLease?: (scope: MessagingScope, work: () => Promise<void>) => Promise<void>;
  createId: () => string; now?: () => number; random?: () => number;
};
const emptyInbox = (): Inbox => ({ items: [], isLoading: true, isRefreshing: false, error: null, hasMore: false, cursor: null });
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Messages could not sync. Please try again.';
const flag = (error: unknown, key: string) => !!error && typeof error === 'object' && key in error && (error as Record<string, unknown>)[key] === true;

// Own all messaging work in one account scope. This module has no native imports,
// database opens, timers, subscriptions, or network work at module evaluation.
export function createMessagingCoordinator(deps: Dependencies) {
  const now = deps.now ?? Date.now;
  let accountId: string | null = null;
  let generation = 0;
  let controller = new AbortController();
  let active = true;
  let initialized = false;
  let capability: MessagingCapability | null = null;
  let capabilityView: Capability = { enabled: false, loading: false, error: null, role: null };
  let identity: { accountId: string | null; role: 'client' | 'admin' | null } = { accountId, role: null };
  let inbox = emptyInbox();
  let threads: Record<string, MessagingThread> = {};
  let pending: MessagingPendingMessage[] = [];
  let pendingRevision = 0;
  let recoveryHint = false;
  let pendingLoaded = false;
  let recoveryProbe: Promise<boolean> | null = null;
  let unreadCount = 0;
  let focusedConversation: string | null = null;
  let inboxFocused = false;
  let storagePromise: Promise<MessagingStorage> | null = null;
  let initialization: Promise<MessagingStorage> | null = null;
  let cleanup: Promise<unknown> = Promise.resolve();
  let capabilityRequest: Promise<void> | null = null;
  let inboxRequest: Promise<void> | null = null;
  let unreadRequest: Promise<void> | null = null;
  let inboxDirty = false;
  let unreadDirty = false;
  let worker: Promise<void> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryIsBackoff = false;
  let readTimer: ReturnType<typeof setTimeout> | undefined;
  let eventTimer: ReturnType<typeof setTimeout> | undefined;
  let visibleSequence = 0;
  let summaryStop: (() => void) | null = null;
  let detailStop: (() => void) | null = null;
  let detailTopic: string | null = null;
  const reads = new Map<string, Promise<void>>();
  const dirtyReads = new Set<string>();
  const drafts = new Map<string, { text: string; timer: ReturnType<typeof setTimeout> }>();
  const draftRevisions = new Map<string, number>();
  const listeners = new Set<() => void>();
  const publish = () => listeners.forEach((listener) => listener());
  const scope = (): MessagingScope => {
    const owner = accountId;
    const version = generation;
    return { accountId: owner ?? '', signal: controller.signal, isCurrent: () => !!owner && owner === accountId && version === generation };
  };
  const usable = () => !!accountId && active && capability?.enabled === true && !capabilityView.loading;
  const getThread = (id: string) => threads[id] ?? EMPTY_MESSAGING_THREAD;
  function patchThread(id: string, changes: Partial<MessagingThread>) {
    threads = { ...threads, [id]: { ...getThread(id), ...changes } };
    // Keep at most five thread snapshots; pending work lives independently.
    const keys = Object.keys(threads).filter((key) => key !== id && key !== focusedConversation);
    while (Object.keys(threads).length > 5 && keys.length) delete threads[keys.shift()!];
    publish();
  }
  function display(id: string, messages: MessagingMessage[], older = false) {
    const outgoing = pending.filter((item) => item.conversationId === id && !messages.some((message) => message.clientSendId === item.clientSendId));
    const acknowledged: MessagingDisplayMessage[] = Array.from(new Map(messages.map((message) => [message.id, message])).values())
      .map((message) => ({ ...message, delivery: 'sent' }));
    const queued: MessagingDisplayMessage[] = outgoing.map((item) => ({ ...item, id: item.clientSendId,
      senderId: item.accountId, sequence: 0, delivery: item.status }));
    const sorted = acknowledged.sort((a, b) => b.sequence - a.sequence);
    return [...queued.sort((a, b) => b.createdAt.localeCompare(a.createdAt)), ...(older ? sorted.slice(-300) : sorted.slice(0, 300))];
  }
  function refreshPendingRows() {
    if (pendingLoaded) recoveryHint = pending.length > 0;
    for (const id of Object.keys(threads)) {
      const messages = getThread(id).messages.filter((item) => item.delivery === 'sent');
      threads[id] = { ...getThread(id), messages: display(id, messages) };
    }
    publish();
  }
  function disconnectChannels() {
    summaryStop?.(); detailStop?.(); summaryStop = null; detailStop = null; detailTopic = null;
  }
  function stopConnections() {
    disconnectChannels();
    clearTimeout(retryTimer); clearTimeout(eventTimer); clearTimeout(readTimer);
    retryTimer = undefined; eventTimer = undefined; readTimer = undefined;
    retryIsBackoff = false;
    visibleSequence = 0;
  }
  function lock(error: unknown) {
    controller.abort(); controller = new AbortController(); generation += 1;
    identity = { ...identity };
    reads.clear(); dirtyReads.clear(); inboxDirty = false; unreadDirty = false;
    capabilityRequest = null; inboxRequest = null; unreadRequest = null; worker = null; initialization = null;
    capability = capability ? { ...capability, enabled: false } : null;
    capabilityView = { ...capabilityView, enabled: false, loading: false, error: errorText(error) };
    stopConnections();
    inbox = { ...emptyInbox(), isLoading: false, error: errorText(error) };
    threads = {};
    publish();
  }
  async function storage(requestScope: MessagingScope) {
    if (!requestScope.isCurrent()) throw new Error('Your account changed.');
    if (!storagePromise) {
      const predecessor = cleanup;
      const opening = predecessor.then(async () => {
        if (!requestScope.isCurrent()) throw new Error('Your account changed.');
        return deps.openStorage();
      });
      storagePromise = opening;
      void opening.catch(() => { if (storagePromise === opening) storagePromise = null; });
    }
    const result = await storagePromise;
    if (!requestScope.isCurrent()) throw new Error('Your account changed.');
    return result;
  }
  async function initialize(requestScope: MessagingScope) {
    if (!initialization) {
      const task = (async () => {
        const local = await storage(requestScope);
        const outbox = await local.loadOutbox(requestScope.accountId);
        if (!requestScope.isCurrent()) throw new Error('Your account changed.');
        initialized = true; pendingLoaded = true; pending = outbox; pendingRevision++;
        refreshPendingRows(); updateConnections();
        return local;
      })();
      initialization = task;
      void task.catch(() => { if (requestScope.isCurrent() && initialization === task) initialization = null; });
    }
    const local = await initialization;
    if (!requestScope.isCurrent()) throw new Error('Your account changed.');
    return local;
  }
  function changed() {
    if (!usable() || eventTimer) return;
    eventTimer = setTimeout(() => {
      eventTimer = undefined;
      if (!usable()) return;
      if (unreadRequest) unreadDirty = true;
      void refreshUnread();
      if (inboxFocused) { if (inboxRequest) inboxDirty = true; void refreshInbox(); }
      if (focusedConversation) {
        if (reads.has(focusedConversation)) dirtyReads.add(focusedConversation);
        void refreshThread(focusedConversation);
      }
    }, 150);
  }
  function updateConnections() {
    if (!usable() || !initialized || !capability?.realtimeEnabled) { disconnectChannels(); return; }
    const requestScope = scope();
    summaryStop ??= deps.api.subscribe(requestScope, `messaging:user:${requestScope.accountId}`, changed);
    if (detailTopic !== focusedConversation) {
      detailStop?.(); detailStop = null; detailTopic = focusedConversation;
      if (focusedConversation) detailStop = deps.api.subscribe(requestScope, `messaging:conversation:${focusedConversation}`, changed);
    }
  }
  function setAccount(nextAccount: string | null) {
    if (nextAccount === accountId) return;
    const oldAccount = accountId;
    const previousStorage = storagePromise;
    controller.abort(); controller = new AbortController(); generation += 1;
    stopConnections();
    for (const draft of drafts.values()) clearTimeout(draft.timer);
    drafts.clear(); draftRevisions.clear();
    accountId = nextAccount; capability = null; initialized = false;
    capabilityView = { enabled: false, loading: !!nextAccount, error: null, role: null };
    identity = { accountId, role: null };
    threads = {}; pending = []; pendingRevision++; pendingLoaded = false; recoveryHint = false; recoveryProbe = null; inbox = emptyInbox(); unreadCount = 0;
    focusedConversation = null; inboxFocused = false; storagePromise = null; initialization = null;
    reads.clear(); dirtyReads.clear(); inboxDirty = false; unreadDirty = false;
    capabilityRequest = null; inboxRequest = null; unreadRequest = null; worker = null;
    if (oldAccount) {
      // Schedule I/O outside Supabase's auth callback. New handles wait for the
      // prior cleanup so a same-account re-login cannot race an old purge.
      cleanup = cleanup.then(async () => {
        const local = previousStorage ? await previousStorage.catch(() => null) : null;
        if (local) { try { await local.clearAccount(oldAccount); } finally { await local.close(); } }
        else if (await deps.hasData(oldAccount)) {
          const pendingLocal = await deps.openStorage();
          try { await pendingLocal.clearAccount(oldAccount); } finally { await pendingLocal.close(); }
        }
      }).catch(() => { /* Old handles stay fenced; a future open reports storage errors. */ });
    }
    if (nextAccount) {
      const requestScope = scope();
      // Probe only a small durable marker outside the auth callback, even when
      // the backend is offline/disabled, so logout can explain pending loss.
      recoveryProbe = Promise.resolve().then(() => deps.hasRecovery(nextAccount)).catch(() => false);
      void recoveryProbe.then((value) => {
        if (requestScope.isCurrent() && !pendingLoaded) { recoveryHint = value; publish(); }
      });
    }
    publish();
  }
  function refreshCapability(): Promise<void> {
    if (!accountId || !active) return Promise.resolve();
    if (capabilityRequest) return capabilityRequest;
    const requestScope = scope();
    capabilityView = { ...capabilityView, loading: capability === null }; publish();
    const task = Promise.resolve().then(async () => {
      try {
        const result = await deps.api.capability(requestScope);
        if (!requestScope.isCurrent()) return;
        if (capability && capability.role !== result.role) {
          lock(new Error('Your access changed. Please sign in again to use messages.')); return;
        }
        capability = result;
        recoveryProbe ??= deps.hasRecovery(requestScope.accountId).catch(() => false);
        const needsRecovery = await recoveryProbe;
        if (!requestScope.isCurrent()) return;
        recoveryHint = pendingLoaded ? pending.length > 0 : needsRecovery;
        capabilityView = { enabled: result.enabled, loading: false, error: null, role: result.role };
        if (identity.accountId !== accountId || identity.role !== result.role) identity = { accountId, role: result.role };
        publish();
        if (!result.enabled) { lock(new Error('Messaging is currently unavailable for this account.')); return; }
        if (!pendingLoaded && needsRecovery) {
          if (requestScope.isCurrent()) await initialize(requestScope);
        }
        if (!requestScope.isCurrent()) return;
        updateConnections();
        if (initialized) { void refreshUnread(); void flush(); }
        if (inboxFocused) void refreshInbox();
        if (focusedConversation) void refreshThread(focusedConversation);
      } catch (error) { if (requestScope.isCurrent()) lock(error); }
      finally { if (requestScope.isCurrent() && capabilityRequest === task) capabilityRequest = null; }
    });
    capabilityRequest = task;
    return task;
  }
  function setActive(nextActive: boolean) {
    if (active === nextActive) return;
    active = nextActive;
    if (!active) {
      stopConnections();
      for (const [id, draft] of drafts) { clearTimeout(draft.timer); void persistDraft(id, draft.text); }
      drafts.clear();
    } else { void refreshCapability(); }
  }
  function refreshUnread(): Promise<void> {
    if (!usable() || !initialized) return Promise.resolve();
    if (unreadRequest) return unreadRequest;
    const requestScope = scope();
    const task = deps.api.unreadCount(requestScope).then((count) => {
      if (requestScope.isCurrent()) { unreadCount = count; publish(); }
    }).catch((error: unknown) => { if (requestScope.isCurrent() && flag(error, 'denied')) lock(error); })
      .finally(() => {
        if (requestScope.isCurrent() && unreadRequest === task) {
          unreadRequest = null;
          if (unreadDirty) { unreadDirty = false; void refreshUnread(); }
        }
      });
    unreadRequest = task; return task;
  }
  function refreshInbox(loadMore = false): Promise<void> {
    if (!usable()) return Promise.resolve();
    if (inboxRequest) return inboxRequest;
    if (loadMore && !inbox.hasMore) return Promise.resolve();
    const requestScope = scope();
    const cursor = loadMore ? inbox.cursor : null;
    inbox = { ...inbox, isRefreshing: true, error: null }; publish();
    const task = Promise.resolve().then(async () => {
      try {
        // Inbox browsing does not require opening the history database.
        initialized = true; updateConnections();
        const page = await deps.api.inbox(requestScope, cursor);
        if (!requestScope.isCurrent()) return;
        if (loadMore && page.hasMore && page.nextCursor === cursor) throw new Error('The conversation page did not advance.');
        const items = Array.from(new Map([...(loadMore ? inbox.items : []), ...page.items].map((item) => [item.id, item])).values()).slice(-300);
        inbox = { items, isLoading: false, isRefreshing: false, error: null, hasMore: page.hasMore, cursor: page.nextCursor };
        publish(); void refreshUnread();
      } catch (error) {
        if (!requestScope.isCurrent()) return;
        if (flag(error, 'denied')) lock(error);
        else { inbox = { ...inbox, isLoading: false, error: errorText(error) }; publish(); }
      } finally {
        if (requestScope.isCurrent() && inboxRequest === task) {
          inboxRequest = null; inbox = { ...inbox, isRefreshing: false }; publish();
          if (inboxDirty) { inboxDirty = false; if (inboxFocused) void refreshInbox(); }
        }
      }
    });
    inboxRequest = task; return task;
  }
  function refreshThread(id: string, loadMore = false): Promise<void> {
    if (!usable()) return Promise.resolve();
    if (reads.has(id)) return reads.get(id)!;
    const prior = getThread(id);
    if (loadMore && (!prior.hasMore || prior.before === null)) return Promise.resolve();
    const requestScope = scope();
    const before = loadMore ? prior.before! : undefined;
    patchThread(id, { isRefreshing: !loadMore, isLoadingMore: loadMore, error: null });
    const task = Promise.resolve().then(async () => {
      let local: MessagingStorage | null = null;
      try {
        try {
          local = await initialize(requestScope);
          const [cached, draft] = await Promise.all([local.loadMessages(requestScope.accountId, id), local.loadDraft(requestScope.accountId, id)]);
          if (!requestScope.isCurrent()) return;
          patchThread(id, { ...(!getThread(id).messages.length && cached.length ? { messages: display(id, cached), isLoading: false } : {}),
            ...(!getThread(id).draftLoaded ? { initialDraft: draft, draftLoaded: true } : {}), storageError: null });
        } catch (error) {
          if (!requestScope.isCurrent()) return;
          patchThread(id, { storageError: `Offline storage is unavailable. ${errorText(error)}`, draftLoaded: true });
        }
        if (!usable() || !requestScope.isCurrent()) return;
        const previous = getThread(id).messages.filter((item) => item.delivery === 'sent');
        const previousHigh = Math.max(0, ...previous.map((item) => item.sequence));
        const page = await deps.api.messages(requestScope, id, before);
        if (!requestScope.isCurrent()) return;
        let received = page.items.slice();
        const highWater = Math.max(0, ...received.map((item) => item.sequence));
        // A subscription is only a hint. Close a bounded gap through authoritative
        // sequence pages, stopping at the high-water mark captured above. A long
        // backlog falls back to the recent page with an explicit noncontiguous cursor.
        let reconciled = !loadMore && previousHigh > 0 && highWater >= previousHigh && highWater - previousHigh <= 300;
        if (reconciled && received.length && Math.min(...received.map((item) => item.sequence)) > previousHigh + 1) {
          let after = previousHigh;
          for (let batch = 0; batch < 10 && after < highWater; batch++) {
            if (!usable() || !requestScope.isCurrent()) return;
            const catchup = await deps.api.messages(requestScope, id, undefined, after);
            if (!requestScope.isCurrent()) return;
            const accepted = Array.from(new Map(catchup.items.filter((item) => item.sequence <= highWater && item.sequence > after)
              .map((item) => [item.sequence, item])).values()).sort((a, b) => a.sequence - b.sequence);
            if (!accepted.length || accepted.some((item, index) => item.sequence !== after + index + 1)) { reconciled = false; break; }
            received.push(...accepted);
            const next = Math.max(...accepted.map((item) => item.sequence));
            if (next <= after) { reconciled = false; break; }
            after = next;
          }
          if (after < highWater) reconciled = false;
        }
        if (!loadMore && !reconciled) received = page.items.slice();
        const sorted = Array.from(new Map(received.map((item) => [item.id, item])).values()).sort((a, b) => b.sequence - a.sequence);
        const oldest = sorted.at(-1)?.sequence ?? null;
        if (loadMore && page.hasMore && (oldest === null || oldest >= before!)) throw new Error('The message page did not advance.');
        if (local) {
          try {
            const cursor = await local.loadCursor(requestScope.accountId, id);
            if (!requestScope.isCurrent()) return;
            const newest = sorted[0]?.sequence ?? cursor?.sequence ?? 0;
            await local.mergeMessages(requestScope.accountId, sorted, loadMore ? undefined : {
              conversationId: id, sequence: Math.max(newest, cursor?.sequence ?? 0),
              contiguous: (!page.hasMore && (oldest === 1 || newest === 0)) || (reconciled && cursor?.contiguous === true),
            });
          } catch (error) {
            if (!requestScope.isCurrent()) return;
            patchThread(id, { storageError: `Messages loaded online, but offline history could not be saved. ${errorText(error)}` });
          }
        }
        if (!requestScope.isCurrent()) return;
        const existing = loadMore || reconciled ? previous : [];
        const merged = Array.from(new Map([...existing, ...sorted].map((item) => [item.id, item])).values());
        const shown = display(id, merged, loadMore);
        const shownOldest = Math.min(...shown.filter((item) => item.delivery === 'sent').map((item) => item.sequence));
        patchThread(id, { messages: shown, isLoading: false,
          hasMore: loadMore ? page.hasMore : (Number.isFinite(shownOldest) && shownOldest > 1),
          before: Number.isFinite(shownOldest) ? shownOldest : oldest });
        void flush();
      } catch (error) {
        if (!requestScope.isCurrent()) return;
        if (flag(error, 'denied')) lock(error);
        else patchThread(id, { isLoading: false, error: errorText(error) });
      } finally {
        if (requestScope.isCurrent() && reads.get(id) === task) {
          reads.delete(id); patchThread(id, { isLoading: false, isRefreshing: false, isLoadingMore: false });
          if (dirtyReads.delete(id) && focusedConversation === id) void refreshThread(id);
        }
      }
    });
    reads.set(id, task); return task;
  }
  async function persistDraft(id: string, text: string) {
    const requestScope = scope();
    if (!requestScope.accountId || !capability?.enabled) return;
    try {
      const local = await storage(requestScope);
      if (requestScope.isCurrent()) await local.saveDraft(requestScope.accountId, id, text);
    } catch (error) { if (requestScope.isCurrent()) patchThread(id, { storageError: `Draft could not be saved. ${errorText(error)}` }); }
  }
  function saveDraft(id: string, text: string) {
    clearTimeout(drafts.get(id)?.timer);
    const bounded = Array.from(text).slice(0, MESSAGE_MAX_LENGTH).join('');
    draftRevisions.set(id, (draftRevisions.get(id) ?? 0) + 1);
    // Preserve the current draft through navigation/remounts without publishing
    // keystrokes to every store subscriber.
    if (threads[id]) threads[id] = { ...threads[id], initialDraft: bounded };
    drafts.set(id, { text: bounded, timer: setTimeout(() => { drafts.delete(id); void persistDraft(id, bounded); }, 300) });
  }
  async function send(id: string, text: string, bookingId?: string): Promise<boolean> {
    if (!usable()) return false;
    const body = text.trim();
    if (!body || Array.from(body).length > MESSAGE_MAX_LENGTH) return false;
    const requestScope = scope();
    const submittedDraftRevision = draftRevisions.get(id) ?? 0;
    try {
      const local = await initialize(requestScope);
      if (!requestScope.isCurrent()) return false;
      if (pending.length >= MESSAGE_OUTBOX_LIMIT) throw new Error('Your outgoing queue is full. Retry pending messages before sending more.');
      const message: MessagingPendingMessage = { accountId: requestScope.accountId, conversationId: id, clientSendId: deps.createId(),
        body, bookingId: bookingId ?? null, createdAt: new Date(now()).toISOString(), attempts: 0, status: 'queued' };
      await local.putPending(message);
      if (!requestScope.isCurrent()) return false;
      pending = [...pending.filter((item) => item.clientSendId !== message.clientSendId), message]; pendingRevision++;
      const clearDraft = (draftRevisions.get(id) ?? 0) === submittedDraftRevision;
      if (clearDraft) { clearTimeout(drafts.get(id)?.timer); drafts.delete(id); }
      patchThread(id, { ...(clearDraft ? { initialDraft: '' } : {}), error: null }); refreshPendingRows();
      // Enqueue already succeeded durably. A draft-cleanup failure must not tell
      // the composer to submit the same text again under a new send ID.
      try { if (clearDraft) await local.saveDraft(requestScope.accountId, id, ''); }
      catch (error) { if (requestScope.isCurrent()) patchThread(id, { storageError: `Message queued; draft cleanup failed. ${errorText(error)}` }); }
      if (!requestScope.isCurrent()) return true;
      void flush(); return true;
    } catch (error) { if (requestScope.isCurrent()) patchThread(id, { error: errorText(error) }); return false; }
  }
  function flush(): Promise<void> {
    if (!usable() || !initialized || (retryTimer && retryIsBackoff)) return Promise.resolve();
    if (worker) return worker;
    clearTimeout(retryTimer); retryTimer = undefined;
    const requestScope = scope();
    const task = Promise.resolve().then(async () => {
      try {
        await (deps.withWorkerLease ?? (async (_: MessagingScope, work: () => Promise<void>) => work()))(requestScope, async () => {
        if (!usable() || !requestScope.isCurrent()) return;
        const local = await initialize(requestScope);
        const revision = pendingRevision;
        const durable = await local.loadOutbox(requestScope.accountId);
        if (!requestScope.isCurrent()) return;
        // Another tab may have acknowledged work while this tab waited for its
        // worker lease. Do not overwrite a newer local enqueue/retry snapshot.
        if (pendingRevision === revision) { pending = durable; pendingRevision++; }
        refreshPendingRows();
        // Keep each run bounded. Failed messages block later sends in their
        // conversation; other conversations remain independently usable.
        for (let count = 0; count < MESSAGE_OUTBOX_LIMIT && usable() && requestScope.isCurrent(); count++) {
          const blocked = new Set(pending.filter((item) => item.status === 'failed').map((item) => item.conversationId));
          const next = pending.find((item) => item.status !== 'failed' && !blocked.has(item.conversationId));
          if (!next) break;
          const sending: MessagingPendingMessage = { ...next, attempts: next.attempts + 1, status: 'sending', error: undefined };
          await local.putPending(sending);
          if (!usable() || !requestScope.isCurrent()) break;
          pending = pending.map((item) => item.clientSendId === next.clientSendId ? sending : item); pendingRevision++; refreshPendingRows();
          try {
            const result = await deps.api.send(requestScope, sending);
            if (!requestScope.isCurrent()) return;
            await local.acknowledge(requestScope.accountId, sending.clientSendId, result);
            if (!requestScope.isCurrent()) return;
            pending = pending.filter((item) => item.clientSendId !== sending.clientSendId); pendingRevision++;
            const acknowledged = getThread(result.conversationId).messages.filter((item) => item.delivery === 'sent');
            patchThread(result.conversationId, { messages: display(result.conversationId, [...acknowledged, result]), storageError: null });
            if (inboxFocused) void refreshInbox(); void refreshUnread();
          } catch (error) {
            if (!requestScope.isCurrent()) return;
            const failed = flag(error, 'permanent') || sending.attempts >= 5;
            const retry: MessagingPendingMessage = { ...sending, status: failed ? 'failed' : 'queued', error: errorText(error) };
            await local.putPending(retry);
            if (!requestScope.isCurrent()) return;
            pending = pending.map((item) => item.clientSendId === retry.clientSendId ? retry : item); pendingRevision++; refreshPendingRows();
            if (flag(error, 'denied')) { lock(error); return; }
            if (!failed && usable()) {
              const delay = Math.min(60_000, 1000 * 2 ** sending.attempts) * (0.75 + (deps.random ?? Math.random)() * 0.5);
              clearTimeout(retryTimer); retryIsBackoff = true;
              retryTimer = setTimeout(() => { retryTimer = undefined; retryIsBackoff = false; void flush(); }, delay);
            }
            break;
          }
        }
        });
      } catch (error) { if (requestScope.isCurrent() && focusedConversation) patchThread(focusedConversation, { storageError: errorText(error) }); }
      finally {
        if (requestScope.isCurrent() && worker === task) {
          worker = null;
          const blocked = new Set(pending.filter((item) => item.status === 'failed').map((item) => item.conversationId));
          if (usable() && !retryTimer && pending.some((item) => item.status !== 'failed' && !blocked.has(item.conversationId))) {
            // An enqueue may have completed while this worker was finishing.
            retryTimer = setTimeout(() => { retryTimer = undefined; void flush(); }, 1000);
          }
        }
      }
    });
    worker = task; return task;
  }
  async function retry(clientSendId: string) {
    if (!usable()) return;
    const requestScope = scope();
    const message = pending.find((item) => item.clientSendId === clientSendId);
    if (!message) return;
    try {
      const local = await storage(requestScope);
      const queued: MessagingPendingMessage = { ...message, status: 'queued', attempts: 0, error: undefined };
      await local.putPending(queued);
      if (!requestScope.isCurrent()) return;
      pending = pending.map((item) => item.clientSendId === clientSendId ? queued : item); pendingRevision++; refreshPendingRows();
      clearTimeout(retryTimer); retryTimer = undefined; retryIsBackoff = false; void flush();
    } catch (error) { if (requestScope.isCurrent()) patchThread(message.conversationId, { storageError: errorText(error) }); }
  }
  function acknowledgeVisible(id: string, position: number) {
    if (!usable() || focusedConversation !== id || !Number.isSafeInteger(position) || position <= visibleSequence) return;
    if (!getThread(id).messages.some((item) => item.delivery === 'sent' && item.sequence === position && item.senderId !== accountId)) return;
    visibleSequence = position;
    clearTimeout(readTimer);
    readTimer = setTimeout(() => {
      readTimer = undefined;
      if (!usable() || focusedConversation !== id) return;
      const requestScope = scope();
      void deps.api.markRead(requestScope, id, position).then(() => {
        if (requestScope.isCurrent()) { void refreshUnread(); if (inboxFocused) void refreshInbox(); }
      }).catch((error: unknown) => { if (requestScope.isCurrent()) { visibleSequence = 0; if (flag(error, 'denied')) lock(error); } });
    }, 250);
  }
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getCapability: () => capabilityView, getIdentity: () => identity, getInbox: () => inbox,
    getThread, getUnreadCount: () => unreadCount, getPendingCount: () => pending.length,
    getRecoveryHint: () => recoveryHint,
    setAccount, setActive, refreshCapability, refreshInbox, refreshThread, saveDraft, send, retry, acknowledgeVisible, flush,
    async openClientConversation(bookingId?: string) {
      if (!usable()) return null;
      const requestScope = scope();
      try { const id = await deps.api.openConversation(requestScope, bookingId); return requestScope.isCurrent() ? id : null; }
      catch (error) { if (requestScope.isCurrent()) { if (flag(error, 'denied')) lock(error); else { inbox = { ...inbox, error: errorText(error) }; publish(); } } return null; }
    },
    focusInbox() { inboxFocused = true; void refreshInbox(); return () => { inboxFocused = false; }; },
    focusConversation(id: string) {
      focusedConversation = id; visibleSequence = 0; updateConnections(); void refreshThread(id);
      return () => {
        const draft = drafts.get(id);
        if (draft) { clearTimeout(draft.timer); drafts.delete(id); void persistDraft(id, draft.text); }
        if (focusedConversation === id) { focusedConversation = null; visibleSequence = 0; clearTimeout(readTimer); updateConnections(); }
      };
    },
    invalidate() { changed(); },
    dispose() { setAccount(null); active = false; listeners.clear(); },
  };
}
