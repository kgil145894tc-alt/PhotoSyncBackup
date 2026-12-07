// Optional local PostgreSQL verification of the actual fresh-project schema.
// No network, credentials, or live database is used. The PGlite runtime stays
// outside app dependencies, with the same convention as the messaging runner:
// MESSAGING_PGLITE_PATH=/absolute/path/to/pglite/dist/index.cjs node scripts/staging-schema.verify.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const runtimePath = process.env.MESSAGING_PGLITE_PATH || path.join(__dirname, '../node_modules/.cache/messaging-sql-runtime/package/dist/index.cjs');
const actorId = '11111111-1111-4111-8111-111111111111';

async function main() {
  const extensionPath = path.join(path.dirname(runtimePath), 'contrib/btree_gist.cjs');
  if (!fs.existsSync(runtimePath) || !fs.existsSync(extensionPath)) {
    throw new Error('Supply MESSAGING_PGLITE_PATH pointing to an isolated @electric-sql/pglite runtime with its btree_gist extension bundle.');
  }
  const { PGlite } = require(runtimePath);
  const { btree_gist } = require(extensionPath);
  const db = new PGlite({ extensions: { btree_gist } });
  const migration = (name) => fs.readFileSync(path.join(__dirname, '../docs', name), 'utf8');
  try {
    // Only Supabase-owned schemas are substituted. Public application tables,
    // the auth trigger, RLS policies, exclusion constraint, and messaging RPCs
    // are all installed from their real SQL files into this empty database.
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema realtime;
      grant usage on schema auth,realtime,public to authenticated,anon,service_role;
      alter default privileges in schema public grant all on tables to authenticated,anon,service_role;
      create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);
      create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id) on delete cascade,not_after timestamptz);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid;
      $$;
      create function auth.jwt() returns jsonb language sql stable as $$
        select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb);
      $$;
      create table realtime.messages(extension text,topic text,payload jsonb,event text);
      alter table realtime.messages enable row level security;
      grant select on realtime.messages to authenticated;
      create function realtime.topic() returns text language sql stable as $$
        select current_setting('realtime.topic',true);
      $$;
      create function realtime.send(payload jsonb,event text,topic text,private boolean) returns void language sql as $$
        insert into realtime.messages values('broadcast',topic,payload,event);
      $$;
    `);
    await db.exec(migration('supabase-schema.sql'));
    const base = await db.query(`select count(*)::int as count from pg_tables
      where schemaname='public' and tablename in ('profiles','services','packages','bookings',
        'time_slots','notifications','audit_logs','booking_status_history','studio_settings')
        and rowsecurity`);
    assert.equal(base.rows[0].count, 9, 'All nine base tables must install with RLS enabled.');
    const column = await db.query(`select data_type from information_schema.columns
      where table_schema='public' and table_name='bookings' and column_name='rejection_reason'`);
    assert.equal(column.rows[0]?.data_type, 'text', 'Fresh schema must include the history backfill column.');
    const constraint = await db.query(`select contype from pg_constraint
      where conrelid='public.bookings'::regclass and conname='no_overlapping_confirmed_bookings'`);
    assert.equal(constraint.rows[0]?.contype, 'x', 'The real confirmed-booking exclusion constraint must install.');
    console.log('PASS: the complete base schema installs into an empty PostgreSQL database with RLS and btree_gist.');

    await db.exec(migration('supabase-signup-username-availability.sql'));
    const available = async (username) => (await db.query(
      'select public.is_signup_username_available($1) as available', [username],
    )).rows[0].available;
    const assertLookupPermissions = async (role) => {
      await db.exec(`set role ${role}`);
      await assert.rejects(() => available('freshclient'), (error) => error.code === '42501');
      await db.exec('reset role');
    };
    await assertLookupPermissions('anon');
    await assertLookupPermissions('authenticated');
    await db.exec('set role service_role');
    assert.equal(await available('FreshClient'), true);
    assert.equal(await available('invalid username'), null);
    await db.exec('reset role');

    await db.exec(migration('supabase-push-notifications.sql'));
    await db.exec(migration('supabase-messaging.sql'));
    await db.exec(migration('supabase-messaging.sql'));
    const config = await db.query('select enabled,realtime_enabled,push_enabled,allow_all from public.messaging_config');
    assert.deepEqual(config.rows, [{ enabled: false, realtime_enabled: false, push_enabled: false, allow_all: false }]);
    const enrollment = await db.query(`select (select count(*)::int from public.messaging_allowlist) as pilot,
      (select count(*)::int from public.messaging_admins) as admins`);
    assert.deepEqual(enrollment.rows, [{ pilot: 0, admins: 0 }]);
    console.log('PASS: push and repeated messaging migrations install with every rollout flag off and no enrollment.');

    await db.query(`insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3::jsonb)`,
      [actorId, 'FreshClient@Example.Test', JSON.stringify({ full_name: 'Fresh Client', username: ' FreshClient ', role: 'admin' })]);
    const duplicateId = '22222222-2222-4222-8222-222222222222';
    await assert.rejects(() => db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3::jsonb)',
      [duplicateId, 'another@example.test', JSON.stringify({ username: 'FRESHCLIENT' })]),
    (error) => error.code === '23505' && error.constraint === 'profiles_username_unique_idx');
    assert.equal((await db.query('select id from auth.users where id=$1', [duplicateId])).rows.length, 0);
    await db.exec('set role service_role');
    assert.equal(await available(' FRESHCLIENT '), false);
    await db.exec('reset role');
    console.log('PASS: only the server role can check username availability, and a duplicate username rolls back auth user creation.');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [actorId]);
    await db.exec('set role authenticated');
    const profile = await db.query('select id,role,email,full_name,username from public.profiles');
    assert.deepEqual(profile.rows, [{ id: actorId, role: 'client', email: 'freshclient@example.test', full_name: 'Fresh Client', username: 'freshclient' }]);
    const capability = await db.query('select public.get_my_messaging_capability() as capability');
    assert.deepEqual(capability.rows[0].capability, {
      enabled: false, realtime_enabled: false, push_enabled: false,
      role: 'client', user_id: actorId, schema_version: 1,
    });
    await assert.rejects(() => db.query('select public.get_or_create_my_conversation()'),
      (error) => error.code === '42501', 'A fresh unenrolled client must not create a chat.');
    console.log('PASS: a new auth account creates its client profile and remains unable to use messaging before rollout.');
    console.log('Local schema verification passed. Real Supabase Auth, JWTs, realtime, and device behavior still require staging.');
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  if (error.where) console.error(error.where);
  process.exitCode = 1;
});
