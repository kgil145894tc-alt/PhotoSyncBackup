const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { test } = require('node:test');

function load(file, imports, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, Date, Promise, Error, Map, Set, AbortController, setTimeout, clearTimeout,
    require: (name) => { if (!(name in imports)) throw new Error(`Unexpected import: ${name}`); return imports[name]; }, ...globals });
  return exports;
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const message = (sequence, conversationId = 'thread-a', changes = {}) => ({ id: `${conversationId}-${sequence}`, conversationId,
  senderId: 'other', clientSendId: `server-${conversationId}-${sequence}`, sequence, body: `Message ${sequence}`,
  createdAt: '2026-10-11T00:00:00Z', bookingId: null, ...changes });
const page = (items = [], hasMore = false, nextCursor = null) => ({ items, hasMore, nextCursor });

function coordinatorHarness(options = {}) {
  const calls = [], channels = new Map(), timers = new Map(), outbox = new Map(), cache = new Map(), cursors = new Map(), drafts = new Map();
  let timerId = 0, sendId = 0, clock = 100_000, maxChannels = 0;
  const capability = { enabled: true, realtimeEnabled: true, pushEnabled: false, role: 'client', userId: 'account-a', schemaVersion: 1, ...options.capability };
  const key = (account, thread) => `${account}:${thread}`;
  const storage = {
    loadMessages: async (account, thread) => { calls.push(['local-messages', account, thread]); return [...(cache.get(key(account, thread)) ?? [])].sort((a, b) => b.sequence - a.sequence).slice(0, 30); },
    loadOutbox: async (account) => { calls.push(['local-outbox', account]); return [...outbox.values()].filter((item) => item.accountId === account); },
    putPending: async (item) => { calls.push(['put-pending', item.accountId, item.clientSendId, item.status]); outbox.set(item.clientSendId, { ...item }); },
    acknowledge: async (account, id, item) => { calls.push(['acknowledge', account, id]); outbox.delete(id); await storage.mergeMessages(account, [item]); },
    mergeMessages: async (account, items, cursor) => { calls.push(['merge', account, items.map((item) => item.sequence), cursor]);
      for (const item of items) { const name = key(account, item.conversationId), old = cache.get(name) ?? [];
        cache.set(name, [...new Map([...old, item].map((row) => [row.id, row])).values()]); }
      if (cursor) cursors.set(key(account, cursor.conversationId), { sequence: cursor.sequence, contiguous: cursor.contiguous }); },
    loadCursor: async (account, thread) => cursors.get(key(account, thread)) ?? null,
    loadDraft: async (account, thread) => drafts.get(key(account, thread)) ?? '',
    saveDraft: async (account, thread, value) => { calls.push(['draft', account, thread, value]); drafts.set(key(account, thread), value); },
    clearAccount: async (account) => { calls.push(['purge', account]); for (const [id, item] of outbox) if (item.accountId === account) outbox.delete(id);
      for (const map of [cache, cursors, drafts]) for (const name of map.keys()) if (name.startsWith(`${account}:`)) map.delete(name); },
    close: async () => calls.push(['close']),
  };
  if (options.storage) Object.assign(storage, options.storage(storage));
  const api = {
    capability: async (scope) => { calls.push(['capability', scope.accountId]); return { ...capability, userId: scope.accountId }; },
    inbox: async (scope, cursor) => { calls.push(['inbox', scope.accountId, cursor]); return page(); },
    messages: async (scope, id, before, after) => { calls.push(['messages', scope.accountId, id, before, after]); return page(); },
    openConversation: async (scope, bookingId) => { calls.push(['open-conversation', scope.accountId, bookingId]); return 'thread-a'; },
    send: async (scope, item) => { calls.push(['send', scope.accountId, item.clientSendId, item.body]);
      return message(1, item.conversationId, { senderId: scope.accountId, clientSendId: item.clientSendId, body: item.body }); },
    markRead: async (scope, id, sequence) => calls.push(['read', scope.accountId, id, sequence]),
    unreadCount: async (scope) => { calls.push(['unread', scope.accountId]); return 2; },
    subscribe: (scope, topic, changed) => { calls.push(['subscribe', topic]); channels.set(topic, { scope, changed }); maxChannels = Math.max(maxChannels, channels.size);
      let closed = false; return () => { if (!closed) { closed = true; channels.delete(topic); calls.push(['unsubscribe', topic]); } }; },
    ...options.api,
  };
  const { createMessagingCoordinator } = load('src/services/messaging/coordinator.ts', {
    '@/types/messaging': { MESSAGE_MAX_LENGTH: 2000, MESSAGE_OUTBOX_LIMIT: 100 },
  }, { setTimeout: (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay, at: clock + delay }); return id; }, clearTimeout: (id) => timers.delete(id) });
  const co = createMessagingCoordinator({ api, openStorage: async () => { calls.push(['open-storage']); return storage; },
    hasRecovery: async (account) => { calls.push(['recovery', account]); return options.recovery ?? [...outbox.values()].some((item) => item.accountId === account); },
    hasData: async (account) => { calls.push(['has-data', account]); return options.hasData ?? ([...cache.keys(), ...drafts.keys()].some((name) => name.startsWith(`${account}:`)) || [...outbox.values()].some((item) => item.accountId === account)); },
    withWorkerLease: options.withWorkerLease,
    createId: () => `generated-${++sendId}`, now: () => clock, random: () => 0.5 });
  async function enable(account = 'account-a') { co.setAccount(account); await co.refreshCapability(); await settle(); }
  async function advance(ms) {
    clock += ms;
    for (let run = 0; run < 30; run++) {
      const ready = [...timers].filter(([, timer]) => timer.at <= clock);
      if (!ready.length) break;
      for (const [id, timer] of ready) { timers.delete(id); timer.callback(); }
      await settle();
    }
  }
  return { co, api, storage, calls, channels, timers, outbox, cache, cursors, drafts, capability, enable, advance,
    count: (name) => calls.filter((call) => call[0] === name).length, maxChannels: () => maxChannels };
}

