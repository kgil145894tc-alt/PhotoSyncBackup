// In-memory PostgreSQL verification. No credentials or remote database writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const manifest = require('./staging-bootstrap.manifest.json');
const runtimePath = process.env.MESSAGING_PGLITE_PATH
  || path.join(root, 'node_modules/.cache/messaging-sql-runtime/package/dist/index.cjs');
const targets = [
  ['audit_logs', 'actor_id', 'audit_logs_actor_id_idx'],
  ['booking_status_history', 'booking_id', 'booking_status_history_booking_page_idx'],
  ['booking_status_history', 'changed_by', 'booking_status_history_changed_by_idx'],
  ['bookings', 'package_id', 'bookings_package_id_idx'],
  ['bookings', 'service_id', 'bookings_service_id_idx'],
  ['messaging_push_jobs', 'recipient_id', 'messaging_push_jobs_recipient_id_idx'],
  ['notifications', 'booking_id', 'notifications_booking_id_idx'],
];
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

async function main() {
  assert.equal(manifest.freshOnly, true);
  const { PGlite } = require(runtimePath);
  const { btree_gist } = require(path.join(path.dirname(runtimePath), 'contrib/btree_gist.cjs'));
  const db = new PGlite({ extensions: { btree_gist } });
  // A predicate-free valid B-tree with the FK as its leading key can serve
  // equality checks on all FK rows. A later key or partial index is insufficient.
  const coverage = async (table, column) => (await db.query(`
    select i.indexrelid::regclass::text as name
    from pg_index i
    join pg_class t on t.oid=i.indrelid
    join pg_namespace n on n.oid=t.relnamespace
    join pg_attribute a on a.attrelid=t.oid and a.attname=$2
    join pg_class x on x.oid=i.indexrelid
    join pg_am am on am.oid=x.relam
    where n.nspname='public' and t.relname=$1
      and i.indisvalid and i.indisready and i.indpred is null
      and i.indkey[0]=a.attnum and am.amname='btree'
  `, [table, column])).rows;
  const indexCount = async () => (await db.query(`select count(*)::int as n from pg_indexes where schemaname='public'`)).rows[0].n;
  const configuration = async () => ({
    flags: (await db.query('select * from public.messaging_config')).rows,
    allowlist: (await db.query('select * from public.messaging_allowlist')).rows,
    admins: (await db.query('select * from public.messaging_admins')).rows,
    rls: (await db.query("select tablename,rowsecurity from pg_tables where schemaname='public' order by tablename")).rows,
  });
  try {
    // Model only Supabase-owned schemas; application objects come from the
    // ordered, reviewed staging manifest exactly as shipped in this repository.
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema storage; create schema realtime;
      grant usage on schema auth,storage,realtime,public to anon,authenticated,service_role;
      alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;
      create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);
      create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id) on delete cascade,not_after timestamptz);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid;
      $$;
      create function auth.jwt() returns jsonb language sql stable as $$
        select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb);
      $$;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets(id),name text not null);
      alter table storage.objects enable row level security;
      grant select on storage.objects to anon;
      grant select,insert,update,delete on storage.objects to authenticated;
      create table realtime.messages(extension text,topic text,payload jsonb,event text);
      alter table realtime.messages enable row level security;
      grant select on realtime.messages to authenticated;
      create function realtime.topic() returns text language sql stable as $$ select current_setting('realtime.topic',true); $$;
      create function realtime.send(payload jsonb,event text,topic text,private boolean) returns void language sql as $$
        insert into realtime.messages values('broadcast',topic,payload,event);
      $$;
    `);
    // Build the current complete recipe except this change itself so the
    // pre-install FK gap assertions remain meaningful as the manifest evolves.
    for (const file of manifest.sql.filter((file) => file !== 'docs/supabase-staging-indexes.sql')) {
      await db.exec(read(file));
    }
    if (manifest.sql.includes('scripts/staging-bootstrap.extensions.sql')) {
      const extensionSchema = (await db.query(`select n.nspname as schema from pg_extension e
        join pg_namespace n on n.oid=e.extnamespace where e.extname='btree_gist'`)).rows;
      assert.deepEqual(extensionSchema, [{ schema: 'extensions' }], 'Verify the relocated extension recipe is in effect');
    }
    // Confirm actual FK constraints, not advisory text or assumed naming.
    for (const [table, column] of targets) {
      const fk = (await db.query(`select c.conname from pg_constraint c
        join pg_class t on t.oid=c.conrelid
        join pg_namespace n on n.oid=t.relnamespace
        join pg_attribute a on a.attrelid=t.oid and a.attname=$2
        where n.nspname='public' and t.relname=$1 and c.contype='f' and a.attnum=any(c.conkey)`, [table, column])).rows;
      assert.equal(fk.length, 1, `${table}.${column} must be an actual foreign key`);
      assert.equal((await coverage(table, column)).length, 0, `${table}.${column} already has a covering index`);
    }
    const beforeCount = await indexCount();
    const beforeConfiguration = await configuration();
    assert.deepEqual(beforeConfiguration.flags, [{ id: true, enabled: false, realtime_enabled: false, push_enabled: false, allow_all: false }]);
    const sql = read('docs/supabase-staging-indexes.sql');
    await db.exec(sql);
    assert.equal(await indexCount(), beforeCount + targets.length, 'Only the seven required indexes are added');
    for (const [table, column, index] of targets) {
      assert.deepEqual((await coverage(table, column)).map((row) => row.name), [index], `${table}.${column} needs one full leading-key index`);
    }
    await db.exec(sql);
    assert.equal(await indexCount(), beforeCount + targets.length, 'Second application must not duplicate indexes');
    assert.deepEqual(await configuration(), beforeConfiguration, 'RLS, enrollment, and default-off flags must be preserved');
    // Historical message booking links intentionally have no FK, preserving an
    // accepted message payload when the booking is deleted. No index was added.
    assert.equal((await coverage('messaging_messages', 'booking_id')).length, 0);
    console.log('PASS: seven actual FK gaps now have exactly one full leading-key index; repeat application, RLS, enrollment, and disabled flags preserved.');

    const client = '11111111-1111-4111-8111-111111111111';
    await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,'indexfixture@example.test','{}')", [client]);
    const bookings = (await db.query(`insert into public.bookings(client_id,booking_date,start_time,end_time)
      values ($1,current_date+20,'10:00','11:00'),($1,current_date+21,'10:00','11:00') returning id`, [client])).rows;
    await db.query(`insert into public.booking_status_history(booking_id,status,changed_by,created_at)
      select case when g<=50 then $1::uuid else $2::uuid end,'pending',$3::uuid,now()-g*interval '1 second'
      from generate_series(1,10000) g`, [bookings[0].id, bookings[1].id, client]);
    await db.exec('analyze public.booking_status_history');
    const plan = (await db.query(`explain(format json) select id,status,created_at
      from public.booking_status_history where booking_id=$1 order by created_at desc,id desc limit 30`, [bookings[0].id])).rows[0]['QUERY PLAN'][0].Plan;
    const nodes = []; const visit = (node) => { nodes.push(node); for (const child of node.Plans || []) visit(child); }; visit(plan);
    assert(nodes.some((node) => node['Index Name']==='booking_status_history_booking_page_idx'), 'Representative booking chronology must use the new index');
    assert(!nodes.some((node) => node['Node Type']==='Sort'), 'Chronology order must not need an extra sort');
    assert.equal((await db.query('select count(*)::int as n from public.booking_status_history')).rows[0].n, 10000);
    console.log('PASS: PostgreSQL naturally selects the booking history index without a Sort over a 10,000-row fixture; no planner options forced.');
  } finally { await db.close(); }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
