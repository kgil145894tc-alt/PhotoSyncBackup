const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const manifest = require('./staging-bootstrap.manifest.json');
if (!manifest.freshOnly) throw new Error('This compiler only supports the fresh staging recipe.');
const header = `-- Generated from scripts/staging-bootstrap.manifest.json for an empty PhotoSync staging project.
-- Keep messaging disabled. Never run on the production project or an existing application schema.
begin;
do $$ begin if to_regclass('public.profiles') is not null or exists(select 1 from auth.users) then raise exception 'Fresh staging bootstrap requires an empty application database.'; end if; end $$;
`;
const sources = manifest.sql.map((relative) => {
  if (!/^(docs\/supabase-[a-z-]+\.sql|scripts\/staging-bootstrap\.(?:access|extensions)\.sql)$/.test(relative)) {
    throw new Error(`Unexpected bootstrap source: ${relative}`);
  }
  const sql = fs.readFileSync(path.join(root, relative), 'utf8')
    .replace(/^\s*(?:begin|commit)\s*;\s*$/gmi, '').trim().replace(/\r\n/g, '\n');
  return `-- ${relative}\n${sql}\n`;
});
fs.writeFileSync(path.join(root, 'docs/staging-bootstrap.sql'), header + sources.join('\n') + '\ncommit;\n');
console.log(`Compiled ${sources.length} ordered sources. Run staging-bootstrap.verify.cjs in compiled mode before use.`);
