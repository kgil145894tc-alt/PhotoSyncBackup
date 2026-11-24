const { createHash } = require('node:crypto');

const STAGING_URL = 'https://unhpqrgbpxjozsiitiiq.supabase.co';
const STAGING_ANDROID_PACKAGE = 'com.kirl123.PhotoSync.staging';
const STAGING_SCHEME = 'photosync-staging';
// A public-key rotation requires review. The key stays in local/EAS environment.
const STAGING_KEY_FINGERPRINT = '58f902d36fb679ecb3116286d8858df1c85735e9b92ba8913f284dedc840fd82';

function getVerifiedStagingPublishableKey(env, expectedKeyFingerprint = STAGING_KEY_FINGERPRINT) {
  // A distinct cloud variable preserves the normal development/preview key.
  // An explicitly present but invalid alias must not fall back to another key.
  const key = env.PHOTOSYNC_STAGING_PUBLISHABLE_KEY !== undefined
    ? env.PHOTOSYNC_STAGING_PUBLISHABLE_KEY
    : env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (typeof key !== 'string' || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)
    || createHash('sha256').update(key).digest('hex') !== expectedKeyFingerprint) {
    throw new Error('Staging builds require the verified PhotoSync-Staging public publishable key.');
  }
  return key;
}

function configureStagingBuild(config, env, expectedKeyFingerprint = STAGING_KEY_FINGERPRINT) {
  const profile = env.EAS_BUILD_PROFILE || '';
  const stagingProfile = profile.startsWith('staging-');
  const stagingMarker = env.PHOTOSYNC_BUILD_ENV === 'staging';

  if (stagingProfile && !stagingMarker) {
    throw new Error('Staging build profile requires PHOTOSYNC_BUILD_ENV=staging.');
  }
  if (!stagingMarker) return config;
  if (profile && !stagingProfile) {
    throw new Error('Staging configuration cannot be used with a non-staging EAS build profile.');
  }
  if (env.EXPO_PUBLIC_SUPABASE_URL !== STAGING_URL) {
    throw new Error('Staging builds require the exact PhotoSync-Staging Supabase URL.');
  }

  getVerifiedStagingPublishableKey(env, expectedKeyFingerprint);

  const android = { ...config.android, package: STAGING_ANDROID_PACKAGE };
  // The existing Firebase app is registered to the production package. This
  // email/password staging variant must not reuse or relabel that registration.
  delete android.googleServicesFile;
  let hasDevClientPlugin = false;
  const plugins = (config.plugins || []).filter((plugin) => (
    (Array.isArray(plugin) ? plugin[0] : plugin) !== 'react-native-nitro-google-signin'
  )).map((plugin) => {
    if ((Array.isArray(plugin) ? plugin[0] : plugin) !== 'expo-dev-client') return plugin;
    hasDevClientPlugin = true;
    return ['expo-dev-client', {
      ...(Array.isArray(plugin) ? plugin[1] : {}),
      addGeneratedScheme: false,
    }];
  });
  if (!hasDevClientPlugin) {
    // The unchanged EAS slug would otherwise generate the production app's
    // exp+photosync scheme as well. Launch staging with photosync-staging.
    plugins.push(['expo-dev-client', { addGeneratedScheme: false }]);
  }

  return {
    ...config,
    name: 'PhotoSync Staging',
    scheme: STAGING_SCHEME,
    android,
    plugins,
    extra: {
      ...config.extra,
      photosyncBuildEnvironment: 'staging',
      photosyncNativeGoogleEnabled: false,
      photosyncNativePushEnabled: false,
    },
  };
}

module.exports = {
  STAGING_URL,
  STAGING_ANDROID_PACKAGE,
  STAGING_SCHEME,
  STAGING_KEY_FINGERPRINT,
  configureStagingBuild,
  getVerifiedStagingPublishableKey,
};
