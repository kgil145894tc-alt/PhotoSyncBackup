const { spawnSync } = require('node:child_process');
const {
  STAGING_KEY_FINGERPRINT,
  configureStagingBuild,
  getVerifiedStagingPublishableKey,
} = require('./staging-build-config.cjs');

function prepareStagingBuildEnvironment(
  env = process.env,
  runSetEnv = spawnSync,
  expectedKeyFingerprint = STAGING_KEY_FINGERPRINT,
) {
  const profile = env.EAS_BUILD_PROFILE || '';
  const stagingProfile = profile.startsWith('staging-');
  const stagingMarker = env.PHOTOSYNC_BUILD_ENV === 'staging';
  if (!stagingProfile && !stagingMarker) return false;
  if (!profile) {
    throw new Error('The staging build hook requires an explicit staging EAS build profile.');
  }

  configureStagingBuild({}, env, expectedKeyFingerprint);
  const key = getVerifiedStagingPublishableKey(env, expectedKeyFingerprint);
  // EAS set-env persists the selected public key for subsequent build phases.
  // A child cannot change its parent's environment by assigning process.env.
  // Capture all tool output: even a failed command may repeat its arguments.
  let result;
  try {
    result = runSetEnv('set-env', ['EXPO_PUBLIC_SUPABASE_ANON_KEY', key], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      timeout: 10000,
      windowsHide: true,
    });
  } catch {
    throw new Error('The staging build hook could not persist its verified public key with EAS set-env.');
  }
  if (!result || result.error || result.status !== 0) {
    throw new Error('The staging build hook could not persist its verified public key with EAS set-env.');
  }
  return true;
}

module.exports = { prepareStagingBuildEnvironment };

if (require.main === module) {
  try {
    if (prepareStagingBuildEnvironment()) {
      console.log('Verified staging public key selected for subsequent EAS build phases.');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
