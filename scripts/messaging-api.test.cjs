/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise((yes) => { resolve = yes; }); return { promise, resolve }; };
const row = (changes = {}) => ({ id: 'message-a', conversation_id: 'conversation-a', sender_id: 'account-a', client_send_id: 'send-a',
  sequence: 1, body: 'Hello studio', created_at: '2026-10-11T00:00:00.000Z', booking_id: null, ...changes });
const pending = (changes = {}) => ({ accountId: 'account-a', conversationId: 'conversation-a', clientSendId: 'send-a',
  body: 'Hello studio', bookingId: null, createdAt: '2026-10-11T00:00:00.000Z', attempts: 1, status: 'sending', ...changes });
const page = (items = [], changes = {}) => ({ items, has_more: false, next_cursor: null, ...changes });
const session = (accountId = 'account-a', token = `credential-${accountId}`) => ({ user: { id: accountId }, access_token: token });

function setup({ disconnected = false, sessionRead, reply = () => ({ data: page(), error: null }) } = {}) {
  const state = { accountId: 'account-a', generation: 0, queries: [], timers: new Map(), removed: [], subscriptions: [] };
  let timerId = 0;
  const supabase = { auth: { getSession: () => sessionRead ? sessionRead() : Promise.resolve({ data: { session: session(state.accountId) }, error: null }) },
    rpc: (name, args) => {
      const query = { name, args, header: null, signal: null };
      state.queries.push(query);
      const builder = { setHeader: (name, value) => { query.header = [name, value]; return builder; },
        abortSignal: (signal) => { query.signal = signal; return builder; },
        then: (yes, no) => Promise.resolve(reply(query)).then(yes, no) };
      return builder;
    },
    channel: (topic, options) => {
      const subscription = { topic, options, callback: null, status: null };
      state.subscriptions.push(subscription);
      const channel = { on: (event, filter, callback) => { Object.assign(subscription, { event, filter, callback }); return channel; },
        subscribe: (status) => { subscription.status = status; return channel; } };
      return channel;
    }, removeChannel: async (channel) => state.removed.push(channel) };
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/services/messaging/api.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, require: (name) => {
    if (name === '@/lib/supabase') return { supabase: disconnected ? null : supabase };
    if (name === '@/types/messaging') return { MESSAGE_PAGE_SIZE: 30, MESSAGE_MAX_LENGTH: 2000 };
    throw new Error(`Unexpected import ${name}`);
  }, AbortController, Error, Promise, setTimeout: (callback, ms) => { const id = ++timerId; state.timers.set(id, { callback, ms }); return id; },
  clearTimeout: (id) => state.timers.delete(id) });
  return { ...exports, state, scope: (signal) => {
    const accountId = state.accountId; const generation = state.generation;
    return { accountId, signal, isCurrent: () => accountId === state.accountId && generation === state.generation };
  }, changeAccount: (accountId) => { state.accountId = accountId; state.generation++; } };
}

test('Messaging RPCs pin the captured access token, use bounded pages, and release their timeout', async () => {
  const h = setup({ reply: () => ({ data: page([row()]), error: null }) });
  const response = await h.messagingApi.messages(h.scope(), 'conversation-a', 30);
  assert.equal(response.items[0].sequence, 1);
  assert.equal(h.state.queries.length, 1);
  assert.deepEqual(Array.from(h.state.queries[0].header), ['Authorization', 'Bearer credential-account-a']);
  assert.deepEqual(JSON.parse(JSON.stringify(h.state.queries[0].args)), { p_conversation_id: 'conversation-a', p_limit: 30, p_before_sequence: 30, p_after_sequence: null });
  assert.ok(h.state.queries[0].signal instanceof AbortSignal);
  assert.equal(h.state.timers.size, 0);
});

