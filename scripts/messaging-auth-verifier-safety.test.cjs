const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readTarget, assertFixtureIdentities, assertIsolatedProject,
  cleanupFixtures } = require('./messaging-auth-verifier-safety.cjs');
const { main } = require('./messaging-backend-auth.verify.cjs');

const disabled = { id: true, enabled: false, realtime_enabled: false, push_enabled: false, allow_all: false };
const tableNames = ['profiles', 'bookings', 'push_tokens', 'messaging_allowlist', 'messaging_admins',
  'messaging_conversations', 'messaging_participants', 'messaging_messages', 'messaging_rate_limits', 'messaging_push_jobs'];
const targetEnv = () => ({
  MESSAGING_VERIFY_ALLOW_STAGING_MUTATIONS: 'yes',
  MESSAGING_VERIFY_SUPABASE_URL: 'http://127.0.0.1:54321',
  MESSAGING_VERIFY_EXPECTED_ORIGIN: 'http://127.0.0.1:54321',
  MESSAGING_VERIFY_ANON_KEY: 'sb_publishable_fixture',
  MESSAGING_VERIFY_SERVICE_KEY: 'sb_secret_fixture',
});

function fixtureService(options = {}) {
  const state = { config: { ...disabled, ...options.config }, users: options.users || [],
    tables: Object.fromEntries(tableNames.map((table) => [table, options.tables?.[table] || []])), calls: [] };
  const error = (message) => ({ data: null, error: { message } });
  const service = {
    auth: { admin: {
      listUsers: async ({ perPage }) => {
        state.calls.push(['listUsers']);
        return options.authFailure ? error('Auth lookup failed') : { data: { users: state.users.slice(0, perPage) }, error: null };
      },
      signOut: async (token, scope) => {
        state.calls.push(['signOut', token, scope]);
        if (options.signOutThrows) throw new Error('Sign-out transport failed');
        return { data: null, error: null };
      },
      deleteUser: async (id) => {
        state.calls.push(['deleteUser', id]);
        if (options.deleteFailure === id) return error('Delete denied');
        state.users = state.users.filter((user) => user.id !== id);
        state.tables.profiles = state.tables.profiles.filter((profile) => profile.id !== id);
        return { data: null, error: null };
      },
    } },
    from: (table) => {
      const query = { count: false, maximum: Infinity, values: null,
        select(_fields, settings) { this.count = settings?.head; return this; },
        eq() { return this; },
        limit(value) { this.maximum = value; return this; },
        update(values) { this.values = values; return this; },
        single() { return this.run(); },
        then(resolve, reject) { return this.run().then(resolve, reject); },
        async run() {
          state.calls.push([this.values ? 'update' : 'select', table]);
          if (this.values) {
            if (options.disableFailure && this.values.allow_all === false) return error('Write disabled');
            Object.assign(state.config, this.values);
            return { data: null, error: null };
          }
          if (options.lookupFailure === table) return error('Read denied');
          if (table === 'messaging_config') return { data: state.config, error: null };
          const rows = state.tables[table];
          return this.count ? { data: null, error: null, count: options.missingCount === table ? null : rows.length }
            : { data: rows.slice(0, this.maximum), error: null };
        },
      };
      return query;
    },
  };
  return { service, state };
}

test('Fixture target must be explicitly matched before a client can be constructed', () => {
  assert.equal(readTarget(targetEnv()).url, 'http://127.0.0.1:54321');
  const hosted = 'https://abcdefghijklmnopqrst.supabase.co';
  assert.equal(readTarget({ ...targetEnv(), MESSAGING_VERIFY_SUPABASE_URL: hosted,
    MESSAGING_VERIFY_EXPECTED_ORIGIN: hosted }).url, hosted);
  for (const changes of [
    { MESSAGING_VERIFY_ALLOW_STAGING_MUTATIONS: undefined },
    { MESSAGING_VERIFY_EXPECTED_ORIGIN: undefined },
    { MESSAGING_VERIFY_EXPECTED_ORIGIN: 'http://127.0.0.1:54322' },
    { MESSAGING_VERIFY_ANON_KEY: undefined },
    { MESSAGING_VERIFY_SERVICE_KEY: undefined },
    { MESSAGING_VERIFY_ANON_KEY: targetEnv().MESSAGING_VERIFY_SERVICE_KEY },
    { MESSAGING_VERIFY_SERVICE_KEY: targetEnv().MESSAGING_VERIFY_ANON_KEY },
  ]) assert.throws(() => readTarget({ ...targetEnv(), ...changes }));
});

