const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }

function harness({ connected = true, read } = {}) {
  let auth, lifecycle, changed, subscriber, intent = null;
  let identity = { accountId: null, role: null };
  let capability = { enabled: false, loading: false, role: null };
  let clock = 100;
  let insideAuth = false;
  const state = { refreshes: 0, accounts: [], active: [], routes: [], reads: [], invalidations: 0 };
  const store = {
    getIdentity: () => identity, getCapability: () => capability,
    setAccount: (id) => { state.accounts.push(id); identity = { accountId: id, role: null }; capability = { enabled: false, loading: !!id, role: null }; },
    setActive: (value) => state.active.push(value),
    refreshCapability: async () => { assert.equal(insideAuth, false); state.refreshes++; },
    invalidate: () => state.invalidations++, subscribe: (callback) => { subscriber = callback; },
  };
  const exports = {};
  const imports = {
    'expo-crypto': { randomUUID: () => 'send-id' },
    'expo-router': { router: { push: (route) => state.routes.push(route) } },
    'react-native': { AppState: { currentState: 'active', addEventListener: (_, callback) => { lifecycle = callback; } } },
    '@/lib/supabase': { supabase: connected ? { auth: { onAuthStateChange: (callback) => { auth = callback; } } } : null },
    '@/services/messaging/api': {
      isMessagingPermanent: (error) => error?.permanent === true,
      messagingApi: { messages: async (scope, id) => {
        assert.equal(insideAuth, false); state.reads.push({ scope, id });
        return read ? read(scope, id) : { items: [], hasMore: false, nextCursor: null };
      } },
    },
    '@/services/messaging/coordinator': { createMessagingCoordinator: () => store },
    '@/services/messaging/worker-lease': { withMessagingWorkerLease: async (_, work) => work() },
    '@/services/messaging/events': {
      getMessageNavigation: () => intent, clearMessageNavigation: () => { intent = null; },
      subscribeToMessagingChanged: (callback) => { changed = callback; },
    },
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/services/messaging/runtime.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText, { exports, require: (name) => { assert.ok(name in imports, name); return imports[name]; }, setTimeout, clearTimeout, Date: { now: () => clock } });
  exports.startMessaging();
  return {
    state, start: exports.startMessaging,
    auth: (event, id) => { insideAuth = true; try { auth(event, id ? { user: { id } } : null); } finally { insideAuth = false; } },
    intent: (value) => { intent = value; }, getIntent: () => intent,
    enable: (role = 'client') => { capability = { enabled: true, loading: false, role }; identity.role = role; subscriber(); },
    publish: () => subscriber(), change: () => changed(), lifecycle: (value) => lifecycle(value),
    advance: () => { clock += 20_000; },
  };
}

test('Runtime starts once, defers capability I/O outside auth, and preserves same-account token refresh', async () => {
  const h = harness(); h.start(); h.auth('INITIAL_SESSION', 'a');
  assert.equal(h.state.refreshes, 0); await flush();
  assert.equal(h.state.refreshes, 1);
  h.auth('TOKEN_REFRESHED', 'a'); h.auth('SIGNED_IN', 'a'); await flush();
  assert.equal(h.state.refreshes, 1); assert.deepEqual(h.state.accounts, ['a']);
  h.lifecycle('background'); h.lifecycle('active');
  assert.deepEqual(h.state.active, [true, false, true]);
});

test('Cold-start message intent waits for matching restored account and enabled capability', async () => {
  const h = harness(); h.intent({ accountId: 'a', conversationId: 'conversation' }); h.change();
  await flush(); assert.equal(h.state.reads.length, 0);
  h.auth('INITIAL_SESSION', 'a'); await flush(); assert.equal(h.state.reads.length, 0);
  h.enable(); await flush();
  assert.deepEqual(h.state.routes, ['/messages/conversation']); assert.equal(h.getIntent(), null);
});