test('Missing backend and changed identity never start authenticated messaging requests', async () => {
  const disconnected = setup({ disconnected: true });
  await assert.rejects(disconnected.messagingApi.inbox(disconnected.scope()), /sign in/);
  assert.equal(disconnected.state.queries.length, 0);
  const mismatch = setup({ sessionRead: async () => ({ data: { session: session('account-b') }, error: null }) });
  await assert.rejects(mismatch.messagingApi.inbox(mismatch.scope()), /account changed/);
  assert.equal(mismatch.state.queries.length, 0);
  const stale = setup(); const scope = stale.scope(); stale.changeAccount('account-b');
  await assert.rejects(stale.messagingApi.inbox(scope), /sign in/);
  assert.equal(stale.state.queries.length, 0);
});

test('A session changing during retrieval cannot lend its credentials to the old account', async () => {
  const read = deferred();
  const h = setup({ sessionRead: () => read.promise });
  const call = h.messagingApi.inbox(h.scope());
  h.changeAccount('account-b');
  read.resolve({ data: { session: session('account-b') }, error: null });
  await assert.rejects(call, /account changed/);
  assert.equal(h.state.queries.length, 0);
});

test('Late server results after account switching never become visible messaging data', async () => {
  const read = deferred(); const h = setup({ reply: () => read.promise });
  const call = h.messagingApi.messages(h.scope(), 'conversation-a');
  await tick(); h.changeAccount('account-b');
  read.resolve({ data: page([row()]), error: null });
  await assert.rejects(call, /account changed/);
  assert.equal(h.state.timers.size, 0);
});

test('Pre-aborted requests and aborts during session retrieval start no RPC', async () => {
  const first = setup(); const aborted = new AbortController(); aborted.abort();
  await assert.rejects(first.messagingApi.inbox(first.scope(aborted.signal)), /abort|cancel|ended|sign in/i);
  assert.equal(first.state.queries.length, 0);
  const read = deferred(); const h = setup({ sessionRead: () => read.promise }); const controller = new AbortController();
  const call = h.messagingApi.inbox(h.scope(controller.signal)); controller.abort();
  read.resolve({ data: { session: session() }, error: null });
  await assert.rejects(call, /abort|cancel|ended|account changed/i);
  assert.equal(h.state.queries.length, 0);
});

test('Abort and timeout signals fence even a transport returning a late success', async () => {
  for (const timedOut of [false, true]) {
    const read = deferred(); const h = setup({ reply: () => read.promise }); const controller = new AbortController();
    const call = h.messagingApi.inbox(h.scope(controller.signal)); await tick();
    if (timedOut) {
      const timer = Array.from(h.state.timers.values())[0]; assert.equal(timer.ms, 15000); timer.callback();
    } else controller.abort();
    assert.equal(h.state.queries[0].signal.aborted, true);
    read.resolve({ data: page(), error: null });
    await assert.rejects(call, (error) => /abort|cancel|timed out|ended/i.test(error.message) && !h.isMessagingPermanent(error));
    assert.equal(h.state.timers.size, 0);
  }
});

test('Message sequence parsing accepts safe integers and digit strings, rejects coercion and unsafe numbers', () => {
  const h = setup();
  assert.equal(h.parseMessagingMessage(row({ sequence: '42' })).sequence, 42);
  for (const invalid of [null, undefined, '', ' ', true, false, [], {}, -1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1, '9007199254740993', '-1', 'NaN']) {
    assert.throws(() => h.parseMessagingMessage(row({ sequence: invalid })), /position|sequence|invalid/i, `sequence ${String(invalid)} must be rejected`);
  }
  for (const invalid of [null, [], { ...row(), body: 123 }, { ...row(), sender_id: null }]) {
    assert.throws(() => h.parseMessagingMessage(invalid), /invalid/i);
  }
});

test('Malformed and oversized message pages cannot drive unbounded or cross-conversation reads', async () => {
  for (const invalid of [page(Array.from({ length: 31 }, () => row())), page([], { has_more: 'true' }), page([], { has_more: true }),
    page([row({ conversation_id: 'conversation-b' })]), { items: {}, has_more: false, next_cursor: null }]) {
    const h = setup({ reply: () => ({ data: invalid, error: null }) });
    await assert.rejects(h.messagingApi.messages(h.scope(), 'conversation-a'), /invalid|advance/i);
    assert.equal(h.state.queries.length, 1);
  }
});

