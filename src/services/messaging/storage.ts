import type { SQLiteDatabase } from 'expo-sqlite';

import { MESSAGE_MAX_LENGTH, MESSAGE_OUTBOX_LIMIT, MESSAGE_PAGE_SIZE, type MessagingMessage, type MessagingPendingMessage, type MessagingStorage } from '@/types/messaging';
import { assertAcknowledgment, assertPendingIdentity, createSerialQueue, dataMarkerKey, MESSAGE_CACHE_LIMIT, MESSAGING_DATABASE_VERSION, recoveryMarkerKey, StorageFence, validateId, validateMessage, validatePending } from './storage-shared';
import { getMessagingMarkerStorage } from './markers';

export { hasMessagingData, hasPendingRecovery } from './markers';

const serialize = createSerialQueue();
type PayloadRow = { payload: string };
type MarkerStore = { getItem: (key: string) => Promise<string | null>; setItem: (key: string, value: string) => Promise<void>; removeItem: (key: string) => Promise<void> };

async function markerStore(): Promise<MarkerStore> {
  return getMessagingMarkerStorage();
}

// Neither the native module nor the database is initialized until this is called.
export async function openMessagingStorage(): Promise<MessagingStorage> {
  try {
    const sqlite = await import('expo-sqlite');
    const markers = await markerStore();
    return await serialize(async () => {
      const database = await sqlite.openDatabaseAsync('photosync-messaging.db');
      try { return await createSqliteMessagingStorage(database, markers); }
      catch (error) { await database.closeAsync().catch(() => undefined); throw error; }
    });
  } catch {
    throw new Error('Durable message storage is unavailable. A compatible app build and available device storage are required. Existing unsent messages have not been deleted.');
  }
}

