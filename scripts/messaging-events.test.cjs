/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const accountA = '11111111-1111-4111-8111-111111111111';
const accountB = '22222222-2222-4222-8222-222222222222';
const conversationA = '33333333-3333-4333-8333-333333333333';
const conversationB = '44444444-4444-4444-8444-444444444444';
const messageId = (index = 1) => `55555555-5555-4555-8555-${index.toString(16).padStart(12, '0')}`;
const payload = (changes = {}) => ({ kind: 'message', userId: accountA, conversationId: conversationA, messageId: messageId(), ...changes });

function setup() {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/services/messaging/events.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports });
  let changes = 0;
  const unsubscribe = exports.subscribeToMessagingChanged(() => changes++);
  return { ...exports, unsubscribe, get changes() { return changes; } };
}

test('Only typed message notifications enter messaging; unrelated notifications remain available to booking handling', () => {
  const h = setup();
  for (const data of [{}, { kind: 'booking', userId: accountA, url: '/notifications' }, { kind: 'Message' }]) {
    assert.equal(h.acceptMessageNotification(data, accountA, true), false);
  }
  assert.equal(h.changes, 0);
  assert.equal(h.getMessageNavigation(), null);
});

test('Malformed typed messages are consumed without emitting changes or trusting their URL', () => {
  const h = setup();
  for (const changes of [{ userId: null }, { userId: 'not-a-uuid' }, { conversationId: 'https://evil.invalid' },
    { conversationId: null }, { messageId: null }, { messageId: 'bad' }]) {
    assert.equal(h.acceptMessageNotification(payload({ ...changes, url: '/photographer' }), accountA, true), true);
  }
  assert.equal(h.changes, 0);
  assert.equal(h.getMessageNavigation(), null);
});

test('Wrong-account and unauthenticated foreground notifications never disclose a conversation', () => {
  const h = setup();
  assert.equal(h.acceptMessageNotification(payload(), accountB, true), true);
  assert.equal(h.acceptMessageNotification(payload(), accountB, false), true);
  assert.equal(h.acceptMessageNotification(payload(), null, false), true);
  assert.equal(h.changes, 0);
  assert.equal(h.getMessageNavigation(), null);
});

test('Valid foreground messages invalidate once, and a later tap independently sets navigation once', () => {
  const h = setup();
  h.acceptMessageNotification(payload(), accountA, false);
  h.acceptMessageNotification(payload(), accountA, false);
  assert.equal(h.changes, 1);
  assert.equal(h.getMessageNavigation(), null);
  h.acceptMessageNotification(payload({ url: '/photographer/messages/forbidden' }), accountA, true);
  assert.deepEqual(JSON.parse(JSON.stringify(h.getMessageNavigation())), { accountId: accountA, conversationId: conversationA });
  assert.equal(h.changes, 2);
  h.clearMessageNavigation();
  h.acceptMessageNotification(payload(), accountA, true);
  assert.equal(h.getMessageNavigation(), null);
  assert.equal(h.changes, 2);
});

test('Matching cold-start tap intent survives until authentication and access verification', () => {
  const h = setup();
  h.acceptMessageNotification(payload(), null, true);
  assert.equal(h.changes, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.getMessageNavigation())), { accountId: accountA, conversationId: conversationA });
  h.acceptMessageNotification(payload({ userId: accountB, conversationId: conversationB, messageId: messageId(2) }), accountA, true);
  assert.equal(h.getMessageNavigation().accountId, accountA);
  assert.equal(h.getMessageNavigation().conversationId, conversationA);
  h.clearMessageNavigation();
  assert.equal(h.getMessageNavigation(), null);
});

test('Deduplication is scoped to recipient accounts and bounded to recent message IDs', () => {
  const h = setup();
  h.acceptMessageNotification(payload(), accountA, false);
  h.acceptMessageNotification(payload({ userId: accountB }), accountB, false);
  assert.equal(h.changes, 2);
  for (let index = 2; index <= 130; index++) h.acceptMessageNotification(payload({ messageId: messageId(index) }), accountA, false);
  assert.equal(h.changes, 131);
  h.acceptMessageNotification(payload(), accountA, false);
  assert.equal(h.changes, 132, 'evicted IDs can invalidate again without unbounded memory');
});

test('Unsubscribing removes the listener and explicit invalidations never create navigation', () => {
  const h = setup(); h.emitMessagingChanged(); assert.equal(h.changes, 1);
  h.unsubscribe(); h.unsubscribe(); h.emitMessagingChanged();
  h.acceptMessageNotification(payload(), accountA, false);
  assert.equal(h.changes, 1); assert.equal(h.getMessageNavigation(), null);
});
