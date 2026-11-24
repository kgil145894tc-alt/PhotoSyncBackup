const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { configureStagingBuild, getVerifiedStagingPublishableKey } = require('./staging-build-config.cjs');
const appConfig = require('../app.json').expo;
const easConfig = require('../eas.json');

const fixtureKey = 'sb_publishable_staging_fixture_only';
const fixtureFingerprint = createHash('sha256').update(fixtureKey).digest('hex');
const stagingEnv = {
  EAS_BUILD_PROFILE: 'staging-preview',
  PHOTOSYNC_BUILD_ENV: 'staging',
  EXPO_PUBLIC_SUPABASE_URL: 'https://unhpqrgbpxjozsiitiiq.supabase.co',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: fixtureKey,
};

test('staging profiles distinguish development debugging from a bundled internal preview', () => {
  const development = easConfig.build['staging-development'];
  const preview = easConfig.build['staging-preview'];
  assert.equal(development.environment, 'development');
  assert.equal(development.developmentClient, true);
  assert.equal(preview.environment, 'preview');
  assert.notEqual(preview.developmentClient, true);
  for (const profile of [development, preview]) {
    assert.equal(profile.distribution, 'internal');
    assert.equal(profile.env.PHOTOSYNC_BUILD_ENV, 'staging');
    assert.equal(profile.env.EXPO_PUBLIC_SUPABASE_URL, stagingEnv.EXPO_PUBLIC_SUPABASE_URL);
    assert.equal(profile.env.EXPO_PUBLIC_SUPABASE_ANON_KEY, undefined);
  }
});

test('matching staging credentials isolate the Android app and disable unavailable native capabilities', () => {
  const original = structuredClone(appConfig);
  const result = configureStagingBuild(appConfig, stagingEnv, fixtureFingerprint);
  assert.deepEqual(result, {
    ...original,
    name: 'PhotoSync Staging',
    scheme: 'photosync-staging',
    android: Object.fromEntries(Object.entries({
      ...original.android, package: 'com.kirl123.PhotoSync.staging',
    }).filter(([key]) => key !== 'googleServicesFile')),
    plugins: [
      ...original.plugins.filter((plugin) => plugin !== 'react-native-nitro-google-signin'),
      ['expo-dev-client', { addGeneratedScheme: false }],
    ],
    extra: {
      ...original.extra,
      photosyncBuildEnvironment: 'staging',
      photosyncNativeGoogleEnabled: false,
      photosyncNativePushEnabled: false,
    },
  });
  assert.deepEqual(appConfig, original);
  assert.notEqual(result.android.package, original.android.package);
  assert.equal(Object.hasOwn(result.android, 'googleServicesFile'), false);
  assert.equal(result.ios.bundleIdentifier, original.ios.bundleIdentifier);
  assert.strictEqual(result.ios, appConfig.ios);
});

test('staging removes both forms of the Google plugin while preserving unrelated plugin options', () => {
  const config = {
    ...structuredClone(appConfig),
    plugins: [
      'react-native-nitro-google-signin',
      ['react-native-nitro-google-signin', { androidGoogleServicesFile: 'production-google-services.json' }],
      ['expo-notifications', { color: '#123456' }],
      'expo-router',
    ],
  };
  const original = structuredClone(config);
  const result = configureStagingBuild(config, stagingEnv, fixtureFingerprint);
  assert.deepEqual(result.plugins, [
    ['expo-notifications', { color: '#123456' }],
    'expo-router',
    ['expo-dev-client', { addGeneratedScheme: false }],
  ]);
  assert.deepEqual(config, original);
});

test('staging disables the shared generated development scheme without losing existing plugin options', () => {
  for (const plugin of ['expo-dev-client', ['expo-dev-client', { launchMode: 'launcher', addGeneratedScheme: true }]]) {
    const config = { ...structuredClone(appConfig), plugins: [plugin, 'expo-router'] };
    const original = structuredClone(config);
    const result = configureStagingBuild(config, stagingEnv, fixtureFingerprint);
    assert.deepEqual(result.plugins, [
      ['expo-dev-client', {
        ...(Array.isArray(plugin) ? { launchMode: 'launcher' } : {}),
        addGeneratedScheme: false,
      }],
      'expo-router',
    ]);
    assert.equal(result.scheme, 'photosync-staging');
    assert.deepEqual(config, original);
  }
});

