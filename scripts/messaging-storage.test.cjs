/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const ts = require('typescript');
const { createIndexedDBFixture } = require('./fixtures/messaging-indexeddb.cjs');

const root = path.join(__dirname, '..');
const plain = (value) => JSON.parse(JSON.stringify(value));

function moduleLoader(globals, nativeImports = {}) {
  const cache = new Map();
  return function load(file) {
    if (cache.has(file)) return cache.get(file);
    const exports = {};
    cache.set(file, exports);
    const source = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    vm.runInNewContext(source, { exports, require: (name) => {
      if (name in nativeImports) return nativeImports[name];
      if (name === '@/types/messaging') return load('src/types/messaging.ts');
      if (name === './storage-shared') return load('src/services/messaging/storage-shared.ts');
      if (name === './marker-keys') return load('src/services/messaging/marker-keys.ts');
      if (name === './markers') return load(`src/services/messaging/markers${file.endsWith('.web.ts') ? '.web' : ''}.ts`);
      if (name === './markers.web') return load('src/services/messaging/markers.web.ts');
      throw new Error(`Unexpected import ${name}`);
    }, console, ...globals });
    return exports;
  };
}

function markers() {
  const entries = new Map();
  let failWrite = false;
  return {
    entries, fail() { failWrite = true; },
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => { if (failWrite) { failWrite = false; throw new Error('QuotaExceededError'); } entries.set(key, value); },
    removeItem: (key) => entries.delete(key),
  };
}

function nativeHarness() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'photosync-messaging-'));
  const marker = markers();
  const connections = [];
  let opens = 0;
  const sqlite = { openDatabaseAsync: async () => {
    opens++;
    const db = new DatabaseSync(path.join(directory, 'messaging.db'));
    let closed = false;
    const connection = {
      execAsync: async (sql) => db.exec(sql),
      runAsync: async (sql, ...parameters) => db.prepare(sql).run(...parameters),
      getFirstAsync: async (sql, ...parameters) => db.prepare(sql).get(...parameters) ?? null,
      getAllAsync: async (sql, ...parameters) => db.prepare(sql).all(...parameters),
      withExclusiveTransactionAsync: async (work) => {
        db.exec('BEGIN IMMEDIATE');
        try { await work(connection); db.exec('COMMIT'); }
        catch (error) { db.exec('ROLLBACK'); throw error; }
      },
      closeAsync: async () => { if (!closed) { closed = true; db.close(); } },
      raw: db,
    };
    connections.push(connection);
    return connection;
  } };
  const loader = moduleLoader({}, { 'expo-sqlite': sqlite, '@react-native-async-storage/async-storage': { __esModule: true, default: marker } });
  const module = loader('src/services/messaging/storage.ts');
  return { module, marker, connections, directory, get opens() { return opens; },
    cleanup: async () => { for (const connection of connections) await connection.closeAsync(); fs.rmSync(directory, { recursive: true, force: true }); } };
}

function webHarness({ withLocks = true } = {}) {
  const fixture = createIndexedDBFixture();
  const marker = markers();
  let tail = Promise.resolve();
  const locks = { request: (_name, work) => { const operation = tail.then(work); tail = operation.catch(() => undefined); return operation; } };
  const globals = { ...fixture, localStorage: marker, navigator: withLocks ? { locks } : {} };
  const loader = moduleLoader(globals);
  return { ...fixture, module: loader('src/services/messaging/storage.web.ts'), marker,
    anotherTab: () => moduleLoader(globals)('src/services/messaging/storage.web.ts'), cleanup: async () => undefined };
}

function pending(index = 1, accountId = 'client-a', overrides = {}) {
  return { accountId, conversationId: 'conversation-a', clientSendId: `send-${index}`, body: `Message ${index}`, bookingId: null,
    createdAt: `2026-10-11T00:00:${String(index % 60).padStart(2, '0')}.000Z`, attempts: 0, status: 'queued', ...overrides };
}

function message(sequence = 1, overrides = {}) {
  return { id: `message-${sequence}`, conversationId: 'conversation-a', senderId: 'client-a', clientSendId: `send-${sequence}`, sequence,
    body: `Message ${sequence}`, createdAt: new Date(Date.UTC(2026, 9, 11, 0, 0, sequence)).toISOString(), bookingId: null, ...overrides };
}

