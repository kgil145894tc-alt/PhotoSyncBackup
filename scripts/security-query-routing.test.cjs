const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');
const router = path.dirname(require.resolve('expo-router/package.json'));
const { getStateFromPath } = require(path.join(router, 'build/react-navigation/core/getStateFromPath'));
const { getPathFromState } = require(path.join(router, 'build/react-navigation/core/getPathFromState'));
const { patchQueryStringInterop } = require('./patch-expo-router-linking.cjs');
const config = { screens: { Reset: 'reset-password', Chat: { path: 'chat/:id', parse: { id: Number } } } };

test('installed routing preserves password reset and Unicode query values with the patched decoder', () => {
  const route = getStateFromPath('/reset-password?code=abc%2B123&next=%2Fhome&label=Jos%C3%A9', config);
  assert.deepEqual(route.routes[0].params, { code: 'abc+123', next: '/home', label: 'José' });
  const roundtrip = getStateFromPath(getPathFromState(route, config), config);
  assert.deepEqual(roundtrip.routes[0].params, route.routes[0].params);
});

test('installed routing parses dynamic IDs, repeated query fields and malformed percent sequences', () => {
  const route = getStateFromPath('/chat/42?tag=one&tag=two&text=%E0%A4%A', config);
  assert.equal(route.routes[0].params.id, 42);
  assert.deepEqual(route.routes[0].params.tag, ['one', 'two']);
  assert.equal(typeof route.routes[0].params.text, 'string');
  // React Navigation's core writer deliberately stringifies arrays with String;
  // Expo's fork below retains repeated fields instead.
  assert.deepEqual(getStateFromPath(getPathFromState(route, config), config).routes[0].params,
    { ...route.routes[0].params, tag: 'one,two' });
});

// Load Expo's installed fork without loading React Native's rendering layer.
// Only its native export barrel is replaced; query-string and the path logic
// are real installed dependencies.
function loadFork(relative) {
  const filename = path.join(router, 'build/fork', relative);
  const localRequire = createRequire(filename);
  const exports = {};
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    exports, process, console,
    require: (name) => {
      if (name === '../react-navigation/native') {
        return require(path.join(router, 'build/react-navigation/core/validatePathConfig'));
      }
      if (name === './getPathFromState-forks') return loadFork('getPathFromState-forks.js');
      return localRequire(name);
    },
  }, { filename });
  return exports;
}

test('both installed Expo path writers encode query values and hashes with the patched default export', () => {
  const forks = loadFork('getPathFromState-forks.js');
  assert.equal(forks.appendQueryAndHash('/reset-password', { code: 'a+b', '#': 'form' }),
    '/reset-password?code=a%2Bb#form');
  const expo = loadFork('getPathFromState.js');
  const generated = expo.getPathFromState({ routes: [{ name: 'Reset', params: { code: 'a+b', next: '/home', tag: ['one', 'two'] } }] }, config);
  assert.deepEqual(getStateFromPath(generated, config).routes[0].params,
    { code: 'a+b', next: '/home', tag: ['one', 'two'] });
});

test('the persistent SDK 57 compatibility patch is idempotent and refuses unknown upstream code', () => {
  const source = 'const queryString = __importStar(require("query-string"));\r\n';
  const patched = patchQueryStringInterop(source);
  assert.equal(patchQueryStringInterop(patched), patched);
  assert(patched.endsWith('\r\n'));
  assert.throws(() => patchQueryStringInterop('const unknown = true;'), /code changed/);
});
