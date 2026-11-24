import { MESSAGE_MAX_LENGTH, MESSAGE_OUTBOX_LIMIT, MESSAGE_PAGE_SIZE, type MessagingMessage, type MessagingPendingMessage, type MessagingStorage } from '@/types/messaging';
import { assertAcknowledgment, assertPendingIdentity, createSerialQueue, dataMarkerKey, MESSAGE_CACHE_LIMIT, MESSAGING_DATABASE_VERSION, recoveryMarkerKey, StorageFence, validateId, validateMessage, validatePending } from './storage-shared';
import { getMessagingMarkerStorage } from './markers.web';

export { hasMessagingData, hasPendingRecovery } from './markers.web';

const serialize = createSerialQueue();
const stores = ['accounts', 'messages', 'pending', 'drafts', 'cursors'];
type StoredMessage = MessagingMessage & { accountId: string };
type StoredPending = MessagingPendingMessage & { queueOrder: number };
type StoredCursor = { accountId: string; conversationId: string; sequence: number; contiguous: boolean };

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error ?? new Error('Message storage request failed.'));
  });
}

function webLocks(): LockManager | undefined {
  return typeof navigator === 'undefined' ? undefined : navigator.locks;
}

async function coordinate<T>(work: () => Promise<T>): Promise<T> {
  const locks = webLocks();
  return locks ? locks.request('photosync-messaging-storage-v1', work) : work();
}