for (const [platform, make] of [['native SQLite', nativeHarness], ['web IndexedDB', webHarness]]) {
  test(`${platform}: history, drafts and queue survive reopening and stay account isolated`, async (t) => {
    const h = make(); t.after(h.cleanup);
    let store = await h.module.openMessagingStorage();
    await store.mergeMessages('client-a', [message(1), message(2)]);
    await store.mergeMessages('client-b', [message(3)]);
    await store.saveDraft('client-a', 'conversation-a', 'Unsent draft');
    await store.putPending(pending(4));
    assert.equal(await h.module.hasPendingRecovery('client-a'), true);
    await store.close();
    store = await h.module.openMessagingStorage();
    assert.deepEqual(Array.from(await store.loadMessages('client-a', 'conversation-a'), (row) => row.sequence), [2, 1]);
    assert.deepEqual(Array.from(await store.loadMessages('client-b', 'conversation-a'), (row) => row.sequence), [3]);
    assert.equal(await store.loadDraft('client-a', 'conversation-a'), 'Unsent draft');
    assert.equal(await store.loadDraft('client-b', 'conversation-a'), '');
    assert.equal((await store.loadOutbox('client-a'))[0].clientSendId, 'send-4');
    assert.equal((await store.loadOutbox('client-b')).length, 0);
    assert.equal(await h.module.hasMessagingData('client-a'), true);
    await store.close();
  });

  test(`${platform}: sequence pagination returns at most 30, ordered newest first`, async (t) => {
    const h = make(); t.after(h.cleanup);
    const store = await h.module.openMessagingStorage();
    await store.mergeMessages('client-a', Array.from({ length: 75 }, (_, index) => message(index + 1)));
    const page = await store.loadMessages('client-a', 'conversation-a');
    assert.equal(page.length, 30);
    assert.equal(page[0].sequence, 75);
    assert.equal(page[29].sequence, 46);
    const older = await store.loadMessages('client-a', 'conversation-a', 46);
    assert.equal(older.length, 30);
    assert.equal(older[0].sequence, 45);
    assert.equal(older[29].sequence, 16);
    await store.close();
  });

  test(`${platform}: pending cap preserves every queued message and the draft`, async (t) => {
    const h = make(); t.after(h.cleanup);
    const store = await h.module.openMessagingStorage();
    await store.saveDraft('client-a', 'conversation-a', 'Keep me');
    for (let index = 1; index <= 100; index++) await store.putPending(pending(index));
    await assert.rejects(store.putPending(pending(101)), /queue is full/);
    assert.equal((await store.loadOutbox('client-a')).length, 100);
    assert.equal(await store.loadDraft('client-a', 'conversation-a'), 'Keep me');
    await store.putPending(pending(1, 'client-a', { status: 'failed', attempts: 2 }));
    assert.equal((await store.loadOutbox('client-a')).length, 100);
    await assert.rejects(store.putPending(pending(1, 'client-a', { body: 'Different message' })), /different content/);
    await store.close();
  });

  test(`${platform}: acknowledgment is atomic, deduplicated and clears only an empty recovery marker`, async (t) => {
    const h = make(); t.after(h.cleanup);
    const store = await h.module.openMessagingStorage();
    await store.putPending(pending(1));
    await store.putPending(pending(2));
    await assert.rejects(store.acknowledge('client-a', 'send-1', message(1, { body: 'Wrong content' })), /does not match/);
    assert.equal((await store.loadOutbox('client-a')).length, 2);
    await store.acknowledge('client-a', 'send-1', message(1));
    await store.acknowledge('client-a', 'send-1', message(1));
    assert.equal((await store.loadMessages('client-a', 'conversation-a')).length, 1);
    assert.equal(await h.module.hasPendingRecovery('client-a'), true);
    await store.acknowledge('client-a', 'send-2', message(2));
    assert.equal((await store.loadOutbox('client-a')).length, 0);
    assert.equal(await h.module.hasPendingRecovery('client-a'), false);
    await store.close();
  });

  test(`${platform}: a crash during sending restores the same send ID as queued`, async (t) => {
    const h = make(); t.after(h.cleanup);
    let store = await h.module.openMessagingStorage();
    await store.putPending(pending(7, 'client-a', { status: 'sending', attempts: 2 }));
    await store.close();
    store = await h.module.openMessagingStorage();
    const [restored] = await store.loadOutbox('client-a');
    assert.equal(restored.status, 'queued');
    assert.equal(restored.clientSendId, 'send-7');
    assert.equal(restored.attempts, 2);
    await store.putPending({ ...restored, status: 'sending' });
    assert.equal((await store.loadOutbox('client-a'))[0].status, 'sending', 'normal worker reads must not reset an active send');
    await store.close();
  });

  test(`${platform}: failed merges roll back rows and cursors together; cursors never move backwards`, async (t) => {
    const h = make(); t.after(h.cleanup);
    const store = await h.module.openMessagingStorage();
    await store.mergeMessages('client-a', [message(1)], { conversationId: 'conversation-a', sequence: 1, contiguous: true });
    await assert.rejects(store.mergeMessages('client-a', [message(2), message(3, { sequence: -1 })], { conversationId: 'conversation-a', sequence: 3, contiguous: true }), /sequence/);
    assert.equal((await store.loadMessages('client-a', 'conversation-a')).length, 1);
    assert.deepEqual(plain(await store.loadCursor('client-a', 'conversation-a')), { sequence: 1, contiguous: true });
    await store.mergeMessages('client-a', [message(10)], { conversationId: 'conversation-a', sequence: 10, contiguous: false });
    await store.mergeMessages('client-a', [], { conversationId: 'conversation-a', sequence: 3, contiguous: true });
    assert.deepEqual(plain(await store.loadCursor('client-a', 'conversation-a')), { sequence: 10, contiguous: false });
    await store.close();
  });

  test(`${platform}: logout fences queued and later writes, clears only that account`, async (t) => {
    const h = make(); t.after(h.cleanup);
    const old = await h.module.openMessagingStorage();
    await old.putPending(pending(1));
    await old.putPending(pending(2, 'client-b'));
    await old.mergeMessages('client-a', [message(1)]);
    await old.saveDraft('client-a', 'conversation-a', 'Private draft');
    const late = old.saveDraft('client-a', 'conversation-a', 'Late result');
    const cleanup = old.clearAccount('client-a');
    await assert.rejects(late, /session has ended/);
    await cleanup;
    await assert.rejects(old.putPending(pending(3)), /session has ended/);
    const fresh = await h.module.openMessagingStorage();
    assert.equal((await fresh.loadMessages('client-a', 'conversation-a')).length, 0);
    assert.equal((await fresh.loadOutbox('client-a')).length, 0);
    assert.equal(await fresh.loadDraft('client-a', 'conversation-a'), '');
    assert.equal((await fresh.loadOutbox('client-b')).length, 1);
    await fresh.putPending(pending(4));
    assert.equal((await fresh.loadOutbox('client-a')).length, 1);
    await old.close(); await fresh.close();
  });

  test(`${platform}: a marker failure refuses a supposedly durable enqueue`, async (t) => {
    const h = make(); t.after(h.cleanup);
    const store = await h.module.openMessagingStorage();
    h.marker.fail();
    await assert.rejects(store.putPending(pending(1)), /QuotaExceededError/);
    assert.equal((await store.loadOutbox('client-a')).length, 0);
    await store.putPending(pending(1));
    assert.equal((await store.loadOutbox('client-a')).length, 1);
    await store.close();
  });

  test(`${platform}: draft size errors preserve the saved draft`, async (t) => {
    const h = make(); t.after(h.cleanup);
    const store = await h.module.openMessagingStorage();
    await store.saveDraft('client-a', 'conversation-a', 'Original');
    await assert.rejects(store.saveDraft('client-a', 'conversation-a', 'x'.repeat(2001)), /2000/);
    assert.equal(await store.loadDraft('client-a', 'conversation-a'), 'Original');
    await store.saveDraft('client-a', 'conversation-a', '');
    assert.equal(await store.loadDraft('client-a', 'conversation-a'), '');
    await store.close();
  });

  test(`${platform}: identical timestamps preserve actual enqueue order across updates and restart`, async (t) => {
    const h = make(); t.after(h.cleanup);
    let store = await h.module.openMessagingStorage();
    const time = '2026-10-11T00:00:00.000Z';
    await store.putPending(pending(3, 'client-a', { createdAt: time }));
    await store.putPending(pending(1, 'client-a', { createdAt: time }));
    await store.putPending(pending(2, 'client-a', { createdAt: time }));
    await store.putPending(pending(1, 'client-a', { createdAt: time, attempts: 1, status: 'failed' }));
    await store.close();
    store = await h.module.openMessagingStorage();
    assert.deepEqual(Array.from(await store.loadOutbox('client-a'), (row) => row.clientSendId), ['send-3', 'send-1', 'send-2']);
    await store.close();
  });

  test(`${platform}: presence hint survives an emptied queue and permits later logout cleanup`, async (t) => {
    const h = make(); t.after(h.cleanup);
    let store = await h.module.openMessagingStorage();
    assert.equal(await h.module.hasMessagingData('client-a'), false);
    await store.putPending(pending(1));
    await store.acknowledge('client-a', 'send-1', message(1));
    assert.equal(await h.module.hasPendingRecovery('client-a'), false);
    assert.equal(await h.module.hasMessagingData('client-a'), true);
    await store.close();
    assert.equal(await h.module.hasMessagingData('client-a'), true);
    store = await h.module.openMessagingStorage();
    await store.clearAccount('client-a');
    assert.equal(await h.module.hasMessagingData('client-a'), false);
    await store.close();
  });
}

