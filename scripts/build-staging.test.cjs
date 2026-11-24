const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const {
  parseStagingBuildArguments,
  parseStagingEnvironment,
  createStagingBuildInvocation,
  createRedactedOutput,
} = require('./build-staging.cjs');

const key = 'sb_publishable_build_launcher_fixture_only';
const expectedKeyFingerprint = createHash('sha256').update(key).digest('hex');
const values = {
  EXPO_PUBLIC_SUPABASE_URL: 'https://unhpqrgbpxjozsiitiiq.supabase.co',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: key,
};

test('the launcher defaults to preview and allows only the two staging Android profiles', () => {
  assert.deepEqual(parseStagingBuildArguments([]), { profile: 'staging-preview', flags: [] });
  for (const profile of ['staging-preview', 'staging-development']) {
    assert.deepEqual(parseStagingBuildArguments(['--profile', profile]), { profile, flags: [] });
  }
});

test('all supported boolean flags become controlled tokens without extra values', () => {
  const flags = ['--non-interactive', '--no-wait', '--freeze-credentials', '--json'];
  assert.deepEqual(parseStagingBuildArguments(flags), { profile: 'staging-preview', flags });
  for (const args of [['--no-wait', 'true'], ['--no-wait', '--no-wait'], ['--json=true']]) {
    assert.throws(() => parseStagingBuildArguments(args), /Unsupported staging build argument/);
  }
});

test('normal profiles, duplicate profiles, arbitrary flags and shell payloads are refused', () => {
  for (const args of [
    ['--profile', 'production'], ['--profile', 'preview'], ['--profile', 'development'],
    ['--profile'], ['--profile', 'staging-other'],
    ['--profile', 'staging-preview', '--profile', 'staging-development'],
    ['--platform', 'ios'], ['--auto-submit'], ['--local'], ['--profile=staging-preview'],
    ['staging-preview'], ['--no-wait & echo injected'], ['--profile', 'staging-preview&echo injected'],
    ['$(echo injected)'], ['%SECRET%'], ['`echo injected`'], ['--json\n& echo injected'],
  ]) {
    assert.throws(() => createStagingBuildInvocation(args, values, { expectedKeyFingerprint }), /staging build argument|--profile option/);
  }
});

test('environment parsing reads only URL/key fields and rejects ambiguous duplicates', () => {
  assert.deepEqual(parseStagingEnvironment([
    '# Local staging only',
    `EXPO_PUBLIC_SUPABASE_URL=${values.EXPO_PUBLIC_SUPABASE_URL}`,
    `EXPO_PUBLIC_SUPABASE_ANON_KEY="${key}"`,
    'PHOTOSYNC_STAGING_PUBLISHABLE_KEY=ignored',
    'NODE_OPTIONS=ignored',
    'UNRELATED_SERVER_KEY=ignored',
  ].join('\n')), values);
  assert.throws(() => parseStagingEnvironment([
    `EXPO_PUBLIC_SUPABASE_ANON_KEY=${key}`,
    'EXPO_PUBLIC_SUPABASE_ANON_KEY=other',
  ].join('\n')), /duplicate EXPO_PUBLIC_SUPABASE_ANON_KEY fields/);
});

test('the Windows command contains only fixed tokens and keeps credentials exclusively in the child environment', () => {
  const baseEnv = {
    EAS_BUILD_PROFILE: 'production', PHOTOSYNC_BUILD_ENV: 'production',
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_normal_fixture',
    PHOTOSYNC_STAGING_PUBLISHABLE_KEY: 'sb_publishable_wrong_alias_fixture',
    KEEP_EXISTING: 'yes',
  };
  const original = structuredClone(baseEnv);
  const invocation = createStagingBuildInvocation([
    '--profile', 'staging-development', '--non-interactive', '--no-wait',
  ], { ...values, NODE_OPTIONS: 'ignored-file-value' }, { platform: 'win32', baseEnv, expectedKeyFingerprint });
  assert.equal(invocation.command, 'cmd.exe');
  assert.deepEqual(invocation.args, ['/d', '/s', '/c',
    'npx eas-cli@latest build --platform android --profile staging-development --non-interactive --no-wait']);
  assert(!invocation.args.join(' ').includes(key));
  assert.deepEqual(invocation.env, {
    ...baseEnv,
    EAS_BUILD_PROFILE: 'staging-development', PHOTOSYNC_BUILD_ENV: 'staging',
    EXPO_NO_DOTENV: '1',
    EXPO_PUBLIC_SUPABASE_URL: values.EXPO_PUBLIC_SUPABASE_URL,
    EXPO_PUBLIC_SUPABASE_ANON_KEY: key,
    PHOTOSYNC_STAGING_PUBLISHABLE_KEY: key,
  });
  assert.deepEqual(baseEnv, original);
  assert.deepEqual(values, {
    EXPO_PUBLIC_SUPABASE_URL: 'https://unhpqrgbpxjozsiitiiq.supabase.co',
    EXPO_PUBLIC_SUPABASE_ANON_KEY: key,
  });
});