test('Production and the human staging pilot are blocked even with explicit target matching', () => {
  for (const ref of ['ywjlbiivyhedsephkhih', 'unhpqrgbpxjozsiitiiq']) {
    const origin = `https://${ref}.supabase.co`;
    assert.throws(() => readTarget({ ...targetEnv(), MESSAGING_VERIFY_SUPABASE_URL: origin,
      MESSAGING_VERIFY_EXPECTED_ORIGIN: origin }), /protected/);
  }
});

test('The CLI runner refuses a protected target before constructing a client or issuing requests', async () => {
  let clientCreations = 0;
  const origin = 'https://unhpqrgbpxjozsiitiiq.supabase.co';
  await assert.rejects(main({ env: { ...targetEnv(), MESSAGING_VERIFY_SUPABASE_URL: origin,
    MESSAGING_VERIFY_EXPECTED_ORIGIN: origin }, makeClient: () => { clientCreations++; } }), /protected/);
  assert.equal(clientCreations, 0);
});

test('The CLI runner never enters fixture creation or cleanup after an unsafe preflight', async () => {
  for (const options of [{ users: [{ id: 'human-user' }] }, { tables: { messaging_conversations: [{ id: 'human-conversation' }] } },
    { config: { enabled: true } }, { lookupFailure: 'messaging_config' }]) {
    const { service, state } = fixtureService(options);
    const messages = [];
    await assert.rejects(main({ env: targetEnv(), makeClient: () => service, log: (message) => messages.push(message) }));
    assert.equal(messages.length, 0, 'A refused preflight must never announce PASS');
    assert.equal(state.calls.some(([kind]) => kind === 'update' || kind === 'deleteUser'), false,
      'A preflight failure must never disable a feature or delete an identity');
  }
});

test('Unsafe URLs cannot redirect server credentials or select an arbitrary API host', () => {
  for (const url of ['not a URL', 'https://evil.example', 'http://abcdefghijklmnopqrst.supabase.co',
    'https://abcdefghijklmnopqrst.supabase.co:444', 'http://127.0.0.1:54321/rest/v1',
    'http://user:password@127.0.0.1:54321', 'http://127.0.0.1:54321?redirect=other',
    'http://127.0.0.1:54321#fragment']) {
    assert.throws(() => readTarget({ ...targetEnv(), MESSAGING_VERIFY_SUPABASE_URL: url }));
  }
});

test('Preflight requires strict disabled flags, zero identities, and every fixture table empty', async () => {
  const { service, state } = fixtureService();
  assert.deepEqual(await assertIsolatedProject(service), disabled);
  assert.equal(state.calls.some(([kind]) => kind === 'update' || kind === 'deleteUser'), false);
  for (const flag of ['enabled', 'realtime_enabled', 'push_enabled', 'allow_all']) {
    for (const value of [true, null, undefined, 0]) {
      await assert.rejects(assertIsolatedProject(fixtureService({ config: { [flag]: value } }).service), /requires/);
    }
  }
  await assert.rejects(assertIsolatedProject(fixtureService({ users: [{ id: 'existing-user' }] }).service), /disposable Auth/);
  for (const table of tableNames) {
    const existing = fixtureService({ tables: { [table]: [{ id: 'existing-row' }] } });
    await assert.rejects(assertIsolatedProject(existing.service), table === 'profiles' ? /disposable profiles/ : new RegExp(`empty ${table}`));
    assert.equal(existing.state.calls.some(([kind]) => kind === 'update' || kind === 'deleteUser'), false,
      `Refusing ${table} must not mutate the target`);
  }
});