export async function openMessagingStorage(): Promise<MessagingStorage> {
  // Access browser globals only on invocation, so static exports never open a database.
  if (typeof indexedDB === 'undefined' || typeof IDBKeyRange === 'undefined') {
    throw new Error('Durable messaging needs a browser with IndexedDB support. Queued messages cannot be stored in this environment.');
  }
  const markers = getMessagingMarkerStorage();
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open('photosync-messaging', MESSAGING_DATABASE_VERSION);
    let failed = false;
    opening.onupgradeneeded = () => {
      const db = opening.result;
      // IndexedDB upgrades are one atomic version-change transaction; never delete a damaged outbox.
      const accounts = db.createObjectStore('accounts', { keyPath: 'accountId' });
      accounts.createIndex('account', 'accountId', { unique: true });
      const messages = db.createObjectStore('messages', { keyPath: ['accountId', 'id'] });
      messages.createIndex('account', 'accountId');
      messages.createIndex('history', ['accountId', 'conversationId', 'sequence'], { unique: true });
      messages.createIndex('eviction', ['accountId', 'createdAt', 'id']);
      const pending = db.createObjectStore('pending', { keyPath: ['accountId', 'clientSendId'] });
      pending.createIndex('account', 'accountId');
      pending.createIndex('order', ['accountId', 'createdAt', 'clientSendId']);
      for (const name of ['drafts', 'cursors']) {
        db.createObjectStore(name, { keyPath: ['accountId', 'conversationId'] }).createIndex('account', 'accountId');
      }
    };
    opening.onsuccess = () => { if (failed) opening.result.close(); else resolve(opening.result); };
    opening.onerror = () => { failed = true; reject(new Error('Durable message storage could not be opened. Existing unsent messages have not been deleted.')); };
    opening.onblocked = () => { failed = true; reject(new Error('Another PhotoSync tab is using an older message database. Close that tab and try again.')); };
  });
  const fence = new StorageFence();
  const generations = new Map<string, number>();
  const recovered = new Set<string>();
  const markedAccounts = new Set<string>();
  database.onversionchange = () => { fence.close(); database.close(); };

  async function transaction<T>(work: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    const tx = database.transaction(stores, 'readwrite');
    const completed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(new Error('Message storage could not save changes. Check available browser storage; existing queued messages are preserved.'));
    });
    // Attach a rejection handler immediately; a request can fail before work finishes.
    completed.catch(() => undefined);
    try {
      const result = await work(tx);
      await completed;
      return result;
    } catch (error) {
      try { tx.abort(); } catch { /* The transaction may already have aborted. */ }
      await completed.catch(() => undefined);
      throw error;
    }
  }

  function accountOperation<T>(accountId: string, work: (tx: IDBTransaction) => Promise<T>, before?: () => void, after?: (result: T) => void): Promise<T> {
    let revision: number;
    try { revision = fence.capture(accountId); } catch (error) { return Promise.reject(error); }
    return serialize(() => coordinate(async () => {
      fence.check(accountId, revision);
      if (!markedAccounts.has(accountId)) {
        markers.setItem(dataMarkerKey(accountId), '1');
        markedAccounts.add(accountId);
      }
      before?.();
      const result = await transaction(async (tx) => {
        const accounts = tx.objectStore('accounts');
        const row = await request(accounts.get(accountId)) as { accountId: string; generation: number } | undefined;
        const generation = row?.generation ?? 0;
        if ((generations.get(accountId) ?? 0) !== generation) throw new Error('This messaging storage session has ended.');
        if (!row) await request(accounts.put({ accountId, generation }));
        const value = await work(tx);
        fence.check(accountId, revision);
        return value;
      });
      fence.check(accountId, revision);
      after?.(result);
      return result;
    }));
  }

  function accountRange(accountId: string) { return IDBKeyRange.only(accountId); }

  async function prune(tx: IDBTransaction, accountId: string) {
    const messages = tx.objectStore('messages');
    const count = await request(messages.index('account').count(accountRange(accountId)));
    const excess = count - MESSAGE_CACHE_LIMIT;
    if (excess <= 0) return;
    const range = IDBKeyRange.bound([accountId, '', ''], [accountId, '\uffff', '\uffff']);
    const removed = new Set<string>();
    await new Promise<void>((resolve, reject) => {
      const cursor = messages.index('eviction').openCursor(range);
      let remaining = excess;
      cursor.onerror = () => reject(cursor.error);
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (!row || remaining <= 0) { resolve(); return; }
        removed.add((row.value as StoredMessage).conversationId);
        row.delete();
        remaining -= 1;
        row.continue();
      };
    });
    const cursors = tx.objectStore('cursors');
    for (const conversationId of removed) {
      const cursor = await request(cursors.get([accountId, conversationId])) as StoredCursor | undefined;
      if (cursor) await request(cursors.put({ ...cursor, contiguous: false }));
    }
  }

  // Snapshot durable epochs before exposing the handle, including tombstones for
  // accounts that were cleared while another tab was open.
  await transaction(async (tx) => {
    const accounts = await request(tx.objectStore('accounts').index('account').getAll()) as { accountId: string; generation: number }[];
    for (const account of accounts) generations.set(account.accountId, account.generation);
  });

  return {
    loadMessages: (accountId, conversationId, before) => accountOperation(accountId, async (tx) => {
      validateId(conversationId);
      const upper = before ?? Number.MAX_SAFE_INTEGER;
      const range = IDBKeyRange.bound([accountId, conversationId, 0], [accountId, conversationId, upper], false, before !== undefined);
      return new Promise<MessagingMessage[]>((resolve, reject) => {
        const messages: MessagingMessage[] = [];
        const operation = tx.objectStore('messages').index('history').openCursor(range, 'prev');
        operation.onerror = () => reject(operation.error);
        operation.onsuccess = () => {
          const cursor = operation.result;
          if (!cursor || messages.length >= MESSAGE_PAGE_SIZE) { resolve(messages); return; }
          const { accountId: _accountId, ...message } = cursor.value as StoredMessage;
          messages.push(message);
          cursor.continue();
        };
      });
    }),
    mergeMessages: (accountId, messages, cursor) => accountOperation(accountId, async (tx) => {
      for (const message of messages) {
        validateMessage(message);
        await request(tx.objectStore('messages').put({ ...message, accountId }));
      }
      if (cursor) {
        validateId(cursor.conversationId);
        if (!Number.isSafeInteger(cursor.sequence) || cursor.sequence < 0) throw new Error('Invalid synchronization cursor.');
        const cursors = tx.objectStore('cursors');
        const existing = await request(cursors.get([accountId, cursor.conversationId])) as StoredCursor | undefined;
        if (!existing || cursor.sequence >= existing.sequence) await request(cursors.put({ ...cursor, accountId }));
      }
      await prune(tx, accountId);
    }),
    loadCursor: (accountId, conversationId) => accountOperation(accountId, async (tx) => {
      const cursor = await request(tx.objectStore('cursors').get([accountId, conversationId])) as StoredCursor | undefined;
      return cursor ? { sequence: cursor.sequence, contiguous: cursor.contiguous } : null;
    }),
    loadOutbox: (accountId) => accountOperation(accountId, async (tx) => {
      const pending = tx.objectStore('pending');
      const messages = await request(pending.index('account').getAll(accountRange(accountId))) as StoredPending[];
      if (!recovered.has(accountId)) {
        for (const message of messages) {
          if (message.status === 'sending') {
            message.status = 'queued';
            await request(pending.put(message));
          }
        }
        recovered.add(accountId);
      }
      return messages.sort((a, b) => a.queueOrder - b.queueOrder).map(({ queueOrder: _queueOrder, ...message }) => message);
    }),
    putPending: (message) => accountOperation(message.accountId, async (tx) => {
      validatePending(message);
      const pending = tx.objectStore('pending');
      const existing = await request(pending.get([message.accountId, message.clientSendId])) as StoredPending | undefined;
      assertPendingIdentity(existing, message);
      const count = await request(pending.index('account').count(accountRange(message.accountId)));
      if (!existing && count >= MESSAGE_OUTBOX_LIMIT) throw new Error('The outgoing queue is full. Keep this draft and send after queued messages finish.');
      const rows = await request(pending.index('account').getAll(accountRange(message.accountId))) as StoredPending[];
      const queueOrder = existing?.queueOrder ?? rows.reduce((maximum, row) => Math.max(maximum, row.queueOrder), 0) + 1;
      await request(pending.put({ ...message, queueOrder }));
    }, () => markers.setItem(recoveryMarkerKey(message.accountId), '1')),
    acknowledge: (accountId, sendId, message) => accountOperation(accountId, async (tx) => {
      const pending = tx.objectStore('pending');
      const existing = await request(pending.get([accountId, sendId])) as MessagingPendingMessage | undefined;
      assertAcknowledgment(accountId, sendId, message, existing);
      await request(tx.objectStore('messages').put({ ...message, accountId }));
      await request(pending.delete([accountId, sendId]));
      await prune(tx, accountId);
      return request(pending.index('account').count(accountRange(accountId)));
    }, undefined, (count) => {
      // Without cross-tab Web Locks keep a conservative hint: clearing it can race a second tab enqueue.
      if (count === 0 && webLocks()) markers.removeItem(recoveryMarkerKey(accountId));
    }).then(() => undefined),
    loadDraft: (accountId, conversationId) => accountOperation(accountId, async (tx) => {
      const row = await request(tx.objectStore('drafts').get([accountId, conversationId])) as { body: string } | undefined;
      return row?.body ?? '';
    }),
    saveDraft: (accountId, conversationId, draft) => accountOperation(accountId, async (tx) => {
      validateId(conversationId);
      if (draft.length > MESSAGE_MAX_LENGTH) throw new Error(`Drafts must be ${MESSAGE_MAX_LENGTH} characters or fewer.`);
      if (draft) await request(tx.objectStore('drafts').put({ accountId, conversationId, body: draft }));
      else await request(tx.objectStore('drafts').delete([accountId, conversationId]));
    }),
    clearAccount: (accountId) => {
      fence.revoke(accountId);
      return serialize(() => coordinate(async () => {
        await transaction(async (tx) => {
          const accounts = tx.objectStore('accounts');
          const row = await request(accounts.get(accountId)) as { generation: number } | undefined;
          await request(accounts.put({ accountId, generation: (row?.generation ?? 0) + 1 }));
          for (const name of stores.filter((store) => store !== 'accounts')) {
            const store = tx.objectStore(name);
            const keys = await request(store.index('account').getAllKeys(accountRange(accountId)));
            for (const key of keys) await request(store.delete(key));
          }
        });
        if (webLocks()) {
          markers.removeItem(recoveryMarkerKey(accountId));
          markers.removeItem(dataMarkerKey(accountId));
        }
      }));
    },
    close: () => { fence.close(); return serialize(async () => database.close()); },
  };
}