test('Realtime hints during an in-flight history read trigger one authoritative follow-up', async () => {
  const first = deferred(); let loads = 0;
  const h = coordinatorHarness({ api: { messages: async () => ++loads === 1 ? first.promise : page([message(2), message(1)]) } });
  await h.enable(); h.co.focusConversation('thread-a'); await settle();
  h.co.invalidate(); h.co.invalidate(); await h.advance(150);
  first.resolve(page([message(1)])); await settle(); await settle();
  assert.equal(loads, 2); assert.deepEqual(Array.from(h.co.getThread('thread-a').messages, (item) => item.sequence), [2, 1]);
});

test('Realtime hints during inbox fetch discard obsolete pagination through a new head read', async () => {
  const first = deferred(); let loads = 0;
  const h = coordinatorHarness({ api: { inbox: async () => ++loads === 1 ? first.promise : page([{ id: 'new', unreadCount: 2 }]) } });
  await h.enable(); h.co.focusInbox(); await settle(); h.co.invalidate(); await h.advance(150);
  first.resolve(page([{ id: 'old', unreadCount: 0 }])); await settle(); await settle();
  assert.equal(loads, 2); assert.equal(h.co.getInbox().items[0].id, 'new');
});

test('Storage quota failures keep authoritative online history visible while blocking durable sending', async () => {
  const h = coordinatorHarness({ storage: () => ({ mergeMessages: async () => { throw new Error('Quota'); } }),
    api: { messages: async () => page([message(1)]) } });
  await h.enable(); await h.co.refreshThread('thread-a');
  assert.equal(h.co.getThread('thread-a').messages[0].body, 'Message 1');
  assert.match(h.co.getThread('thread-a').storageError, /offline history/);
});

test('An occupied worker lease does not send and retries only while the account is active', async () => {
  let granted = false;
  const h = coordinatorHarness({ withWorkerLease: async (_, work) => { if (granted) await work(); } });
  await h.enable(); await h.co.refreshThread('thread-a'); await h.co.send('thread-a', 'queued'); await h.co.flush();
  assert.equal(h.count('send'), 0); assert.equal(h.co.getPendingCount(), 1);
  granted = true; await h.advance(1000); await settle();
  assert.equal(h.count('send'), 1); assert.equal(h.co.getPendingCount(), 0);
});

