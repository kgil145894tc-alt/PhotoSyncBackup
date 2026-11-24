// Safety boundary for the destructive real-JWT verifier. This does not prove
// database authorization; it prevents fixtures from sharing an app/pilot project.
const assert = require('node:assert/strict');

const protectedProjectRefs = new Set(['ywjlbiivyhedsephkhih', 'unhpqrgbpxjozsiitiiq']);
const flagNames = ['enabled', 'realtime_enabled', 'push_enabled', 'allow_all'];
const emptyTables = ['bookings', 'push_tokens', 'messaging_allowlist', 'messaging_admins',
  'messaging_conversations', 'messaging_participants', 'messaging_messages',
  'messaging_rate_limits', 'messaging_push_jobs'];

function check(result, label) {
  if (result.error) throw new Error(`${label}: ${result.error.message}`);
  return result.data;
}

function keyRole(key) {
  if (key.startsWith('sb_publishable_')) return 'anon';
  if (key.startsWith('sb_secret_')) return 'service_role';
  try { return JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role; }
  catch { return undefined; }
}

function readTarget(env) {
  const url = env.MESSAGING_VERIFY_SUPABASE_URL;
  const anonKey = env.MESSAGING_VERIFY_ANON_KEY;
  const serviceKey = env.MESSAGING_VERIFY_SERVICE_KEY;
  if (env.MESSAGING_VERIFY_ALLOW_STAGING_MUTATIONS !== 'yes' || !url || !anonKey || !serviceKey) {
    throw new Error('Set the three MESSAGING_VERIFY credentials and MESSAGING_VERIFY_ALLOW_STAGING_MUTATIONS=yes for an empty, exclusive fixture project.');
  }
  let target;
  try { target = new URL(url); } catch { throw new Error('The fixture Supabase URL is invalid.'); }
  assert.equal(target.username || target.password || target.search || target.hash, '', 'The fixture URL must contain no credentials, query or fragment');
  assert.equal(target.pathname, '/', 'Use only the fixture Supabase origin, without an API path');
  const hosted = /^([a-z]{20})\.supabase\.co$/.exec(target.hostname);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
  assert.ok((hosted && target.protocol === 'https:' && !target.port) || (local && target.protocol === 'http:'),
    'Use an HTTPS Supabase fixture project or a loopback local Supabase instance');
  assert.ok(!protectedProjectRefs.has(hosted?.[1]), 'Production and the active PhotoSync staging pilot are protected from fixture mutations');
  assert.equal(env.MESSAGING_VERIFY_EXPECTED_ORIGIN, target.origin,
    'Set MESSAGING_VERIFY_EXPECTED_ORIGIN to the exact origin of the exclusive fixture project');
  assert.equal(keyRole(anonKey), 'anon', 'The restricted client requires a publishable or anon key');
  assert.equal(keyRole(serviceKey), 'service_role', 'Fixture administration requires a server-only secret or service-role key');
  assert.notEqual(anonKey, serviceKey, 'Restricted and privileged credentials must differ');
  return { url: target.origin, anonKey, serviceKey };
}

async function assertFixtureIdentities(service, accounts = []) {
  const expected = accounts.map((account) => account.id).sort();
  // One extra row detects an unexpected identity without downloading user data.
  const auth = check(await service.auth.admin.listUsers({ page: 1, perPage: expected.length + 1 }), 'Fixture Auth lookup');
  assert.deepEqual(auth.users.map((user) => user.id).sort(), expected,
    'The fixture project must contain only this run\'s disposable Auth identities');
  const profiles = check(await service.from('profiles').select('id').limit(expected.length + 1), 'Fixture profile lookup');
  assert.deepEqual(profiles.map((profile) => profile.id).sort(), expected,
    'The fixture project must contain only this run\'s disposable profiles');
}

async function assertEmptyTable(service, table) {
  const result = await service.from(table).select('*', { count: 'exact', head: true });
  check(result, `${table} emptiness lookup`);
  assert.equal(result.count, 0, `The fixture project requires an empty ${table} table`);
}

async function assertIsolatedProject(service) {
  const config = check(await service.from('messaging_config').select('id,enabled,realtime_enabled,push_enabled,allow_all').eq('id', true).single(), 'Config lookup');
  assert.equal(config.id, true, 'The migrated fixture configuration is required');
  for (const flag of flagNames) assert.equal(config[flag], false, `The fixture project requires ${flag}=false`);
  await assertFixtureIdentities(service);
  for (const table of emptyTables) await assertEmptyTable(service, table);
  return config;
}

async function cleanupFixtures(service, accounts, originalConfig) {
  const failures = [];
  const attempt = async (label, operation) => {
    try { await operation(); } catch (error) { failures.push(`${label}: ${error.message}`); }
  };
  // Attempt every cleanup even when disabling writes or another deletion fails.
  // Sign-out removes refresh sessions; it is not immediate JWT invalidation.
  await attempt('Disable fixture sends', async () => check(await service.from('messaging_config')
    .update({ enabled: false, realtime_enabled: false, push_enabled: false, allow_all: false }).eq('id', true), 'Disable'));
  for (const account of [...accounts].reverse()) {
    if (account.accessToken) await attempt('Sign out disposable session', async () =>
      check(await service.auth.admin.signOut(account.accessToken, 'global'), 'Sign-out'));
    await attempt(`Remove disposable identity ${account.id}`, async () =>
      check(await service.auth.admin.deleteUser(account.id), 'Deletion'));
  }
  await attempt('Restore disabled original flags', async () => check(await service.from('messaging_config')
    .update(Object.fromEntries(flagNames.map((flag) => [flag, originalConfig[flag]]))).eq('id', true), 'Restore'));
  await attempt('Verify fixture cleanup', async () => { await assertIsolatedProject(service); });
  return failures;
}

module.exports = { readTarget, check, assertFixtureIdentities, assertEmptyTable, assertIsolatedProject, cleanupFixtures };