test('Native: importing and reading the recovery hint never opens SQLite', async (t) => {
  const h = nativeHarness(); t.after(h.cleanup);
  assert.equal(h.opens, 0);
  assert.equal(await h.module.hasMessagingData('client-a'), false);
  assert.equal(h.opens, 0);
  assert.equal(await h.module.hasPendingRecovery('client-a'), false);
  assert.equal(h.opens, 0);
});

test('Native: newer database schemas remain intact including unsent messages', async (t) => {
  const h = nativeHarness(); t.after(h.cleanup);
  const store = await h.module.openMessagingStorage();
  await store.putPending(pending(1));
  await h.connections[0].execAsync('PRAGMA user_version = 9');
  await store.close();
  await assert.rejects(h.module.openMessagingStorage(), /unavailable/);
  const inspection = new DatabaseSync(path.join(h.directory, 'messaging.db'));
  assert.equal(inspection.prepare('SELECT COUNT(*) AS count FROM messaging_pending').get().count, 1);
  inspection.close();
});

test('Native: cache pruning caps acknowledged rows, preserves pending and marks missing ranges', async (t) => {
  const h = nativeHarness(); t.after(h.cleanup);
  const store = await h.module.openMessagingStorage();
  await store.putPending(pending(9000));
  await store.mergeMessages('client-a', Array.from({ length: 5001 }, (_, index) => message(index + 1)), { conversationId: 'conversation-a', sequence: 5001, contiguous: true });
  const total = h.connections[0].raw.prepare('SELECT COUNT(*) AS count FROM messaging_messages WHERE account_id = ?').get('client-a').count;
  assert.equal(total, 5000);
  assert.equal((await store.loadOutbox('client-a')).length, 1);
  assert.deepEqual(plain(await store.loadCursor('client-a', 'conversation-a')), { sequence: 5001, contiguous: false });
  assert.equal((await store.loadMessages('client-a', 'conversation-a', 2)).length, 0);
  await store.close();
});