test('Transient send backoff is preserved across unrelated history refreshes', async () => {
  let attempts = 0;
  const h = coordinatorHarness({ api: { send: async (scope, item) => {
    if (++attempts === 1) throw new Error('Offline');
    return message(1, item.conversationId, { senderId: scope.accountId, clientSendId: item.clientSendId, body: item.body });
  } } });
  await h.enable(); await h.co.refreshThread('thread-a'); await h.co.send('thread-a', 'test'); await h.co.flush();
  assert.equal(attempts, 1); await h.co.refreshThread('thread-a'); await h.co.flush();
  assert.equal(attempts, 1); await h.advance(2000); await settle(); assert.equal(attempts, 2);
});

test('A realtime fetch overlapping a send acknowledgment cannot duplicate the displayed server row', async () => {
  const response = deferred(); let accepted;
  const h = coordinatorHarness({ api: {
    send: async (scope, item) => { accepted = message(1, item.conversationId, { senderId: scope.accountId, clientSendId: item.clientSendId, body: item.body }); return response.promise; },
    messages: async () => page(accepted ? [accepted] : []),
  } });
  await h.enable(); await h.co.refreshThread('thread-a'); await h.co.send('thread-a', 'single'); await settle();
  await h.co.refreshThread('thread-a'); assert.equal(h.co.getThread('thread-a').messages.length, 1);
  response.resolve(accepted); await h.co.flush(); await settle();
  assert.equal(h.co.getThread('thread-a').messages.length, 1); assert.equal(h.co.getPendingCount(), 0);
});

test('Routine capability reconciliation preserves navigation identity; access revocation changes it', async () => {
  const h = coordinatorHarness(); await h.enable(); const identity = h.co.getIdentity();
  await h.co.refreshCapability(); assert.equal(h.co.getIdentity(), identity);
  h.capability.enabled = false; await h.co.refreshCapability(); assert.notEqual(h.co.getIdentity(), identity);
});

test('Coordinator is inert until authenticated capability enables messaging; disabled routes cause no history/storage/subscription work', async () => {
  const h = coordinatorHarness({ capability: { enabled: false } });
  assert.equal(h.calls.length, 0); assert.equal(h.co.getCapability().enabled, false);
  await h.enable();
  h.co.focusInbox(); h.co.focusConversation('thread-a'); await h.co.refreshThread('thread-a');
  assert.equal(await h.co.send('thread-a', 'hello'), false); await h.co.flush();
  for (const name of ['messages', 'inbox', 'open-storage', 'subscribe', 'send', 'local-outbox', 'unread']) assert.equal(h.count(name), 0, name);
  assert.equal(h.count('recovery'), 1); // A cheap marker supports logout warnings without opening history.
});

test('Disabled messaging preserves a durable pending-work warning without opening storage', async () => {
  const h = coordinatorHarness({ capability: { enabled: false }, recovery: true });
  await h.enable(); assert.equal(h.co.getPendingCount(), 0); assert.equal(h.co.getRecoveryHint(), true);
  assert.equal(h.count('open-storage'), 0); assert.equal(h.count('send'), 0);
  h.co.setAccount('account-b'); assert.equal(h.co.getRecoveryHint(), false);
});

test('Logout purges acknowledged cached history even if this session never opened messaging', async () => {
  const h = coordinatorHarness(); h.cache.set('account-a:thread-a', [message(1)]);
  await h.enable(); assert.equal(h.count('open-storage'), 0);
  h.co.setAccount(null); await settle(); await settle();
  assert.equal(h.count('purge'), 1); assert.equal(h.cache.size, 0);
});

