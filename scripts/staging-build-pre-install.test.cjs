const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');
const { prepareStagingBuildEnvironment } = require('./staging-build-pre-install.cjs');

const fixtureKey = 'sb_publishable_staging_hook_fixture_only';
const fixtureFingerprint = createHash('sha256').update(fixtureKey).digest('hex');
const stagingEnv = {
  EAS_BUILD_PROFILE: 'staging-development',
  PHOTOSYNC_BUILD_ENV: 'staging',
  EXPO_PUBLIC_SUPABASE_URL: 'https://unhpqrgbpxjozsiitiiq.supabase.co',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_normal_environment_fixture',
  PHOTOSYNC_STAGING_PUBLISHABLE_KEY: fixtureKey,
};

function mustNotRun() {
  assert.fail('set-env must not run before a staging environment is validated');
}

test('normal EAS profiles leave shared environment variables unchanged and never run set-env', () => {
  for (const profile of [undefined, '', 'development', 'preview', 'production']) {
    const env = {
      EAS_BUILD_PROFILE: profile,
      EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_normal_environment_fixture',
      PHOTOSYNC_STAGING_PUBLISHABLE_KEY: 'invalid-alias-ignored-by-normal-profile',
    };
    const original = structuredClone(env);
    assert.equal(prepareStagingBuildEnvironment(env, mustNotRun, fixtureFingerprint), false);
    assert.deepEqual(env, original);
  }
});

test('both staging profiles persist only the verified public key using captured EAS set-env', () => {
  for (const profile of ['staging-development', 'staging-preview']) {
    const env = { ...stagingEnv, EAS_BUILD_PROFILE: profile };
    const original = structuredClone(env);
    let calls = 0;
    const run = (command, args, options) => {
      calls += 1;
      assert.equal(command, 'set-env');
      assert.deepEqual(args, ['EXPO_PUBLIC_SUPABASE_ANON_KEY', fixtureKey]);
      assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
      assert.equal(options.shell, false);
      assert.equal(options.timeout, 10000);
      return { status: 0, stdout: fixtureKey, stderr: '' };
    };
    assert.equal(prepareStagingBuildEnvironment(env, run, fixtureFingerprint), true);
    assert.equal(calls, 1);
    assert.deepEqual(env, original);
  }
});

test('the hook supports the local staging public key when no cloud alias is present', () => {
  const env = { ...stagingEnv, EXPO_PUBLIC_SUPABASE_ANON_KEY: fixtureKey };
  delete env.PHOTOSYNC_STAGING_PUBLISHABLE_KEY;
  assert.equal(prepareStagingBuildEnvironment(env, (_, args) => {
    assert.deepEqual(args, ['EXPO_PUBLIC_SUPABASE_ANON_KEY', fixtureKey]);
    return { status: 0 };
  }, fixtureFingerprint), true);
});

test('staging profiles require the staging marker before invoking set-env', () => {
  for (const marker of [undefined, '', 'production']) {
    assert.throws(() => prepareStagingBuildEnvironment({
      ...stagingEnv, PHOTOSYNC_BUILD_ENV: marker,
    }, mustNotRun, fixtureFingerprint), /requires PHOTOSYNC_BUILD_ENV=staging/);
  }
});

test('the cloud hook refuses a staging marker without an explicit staging EAS profile', () => {
  for (const profile of [undefined, '']) {
    assert.throws(() => prepareStagingBuildEnvironment({
      ...stagingEnv, EAS_BUILD_PROFILE: profile,
    }, mustNotRun, fixtureFingerprint), /requires an explicit staging EAS build profile/);
  }
  for (const profile of ['development', 'preview', 'production']) {
    assert.throws(() => prepareStagingBuildEnvironment({
      ...stagingEnv, EAS_BUILD_PROFILE: profile,
    }, mustNotRun, fixtureFingerprint), /non-staging EAS build profile/);
  }
});

test('a wrong alias cannot fall back to valid local staging credentials', () => {
  assert.throws(() => prepareStagingBuildEnvironment({
    ...stagingEnv,
    EXPO_PUBLIC_SUPABASE_ANON_KEY: fixtureKey,
    PHOTOSYNC_STAGING_PUBLISHABLE_KEY: 'sb_publishable_wrong_fixture',
  }, mustNotRun, fixtureFingerprint), /verified PhotoSync-Staging public publishable key/);
});

test('a production or near-match URL is rejected before invoking set-env', () => {
  for (const url of [undefined, 'https://ywjlbiivyhedsephkhih.supabase.co', `${stagingEnv.EXPO_PUBLIC_SUPABASE_URL}/`]) {
    assert.throws(() => prepareStagingBuildEnvironment({
      ...stagingEnv, EXPO_PUBLIC_SUPABASE_URL: url,
    }, mustNotRun, fixtureFingerprint), /exact PhotoSync-Staging Supabase URL/);
  }
});

test('set-env failures expose neither child output nor errors that repeat the public key', () => {
  for (const run of [
    () => ({ status: 1, stdout: fixtureKey, stderr: `failed ${fixtureKey}` }),
    () => ({ status: null, error: new Error(`set-env ${fixtureKey} failed`) }),
    () => { throw new Error(`failed ${fixtureKey}`); },
  ]) {
    assert.throws(() => prepareStagingBuildEnvironment(stagingEnv, run, fixtureFingerprint), (error) => {
      assert.match(error.message, /could not persist its verified public key with EAS set-env/);
      assert(!error.message.includes(fixtureKey));
      return true;
    });
  }
});

test('the configured npm hook executable is a silent no-op for a normal build', () => {
  const packageJson = require('../package.json');
  assert.equal(packageJson.scripts['eas-build-pre-install'], 'node ./scripts/staging-build-pre-install.cjs');
  const result = spawnSync(process.execPath, [path.join(__dirname, 'staging-build-pre-install.cjs')], {
    env: { ...process.env, ...stagingEnv, EAS_BUILD_PROFILE: 'preview', PHOTOSYNC_BUILD_ENV: '' },
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

test('the executable fails before set-env when the staging marker is absent, without key output', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'staging-build-pre-install.cjs')], {
    env: { ...process.env, ...stagingEnv, PHOTOSYNC_BUILD_ENV: '' },
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /requires PHOTOSYNC_BUILD_ENV=staging/);
  assert(!result.stderr.includes(fixtureKey));
});
