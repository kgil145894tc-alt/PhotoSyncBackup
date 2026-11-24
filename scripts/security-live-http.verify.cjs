// Non-mutating HTTP probes against the configured PhotoSync production app.
// No notification ID or customer username is supplied; no push is requested.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const env = Object.fromEntries(fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)
  .filter((line) => /^EXPO_PUBLIC_SUPABASE_(URL|ANON_KEY)=/.test(line)).map((line) => {
    const index = line.indexOf('=');
    return [line.slice(0, index), line.slice(index + 1).trim().replace(/^['"]|['"]$/g, '')];
  }));
assert.equal(env.EXPO_PUBLIC_SUPABASE_URL, 'https://ywjlbiivyhedsephkhih.supabase.co');
const key = env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
assert(key && !key.startsWith('sb_secret_'));
if (key.startsWith('eyJ')) assert.equal(JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role, 'anon');
async function main() {
  for (const bearer of [false, true]) {
    const response = await fetch(`${env.EXPO_PUBLIC_SUPABASE_URL}/functions/v1/send-push-notification`, {
      method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json',
        ...(bearer ? { Authorization: `Bearer ${key}` } : {}) },
      body: '{}', signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, 401, 'Public push invocations must be rejected before payload access');
    console.log(`PASS: production push endpoint rejects ${bearer ? 'anonymous bearer' : 'missing server credential'} with HTTP 401.`);
  }
  const response = await fetch(`${env.EXPO_PUBLIC_SUPABASE_URL}/rest/v1/rpc/get_email_for_username`, {
    method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_username: 'security_probe_no_customer_lookup' }), signal: AbortSignal.timeout(15000),
  });
  assert([401, 403, 404].includes(response.status), 'Private email lookup must be inaccessible');
  console.log(`PASS: production public email lookup is denied with HTTP ${response.status}.`);
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