test('Server disablement pauses an existing queue and reenablement reuses its durable send ID', async () => {
  let granted = false;
  const h = coordinatorHarness({ withWorkerLease: async (_, work) => { if (granted) await work(); } });
  await h.enable(); await h.co.refreshThread('thread-a'); await h.co.send('thread-a', 'pause'); await h.co.flush();
  const original = [...h.outbox.keys()][0];
  h.capability.enabled = false; await h.co.refreshCapability();
  granted = true; await h.advance(10_000); assert.equal(h.count('send'), 0); assert.equal(h.outbox.size, 1);
  h.capability.enabled = true; await h.co.refreshCapability(); await h.co.flush(); await settle();
  const accepted = h.calls.find((call) => call[0] === 'send'); assert.equal(accepted[2], original);
  assert.equal(h.outbox.size, 0);
});

test('Enabled account on unrelated screens probes only recovery marker and does not open history storage', async () => {
  const h = coordinatorHarness(); await h.enable();
  assert.equal(h.count('capability'), 1); assert.equal(h.count('recovery'), 1);
  for (const name of ['messages', 'inbox', 'open-storage', 'subscribe', 'send', 'unread']) assert.equal(h.count(name), 0, name);
});

test('Fifty focus/background cycles own at most one summary and one focused conversation channel', async () => {
  const h = coordinatorHarness(); await h.enable();
  for (let index = 0; index < 50; index++) {
    const blur = h.co.focusConversation(`thread-${index % 2}`); await settle();
    assert.equal(h.channels.size, 2);
    h.co.setActive(false); assert.equal(h.channels.size, 0);
    h.co.setActive(true); await h.co.refreshCapability(); await settle(); assert.equal(h.channels.size, 2);
    blur(); assert.equal(h.channels.size, 1);
  }
  assert.equal(h.maxChannels(), 2); h.co.dispose(); assert.equal(h.channels.size, 0); assert.equal(h.timers.size, 0);
});

test('Concurrent thread opens share storage initialization instead of reloading outbox for every thread', async () => {
  let loads = 0;
  const h = coordinatorHarness();
  h.storage.loadOutbox = async (account) => { loads++; return [...h.outbox.values()].filter((item) => item.accountId === account); };
  await h.enable();
  await Promise.all([h.co.refreshThread('thread-a'), h.co.refreshThread('thread-b')]);
  assert.equal(h.count('open-storage'), 1); assert.ok(loads <= 3, `Outbox loads should be initialization plus bounded worker reads, got ${loads}`);
  assert.equal(h.co.getThread('thread-a').draftLoaded, true); assert.equal(h.co.getThread('thread-b').draftLoaded, true);
});

test('Sending waits for in-flight initialization so its stale outbox snapshot cannot erase a queued row', async () => {
  const initialized = deferred(), network = deferred(); let loads = 0;
  const h = coordinatorHarness({ api: { send: () => network.promise } });
  h.storage.loadOutbox = async (account) => ++loads === 1 ? initialized.promise : [...h.outbox.values()].filter((item) => item.accountId === account);
  await h.enable(); const loading = h.co.refreshThread('thread-a'); await settle();
  const sending = h.co.send('thread-a', 'Hello'); await settle(); assert.equal(h.outbox.size, 0);
  initialized.resolve([]); assert.equal(await sending, true); await loading; await settle();
  assert.equal(h.outbox.size, 1); assert.equal(h.co.getPendingCount(), 1);
  assert.ok(h.co.getThread('thread-a').messages.some((item) => item.clientSendId === 'generated-1' && item.delivery === 'sending'));
  h.co.dispose(); network.resolve(message(1, 'thread-a', { senderId: 'account-a', clientSendId: 'generated-1' })); await settle();
});

test('Late send acknowledgments and history replies cannot publish or persist under a new account', async () => {
  const send = deferred(), history = deferred(); let firstHistory = true;
  const h = coordinatorHarness({ api: { send: () => send.promise,
    messages: async (_scope, id) => firstHistory ? (firstHistory = false, page()) : id === 'old-late' ? history.promise : page() } });
  await h.enable(); await h.co.refreshThread('thread-a');
  assert.equal(await h.co.send('thread-a', 'private'), true); await settle();
  const oldRead = h.co.refreshThread('old-late'); await settle();
  h.co.setAccount('account-b'); await h.co.refreshCapability(); await h.co.refreshThread('thread-b');
  send.resolve(message(1, 'thread-a', { senderId: 'account-a', clientSendId: 'generated-1' })); history.resolve(page([message(2, 'old-late')]));
  await oldRead; await settle();
  assert.equal(h.co.getIdentity().accountId, 'account-b'); assert.equal(h.co.getThread('thread-b').messages.length, 0);
  assert.equal(h.co.getThread('old-late').messages.length, 0); assert.equal(h.count('acknowledge'), 0);
  assert.ok(h.calls.some((call) => call[0] === 'purge' && call[1] === 'account-a'));
});

