// Explicit staging launcher: never overwrites the normal .env or switches NODE_ENV.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { configureStagingBuild } = require('./staging-build-config.cjs');
const root = path.resolve(__dirname, '..');
const stagingUrl = 'https://unhpqrgbpxjozsiitiiq.supabase.co';

async function main() {
  const source = fs.readFileSync(path.join(root, '.env.staging'), 'utf8');
  const config = {};
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^(EXPO_PUBLIC_SUPABASE_URL|EXPO_PUBLIC_SUPABASE_ANON_KEY)=(.*)$/);
    if (match) config[match[1]] = match[2].trim();
  }
  if (config.EXPO_PUBLIC_SUPABASE_URL !== stagingUrl
    || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(config.EXPO_PUBLIC_SUPABASE_ANON_KEY || '')) {
    throw new Error('Staging configuration must use PhotoSync-Staging and its public publishable key.');
  }
  const stagingEnv = { ...process.env, ...config, PHOTOSYNC_BUILD_ENV: 'staging', EXPO_NO_DOTENV: '1' };
  configureStagingBuild({}, stagingEnv);
  const args = process.argv.slice(2);
  if (args.includes('--check-config')) {
    console.log('PhotoSync-Staging configuration is valid. Normal .env remains unchanged.');
    return;
  }
  if (args.includes('--verify-api')) {
    const request = async (route, options = {}) => {
      const response = await fetch(`${stagingUrl}/rest/v1/${route}`, {
        ...options,
        headers: { apikey: config.EXPO_PUBLIC_SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      const body = await response.json();
      return { status: response.status, body };
    };
    const checks = await Promise.all([
      request('services?select=id&limit=1'),
      request('messaging_config?select=id&limit=1'),
      request('messaging_push_jobs?select=id&limit=1'),
      request('rpc/get_my_messaging_capability', { method: 'POST', body: '{}' }),
    ]);
    if (checks[0].status !== 200 || !Array.isArray(checks[0].body) || checks[0].body.length !== 1) {
      throw new Error(`Staging catalog API probe failed (HTTP ${checks[0].status}).`);
    }
    for (let i = 1; i < checks.length; i += 1) {
      if (![401, 403].includes(checks[i].status) || checks[i].body?.code !== '42501') {
        throw new Error(`Anonymous messaging access probe ${i} failed (HTTP ${checks[i].status}).`);
      }
    }
    console.log('PASS: real staging HTTP API serves the catalog and denies anonymous messaging configuration, queue, and capability access.');
    return;
  }
  const expoCli = path.join(path.dirname(require.resolve('expo/package.json')), 'bin/cli');
  console.log('Starting PhotoSync-Staging. Messaging access is controlled by staging server flags and the account allowlist.');
  const child = spawn(process.execPath, [expoCli, 'start', '--clear', ...args], {
    cwd: root,
    env: stagingEnv,
    stdio: 'inherit',
    shell: false,
  });
  child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