test('non-Windows platforms execute npx directly with an argument array', () => {
  const invocation = createStagingBuildInvocation(['--freeze-credentials', '--json'], values,
    { platform: 'linux', baseEnv: {}, expectedKeyFingerprint });
  assert.equal(invocation.command, 'npx');
  assert.deepEqual(invocation.args, ['eas-cli@latest', 'build', '--platform', 'android',
    '--profile', 'staging-preview', '--freeze-credentials', '--json']);
});

test('incorrect staging credentials and ambient identity overrides fail before creating an invocation', () => {
  for (const candidate of [
    {}, { ...values, EXPO_PUBLIC_SUPABASE_URL: 'https://ywjlbiivyhedsephkhih.supabase.co' },
    { ...values, EXPO_PUBLIC_SUPABASE_ANON_KEY: undefined },
    { ...values, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_wrong_fixture' },
    { ...values, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_secret_fixture' },
  ]) {
    assert.throws(() => createStagingBuildInvocation([], candidate, { baseEnv: {}, expectedKeyFingerprint }),
      (error) => {
        assert.match(error.message, /exact PhotoSync-Staging Supabase URL|verified PhotoSync-Staging public publishable key/);
        if (candidate.EXPO_PUBLIC_SUPABASE_ANON_KEY) assert(!error.message.includes(candidate.EXPO_PUBLIC_SUPABASE_ANON_KEY));
        return true;
      });
  }
  for (const override of ['com.kirl123.PhotoSync', 'com.kirl123.PhotoSync.staging', ' ']) {
    assert.throws(() => createStagingBuildInvocation([], values, {
      baseEnv: { EAS_DANGEROUS_OVERRIDE_ANDROID_APPLICATION_ID: override }, expectedKeyFingerprint,
    }), (error) => {
      assert.equal(error.message,
        'Staging launcher refuses EAS_DANGEROUS_OVERRIDE_ANDROID_APPLICATION_ID. Remove it before building.');
      return true;
    });
  }
  assert.equal(createStagingBuildInvocation([], values, {
    baseEnv: { EAS_DANGEROUS_OVERRIDE_ANDROID_APPLICATION_ID: '' }, expectedKeyFingerprint,
  }).profile, 'staging-preview');
});

test('child output redacts a verified key across every possible chunk boundary', () => {
  for (let split = 0; split <= key.length; split += 1) {
    let output = '';
    const redactor = createRedactedOutput(key, (text) => { output += text; });
    redactor.write(Buffer.from(`before ${key.slice(0, split)}`));
    redactor.write(Buffer.from(`${key.slice(split)} after ${key}`));
    redactor.end();
    assert.equal(output, 'before [redacted] after [redacted]');
    assert(!output.includes(key));
  }
});

test('normal interactive prompts are immediate and UTF-8 output survives byte splits', () => {
  let output = '';
  const redactor = createRedactedOutput(key, (text) => { output += text; });
  redactor.write(Buffer.from('Generate a staging keystore? '));
  assert.equal(output, 'Generate a staging keystore? ');
  const unicode = Buffer.from('你好');
  redactor.write(unicode.subarray(0, 1));
  redactor.write(unicode.subarray(1));
  redactor.end();
  assert.equal(output, 'Generate a staging keystore? 你好');
});
const { Buffer } = require('node:buffer');