test('Transient timeout retries reuse durable send ID and still run with realtime disabled', async () => {
  const sent = []; let attempts = 0;
  const h = coordinatorHarness({ capability: { realtimeEnabled: false }, api: { send: async (scope, item) => {
    attempts++; sent.push({ ...item }); if (attempts === 1) throw new Error('Timeout after server persistence');
    return message(4, item.conversationId, { senderId: scope.accountId, clientSendId: item.clientSendId, body: item.body });
  } } });
  await h.enable(); await h.co.refreshThread('thread-a');
  assert.equal(await h.co.send('thread-a', 'Hello'), true); await settle();
  assert.equal(h.outbox.size, 1); assert.equal([...h.outbox.values()][0].status, 'queued');
  assert.ok([...h.timers.values()].some((timer) => timer.delay === 2000));
  h.co.focusConversation('thread-a'); await settle(); await h.advance(2000); await h.co.flush();
  assert.equal(sent.length, 2); assert.equal(sent[0].clientSendId, sent[1].clientSendId); assert.equal(h.outbox.size, 0);
  assert.equal(h.co.getThread('thread-a').messages.filter((item) => item.delivery === 'sent').length, 1); assert.equal(h.channels.size, 0);
});

test('Background pauses queued retries and resume reconciles capability before restarting the worker', async () => {
  let attempts = 0;
  const h = coordinatorHarness({ api: { send: async (scope, item) => { attempts++; if (attempts === 1) throw new Error('Offline');
    return message(1, item.conversationId, { senderId: scope.accountId, clientSendId: item.clientSendId }); } } });
  await h.enable(); await h.co.refreshThread('thread-a'); await h.co.send('thread-a', 'Hello'); await settle();
  h.co.setActive(false); await h.advance(60_000); assert.equal(attempts, 1); assert.equal(h.channels.size, 0);
  h.co.setActive(true); await h.co.refreshCapability(); await settle(); await h.co.flush();
  assert.equal(attempts, 2); assert.equal(h.count('capability'), 2); assert.equal(h.outbox.size, 0);
});

test('Permanent failures retain pending message and manual retry preserves original ID', async () => {
  let attempts = 0; const ids = [];
  const h = coordinatorHarness({ api: { send: async (scope, item) => { ids.push(item.clientSendId); if (++attempts === 1) throw Object.assign(new Error('Rejected'), { permanent: true });
    return message(1, item.conversationId, { senderId: scope.accountId, clientSendId: item.clientSendId }); } } });
  await h.enable(); await h.co.refreshThread('thread-a'); await h.co.send('thread-a', 'Hello'); await settle();
  assert.equal([...h.outbox.values()][0].status, 'failed'); await h.co.retry(ids[0]); await h.co.flush();
  assert.equal(ids.length, 2); assert.equal(ids[0], ids[1]); assert.equal(h.outbox.size, 0);
});

test('Durable enqueue succeeds even if clearing the old draft fails; quota refusal preserves the draft and sends nothing', async () => {
  for (const quota of [false, true]) {
    const h = coordinatorHarness(); await h.enable(); await h.co.refreshThread('thread-a');
    h.drafts.set('account-a:thread-a', 'keep me');
    if (quota) h.storage.putPending = async () => { throw new Error('Quota exceeded'); };
    else h.storage.saveDraft = async () => { throw new Error('Draft clear failed'); };
    const accepted = await h.co.send('thread-a', 'keep me'); await settle();
    assert.equal(accepted, !quota); assert.equal(h.count('send'), quota ? 0 : 1); assert.equal(h.drafts.get('account-a:thread-a'), 'keep me');
  }
});

