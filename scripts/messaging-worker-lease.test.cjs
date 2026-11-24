/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const deferred = () => { let resolve; const promise = new Promise((yes) => { resolve = yes; }); return { promise, resolve }; };

function load(platform, globals = {}) {
  const exports = {};
  const file = `../src/services/messaging/worker-lease${platform === 'web' ? '.web' : ''}.ts`;
  const context = { exports };
  Object.defineProperties(context, Object.getOwnPropertyDescriptors(globals));
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, context);
  return exports.withMessagingWorkerLease;
}

function scope(accountId = 'account-a') {
  const controller = new AbortController();
  let current = true;
  return { accountId, signal: controller.signal, isCurrent: () => current, abort: () => controller.abort(), revoke: () => { current = false; } };
}

function locksFixture() {
  const held = new Set();
  const calls = [];
  return { held, calls, request: async (name, options, callback) => {
    calls.push({ name, options });
    if (held.has(name)) return callback(null);
    held.add(name);
    try { return await callback({ name, mode: 'exclusive' }); }
    finally { held.delete(name); }
  } };
}

for (const platform of ['native', 'web']) {
  test(`${platform}: importing has no browser side effects and a valid worker runs once`, async () => {
    let reads = 0;
    const globals = {};
    Object.defineProperty(globals, 'navigator', { enumerable: true, get: () => { reads++; return undefined; } });
    const lease = load(platform, globals);
    assert.equal(reads, 0);
    let runs = 0;
    await lease(scope(), async () => { runs++; });
    assert.equal(runs, 1);
    assert.ok(reads <= 1);
  });

  test(`${platform}: revoked and aborted accounts cannot start work`, async () => {
    const lease = load(platform); let runs = 0;
    const revoked = scope(); revoked.revoke();
    const aborted = scope(); aborted.abort();
    await lease(revoked, async () => { runs++; });
    await lease(aborted, async () => { runs++; });
    assert.equal(runs, 0);
  });

  test(`${platform}: work errors are returned to the coordinator for retry handling`, async () => {
    const lease = load(platform);
    await assert.rejects(lease(scope(), async () => { throw new Error('Temporary send failure'); }), /Temporary send failure/);
  });
}

test('Web: competing tabs decline immediately, then can obtain the released account lease', async () => {
  const locks = locksFixture();
  const leaseA = load('web', { navigator: { locks } });
  const leaseB = load('web', { navigator: { locks } });
  const hold = deferred(); let firstRuns = 0; let secondRuns = 0;
  const first = leaseA(scope(), async () => { firstRuns++; await hold.promise; });
  await leaseB(scope(), async () => { secondRuns++; });
  assert.equal(firstRuns, 1); assert.equal(secondRuns, 0);
  assert.equal(locks.held.size, 1);
  assert.equal(locks.calls[0].options.ifAvailable, true);
  assert.equal('signal' in locks.calls[0].options, false);
  hold.resolve(); await first;
  assert.equal(locks.held.size, 0);
  await leaseB(scope(), async () => { secondRuns++; });
  assert.equal(secondRuns, 1);
});

test('Web: different accounts do not block each other', async () => {
  const locks = locksFixture(); const lease = load('web', { navigator: { locks } });
  const hold = deferred(); let otherRuns = 0;
  const first = lease(scope('account-a'), () => hold.promise);
  await lease(scope('account-b'), async () => { otherRuns++; });
  assert.equal(otherRuns, 1);
  assert.notEqual(locks.calls[0].name, locks.calls[1].name);
  hold.resolve(); await first;
});

test('Web: account changes or aborts before lock delivery prevent sending', async () => {
  for (const action of ['revoke', 'abort']) {
    let callback;
    const lease = load('web', { navigator: { locks: { request: (_name, _options, work) => { callback = work; return Promise.resolve(); } } } });
    const owner = scope(); let runs = 0;
    await lease(owner, async () => { runs++; });
    owner[action](); await callback({ name: 'lease' });
    assert.equal(runs, 0);
  }
});

test('Web: worker failures release the lease and storage-unavailable lock errors remain failures', async () => {
  const locks = locksFixture(); const lease = load('web', { navigator: { locks } });
  await assert.rejects(lease(scope(), async () => { throw new Error('Network unavailable'); }), /Network unavailable/);
  assert.equal(locks.held.size, 0);
  let runs = 0;
  await lease(scope(), async () => { runs++; }); assert.equal(runs, 1);
  const unavailable = load('web', { navigator: { locks: { request: async () => { throw new Error('SecurityError'); } } } });
  await assert.rejects(unavailable(scope(), async () => { runs++; }), /SecurityError/);
  assert.equal(runs, 1);
});
