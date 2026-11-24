/* global __dirname */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const {
  STAGING_KEY_FINGERPRINT,
  configureStagingBuild,
  getVerifiedStagingPublishableKey,
} = require('./staging-build-config.cjs');

const BUILD_FLAGS = new Set(['--non-interactive', '--no-wait', '--freeze-credentials', '--json']);
const BUILD_PROFILES = new Set(['staging-preview', 'staging-development']);

function parseStagingBuildArguments(argv) {
  let profile = 'staging-preview';
  let profileSpecified = false;
  const flags = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--profile') {
      const value = argv[index + 1];
      if (profileSpecified || !BUILD_PROFILES.has(value)) {
        throw new Error('Use one --profile option with staging-preview or staging-development.');
      }
      profileSpecified = true;
      profile = value;
      index += 1;
    } else if (BUILD_FLAGS.has(argument) && !flags.includes(argument)) {
      flags.push(argument);
    } else {
      throw new Error('Unsupported staging build argument. Allowed flags: --non-interactive, --no-wait, --freeze-credentials, --json.');
    }
  }
  return { profile, flags };
}

function parseStagingEnvironment(source) {
  const values = {};
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^\s*(EXPO_PUBLIC_SUPABASE_URL|EXPO_PUBLIC_SUPABASE_ANON_KEY)\s*=(.*)$/);
    if (!match) continue;
    if (Object.hasOwn(values, match[1])) {
      throw new Error(`The staging environment contains duplicate ${match[1]} fields.`);
    }
    const value = match[2].trim();
    values[match[1]] = /^(['"]).*\1$/.test(value) ? value.slice(1, -1) : value;
  }
  return values;
}

function createStagingBuildInvocation(argv, stagingValues, {
  platform = process.platform,
  baseEnv = process.env,
  expectedKeyFingerprint = STAGING_KEY_FINGERPRINT,
} = {}) {
  const { profile, flags } = parseStagingBuildArguments(argv);
  if (baseEnv.EAS_DANGEROUS_OVERRIDE_ANDROID_APPLICATION_ID) {
    throw new Error('Staging launcher refuses EAS_DANGEROUS_OVERRIDE_ANDROID_APPLICATION_ID. Remove it before building.');
  }
  // Pick only the two reviewed fields, never arbitrary entries from the file.
  const env = {
    ...baseEnv,
    EAS_BUILD_PROFILE: profile,
    PHOTOSYNC_BUILD_ENV: 'staging',
    EXPO_NO_DOTENV: '1',
    EXPO_PUBLIC_SUPABASE_URL: stagingValues.EXPO_PUBLIC_SUPABASE_URL,
    EXPO_PUBLIC_SUPABASE_ANON_KEY: stagingValues.EXPO_PUBLIC_SUPABASE_ANON_KEY,
    PHOTOSYNC_STAGING_PUBLISHABLE_KEY: stagingValues.EXPO_PUBLIC_SUPABASE_ANON_KEY,
  };
  configureStagingBuild({}, env, expectedKeyFingerprint);
  const key = getVerifiedStagingPublishableKey(env, expectedKeyFingerprint);
  const args = ['eas-cli@latest', 'build', '--platform', 'android', '--profile', profile, ...flags];
  return {
    profile,
    key,
    env,
    // npx.cmd needs a Windows shell. Every token here is a literal or a
    // member of the closed profile/flag sets; no credentials enter the command.
    command: platform === 'win32' ? 'cmd.exe' : 'npx',
    args: platform === 'win32' ? ['/d', '/s', '/c', ['npx', ...args].join(' ')] : args,
  };
}

function createRedactedOutput(key, write) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  return {
    write(chunk) {
      pending = (pending + decoder.write(chunk)).replaceAll(key, '[redacted]');
      // Hold only a possible key prefix, so ordinary interactive prompts are
      // shown immediately while a key split between chunks stays redacted.
      let retained = Math.min(pending.length, key.length - 1);
      while (retained > 0 && !pending.endsWith(key.slice(0, retained))) retained -= 1;
      const boundary = pending.length - retained;
      if (boundary > 0) write(pending.slice(0, boundary));
      pending = pending.slice(boundary);
    },
    end() {
      const remaining = (pending + decoder.end()).replaceAll(key, '[redacted]');
      if (remaining) write(remaining);
      pending = '';
    },
  };
}

async function main() {
  const argv = process.argv.slice(2);
  parseStagingBuildArguments(argv);
  const root = path.resolve(__dirname, '..');
  const values = parseStagingEnvironment(fs.readFileSync(path.join(root, '.env.staging'), 'utf8'));
  const invocation = createStagingBuildInvocation(argv, values);
  console.log(`Building Android profile ${invocation.profile}.`);
  const output = createRedactedOutput(invocation.key, (text) => process.stdout.write(text));
  const errors = createRedactedOutput(invocation.key, (text) => process.stderr.write(text));
  const child = spawn(invocation.command, invocation.args, {
    cwd: root,
    env: invocation.env,
    stdio: ['inherit', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => output.write(chunk));
  child.stderr.on('data', (chunk) => errors.write(chunk));
  await new Promise((resolve, reject) => {
    child.once('error', () => reject(new Error('The staging launcher could not start EAS CLI.')));
    child.once('close', (code) => {
      output.end();
      errors.end();
      process.exitCode = code ?? 1;
      resolve();
    });
  });
}

module.exports = {
  parseStagingBuildArguments,
  parseStagingEnvironment,
  createStagingBuildInvocation,
  createRedactedOutput,
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