test('Typing a newer draft while durable enqueue is pending survives the older send completion and restart persistence', async () => {
  const queued = deferred(), h = coordinatorHarness(); await h.enable(); await h.co.refreshThread('thread-a');
  const originalPut = h.storage.putPending;
  h.storage.putPending = async (item) => { if (item.status === 'queued') await queued.promise; await originalPut(item); };
  h.co.saveDraft('thread-a', 'first'); const sending = h.co.send('thread-a', 'first'); await settle();
  h.co.saveDraft('thread-a', 'newer draft'); queued.resolve(); assert.equal(await sending, true); await h.advance(300);
  assert.equal(h.co.getThread('thread-a').initialDraft, 'newer draft'); assert.equal(h.drafts.get('account-a:thread-a'), 'newer draft');
});

test('Rolling history pagination can reach messages older than the 300-row memory budget without false continuity', async () => {
  const remote = Array.from({ length: 420 }, (_, index) => message(420 - index));
  const h = coordinatorHarness({ api: { messages: async (_scope, _id, before, after) => {
    const filtered = remote.filter((item) => (before == null || item.sequence < before) && (after == null || item.sequence > after));
    const items = filtered.slice(0, 30); return page(items, filtered.length > 30, filtered.length > 30 ? String(items.at(-1).sequence) : null);
  } } });
  await h.enable(); await h.co.refreshThread('thread-a');
  assert.equal(h.cursors.get('account-a:thread-a').contiguous, false);
  for (let index = 0; index < 13; index++) await h.co.refreshThread('thread-a', true);
  const thread = h.co.getThread('thread-a'); assert.equal(thread.hasMore, false); assert.equal(thread.before, 1);
  assert.ok(thread.messages.length <= 300); assert.ok(thread.messages.some((item) => item.sequence === 1));
  assert.equal(new Set(thread.messages.map((item) => item.id)).size, thread.messages.length);
});

test('Resume catchup closes a short gap to a captured high-water mark and keeps complete-cache continuity', async () => {
  let latest = 20; const afterReads = [];
  const h = coordinatorHarness({ api: { messages: async (_scope, _id, _before, after) => {
    if (after != null) { afterReads.push(after); const items = Array.from({ length: 30 }, (_, index) => message(after + index + 1));
      return page(items, true, String(items.at(-1).sequence)); }
    const items = Array.from({ length: Math.min(latest, 30) }, (_, index) => message(latest - index));
    return page(items, latest > 30, latest > 30 ? String(items.at(-1).sequence) : null);
  } } });
  await h.enable(); await h.co.refreshThread('thread-a'); assert.equal(h.cursors.get('account-a:thread-a').contiguous, true);
  latest = 80; await h.co.refreshThread('thread-a');
  assert.deepEqual(afterReads, [20, 50]); assert.equal(h.co.getThread('thread-a').messages.length, 80);
  assert.equal(h.cursors.get('account-a:thread-a').sequence, 80); assert.equal(h.cursors.get('account-a:thread-a').contiguous, true);
});

test('Catchup pages with a missing internal sequence cannot declare the cache contiguous', async () => {
  let latest = 20;
  const h = coordinatorHarness({ api: { messages: async (_scope, _id, _before, after) => {
    if (after != null) { const items = Array.from({ length: 30 }, (_, index) => message(after + index + 1)).filter((item) => item.sequence !== 40);
      return page(items, true, String(items.at(-1).sequence)); }
    const items = Array.from({ length: Math.min(latest, 30) }, (_, index) => message(latest - index));
    return page(items, latest > 30, latest > 30 ? String(items.at(-1).sequence) : null);
  } } });
  await h.enable(); await h.co.refreshThread('thread-a'); latest = 80; await h.co.refreshThread('thread-a');
  assert.equal(h.cursors.get('account-a:thread-a').contiguous, false);
});

