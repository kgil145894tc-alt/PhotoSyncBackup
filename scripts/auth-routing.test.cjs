const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { StackRouter } = require('../node_modules/expo-router/build/react-navigation/routers');

function loadModule(file, imports, globals = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, { exports, setTimeout, clearTimeout, ...globals, require: (name) => {
    if (!(name in imports)) throw new Error(`Unexpected import: ${name}`);
    return imports[name];
  } });
  return exports;
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const authImports = (supabase) => ({
  '@/lib/supabase': { supabase },
  '@/services/profile': {},
});
const { isInvalidPhotoSyncSession } = loadModule('src/services/auth.ts', authImports(null));
const drainMicrotasks = async () => { for (let step = 0; step < 20; step++) await Promise.resolve(); };
function fakeTimers() {
  let now = 0, nextId = 0;
  const pending = new Map();
  return {
    setTimeout: (callback, delay = 0) => { const id = ++nextId; pending.set(id, { callback, due: now + delay }); return id; },
    clearTimeout: (id) => pending.delete(id),
    count: () => pending.size,
    async advance(milliseconds = 0) {
      const until = now + milliseconds;
      await drainMicrotasks();
      for (;;) {
        const next = [...pending.entries()].filter(([, task]) => task.due <= until)
          .sort((left, right) => left[1].due - right[1].due || left[0] - right[0])[0];
        if (!next) break;
        const [id, task] = next;
        now = task.due; pending.delete(id); task.callback();
        await drainMicrotasks();
      }
      now = until;
      await drainMicrotasks();
    },
  };
}
const sessionResult = (id) => ({ data: { session: id ? { user: { id } } : null }, error: null });
function setupHook({ connected = true, initialEvent, sessionRead } = {}) {
  let state, effect, onAuth;
  const reads = [], sessions = [];
  let unsubscribed = 0, insideAuth = false, updates = 0;
  const timers = fakeTimers();
  const retryRef = { current: null };
  function dispatch(event, id) {
    insideAuth = true;
    try { assert.equal(onAuth(event, id ? { user: { id } } : null), undefined, 'Auth callback must stay synchronous'); }
    finally { insideAuth = false; }
  }
  const { useAuthRoutingState } = loadModule('src/hooks/use-auth-routing.ts', {
    react: {
      useState: (initial) => {
        state ??= initial;
        return [state, (value) => { updates++; state = typeof value === 'function' ? value(state) : value; }];
      },
      useRef: () => retryRef,
      useCallback: (callback) => callback,
      useEffect: (callback) => { effect = callback; },
    },
    '@/lib/supabase': { supabase: connected ? { auth: { onAuthStateChange: (callback) => {
      onAuth = callback;
      if (initialEvent !== undefined) dispatch('INITIAL_SESSION', initialEvent);
      return { data: { subscription: { unsubscribe: () => unsubscribed++ } } };
    }, getSession: () => {
      assert.equal(insideAuth, false, 'Session read must be outside the auth callback');
      if (sessionRead) return sessionRead();
      return new Promise((resolve, reject) => { sessions.push({ resolve, reject }); });
    } } } : null },
    '@/services/auth': { isInvalidPhotoSyncSession, getSignedInUserRole: () => {
      assert.equal(insideAuth, false, 'Role read must be outside the auth callback');
      return new Promise((resolve, reject) => { reads.push({ resolve, reject }); });
    } },
    '@/lib/auth-storage': { getAuthStorageDiagnosticCode: () => 'auth-local-read' },
  }, { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  const initial = useAuthRoutingState();
  assert.equal(initial.isLoading, connected);
  const cleanup = effect();
  return { read: () => state, auth: dispatch, reads, sessions, cleanup: () => cleanup?.(),
    retry: initial.retryStartup, flush: () => timers.advance(), advance: timers.advance,
    timers: timers.count, updates: () => updates, unsubscribed: () => unsubscribed };
}

test('Rejected stored sessions release the login route, including when a token becomes invalid during role lookup', async () => {
  const signedOut = { isLoading: false, role: null, startupError: null };
  for (const error of [{ code: 'refresh_token_not_found' }, { name: 'AuthSessionMissingError' }]) {
    const h = setupHook({ sessionRead: async () => ({ data: { session: null }, error }) });
    await h.flush();
    assert.deepEqual(plain(h.read()), signedOut);
    assert.equal(h.timers(), 0);
    h.cleanup();
  }
  const h = setupHook({ initialEvent: 'account-a' });
  await h.flush();
  h.reads[0].reject({ code: 'PGRST301' });
  await h.flush();
  assert.deepEqual(plain(h.read()), signedOut);
  h.auth('SIGNED_IN', 'account-a');
  await h.flush();
  h.reads[1].resolve('client');
  await h.flush();
  assert.equal(h.read().role, 'client');
  h.cleanup();
});

test('Invalid credentials return a friendly error before any role or session restoration work', async () => {
  const { signInWithPhotoSync } = loadModule('src/services/auth.ts', authImports({
    auth: { signInWithPassword: async () => ({ data: { user: null, session: null },
      error: { code: 'invalid_credentials', message: 'Invalid login credentials' } }) },
    from: () => assert.fail('Login failure must not read the profile'),
  }));
  assert.deepEqual(plain(await signInWithPhotoSync('client@example.test', 'test-only-password')),
    { message: 'Incorrect email or password.' });
});

for (const role of ['client', 'admin']) {
  test(`Restoring ${role} hides routes until its role is known`, async () => {
    const h = setupHook();
    h.auth('INITIAL_SESSION', 'account-a');
    assert.equal(h.read().isLoading, true);
    assert.equal(h.read().role, null);
    await h.flush();
    h.reads[0].resolve(role);
    await h.flush();
    assert.deepEqual(plain(h.read()), { isLoading: false, role, startupError: null });
    assert.equal(h.timers(), 0);
    h.cleanup();
  });

  test(`${role} login, logout, login rechecks authorization without remounting root loading`, async () => {
    const h = setupHook();
    h.auth('INITIAL_SESSION', null);
    h.auth('SIGNED_IN', 'account-a');
    await h.flush();
    h.reads[0].resolve(role);
    await h.flush();
    assert.equal(h.read().role, role);
    h.auth('SIGNED_OUT', null);
    assert.deepEqual(plain(h.read()), { isLoading: false, role: null, startupError: null });
    h.auth('SIGNED_IN', 'account-a');
    assert.equal(h.read().isLoading, false);
    await h.flush();
    h.reads[1].resolve(role);
    await h.flush();
    assert.equal(h.read().role, role);
    assert.equal(h.reads.length, 2);
    h.cleanup();
  });
}

test('Guests and a disconnected Supabase client release startup loading', async () => {
  const guest = setupHook();
  guest.auth('INITIAL_SESSION', null);
  assert.deepEqual(plain(guest.read()), { isLoading: false, role: null, startupError: null });
  const disconnected = setupHook({ connected: false });
  assert.deepEqual(plain(disconnected.read()), { isLoading: false, role: null, startupError: null });
  disconnected.retry(); await disconnected.flush();
  assert.equal(disconnected.sessions.length, 0);
  assert.equal(disconnected.timers(), 0);
  guest.cleanup();
});

test('Failed restoration shows a friendly retry error without protected access and permits a same-account auth event retry', async () => {
  const h = setupHook();
  h.auth('INITIAL_SESSION', 'account-a');
  await h.flush();
  h.reads[0].reject(new Error('Sensitive storage detail'));
  await h.flush();
  assert.equal(h.read().isLoading, false);
  assert.equal(h.read().role, null);
  assert.match(h.read().startupError, /restore your sign-in/);
  assert.doesNotMatch(h.read().startupError, /Sensitive/);
  assert.equal(h.timers(), 0);
  h.auth('SIGNED_IN', 'account-a');
  await h.flush();
  assert.equal(h.read().isLoading, true);
  h.reads[1].resolve('client');
  await h.flush();
  assert.equal(h.read().role, 'client');
  assert.equal(h.read().startupError, null);
  h.cleanup();
});

test('Sign-out cancels an outstanding role check; old account results cannot authorize a new login', async () => {
  const h = setupHook();
  h.auth('INITIAL_SESSION', 'account-a');
  await h.flush();
  h.auth('SIGNED_OUT', null);
  h.auth('SIGNED_IN', 'account-b');
  await h.flush();
  h.reads[1].resolve('client');
  await h.flush();
  h.reads[0].resolve('admin');
  await h.flush();
  assert.equal(h.read().role, 'client');
  h.cleanup();
});

test('Account switches revoke access before resolving the new role', async () => {
  const h = setupHook();
  h.auth('INITIAL_SESSION', 'account-a');
  await h.flush();
  h.reads[0].resolve('admin');
  await h.flush();
  h.auth('SIGNED_IN', 'account-b');
  assert.deepEqual(plain(h.read()), { isLoading: false, role: null, startupError: null });
  await h.flush();
  h.reads[1].resolve('client');
  await h.flush();
  assert.equal(h.read().role, 'client');
  h.cleanup();
});

test('Same-account sign-in, recovery, and token events preserve the mounted navigator and avoid role reads', async () => {
  const h = setupHook();
  h.auth('INITIAL_SESSION', 'account-a');
  await h.flush();
  h.reads[0].resolve('client');
  await h.flush();
  const state = h.read();
  for (const event of ['SIGNED_IN', 'TOKEN_REFRESHED', 'PASSWORD_RECOVERY', 'USER_UPDATED']) h.auth(event, 'account-a');
  await h.flush();
  assert.equal(h.reads.length, 1);
  assert.equal(h.read(), state);
  h.cleanup();
});

test('Queued reads and late results cannot run or update state after logout/unmount', async () => {
  for (const cancel of ['logout', 'unmount']) {
    const h = setupHook();
    h.auth('INITIAL_SESSION', 'account-a');
    if (cancel === 'logout') h.auth('SIGNED_OUT', null); else h.cleanup();
    const before = h.read();
    await h.flush();
    assert.equal(h.reads.length, 0);
    assert.equal(h.read(), before);
    if (cancel === 'logout') h.cleanup();
    assert.equal(h.unsubscribed(), 1);
    assert.equal(h.timers(), 0);
  }
  const h = setupHook();
  h.auth('INITIAL_SESSION', 'account-a');
  await h.flush();
  h.cleanup();
  const before = h.read();
  h.reads[0].resolve('admin');
  h.auth('SIGNED_OUT', null);
  await h.flush();
  assert.equal(h.read(), before);
  assert.equal(h.timers(), 0);
});

test('Explicit bootstrap restores guests and signed-in users when INITIAL_SESSION never arrives', async () => {
  for (const id of [null, 'account-a']) {
    const h = setupHook();
    await h.flush();
    assert.equal(h.sessions.length, 1);
    h.sessions[0].resolve(sessionResult(id));
    await h.flush();
    if (id) {
      assert.equal(h.read().isLoading, true);
      h.reads[0].resolve('admin'); await h.flush();
    }
    assert.deepEqual(plain(h.read()), { isLoading: false, role: id ? 'admin' : null, startupError: null });
    assert.equal(h.timers(), 0);
    h.cleanup();
  }
});

test('Synchronous initial events remain authoritative over the explicit bootstrap snapshot', async () => {
  const h = setupHook({ initialEvent: 'account-a' });
  await h.flush();
  assert.equal(h.sessions.length, 1);
  h.sessions[0].resolve(sessionResult(null));
  h.reads[0].resolve('client'); await h.flush();
  assert.equal(h.read().role, 'client');
  h.cleanup();
});

test('Rejected, synchronous-throwing and error-result session reads show recovery instead of signing out', async () => {
  for (const sessionRead of [
    () => Promise.reject(new Error('Private native detail')),
    () => { throw new Error('Private native detail'); },
    () => Promise.resolve({ data: { session: null }, error: { message: 'Private native detail' } }),
  ]) {
    const h = setupHook({ sessionRead });
    await h.flush();
    assert.equal(h.read().isLoading, false);
    assert.equal(h.read().role, null);
    assert.match(h.read().startupError, /try again/);
    assert.doesNotMatch(h.read().startupError, /Private/);
    assert.equal(h.timers(), 0);
    h.cleanup();
  }
});

test('The total restoration deadline bounds a missing session event and a stalled role check', async () => {
  for (const roleCheck of [false, true]) {
    const h = setupHook();
    await h.advance(12_000);
    if (roleCheck) {
      h.sessions[0].resolve(sessionResult('account-a')); await h.flush();
      assert.equal(h.reads.length, 1);
    }
    await h.advance(2_999);
    assert.equal(h.read().isLoading, true);
    assert.equal(h.read().startupError, null);
    await h.advance(1);
    assert.equal(h.read().isLoading, false);
    assert.equal(h.read().role, null);
    assert.match(h.read().startupError, /restore your sign-in/);
    if (roleCheck) { h.reads[0].resolve('admin'); await h.flush(); assert.equal(h.read().role, null); }
    assert.equal(h.timers(), 0);
    h.cleanup();
  }
});

test('Retry starts a new scoped bootstrap and ignores the previous stalled result', async () => {
  const h = setupHook();
  await h.advance(15_000);
  assert.ok(h.read().startupError);
  h.retry();
  assert.deepEqual(plain(h.read()), { isLoading: true, role: null, startupError: null });
  await h.flush();
  assert.equal(h.sessions.length, 2);
  h.sessions[0].resolve(sessionResult('old-account'));
  await h.flush();
  assert.equal(h.reads.length, 0);
  h.sessions[1].resolve(sessionResult('current-account'));
  await h.flush();
  h.reads[0].resolve('client'); await h.flush();
  assert.equal(h.read().role, 'client');
  await h.advance(15_000);
  assert.equal(h.read().startupError, null);
  assert.equal(h.timers(), 0);
  h.cleanup();
});

test('Retry invalidates an old role lookup and unmounted retries perform no work', async () => {
  const h = setupHook();
  await h.flush();
  h.sessions[0].resolve(sessionResult('account-a')); await h.flush();
  h.retry(); await h.flush();
  h.reads[0].resolve('admin'); await h.flush();
  assert.equal(h.read().role, null);
  h.sessions[1].resolve(sessionResult(null)); await h.flush();
  assert.deepEqual(plain(h.read()), { isLoading: false, role: null, startupError: null });
  h.cleanup();
  const updates = h.updates();
  h.retry(); await h.flush();
  assert.equal(h.updates(), updates);
  assert.equal(h.sessions.length, 2);
  assert.equal(h.timers(), 0);
});

test('Newer sign-out and account events supersede both successful and failed bootstrap snapshots', async () => {
  for (const newerAccount of [null, 'account-b']) {
    for (const rejected of [false, true]) {
      const h = setupHook(); await h.flush();
      h.auth(newerAccount ? 'SIGNED_IN' : 'SIGNED_OUT', newerAccount); await h.flush();
      if (rejected) h.sessions[0].reject(new Error('Old failure'));
      else h.sessions[0].resolve(sessionResult('account-a'));
      await h.flush();
      assert.equal(h.read().startupError, null);
      if (newerAccount) { h.reads[0].resolve('client'); await h.flush(); }
      assert.equal(h.read().role, newerAccount ? 'client' : null);
      assert.equal(h.reads.length, newerAccount ? 1 : 0);
      h.cleanup();
    }
  }
});

test('A late auth event can recover a timeout but late bootstrap results cannot clear its error', async () => {
  const h = setupHook(); await h.advance(15_000);
  const failed = h.read();
  h.sessions[0].resolve(sessionResult(null)); await h.flush();
  assert.equal(h.read(), failed);
  h.auth('INITIAL_SESSION', 'account-a'); await h.flush();
  assert.equal(h.read().isLoading, true);
  assert.equal(h.read().startupError, null);
  h.reads[0].resolve('client'); await h.flush();
  assert.equal(h.read().role, 'client');
  assert.equal(h.timers(), 0);
  h.cleanup();
});

test('Unmount removes all timers/subscriptions and ignores pending bootstrap completion', async () => {
  const h = setupHook(); await h.flush();
  h.cleanup();
  const updates = h.updates();
  h.sessions[0].resolve(sessionResult('account-a'));
  h.auth('SIGNED_IN', 'account-b'); await h.advance(20_000);
  assert.equal(h.updates(), updates);
  assert.equal(h.reads.length, 0);
  assert.equal(h.timers(), 0);
  assert.equal(h.unsubscribed(), 1);
});

const jsx = (type, props) => ({ type, props });
function nodes(tree, type) {
  if (!tree || typeof tree !== 'object') return [];
  return [...(tree.type === type ? [tree] : []), ...[tree.props?.children].flat(Infinity).flatMap((child) => nodes(child, type))];
}

test('Startup recovery screen replaces its spinner with an accessible error and working Retry', () => {
  const { AuthLoadingScreen } = loadModule('src/components/auth-loading-screen.tsx', {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'expo-image': { Image: 'Image' }, 'expo-status-bar': { StatusBar: 'StatusBar' },
    'react-native': { ActivityIndicator: 'Spinner', Pressable: 'Pressable', Text: 'Text', View: 'View',
      StyleSheet: { create: (value) => value, absoluteFill: {} } },
    '@/assets/images/splash-background.png': {}, '@/assets/images/photosync-logo.png': {},
  });
  const loading = AuthLoadingScreen({});
  assert.equal(nodes(loading, 'Spinner').length, 1);
  assert.equal(nodes(loading, 'Pressable').length, 0);
  let retried = 0;
  const error = 'PhotoSync could not restore your sign-in. Check your connection and try again.';
  const recovery = AuthLoadingScreen({ error, onRetry: () => retried++ });
  assert.equal(nodes(recovery, 'Spinner').length, 0);
  const alert = nodes(recovery, 'Text').find((node) => node.props.accessibilityRole === 'alert');
  assert.equal(alert.props.children, error);
  assert.equal(alert.props.accessibilityLiveRegion, 'polite');
  const retry = nodes(recovery, 'Pressable')[0];
  assert.equal(retry.props.accessibilityRole, 'button');
  assert.equal(retry.props.accessibilityLabel, 'Retry opening PhotoSync');
  retry.props.onPress();
  assert.equal(retried, 1);
});

function rootHarness() {
  let auth = { isLoading: true, role: null };
  const Stack = Object.assign(() => {}, { Protected: 'Protected', Screen: 'Screen' });
  const root = loadModule('src/app/_layout.tsx', {
    'react/jsx-runtime': { jsx, jsxs: jsx }, react: { useEffect: () => {} },
    'expo-font': { useFonts: () => [true, null] },
    'expo-splash-screen': { preventAutoHideAsync: async () => {}, hideAsync: async () => {} },
    'expo-router': { Stack }, '@/styles/fonts': { appFonts: {} },
    '@/components/app-alert': { AppAlertProvider: 'Alerts' },
    '@/components/auth-loading-screen': { AuthLoadingScreen: 'Loading' },
    '@/components/messaging-bootstrap': { MessagingBootstrap: 'MessagingBootstrap' },
    '@/hooks/use-auth-routing': { useAuthRoutingState: () => auth },
  });
  function available(tree) {
    if (!tree || typeof tree !== 'object' || tree.type === 'Protected' && !tree.props.guard) return [];
    if (tree.type === 'Screen') return [tree.props.name];
    return [tree.props?.children].flat(Infinity).flatMap(available);
  }
  return { root, render: () => root.default(), setAuth: (value) => { auth = value; }, routes: (role) => {
    auth = { isLoading: false, role }; return available(root.default());
  } };
}

test('Root gates client/admin access and keeps password recovery available for all sessions', () => {
  const h = rootHarness();
  assert.equal(h.render().type, 'Loading');
  assert.deepEqual(h.routes(null), ['login', 'index', 'create-account', 'reset-password']);
  assert.deepEqual(h.routes('client'), ['(client)', 'reset-password']);
  assert.deepEqual(h.routes('admin'), ['photographer', 'reset-password']);
});

test('Startup error keeps every route and messaging bootstrap hidden and forwards Retry', () => {
  const h = rootHarness();
  let retried = 0;
  const retryStartup = () => retried++;
  h.setAuth({ isLoading: false, role: 'admin', startupError: 'Restore failed', retryStartup });
  const tree = h.render();
  assert.equal(tree.type, 'Loading');
  assert.equal(tree.props.error, 'Restore failed');
  assert.equal(tree.props.onRetry, retryStartup);
  assert.equal(nodes(tree, 'Screen').length, 0);
  assert.equal(nodes(tree, 'MessagingBootstrap').length, 0);
  tree.props.onRetry();
  assert.equal(retried, 1);
});

for (const [role, group] of [['client', '(client)'], ['admin', 'photographer']]) {
  test(`Real stack router removes ${role} history on logout and opens a fresh navigator on re-login`, () => {
    const h = rootHarness();
    const router = StackRouter({ initialRouteName: h.root.unstable_settings.initialRouteName });
    const options = (role) => ({ routeNames: h.routes(role), routeParamList: {}, routeGetIdList: {}, routeKeyChanges: [] });
    let state = router.getInitialState(options(null));
    assert.equal(state.routes[state.index].name, 'login');
    state = router.getStateForRouteNamesChange(state, options(role));
    const oldKey = state.routes[state.index].key;
    assert.equal(state.routes[state.index].name, group);
    state = router.getStateForRouteNamesChange(state, options(null));
    assert.equal(state.routes[state.index].name, 'login');
    assert.ok(state.routes.every((route) => route.name !== group));
    assert.equal(router.getStateForAction(state, { type: 'GO_BACK' }, options(null)), null);
    state = router.getStateForRouteNamesChange(state, options(role));
    assert.equal(state.routes[state.index].name, group);
    assert.notEqual(state.routes[state.index].key, oldKey);
  });
}