test('Web: import is safe without browser globals; opening reports durable storage unavailability', async () => {
  const module = moduleLoader({})('src/services/messaging/storage.web.ts');
  await assert.rejects(module.openMessagingStorage(), /IndexedDB/);
});

test('Web: another tab cannot recreate a cleared account using its old generation', async (t) => {
  const h = webHarness(); t.after(h.cleanup);
  const first = await h.module.openMessagingStorage();
  const other = await h.anotherTab().openMessagingStorage();
  // This tab has never touched the account: its epoch must still remain fenced.
  await first.clearAccount('client-a');
  await assert.rejects(other.putPending(pending(2)), /session has ended/);
  const fresh = await h.module.openMessagingStorage();
  assert.equal((await fresh.loadOutbox('client-a')).length, 0);
  await first.close(); await other.close(); await fresh.close();
});

test('Web: browser quota failure rolls back accepted-message replacement and retains the send', async (t) => {
  const h = webHarness(); t.after(h.cleanup);
  const store = await h.module.openMessagingStorage();
  await store.putPending(pending(1));
  h.control.failNext = { store: 'messages', operation: 'put' };
  await assert.rejects(store.acknowledge('client-a', 'send-1', message(1)), /QuotaExceededError/);
  assert.equal((await store.loadOutbox('client-a')).length, 1);
  assert.equal((await store.loadMessages('client-a', 'conversation-a')).length, 0);
  assert.equal(await h.module.hasPendingRecovery('client-a'), true);
  await store.close();
});

test('Web: browsers without Web Locks retain a conservative recovery hint', async (t) => {
  const h = webHarness({ withLocks: false }); t.after(h.cleanup);
  const store = await h.module.openMessagingStorage();
  await store.putPending(pending(1));
  await store.acknowledge('client-a', 'send-1', message(1));
  assert.equal((await store.loadOutbox('client-a')).length, 0);
  assert.equal(await h.module.hasPendingRecovery('client-a'), true);
  await store.close();
});

test('Web: eviction bounds history and marks gaps without touching pending sends', async (t) => {
  const h = webHarness(); t.after(h.cleanup);
  const store = await h.module.openMessagingStorage();
  await store.putPending(pending(9000));
  await store.mergeMessages('client-a', [], { conversationId: 'conversation-a', sequence: 5001, contiguous: true });
  // Seed the boundary fixture directly so this tests eviction rather than 5,001 fixture inserts.
  const records = h.databases.get('photosync-messaging').state.get('messages').rows;
  for (let index = 1; index <= 5001; index++) records.set(JSON.stringify(['client-a', `message-${index}`]), { ...message(index), accountId: 'client-a' });
  await store.mergeMessages('client-a', [message(5002)], { conversationId: 'conversation-a', sequence: 5002, contiguous: true });
  assert.equal(h.databases.get('photosync-messaging').state.get('messages').rows.size, 5000);
  assert.equal((await store.loadOutbox('client-a')).length, 1);
  assert.deepEqual(plain(await store.loadCursor('client-a', 'conversation-a')), { sequence: 5002, contiguous: false });
  assert.equal((await store.loadMessages('client-a', 'conversation-a', 3)).length, 0);
  await store.close();
});