test('A long offline backlog refreshes only the recent bounded window and records a noncontiguous cursor', async () => {
  let latest = 20; const afterReads = [];
  const h = coordinatorHarness({ api: { messages: async (_scope, _id, _before, after) => {
    if (after != null) afterReads.push(after);
    const items = Array.from({ length: Math.min(latest, 30) }, (_, index) => message(latest - index));
    return page(items, latest > 30, latest > 30 ? String(items.at(-1).sequence) : null);
  } } });
  await h.enable(); await h.co.refreshThread('thread-a'); latest = 1000; await h.co.refreshThread('thread-a');
  assert.equal(afterReads.length, 0); assert.equal(h.co.getThread('thread-a').messages.length, 30);
  assert.equal(h.cursors.get('account-a:thread-a').contiguous, false); assert.equal(h.co.getThread('thread-a').before, 971);
});

test('Overlapping history rows deduplicate and a nonadvancing page preserves visible rows with a retryable error', async () => {
  let calls = 0;
  const h = coordinatorHarness({ api: { messages: async () => ++calls === 1 ? page([message(5), message(4)], true, '4') : page([message(5), message(4)], true, '4') } });
  await h.enable(); await h.co.refreshThread('thread-a'); await h.co.refreshThread('thread-a', true);
  const thread = h.co.getThread('thread-a'); assert.equal(thread.messages.length, 2); assert.equal(thread.before, 4);
  assert.ok(thread.error.includes('did not advance')); assert.equal(thread.isLoadingMore, false);
});

test('Read positions require focused active visible incoming history and pending timers stop on blur', async () => {
  const h = coordinatorHarness({ api: { messages: async () => page([message(5), message(6, 'thread-a', { senderId: 'account-a' })]) } });
  await h.enable(); const blur = h.co.focusConversation('thread-a'); await h.co.refreshThread('thread-a');
  h.co.acknowledgeVisible('thread-a', 6); await h.advance(300); assert.equal(h.count('read'), 0);
  h.co.acknowledgeVisible('thread-a', 5); blur(); await h.advance(300); assert.equal(h.count('read'), 0);
  h.co.focusConversation('thread-a'); await h.co.refreshThread('thread-a'); h.co.acknowledgeVisible('thread-a', 5); await h.advance(300);
  assert.equal(h.count('read'), 1); h.co.setActive(false); h.co.acknowledgeVisible('thread-a', 5); await h.advance(300); assert.equal(h.count('read'), 1);
});

test('Realtime hints coalesce; after leaving chat they reconcile only unread summaries', async () => {
  const h = coordinatorHarness(); await h.enable(); const blur = h.co.focusConversation('thread-a'); await h.co.refreshThread('thread-a'); await settle();
  blur(); const historyReads = h.count('messages'), unreadReads = h.count('unread');
  const summary = [...h.channels.values()][0]; summary.changed(); summary.changed(); summary.changed();
  await h.advance(150); assert.equal(h.count('messages'), historyReads); assert.equal(h.count('unread'), unreadReads + 1);
});

test('Denied reads immediately clear local visible content and disconnect channels', async () => {
  let denied = false;
  const h = coordinatorHarness({ api: { messages: async () => { if (denied) throw Object.assign(new Error('Access revoked'), { denied: true, permanent: true }); return page([message(1)]); } } });
  await h.enable(); h.co.focusConversation('thread-a'); await h.co.refreshThread('thread-a'); assert.equal(h.co.getThread('thread-a').messages.length, 1);
  denied = true; await h.co.refreshThread('thread-a'); assert.equal(h.co.getCapability().enabled, false);
  assert.equal(h.co.getThread('thread-a').messages.length, 0); assert.equal(h.channels.size, 0);
});

test('Role/access rejection revokes every in-flight scope so late acknowledgments and reads cannot unlock or repopulate a locked view', async () => {
  const sent = deferred(), history = deferred();
  const h = coordinatorHarness({ api: { send: () => sent.promise, messages: async (_scope, id) => {
    if (id === 'late') return history.promise;
    if (id === 'denied') throw Object.assign(new Error('Access revoked'), { denied: true, permanent: true });
    return page();
  } } });
  await h.enable(); await h.co.refreshThread('thread-a'); await h.co.send('thread-a', 'private'); await settle();
  const lateRead = h.co.refreshThread('late'); await settle(); await h.co.refreshThread('denied');
  assert.equal(h.co.getCapability().enabled, false);
  sent.resolve(message(1, 'thread-a', { senderId: 'account-a', clientSendId: 'generated-1' })); history.resolve(page([message(1, 'late')]));
  await lateRead; await settle(); assert.equal(h.co.getCapability().enabled, false);
  assert.equal(h.count('acknowledge'), 0); assert.equal(h.co.getThread('thread-a').messages.length, 0); assert.equal(h.co.getThread('late').messages.length, 0);
});

