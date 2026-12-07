const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const serverError = "We couldn't create your account right now. Please try again later.";
const usernameError = 'This username is already taken. Please choose another one.';
const emailError = 'This email is already registered. Please use another email or log in.';
const weakPassword = 'Your password must meet the required security requirements.';
const networkError = 'Connection problem. Please check your internet connection and try again.';
const confirmation = 'Check your email for a confirmation link. If you already have an account, log in instead.';
const duplicateSignupResponse = { code: 'unexpected_failure', status: 500, message: 'Database error saving new user' };

function setup({ connected = true, online, available = () => ({ data: true, error: null }),
  signUp = () => ({ data: { user: { id: 'client-a' }, session: null }, error: null }) } = {}) {
  const calls = [];
  const supabase = {
    functions: { invoke: async (name, options) => {
      calls.push(['availability', name, options]);
      const { data, error } = await available(options.body.username);
      return { data: data === undefined ? null : { available: data }, error };
    } },
    auth: { signUp: async (payload) => {
      calls.push(['signup', payload]);
      return signUp(payload);
    } },
    from: () => { throw new Error('The auth trigger owns initial profile creation'); },
  };
  const imports = {
    '@/lib/supabase': { supabase: connected ? supabase : null },
    '@/services/profile': {
      normalizeUsername: (value) => value.trim().toLowerCase(),
      validateUsername: () => null,
    },
  };
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname, '..', 'src/services/auth.ts'), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.runInNewContext(code, { exports, navigator: { onLine: online }, setTimeout, clearTimeout, require: (name) => {
    if (!(name in imports)) throw new Error(`Unexpected import: ${name}`);
    return imports[name];
  } });
  return { signup: (email = 'alex@example.com', overrides = {}) => exports.signUpClientAccount({
    email, username: 'alex', fullName: 'Alex', password: 'test-password', ...overrides,
  }), calls };
}

test('Malformed signup email addresses are rejected before any account or username request', async () => {
  const auth = setup();
  for (const email of ['kifodkf@', 'alex', '@example.com', 'alex@example',
    'alex@@example.com', 'alex @example.com', 'alex@example .com',
    'alex@.com', 'alex@example.', 'alex@example..com']) {
    const result = await auth.signup(email);
    assert.equal(result.message, 'Please enter a valid email address.', email);
    assert.equal(result.field, 'Email', email);
    assert.equal(result.route, undefined, email);
  }
  assert.deepEqual(auth.calls, []);
});

test('Invalid email cannot enter the client prototype when auth is disconnected', async () => {
  const result = await setup({ connected: false }).signup('kifodkf@');
  assert.match(result.message, /valid email address/);
  assert.equal(result.route, undefined);
});

test('Empty email retains the required-field message', async () => {
  const auth = setup();
  const result = await auth.signup('  ');
  assert.equal(result.message, 'Please complete all required fields.');
  assert.equal(result.field, 'Email');
  assert.deepEqual(auth.calls, []);
});

test('Valid emails still submit with trimming, case normalization, tags, and subdomains', async () => {
  for (const [email, normalized] of [
    ['  Alex@Example.COM  ', 'alex@example.com'],
    ['alex+photos@studio.example.com', 'alex+photos@studio.example.com'],
  ]) {
    const auth = setup();
    const result = await auth.signup(email, { username: ' Alex ' });
    assert.equal(auth.calls.length, 2);
    assert.equal(auth.calls[0][1], 'check-signup-username');
    assert.equal(auth.calls[0][2].body.username, 'alex');
    assert.equal(auth.calls[1][0], 'signup');
    assert.equal(auth.calls[1][1].email, normalized);
    assert.equal(auth.calls[1][1].options.data.username, 'alex');
    assert.equal(result.message, confirmation);
  }
});

test('A reserved username prevents the signup request', async () => {
  const auth = setup({ available: () => ({ data: false, error: null }) });
  const result = await auth.signup();
  assert.equal(result.field, 'Username');
  assert.equal(result.message, usernameError);
  assert.equal(auth.calls.length, 1);
});