test('Admin tap destination is constructed from verified current role', async () => {
  const h = harness(); h.auth('INITIAL_SESSION', 'a'); h.enable('admin');
  h.intent({ accountId: 'a', conversationId: 'conversation' }); h.change(); await flush();
  assert.deepEqual(h.state.routes, ['/photographer/messages/conversation']);
});

test('Wrong-account and signed-out intents never open a conversation', async () => {
  const h = harness(); h.intent({ accountId: 'a', conversationId: 'old' });
  h.auth('INITIAL_SESSION', 'b'); h.enable(); await flush();
  assert.equal(h.getIntent(), null); assert.equal(h.state.reads.length, 0);
  h.intent({ accountId: 'b', conversationId: 'current' }); h.auth('SIGNED_OUT', null); await flush();
  assert.equal(h.getIntent(), null); assert.equal(h.state.routes.length, 0);
});

test('A late authorization read cannot navigate after an account switch', async () => {
  const response = deferred(); const h = harness({ read: () => response.promise });
  h.auth('INITIAL_SESSION', 'a'); h.enable(); h.intent({ accountId: 'a', conversationId: 'old' }); h.change();
  await flush(); assert.equal(h.state.reads.length, 1);
  h.auth('SIGNED_IN', 'b'); h.enable('admin'); response.resolve({ items: [] }); await flush();
  assert.equal(h.state.reads[0].scope.isCurrent(), false); assert.equal(h.state.routes.length, 0);
});

test('Denied message intent is discarded and repeated renders do not retry it', async () => {
  const h = harness({ read: async () => { throw { permanent: true }; } });
  h.auth('INITIAL_SESSION', 'a'); h.enable(); h.intent({ accountId: 'a', conversationId: 'denied' }); h.change();
  await flush(); h.publish(); h.change(); await flush();
  assert.equal(h.getIntent(), null); assert.equal(h.state.reads.length, 1); assert.equal(h.state.routes.length, 0);
});

test('Transient message authorization failures are retained with a retry cooldown', async () => {
  let attempts = 0; const h = harness({ read: async () => { if (!attempts++) throw new Error('Offline'); return {}; } });
  h.auth('INITIAL_SESSION', 'a'); h.enable(); h.intent({ accountId: 'a', conversationId: 'retry' }); h.change(); await flush();
  h.publish(); h.change(); await flush(); assert.equal(h.state.reads.length, 1); assert.ok(h.getIntent());
  h.advance(); h.change(); await flush(); assert.equal(h.state.reads.length, 2);
  assert.deepEqual(h.state.routes, ['/messages/retry']);
});

test('Unconfigured Supabase does not start auth, lifecycle, or network work', () => {
  const h = harness({ connected: false }); h.start();
  assert.deepEqual(h.state.accounts, [null]); assert.equal(h.state.refreshes, 0); assert.equal(h.state.reads.length, 0);
});

test('A newer tap arriving during verification is processed after the obsolete tap finishes', async () => {
  const first = deferred(); let requests = 0;
  const h = harness({ read: () => ++requests === 1 ? first.promise : Promise.resolve({}) });
  h.auth('INITIAL_SESSION', 'a'); h.enable(); h.intent({ accountId: 'a', conversationId: 'first' }); h.change(); await flush();
  h.intent({ accountId: 'a', conversationId: 'second' }); h.change(); await flush();
  first.resolve({}); await flush();
  assert.deepEqual(h.state.routes, ['/messages/second']); assert.equal(requests, 2);
});

test('Same-account logout and relogin revokes the prior tap verification scope', async () => {
  const result = deferred(); const h = harness({ read: () => result.promise });
  h.auth('INITIAL_SESSION', 'a'); h.enable('admin'); h.intent({ accountId: 'a', conversationId: 'old' }); h.change(); await flush();
  h.auth('SIGNED_OUT', null); h.auth('SIGNED_IN', 'a'); h.enable('client');
  result.resolve({}); await flush();
  assert.equal(h.state.reads[0].scope.isCurrent(), false); assert.deepEqual(h.state.routes, []);
});