test('Empty conversations and zero unread counts remain valid', async () => {
  const h = setup({ reply: ({ name }) => ({ data: name === 'get_my_messaging_unread_count' ? 0 : page([{
    id: 'conversation-a', client_id: 'account-a', title: 'Studio', last_message_preview: null, last_message_at: null, latest_sequence: 0, unread_count: 0,
  }]), error: null }) });
  assert.equal(await h.messagingApi.unreadCount(h.scope()), 0);
  const inbox = await h.messagingApi.inbox(h.scope());
  assert.equal(inbox.items[0].latestSequence, 0);
  assert.equal(inbox.items[0].unreadCount, 0);
});

test('Capability responses require matching account, supported schema and role; enablement flags are strict booleans', async () => {
  const capability = { user_id: 'account-a', schema_version: 1, role: 'client', enabled: true, realtime_enabled: true, push_enabled: true };
  for (const changes of [{ user_id: 'account-b' }, { schema_version: 2 }, { role: 'owner' }]) {
    const h = setup({ reply: () => ({ data: { ...capability, ...changes }, error: null }) });
    await assert.rejects(h.messagingApi.capability(h.scope()), (error) => h.isMessagingDenied(error));
  }
  const enabled = setup({ reply: () => ({ data: capability, error: null }) });
  assert.equal((await enabled.messagingApi.capability(enabled.scope())).realtimeEnabled, true);
  const disabled = setup({ reply: () => ({ data: { ...capability, enabled: 'true' }, error: null }) });
  const result = await disabled.messagingApi.capability(disabled.scope());
  assert.equal(result.enabled, false);
  assert.equal(result.realtimeEnabled, false);
  assert.equal(result.pushEnabled, false);
});

test('Sending requires the queued owner and verifies the complete server acknowledgment', async () => {
  const wrongOwner = setup({ reply: () => ({ data: row(), error: null }) });
  await assert.rejects(wrongOwner.messagingApi.send(wrongOwner.scope(), pending({ accountId: 'account-b' })), /account|confirm|owner/i);
  assert.equal(wrongOwner.state.queries.length, 0);
  for (const changes of [{ sender_id: 'account-b' }, { conversation_id: 'conversation-b' }, { client_send_id: 'other-send' },
    { body: 'Different body' }, { booking_id: 'other-booking' }]) {
    const h = setup({ reply: () => ({ data: row(changes), error: null }) });
    await assert.rejects(h.messagingApi.send(h.scope(), pending()), /confirm|match/i);
  }
  const accepted = setup({ reply: () => ({ data: row(), error: null }) });
  assert.equal((await accepted.messagingApi.send(accepted.scope(), pending())).clientSendId, 'send-a');
});

test('Server access failures are permanent, while transient network failures remain retryable', async () => {
  for (const [code, message, permanent, denied] of [['42501', 'permission denied', true, true], ['22023', 'Invalid message', true, false],
    ['XX000', 'Database unavailable', false, false], ['P0001', 'Messaging is disabled', true, true]]) {
    const h = setup({ reply: () => ({ data: null, error: { code, message } }) });
    await assert.rejects(h.messagingApi.inbox(h.scope()), (error) => h.isMessagingPermanent(error) === permanent && h.isMessagingDenied(error) === denied);
    assert.equal(h.state.timers.size, 0);
  }
});

test('Private subscriptions act as hints only while their captured account is current', () => {
  const h = setup(); let changes = 0;
  const stop = h.messagingApi.subscribe(h.scope(), 'messaging:user:account-a', () => changes++);
  const subscription = h.state.subscriptions[0];
  assert.equal(subscription.options.config.private, true);
  subscription.status('SUBSCRIBED'); subscription.callback(); assert.equal(changes, 2);
  h.changeAccount('account-b'); subscription.status('SUBSCRIBED'); subscription.callback(); assert.equal(changes, 2);
  stop(); subscription.callback(); assert.equal(changes, 2); assert.equal(h.state.removed.length, 1);
});