test('Local weak passwords are reported beside Password before making a request', async () => {
  const auth = setup();
  const result = await auth.signup(undefined, { password: 'short' });
  assert.equal(result.field, 'Password');
  assert.equal(result.message, weakPassword);
  assert.deepEqual(auth.calls, []);
});

test('Registration maps known errors and keeps technical failures private', async () => {
  for (const [error, field, message] of [
    [{ code: 'user_already_exists' }, 'Email', emailError],
    [{ code: 'email_exists' }, 'Email', emailError],
    [{ message: 'User already registered' }, 'Email', emailError],
    [{ code: 'email_address_invalid' }, 'Email', 'Please enter a valid email address.'],
    [{ code: 'validation_failed', message: 'Unable to validate email address: invalid format' }, 'Email', 'Please enter a valid email address.'],
    [{ code: 'weak_password', message: 'Weak password details' }, 'Password', weakPassword],
    [{ code: '23505', message: 'duplicate key violates "profiles_username_unique_idx"' }, 'Username', usernameError],
    [{ code: '23505', message: 'duplicate key violates "some_other_index"' }, undefined, serverError],
    [{ code: 'unexpected_failure', message: 'SQL function encountered a private error' }, undefined, serverError],
    [{ name: 'AuthRetryableFetchError', status: 0 }, undefined, serverError],
    [{ name: 'AuthRetryableFetchError', status: 503 }, undefined, serverError],
  ]) {
    const result = await setup({ signUp: () => ({ data: null, error }) }).signup();
    assert.equal(result.field, field);
    assert.equal(result.message, message);
  }
});

test('A blocked preflight or missing function is a server error unless the browser is offline', async () => {
  for (const [online, error, expected] of [
    [true, { name: 'FunctionsFetchError' }, serverError],
    [undefined, { name: 'FunctionsFetchError' }, serverError],
    [false, { name: 'FunctionsFetchError' }, networkError],
    [false, { name: 'FunctionsHttpError', context: { status: 404 } }, serverError],
  ]) {
    const auth = setup({ online, available: () => ({ error }) });
    assert.equal((await auth.signup()).message, expected);
    assert.equal(auth.calls.length, 1);
  }
});

test('A failed Auth fetch shows the connection message when the browser is offline', async () => {
  const auth = setup({ online: false, signUp: () => ({ data: null, error: { status: 0 } }) });
  assert.equal((await auth.signup()).message, networkError);
});

test('A simultaneous signup loser rechecks after the database rejects its profile', async () => {
  let releaseFirstSignup;
  const firstSignup = new Promise((resolve) => { releaseFirstSignup = resolve; });
  let usernameTaken = false;
  const available = () => ({ data: !usernameTaken, error: null });
  const winner = setup({ available, signUp: async () => {
    await firstSignup;
    usernameTaken = true;
    return { data: { user: { id: 'winner' }, session: {} }, error: null };
  } });
  const loser = setup({ available, signUp: () => {
    releaseFirstSignup();
    return { data: null, error: { ...duplicateSignupResponse, code: undefined, name: 'AuthRetryableFetchError' } };
  } });

  const [success, failure] = await Promise.all([winner.signup(), loser.signup('another@example.com')]);
  assert.equal(success.route, '/home');
  assert.equal(failure.field, 'Username');
  assert.equal(failure.message, usernameError);
  assert.deepEqual(loser.calls.map(([kind]) => kind), ['availability', 'signup', 'availability']);
});

test('A generic signup database failure remains a server error when the username check is inconclusive', async () => {
  for (const followUp of [() => ({ data: true, error: null }), () => { throw new Error('Failed to fetch'); }]) {
    let checks = 0;
    const auth = setup({ available: () => checks++ ? followUp() : { data: true, error: null },
      signUp: () => ({ data: null, error: duplicateSignupResponse }) });
    const result = await auth.signup();
    assert.equal(result.message, serverError);
    assert.equal(result.field, undefined);
  }
});

test('Supabase privacy-preserving signup responses stay neutral', async () => {
  const auth = setup({ signUp: () => ({ data: { user: { identities: [] }, session: null }, error: null }) });
  const result = await auth.signup();
  assert.equal(result.message, confirmation);
  assert.equal(result.field, undefined);
});
