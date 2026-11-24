// Scan current app/config/SQL text without printing credential values.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
function walk(relative) {
  const absolute = path.join(root, relative);
  if (!fs.existsSync(absolute)) return [];
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const name = path.join(relative, entry.name);
    return entry.isDirectory() ? walk(name) : /\.(tsx?|cjs|mjs|js|sql|json|toml|md)$/.test(name) ? [name] : [];
  });
}
const files = [...['src', 'scripts', 'docs', 'supabase'].flatMap(walk),
  ...['app.json', 'eas.json', 'package.json', '.env.example', 'google-services.json'].filter((file) => fs.existsSync(path.join(root, file)))];
const findings = [];
for (const file of files.filter((file) => path.basename(file) !== path.basename(__filename))) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const patterns = [/sb_secret_[A-Za-z0-9_-]{20,}/g, /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
    /"type"\s*:\s*"service_account"/g];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) findings.push({ file, line: source.slice(0, match.index).split('\n').length, reason: 'Private credential material' });
  }
  for (const match of source.matchAll(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g)) {
    try {
      if (JSON.parse(Buffer.from(match[0].split('.')[1], 'base64url')).role === 'service_role') {
        findings.push({ file, line: source.slice(0, match.index).split('\n').length, reason: 'Privileged service-role JWT' });
      }
    } catch { /* Not a JWT. */ }
  }
}
const tracked = execFileSync('git', ['ls-files', '--', '.env', '.env.*'], { cwd: root, encoding: 'utf8' })
  .trim().split(/\r?\n/).filter((file) => file && file !== '.env.example');
for (const file of tracked) findings.push({ file, line: 1, reason: 'Tracked local environment file' });
if (findings.length) { console.error(findings); process.exitCode = 1; }
else console.log(`PASS: ${files.length} current source/config files contain no detected private keys, service-role JWTs, or secret Supabase keys; local env files are untracked. This does not scan Git history.`);