test('Unknown counts and failed preflight reads fail closed', async () => {
  for (const options of [{ authFailure: true }, { lookupFailure: 'messaging_messages' }, { missingCount: 'messaging_messages' }]) {
    const { service, state } = fixtureService(options);
    await assert.rejects(assertIsolatedProject(service));
    assert.equal(state.calls.some(([kind]) => kind === 'update' || kind === 'deleteUser'), false);
  }
});

test('The pre-enrollment identity recheck rejects any concurrently added identity or missing profile', async () => {
  const accounts = [{ id: 'fixture-a' }, { id: 'fixture-b' }];
  const profiles = accounts.map(({ id }) => ({ id }));
  await assertFixtureIdentities(fixtureService({ users: profiles, tables: { profiles } }).service, accounts);
  await assert.rejects(assertFixtureIdentities(fixtureService({ users: [...profiles, { id: 'human' }], tables: { profiles } }).service, accounts), /disposable Auth/);
  await assert.rejects(assertFixtureIdentities(fixtureService({ users: profiles, tables: { profiles: [profiles[0]] } }).service, accounts), /disposable profiles/);
});

test('Cleanup signs out and deletes only owned fixture accounts and verifies all cascades', async () => {
  const accounts = [{ id: 'fixture-a', accessToken: 'token-a' }, { id: 'fixture-b', accessToken: 'token-b' }];
  const identities = accounts.map(({ id }) => ({ id }));
  const { service, state } = fixtureService({ users: identities, tables: { profiles: identities }, config: { enabled: true } });
  assert.deepEqual(await cleanupFixtures(service, accounts, disabled), []);
  assert.deepEqual(state.calls.filter(([kind]) => ['signOut', 'deleteUser'].includes(kind)), [
    ['signOut', 'token-b', 'global'], ['deleteUser', 'fixture-b'],
    ['signOut', 'token-a', 'global'], ['deleteUser', 'fixture-a'],
  ]);
  assert.deepEqual(state.config, disabled);
  assert.equal(accounts[0].id, 'fixture-a', 'Cleanup must not mutate the caller\'s ownership list');
});

test('Cleanup continues after disable, sign-out, or deletion failure and reports retained data', async () => {
  const accounts = [{ id: 'fixture-a', accessToken: 'token-a' }, { id: 'fixture-b', accessToken: 'token-b' }];
  const identities = accounts.map(({ id }) => ({ id }));
  const { service, state } = fixtureService({ users: identities, tables: { profiles: identities },
    disableFailure: true, signOutThrows: true, deleteFailure: 'fixture-b' });
  const failures = await cleanupFixtures(service, accounts, disabled);
  assert.ok(failures.some((message) => message.includes('Disable fixture sends')));
  assert.ok(failures.some((message) => message.includes('Sign out disposable session')));
  assert.ok(failures.some((message) => message.includes('Remove disposable identity fixture-b')));
  assert.ok(failures.some((message) => message.includes('Restore disabled original flags')));
  assert.ok(failures.some((message) => message.includes('Verify fixture cleanup')));
  assert.deepEqual(state.calls.filter(([kind]) => kind === 'deleteUser').map(([, id]) => id), ['fixture-b', 'fixture-a']);
});

test('Cleanup fails if a cascading conversation, queued job, or message remains', async () => {
  for (const table of ['messaging_conversations', 'messaging_messages', 'messaging_push_jobs']) {
    const { service } = fixtureService({ tables: { [table]: [{ id: 'orphan' }] } });
    const failures = await cleanupFixtures(service, [], disabled);
    assert.ok(failures.some((message) => message.includes(`empty ${table}`)));
  }
});

test('A lost Auth creation response fails cleanup verification without deleting an unowned identity', async () => {
  const identities = [{ id: 'created-but-response-lost' }];
  const { service, state } = fixtureService({ users: identities, tables: { profiles: identities } });
  const failures = await cleanupFixtures(service, [], disabled);
  assert.ok(failures.some((message) => message.includes('Verify fixture cleanup')));
  assert.equal(state.calls.some(([kind]) => kind === 'deleteUser'), false,
    'Cleanup owns only UUIDs actually returned by Auth; an operator must inspect the exclusive fixture project');
});