function apiHarness(options = {}) {
  const calls = []; let current = true;
  const session = { user: { id: 'account-a' }, access_token: 'captured-token' };
  const supabase = { auth: { getSession: async () => { calls.push(['session']); if (options.onSession) await options.onSession(); return { data: { session: options.session ?? session }, error: null }; } },
    rpc: (name, args) => { calls.push(['rpc', name, args]); return { setHeader: (key, value) => { calls.push(['header', key, value]); return { abortSignal: async (signal) => {
      calls.push(['signal', signal]); return options.response ? options.response(name, args) : { data: {}, error: null }; } }; } }; },
  };
  const { messagingApi, parseMessagingMessage } = load('src/services/messaging/api.ts', { '@/lib/supabase': { supabase }, '@/types/messaging': { MESSAGE_PAGE_SIZE: 30 } });
  const scope = { accountId: 'account-a', isCurrent: () => current };
  return { api: messagingApi, parseMessagingMessage, calls, scope, stale: () => { current = false; } };
}
const wire = (changes = {}) => ({ id: 'm1', conversation_id: 'thread-a', sender_id: 'account-a', client_send_id: 'send-a', sequence: 1,
  body: 'hello', created_at: '2026-10-11T00:00:00Z', booking_id: null, ...changes });

test('Transport captures the current access token and refuses mismatched or changed accounts before the RPC', async () => {
  const h = apiHarness({ response: async () => ({ data: 'thread-a', error: null }) });
  assert.equal(await h.api.openConversation(h.scope), 'thread-a'); assert.ok(h.calls.some((call) => call[0] === 'header' && call[2] === 'Bearer captured-token'));
  const foreign = apiHarness({ session: { user: { id: 'account-b' }, access_token: 'other' } });
  await assert.rejects(foreign.api.openConversation(foreign.scope), /account changed/i); assert.equal(foreign.calls.some((call) => call[0] === 'rpc'), false);
  const response = deferred(), stale = apiHarness({ onSession: () => response.promise });
  const request = stale.api.openConversation(stale.scope); stale.stale(); response.resolve();
  await assert.rejects(request, /account changed/i); assert.equal(stale.calls.some((call) => call[0] === 'rpc'), false);
});

test('Transport validates bounded pages, conversation ownership and idempotent send acknowledgments', async () => {
  for (const data of [{ items: Array.from({ length: 31 }, () => wire()), has_more: false, next_cursor: null },
    { items: [wire({ conversation_id: 'foreign' })], has_more: false, next_cursor: null },
    { items: [wire()], has_more: true, next_cursor: null }]) {
    const h = apiHarness({ response: async () => ({ data, error: null }) });
    await assert.rejects(h.api.messages(h.scope, 'thread-a'));
  }
  const h = apiHarness({ response: async () => ({ data: wire({ client_send_id: 'wrong' }), error: null }) });
  await assert.rejects(h.api.send(h.scope, { accountId: 'account-a', conversationId: 'thread-a', clientSendId: 'send-a', body: 'hello', bookingId: null }), /confirm this message/);
  assert.throws(() => h.parseMessagingMessage(wire({ sequence: 2 ** 54 })), /invalid message position/);
});

test('Transport drops RPC replies after session scope invalidation and identifies disabled server gates as denied', async () => {
  const response = deferred(), h = apiHarness({ response: () => response.promise });
  const request = h.api.openConversation(h.scope); await settle(); h.stale(); response.resolve({ data: 'thread-a', error: null });
  await assert.rejects(request, /account changed/i);
  const denied = apiHarness({ response: async () => ({ data: null, error: { code: '42501', message: 'messaging disabled' } }) });
  await assert.rejects(denied.api.openConversation(denied.scope), (error) => error.denied === true && error.permanent === true);
});
