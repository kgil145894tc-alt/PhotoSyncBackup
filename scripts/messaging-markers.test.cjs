/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function setup(platform, { blocked = false, unavailable = false, failRead = false } = {}) {
  const entries = new Map();
  const imports = [];
  const cache = new Map();
  let browserReads = 0;
  const storage = { getItem: (key) => { if (failRead) throw new Error('Storage read failed'); return entries.get(key) ?? null; } };
  function load(file) {
    if (cache.has(file)) return cache.get(file);
    const exports = {}; cache.set(file, exports);
    const context = { exports, require: (name) => {
      imports.push(name);
      if (name === './marker-keys') return load('marker-keys.ts');
      if (name === '@react-native-async-storage/async-storage') return { __esModule: true, default: storage };
      throw new Error(`Marker module unexpectedly imported ${name}`);
    } };
    if (platform === 'web' && !unavailable) Object.defineProperty(context, 'localStorage', { get: () => {
      browserReads++; if (blocked) throw new Error('SecurityError'); return storage;
    } });
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/services/messaging', file), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText, context);
    return exports;
  }
  const module = load(`markers${platform === 'web' ? '.web' : ''}.ts`);
  const keys = load('marker-keys.ts');
  return { module, keys, entries, imports, get browserReads() { return browserReads; } };
}

for (const platform of ['native', 'web']) {
  test(`${platform}: marker imports never initialize history or require SQLite`, async () => {
    const h = setup(platform);
    assert.deepEqual(h.imports, ['./marker-keys']);
    assert.equal(h.browserReads, 0);
    assert.equal(await h.module.hasPendingRecovery('account-a'), false);
    assert.equal(await h.module.hasMessagingData('account-a'), false);
    assert.equal(h.imports.some((name) => /sqlite|storage-shared|\/storage$/.test(name)), false);
  });

  test(`${platform}: pending and presence hints are separate, account scoped and strictly interpreted`, async () => {
    const h = setup(platform);
    h.entries.set(h.keys.recoveryMarkerKey('account-a'), '1');
    h.entries.set(h.keys.dataMarkerKey('account-b'), '1');
    assert.equal(await h.module.hasPendingRecovery('account-a'), true);
    assert.equal(await h.module.hasMessagingData('account-a'), false);
    assert.equal(await h.module.hasPendingRecovery('account-b'), false);
    assert.equal(await h.module.hasMessagingData('account-b'), true);
    h.entries.set(h.keys.recoveryMarkerKey('account-a'), 'true');
    assert.equal(await h.module.hasPendingRecovery('account-a'), false);
    assert.notEqual(h.keys.recoveryMarkerKey('account/a'), h.keys.recoveryMarkerKey('account%2Fa'));
    await assert.rejects(h.module.hasMessagingData(''), /identifier/);
  });

  test(`${platform}: marker-read failures are not falsely reported as an empty outbox`, async () => {
    const h = setup(platform, { failRead: true });
    await assert.rejects(h.module.hasPendingRecovery('account-a'), /Storage read failed/);
    await assert.rejects(h.module.hasMessagingData('account-a'), /Storage read failed/);
  });
}

test('Web: marker module is safe during static rendering and reports blocked browser storage on invocation', async () => {
  for (const options of [{ unavailable: true }, { blocked: true }]) {
    const h = setup('web', options);
    assert.equal(h.browserReads, 0);
    await assert.rejects(h.module.hasPendingRecovery('account-a'), /browser storage is blocked/);
    assert.deepEqual(h.imports, ['./marker-keys']);
  }
});