test('staging local config can be resolved without an EAS profile', () => {
  const result = configureStagingBuild(appConfig, { ...stagingEnv, EAS_BUILD_PROFILE: undefined }, fixtureFingerprint);
  assert.equal(result.name, 'PhotoSync Staging');
});

test('a verified staging alias takes priority without changing the shared public environment', () => {
  const env = {
    ...stagingEnv,
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_normal_environment_fixture',
    PHOTOSYNC_STAGING_PUBLISHABLE_KEY: fixtureKey,
  };
  const original = structuredClone(env);
  assert.equal(getVerifiedStagingPublishableKey(env, fixtureFingerprint), fixtureKey);
  assert.equal(configureStagingBuild(appConfig, env, fixtureFingerprint).name, 'PhotoSync Staging');
  assert.deepEqual(env, original);
});

test('an invalid cloud alias fails closed even when the fallback staging key is valid', () => {
  for (const key of ['', null, 'sb_publishable_wrong_fixture', 'sb_secret_fixture', 'eyJlegacy_fixture']) {
    assert.throws(() => configureStagingBuild(appConfig, {
      ...stagingEnv,
      PHOTOSYNC_STAGING_PUBLISHABLE_KEY: key,
    }, fixtureFingerprint), (error) => {
      assert.match(error.message, /verified PhotoSync-Staging public publishable key/);
      if (key) assert(!error.message.includes(key));
      return true;
    });
  }
});

test('staging profiles cannot bypass the guard by omitting or changing the environment marker', () => {
  for (const profile of ['staging-development', 'staging-preview', 'staging-other']) {
    for (const marker of [undefined, '', 'production']) {
      assert.throws(() => configureStagingBuild(appConfig, {
        ...stagingEnv, EAS_BUILD_PROFILE: profile, PHOTOSYNC_BUILD_ENV: marker,
      }, fixtureFingerprint), /requires PHOTOSYNC_BUILD_ENV=staging/);
    }
  }
});

test('a staging marker cannot switch an explicitly normal EAS profile', () => {
  for (const profile of ['development', 'preview', 'production']) {
    assert.throws(() => configureStagingBuild(appConfig, {
      ...stagingEnv, EAS_BUILD_PROFILE: profile,
    }, fixtureFingerprint), /non-staging EAS build profile/);
  }
});

test('staging builds reject production, missing, and near-match Supabase URLs', () => {
  for (const url of [
    undefined,
    'https://ywjlbiivyhedsephkhih.supabase.co',
    `${stagingEnv.EXPO_PUBLIC_SUPABASE_URL}/`,
    `${stagingEnv.EXPO_PUBLIC_SUPABASE_URL}.example.com`,
  ]) {
    assert.throws(() => configureStagingBuild(appConfig, {
      ...stagingEnv, EXPO_PUBLIC_SUPABASE_URL: url,
    }, fixtureFingerprint), /exact PhotoSync-Staging Supabase URL/);
  }
});

test('staging builds reject missing, legacy, secret, and different publishable keys without exposing them', () => {
  for (const key of [undefined, '', 'eyJfixture_legacy_key', 'sb_secret_fixture', 'sb_publishable_wrong_project']) {
    assert.throws(() => configureStagingBuild(appConfig, {
      ...stagingEnv, EXPO_PUBLIC_SUPABASE_ANON_KEY: key,
    }, fixtureFingerprint), (error) => {
      assert.match(error.message, /verified PhotoSync-Staging public publishable key/);
      if (key) assert(!error.message.includes(key));
      return true;
    });
  }
});

test('normal profiles preserve the exact incoming config without requiring staging credentials', () => {
  for (const profile of [undefined, 'development', 'preview', 'production']) {
    const result = configureStagingBuild(appConfig, {
      EAS_BUILD_PROFILE: profile,
      EXPO_PUBLIC_SUPABASE_URL: 'https://ywjlbiivyhedsephkhih.supabase.co',
      PHOTOSYNC_STAGING_PUBLISHABLE_KEY: 'invalid-alias-ignored-by-normal-profile',
    }, fixtureFingerprint);
    assert.strictEqual(result, appConfig);
  }
});