// Injectable database boundary also permits behavioral tests against real SQLite.
export async function createSqliteMessagingStorage(database: SQLiteDatabase, markers: MarkerStore): Promise<MessagingStorage> {
  await database.execAsync('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const version = await transaction.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
    if ((version?.user_version ?? 0) > MESSAGING_DATABASE_VERSION) throw new Error('Message storage needs a newer app version.');
    if ((version?.user_version ?? 0) === 0) {
      await transaction.execAsync(`
        CREATE TABLE messaging_accounts (account_id TEXT PRIMARY KEY NOT NULL, generation INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE messaging_messages (account_id TEXT NOT NULL, id TEXT NOT NULL, conversation_id TEXT NOT NULL, sequence INTEGER NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (account_id, id), UNIQUE (account_id, conversation_id, sequence));
        CREATE INDEX messaging_history ON messaging_messages (account_id, conversation_id, sequence DESC);
        CREATE INDEX messaging_eviction ON messaging_messages (account_id, created_at DESC, id DESC);
        CREATE TABLE messaging_pending (account_id TEXT NOT NULL, send_id TEXT NOT NULL, queue_order INTEGER NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (account_id, send_id));
        CREATE TABLE messaging_drafts (account_id TEXT NOT NULL, conversation_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (account_id, conversation_id));
        CREATE TABLE messaging_cursors (account_id TEXT NOT NULL, conversation_id TEXT NOT NULL, sequence INTEGER NOT NULL, contiguous INTEGER NOT NULL, PRIMARY KEY (account_id, conversation_id));
        PRAGMA user_version = 1;
      `);
    }
  });
  const fence = new StorageFence();
  // Capture epochs at handle creation. A previously unused old handle must not
  // silently adopt an epoch written by another handle's logout.
  const accounts = await database.getAllAsync<{ account_id: string; generation: number }>('SELECT account_id, generation FROM messaging_accounts');
  const generations = new Map(accounts.map((row) => [row.account_id, row.generation]));
  const recovered = new Set<string>();
  const markedAccounts = new Set<string>();
  let closing: Promise<void> | undefined;

  function accountOperation<T>(accountId: string, work: (transaction: SQLiteDatabase) => Promise<T>): Promise<T> {
    let revision: number;
    try { revision = fence.capture(accountId); } catch (error) { return Promise.reject(error); }
    return serialize(async () => {
      fence.check(accountId, revision);
      if (!markedAccounts.has(accountId)) {
        await markers.setItem(dataMarkerKey(accountId), '1');
        markedAccounts.add(accountId);
      }
      let result!: T;
      await database.withExclusiveTransactionAsync(async (transaction) => {
        await transaction.runAsync('INSERT OR IGNORE INTO messaging_accounts (account_id, generation) VALUES (?, 0)', accountId);
        const row = await transaction.getFirstAsync<{ generation: number }>('SELECT generation FROM messaging_accounts WHERE account_id = ?', accountId);
        const generation = row!.generation;
        if ((generations.get(accountId) ?? 0) !== generation) throw new Error('This messaging storage session has ended.');
        result = await work(transaction);
        fence.check(accountId, revision);
      });
      return result;
    });
  }

  async function insertMessage(transaction: SQLiteDatabase, accountId: string, message: MessagingMessage) {
    validateMessage(message);
    await transaction.runAsync('INSERT INTO messaging_messages (account_id, id, conversation_id, sequence, created_at, payload) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (account_id, id) DO UPDATE SET conversation_id = excluded.conversation_id, sequence = excluded.sequence, created_at = excluded.created_at, payload = excluded.payload', accountId, message.id, message.conversationId, message.sequence, message.createdAt, JSON.stringify(message));
  }

  async function prune(transaction: SQLiteDatabase, accountId: string) {
    // A cursor covering an evicted range must never claim contiguous local history.
    await transaction.runAsync('UPDATE messaging_cursors SET contiguous = 0 WHERE account_id = ? AND conversation_id IN (SELECT conversation_id FROM messaging_messages WHERE account_id = ? ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?)', accountId, accountId, MESSAGE_CACHE_LIMIT);
    await transaction.runAsync('DELETE FROM messaging_messages WHERE account_id = ? AND id IN (SELECT id FROM messaging_messages WHERE account_id = ? ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?)', accountId, accountId, MESSAGE_CACHE_LIMIT);
  }

  return {
    loadMessages: (accountId, conversationId, before) => accountOperation(accountId, async (transaction) => {
      validateId(conversationId);
      const rows = before === undefined
        ? await transaction.getAllAsync<PayloadRow>('SELECT payload FROM messaging_messages WHERE account_id = ? AND conversation_id = ? ORDER BY sequence DESC LIMIT ?', accountId, conversationId, MESSAGE_PAGE_SIZE)
        : await transaction.getAllAsync<PayloadRow>('SELECT payload FROM messaging_messages WHERE account_id = ? AND conversation_id = ? AND sequence < ? ORDER BY sequence DESC LIMIT ?', accountId, conversationId, before, MESSAGE_PAGE_SIZE);
      return rows.map((row) => JSON.parse(row.payload) as MessagingMessage);
    }),
    mergeMessages: (accountId, messages, cursor) => accountOperation(accountId, async (transaction) => {
      for (const message of messages) await insertMessage(transaction, accountId, message);
      if (cursor) {
        validateId(cursor.conversationId);
        if (!Number.isSafeInteger(cursor.sequence) || cursor.sequence < 0) throw new Error('Invalid synchronization cursor.');
        await transaction.runAsync('INSERT INTO messaging_cursors (account_id, conversation_id, sequence, contiguous) VALUES (?, ?, ?, ?) ON CONFLICT (account_id, conversation_id) DO UPDATE SET sequence = MAX(sequence, excluded.sequence), contiguous = CASE WHEN excluded.sequence >= sequence THEN excluded.contiguous ELSE contiguous END', accountId, cursor.conversationId, cursor.sequence, cursor.contiguous ? 1 : 0);
      }
      await prune(transaction, accountId);
    }),
    loadCursor: (accountId, conversationId) => accountOperation(accountId, async (transaction) => {
      const row = await transaction.getFirstAsync<{ sequence: number; contiguous: number }>('SELECT sequence, contiguous FROM messaging_cursors WHERE account_id = ? AND conversation_id = ?', accountId, conversationId);
      return row ? { sequence: row.sequence, contiguous: row.contiguous === 1 } : null;
    }),
    loadOutbox: (accountId) => accountOperation(accountId, async (transaction) => {
      const rows = await transaction.getAllAsync<PayloadRow>('SELECT payload FROM messaging_pending WHERE account_id = ? ORDER BY queue_order ASC', accountId);
      const messages = rows.map((row) => JSON.parse(row.payload) as MessagingPendingMessage);
      if (!recovered.has(accountId)) {
        for (const message of messages) {
          if (message.status === 'sending') {
            message.status = 'queued';
            await transaction.runAsync('UPDATE messaging_pending SET payload = ? WHERE account_id = ? AND send_id = ?', JSON.stringify(message), accountId, message.clientSendId);
          }
        }
        recovered.add(accountId);
      }
      return messages;
    }),
    putPending: (message) => accountOperation(message.accountId, async (transaction) => {
      validatePending(message);
      const row = await transaction.getFirstAsync<PayloadRow>('SELECT payload FROM messaging_pending WHERE account_id = ? AND send_id = ?', message.accountId, message.clientSendId);
      assertPendingIdentity(row ? JSON.parse(row.payload) : undefined, message);
      const count = await transaction.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM messaging_pending WHERE account_id = ?', message.accountId);
      if (!row && (count?.count ?? 0) >= MESSAGE_OUTBOX_LIMIT) throw new Error('The outgoing queue is full. Keep this draft and send after queued messages finish.');
      // Persist the recovery hint first. A crash may leave a harmless false positive, never an invisible durable enqueue.
      await markers.setItem(recoveryMarkerKey(message.accountId), '1');
      await transaction.runAsync('INSERT INTO messaging_pending (account_id, send_id, queue_order, created_at, payload) VALUES (?, ?, (SELECT COALESCE(MAX(queue_order), 0) + 1 FROM messaging_pending WHERE account_id = ?), ?, ?) ON CONFLICT (account_id, send_id) DO UPDATE SET payload = excluded.payload', message.accountId, message.clientSendId, message.accountId, message.createdAt, JSON.stringify(message));
    }),
    acknowledge: (accountId, sendId, message) => accountOperation(accountId, async (transaction) => {
      const pending = await transaction.getFirstAsync<PayloadRow>('SELECT payload FROM messaging_pending WHERE account_id = ? AND send_id = ?', accountId, sendId);
      assertAcknowledgment(accountId, sendId, message, pending ? JSON.parse(pending.payload) : undefined);
      await insertMessage(transaction, accountId, message);
      await transaction.runAsync('DELETE FROM messaging_pending WHERE account_id = ? AND send_id = ?', accountId, sendId);
      await prune(transaction, accountId);
      const count = await transaction.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM messaging_pending WHERE account_id = ?', accountId);
      // Keep the marker through transaction commit. Cleanup is queued below, then rechecks durable emptiness.
      return count?.count ?? 0;
    }).then(async () => {
      await accountOperation(accountId, async (transaction) => {
        const count = await transaction.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM messaging_pending WHERE account_id = ?', accountId);
        if (count?.count === 0) await markers.removeItem(recoveryMarkerKey(accountId));
      });
    }),
    loadDraft: (accountId, conversationId) => accountOperation(accountId, async (transaction) => {
      const row = await transaction.getFirstAsync<{ body: string }>('SELECT body FROM messaging_drafts WHERE account_id = ? AND conversation_id = ?', accountId, conversationId);
      return row?.body ?? '';
    }),
    saveDraft: (accountId, conversationId, draft) => accountOperation(accountId, async (transaction) => {
      validateId(conversationId);
      if (draft.length > MESSAGE_MAX_LENGTH) throw new Error(`Drafts must be ${MESSAGE_MAX_LENGTH} characters or fewer.`);
      if (draft) await transaction.runAsync('INSERT INTO messaging_drafts (account_id, conversation_id, body) VALUES (?, ?, ?) ON CONFLICT (account_id, conversation_id) DO UPDATE SET body = excluded.body', accountId, conversationId, draft);
      else await transaction.runAsync('DELETE FROM messaging_drafts WHERE account_id = ? AND conversation_id = ?', accountId, conversationId);
    }),
    clearAccount: (accountId) => {
      fence.revoke(accountId);
      return serialize(async () => {
        await database.withExclusiveTransactionAsync(async (transaction) => {
          await transaction.runAsync('INSERT INTO messaging_accounts (account_id, generation) VALUES (?, 1) ON CONFLICT (account_id) DO UPDATE SET generation = generation + 1', accountId);
          for (const table of ['messaging_messages', 'messaging_pending', 'messaging_drafts', 'messaging_cursors']) {
            await transaction.runAsync(`DELETE FROM ${table} WHERE account_id = ?`, accountId);
          }
        });
        await markers.removeItem(recoveryMarkerKey(accountId));
        await markers.removeItem(dataMarkerKey(accountId));
      });
    },
    close: () => { fence.close(); closing ??= serialize(() => database.closeAsync()); return closing; },
  };
}
