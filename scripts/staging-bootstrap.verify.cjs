// Offline, in-memory verification of the complete fresh staging manifest.
// No network, credentials, persisted data, or production connection is used.
// Reuses the isolated PGlite runtime from the messaging SQL verification.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const manifest = require('./staging-bootstrap.manifest.json');
const runtimePath = process.env.MESSAGING_PGLITE_PATH
  || path.join(root, 'node_modules/.cache/messaging-sql-runtime/package/dist/index.cjs');
const compiledSqlPath = process.env.STAGING_BOOTSTRAP_SQL_PATH;
const client = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const admin = '33333333-3333-4333-8333-333333333333';
const session = '44444444-4444-4444-8444-444444444444';

function readSql(relative) {
  assert.match(relative, /^(docs\/supabase-[a-z-]+\.sql|scripts\/staging-bootstrap\.(?:access|extensions)\.sql)$/);
  return fs.readFileSync(path.join(root, relative), 'utf8');
}
function verifyTransactionNormalization(sql, label) {
  // Match the bootstrap compiler's exact normalization, but independently
  // check each match against SQL lexical state. A BEGIN/COMMIT inside a quoted
  // function body, string, or comment must never be removed by this compiler.
  const candidates = [...sql.matchAll(/^\s*(?:begin|commit)\s*;\s*$/gmi)].map((match) => ({
    offset: match.index + match[0].search(/begin|commit/i), token: match[0].trim(),
  }));
  const offsets = new Map(candidates.map((item) => [item.offset, item]));
  let quote = null; let dollar = null; let lineComment = false; let blockDepth = 0;
  for (let index = 0; index < sql.length; index++) {
    const char = sql[index]; const next = sql[index + 1];
    if (offsets.has(index)) {
      assert(!quote && !dollar && !lineComment && !blockDepth,
        `${label}: compiler would remove ${offsets.get(index).token} inside a SQL body/string/comment`);
      offsets.delete(index);
    }
    if (lineComment) { if (char === '\n') lineComment = false; continue; }
    if (blockDepth) {
      if (char === '/' && next === '*') { blockDepth++; index++; }
      else if (char === '*' && next === '/') { blockDepth--; index++; }
      continue;
    }
    if (dollar) {
      if (sql.startsWith(dollar, index)) { index += dollar.length - 1; dollar = null; }
      continue;
    }
    if (quote) {
      if (char === quote) { if (next === quote) index++; else quote = null; }
      continue;
    }
    if (char === '-' && next === '-') { lineComment = true; index++; }
    else if (char === '/' && next === '*') { blockDepth = 1; index++; }
    else if (char === "'" || char === '"') quote = char;
    else if (char === '$') {
      const tag = sql.slice(index).match(/^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/)?.[0];
      if (tag) { dollar = tag; index += tag.length - 1; }
    }
  }
  assert.equal(offsets.size, 0, `${label}: unverified normalization matches`);
  assert(!quote && !dollar && !blockDepth, `${label}: unclosed SQL quoted body or comment`);
  return candidates.length;
}
function sourceFiles(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(folder, entry.name);
    return entry.isDirectory() ? sourceFiles(absolute) : /\.tsx?$/.test(entry.name) ? [absolute] : [];
  });
}
async function main() {
  assert.equal(manifest.freshOnly, true);
  assert.equal(new Set(manifest.sql).size, manifest.sql.length);
  assert(!manifest.sql.some((name) => /legacy-deletions|reminder-schedule\.sql$/.test(name)));
  const normalizedSources = manifest.sql.map((relative) => {
    const sql = readSql(relative);
    const removed = verifyTransactionNormalization(sql, relative);
    return { relative, removed, sql: sql.replace(/^\s*(?:begin|commit)\s*;\s*$/gmi, '').trim().replace(/\r\n/g, '\n') };
  });
  console.log(`PASS: compiler removes only ${normalizedSources.reduce((count, source) => count + source.removed, 0)} top-level transaction lines; no function body, string, or comment matches.`);
  const extensionPath = path.join(path.dirname(runtimePath), 'contrib/btree_gist.cjs');
  if (!fs.existsSync(runtimePath) || !fs.existsSync(extensionPath)) {
    throw new Error('Supply MESSAGING_PGLITE_PATH pointing to an isolated PGlite runtime with btree_gist.');
  }
  const { PGlite } = require(runtimePath);
  const { btree_gist } = require(extensionPath);
  const db = new PGlite({ extensions: { btree_gist } });
  const asUser = async (id, role = 'authenticated') => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id || '']);
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: id, role, session_id: session })]);
    await db.exec(`set role ${role}`);
  };
  try {
    // Auth, Storage and Realtime belong to Supabase. Fixtures model their
    // contracts only; all public application objects come from the real SQL.
    // Public tables start with NO automatic grants, matching new-project table
    // defaults. Functions retain PostgreSQL PUBLIC execution plus explicit
    // Supabase role defaults observed in staging. PUBLIC-only revokes must not
    // hide anonymous function exposure in this fixture.
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema storage; create schema realtime;
      grant usage on schema auth, storage, realtime, public to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;
      create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb,created_at timestamptz default now(),
        email_confirmed_at timestamptz,confirmation_sent_at timestamptz);
      create table auth.identities(user_id uuid references auth.users(id),provider text,identity_data jsonb);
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
      create function realtime.topic() returns text language sql stable as $$
        select current_setting('realtime.topic',true);
      $$;
      create function realtime.send(payload jsonb,event text,topic text,private boolean) returns void language sql as $$
        insert into realtime.messages values('broadcast',topic,payload,event);
      $$;
    `);
    if (compiledSqlPath) {
      const compiledSql = fs.readFileSync(path.resolve(compiledSqlPath), 'utf8');
      const normalizedCompiled = compiledSql.replace(/\r\n/g, '\n');
      let lastSourceEnd = 0;
      for (const source of normalizedSources) {
        const position = normalizedCompiled.indexOf(source.sql, lastSourceEnd);
        assert(position >= lastSourceEnd, `Compiled bootstrap missing or reordered ${source.relative}`);
        lastSourceEnd = position + source.sql.length;
      }
      assert.equal(verifyTransactionNormalization(compiledSql, compiledSqlPath), 2,
        'Compiled bootstrap must contain only one outer BEGIN/COMMIT pair');
      assert.match(compiledSql, /commit;\s*$/i, 'Compiled bootstrap must end with its outer COMMIT');
      // Simulate a final-statement error: every app object and bucket created
      // earlier in the transaction must roll back, leaving fixtures unchanged.
      const failingSql = compiledSql.replace(/commit;\s*$/i, 'select 1/0;\ncommit;');
      await assert.rejects(() => db.exec(failingSql), (error) => error.code === '22012');
      await db.exec('rollback');
      assert.equal((await db.query("select to_regclass('public.profiles') as object")).rows[0].object, null);
      assert.equal((await db.query('select count(*)::int as n from storage.buckets')).rows[0].n, 0);
      await db.exec(compiledSql);
      // A second application must stop at the fresh guard without modifying the
      // installed schema. Clear the failed transaction so checks can continue.
      await assert.rejects(() => db.exec(compiledSql), (error) => error.code === 'P0001' && /requires an empty application database/i.test(error.message));
      await db.exec('rollback');
      console.log('PASS: compiled SQL installs atomically, a terminal error rolls back all application objects, and the fresh guard rejects a second application.');
    } else {
      for (const relative of manifest.sql) {
        try { await db.exec(readSql(relative)); }
        catch (error) { throw new Error(`${relative}: ${error.message}`, { cause: error }); }
      }
    }
    // Messaging itself is rerunnable and must preserve its default-off state.
    await db.exec(readSql('docs/supabase-messaging.sql'));
    const flags = await db.query('select enabled,realtime_enabled,push_enabled,allow_all from public.messaging_config');
    assert.deepEqual(flags.rows, [{ enabled: false, realtime_enabled: false, push_enabled: false, allow_all: false }]);
    assert.equal((await db.query('select count(*)::int as n from public.messaging_allowlist')).rows[0].n, 0);
    assert.equal((await db.query('select count(*)::int as n from public.messaging_admins')).rows[0].n, 0);
    assert.equal((await db.query("select count(*)::int as n from pg_tables where schemaname='public' and not rowsecurity")).rows[0].n, 0);
    assert.equal((await db.query("select count(*)::int as n from storage.buckets where id in ('service-images','profile-images') and public")).rows[0].n, 2);
    console.log(`PASS: ${manifest.sql.length} ordered SQL files install from empty, all public tables use RLS, both image buckets exist, messaging remains off.`);

    // Inventory literal app calls rather than relying only on this manifest.
    // Storage .from calls are identified by their bucket IDs.
    const texts = sourceFiles(path.join(root, 'src')).map((name) => fs.readFileSync(name, 'utf8')).join('\n');
    const tablesAndBuckets = [...new Set([...texts.matchAll(/\.from\(\s*['"]([a-z_\-]+)['"]/g)].map((match) => match[1]))];
    const rpcs = [...new Set([...texts.matchAll(/\brpc\(\s*['"]([a-z_]+)['"]/g)].map((match) => match[1]))];
    for (const name of tablesAndBuckets) {
      if (name.endsWith('-images')) {
        assert.equal((await db.query('select count(*)::int as n from storage.buckets where id=$1', [name])).rows[0].n, 1, `Missing app storage bucket ${name}`);
      } else {
        assert.notEqual((await db.query('select to_regclass($1) as object', [`public.${name}`])).rows[0].object, null, `Missing app table ${name}`);
      }
    }
    for (const name of rpcs) {
      assert.equal((await db.query("select count(*)::int as n from pg_proc p join pg_namespace s on s.oid=p.pronamespace where s.nspname='public' and p.proname=$1", [name])).rows[0].n, 1, `Missing or ambiguous app RPC ${name}`);
      const role = 'authenticated';
      assert.equal((await db.query("select bool_and(has_function_privilege($2,p.oid,'execute')) as allowed from pg_proc p join pg_namespace s on s.oid=p.pronamespace where s.nspname='public' and p.proname=$1", [name, role])).rows[0].allowed, true, `Missing ${role} EXECUTE for ${name}`);
      assert.equal((await db.query("select bool_or(has_function_privilege('anon',p.oid,'execute')) as allowed from pg_proc p join pg_namespace s on s.oid=p.pronamespace where s.nspname='public' and p.proname=$1", [name])).rows[0].allowed, false, `Unexpected anon EXECUTE for ${name}`);
    }
    const exposedDefiners = await db.query(`select p.proname from pg_proc p join pg_namespace s on s.oid=p.pronamespace
      where s.nspname='public' and p.prosecdef
        and has_function_privilege('anon',p.oid,'execute')`);
    assert.deepEqual(exposedDefiners.rows, [], 'No anonymous SECURITY DEFINER endpoints');
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await db.query("select has_function_privilege($1,'public.handle_new_user()','execute') as allowed", [role])).rows[0].allowed, false,
        `The ${role} API caller must not execute the Auth trigger function`);
    }
    console.log('PASS: anonymous privileged endpoints and username email lookup are closed; the Auth trigger is not client-callable.');
    console.log(`PASS: all ${tablesAndBuckets.length} literal app table/bucket dependencies and ${rpcs.length} RPCs exist with caller grants.`);

    for (const [id, email] of [[client, 'FreshClient@Example.Test'], [other, 'other@example.test'], [admin, 'admin@example.test']]) {
      await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3::jsonb)', [id,email,JSON.stringify({ full_name: id === client ? 'Fresh Client' : 'Other User', username: email.split('@')[0], role: 'admin' })]);
    }
    assert.equal((await db.query('select role from public.profiles where id=$1', [client])).rows[0].role, 'client', 'User-editable auth metadata must never promote a role');
    await db.query("update public.profiles set role='admin' where id=$1", [admin]);
    await db.query('insert into auth.sessions(id,user_id) values($1,$2)', [session,client]);
    const catalog = (await db.query("select p.id as package_id,p.service_id from public.packages p join public.services s on s.id=p.service_id where s.slug='portrait-photography' limit 1")).rows[0];
    assert(catalog, 'Fresh catalog seed must include a bookable package');
    await asUser('', 'anon');
    assert.equal((await db.query('select count(*)::int as n from public.services')).rows[0].n, 6);
    await assert.rejects(() => db.query('select * from public.profiles'), (error) => error.code === '42501');
    await assert.rejects(() => db.query("select public.get_email_for_username('freshclient')"), (error) => error.code === '42501');
    for (const sql of [
      'select public.is_admin(null)',
      "select public.create_admin_booking_notification(null,'probe','probe')",
      'select public.get_active_booking_slots(current_date,null)',
      'select public.mark_my_notification_read(null)',
      'select public.handle_new_user()',
    ]) {
      await assert.rejects(() => db.query(sql), (error) => error.code === '42501', `Anonymous call must be denied: ${sql}`);
    }
    await asUser(client);
    await assert.rejects(() => db.query('select public.handle_new_user()'), (error) => error.code === '42501');
    const profile = (await db.query('select id,role from public.profiles')).rows;
    assert.deepEqual(profile, [{ id: client, role: 'client' }]);
    const updated = await db.query("update public.profiles set full_name='Updated Client' where id=$1 returning id", [client]);
    assert.equal(updated.rows[0].id, client);
    await assert.rejects(() => db.query("update public.profiles set role='admin' where id=$1", [client]), (error) => error.code === '42501');
    await assert.rejects(() => db.query('select * from public.messaging_config'), (error) => error.code === '42501');
    await assert.rejects(() => db.query('select * from public.push_tokens'), (error) => error.code === '42501');
    const capability = (await db.query('select public.get_my_messaging_capability() as value')).rows[0].value;
    assert.equal(capability.enabled, false);
    await assert.rejects(() => db.query('select public.get_or_create_my_conversation()'), (error) => error.code === '42501');

    const booking = (await db.query(`insert into public.bookings(client_id,service_id,package_id,booking_date,start_time,end_time)
      values($1,$2,$3,(statement_timestamp() at time zone 'Asia/Manila')::date+20,'10:00','11:00') returning id`, [client,catalog.service_id,catalog.package_id])).rows[0];
    await db.query("insert into public.booking_status_history(booking_id,status,changed_by) values($1,'pending',$2)", [booking.id,client]);
    await db.query("select public.create_admin_booking_notification($1,'New booking request','New staging booking')", [booking.id]);
    const page = (await db.query('select public.get_booking_page() as value')).rows[0].value;
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0].id, booking.id);
    assert.equal(page.items[0].packages.name, 'Basic Portrait Package');
    await db.query('select public.get_calendar_day_summaries(date_trunc(\'month\',current_date)::date)');
    await db.query('select public.expire_past_pending_bookings()');
    await db.query('select public.ensure_booking_reminder_notifications()');
    await db.query("select public.register_my_push_token('ExponentPushToken[staging-fixture]','android')");
    await db.query('select public.unregister_my_push_session()');
    await db.query("insert into storage.objects(bucket_id,name) values('profile-images',$1)", [`${client}/avatar.jpg`]);
    await assert.rejects(() => db.query("insert into storage.objects(bucket_id,name) values('profile-images',$1)", [`${other}/avatar.jpg`]), (error) => error.code === '42501');
    await assert.rejects(() => db.query("insert into storage.objects(bucket_id,name) values('service-images','catalog/client.jpg')"), (error) => error.code === '42501');

    await asUser(other);
    assert.equal((await db.query('select count(*)::int as n from public.bookings')).rows[0].n, 0);
    assert.equal((await db.query('select public.get_booking_page() as value')).rows[0].value.items.length, 0);
    await asUser(admin);
    assert.equal((await db.query('select count(*)::int as n from public.profiles')).rows[0].n, 3);
    assert.equal((await db.query("select public.get_booking_page('admin') as value")).rows[0].value.items.length, 1);
    assert.equal((await db.query('select count(*)::int as n from public.notifications')).rows[0].n, 1);
    assert.equal((await db.query('select public.mark_all_my_notifications_read() as n')).rows[0].n, 1);
    await db.query("insert into storage.objects(bucket_id,name) values('service-images','catalog/admin.jpg')");
    await db.query("insert into public.audit_logs(actor_id,action,entity_type) values($1,'staging.fixture','verification')", [admin]);
    await db.query("update public.studio_settings set studio_name='Staging Studio' where id");
    await db.query(`insert into public.time_slots(slot_date,start_time,end_time)
      values((statement_timestamp() at time zone 'Asia/Manila')::date+20,'13:00','14:00')`);
    await asUser('', 'service_role');
    assert.equal((await db.query('select count(*)::int as n from public.notifications')).rows[0].n, 1);
    console.log('PASS: denied-by-default grants, private profiles/bookings, metadata role safety, catalog, booking page, reminders, push RPC, storage ownership/admin upload, and normal admin writes.');
    await db.exec('reset role');
    await db.query(`update public.services set service_category='regular', buffer_minutes=15, duration_minutes=60
      where slug in ('portrait-photography','graduation-photography')`);
    await db.query("insert into public.photographers(display_name, regular_position) values ('Owner', 'owner'), ('Brother', 'owners_brother')");
    const graduation = (await db.query(`insert into public.packages (service_id,name,price)
      select id,'Capacity test graduation package',500 from public.services where slug='graduation-photography'
      returning id as package_id, service_id`)).rows[0];
    const [bookingDate] = (await db.query("select ((now() at time zone 'Asia/Manila')::date+21)::text as date")).rows;
    const reserve = (user, service) => db.query(`insert into public.bookings
      (client_id,service_id,package_id,booking_date,start_time,end_time)
      values ($1,$2,$3,$4,'10:00','11:00') returning id`, [user,service.service_id,service.package_id,bookingDate.date]);
    const windows = [
      { id: 'same', start_time: '10:00', end_time: '11:00' },
      { id: 'after buffer', start_time: '11:30', end_time: '12:30' },
      { id: 'touching buffered booking', start_time: '11:15', end_time: '12:15' },
    ];
    const availability = async (exclude = null) => (await db.query(
      'select public.get_regular_booking_availability($1,$2,15,$3) as slots',
      [bookingDate.date, JSON.stringify(windows), exclude])).rows[0].slots;
    await asUser(client);
    await reserve(client, catalog);
    await asUser(other);
    assert.ok((await availability()).includes('same'));
    await reserve(other, graduation);
    const third = '55555555-5555-4555-8555-555555555555';
    await db.exec('reset role');
    await db.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,'third-capacity@example.test','{}')", [third]);
    await asUser(third);
    assert.deepEqual(await availability(), ['after buffer']);
    await assert.rejects(() => reserve(third, catalog), { code: '23P01', constraint: 'regular_booking_capacity' });
    await asUser(admin);
    const confirmed = (await db.query(`update public.bookings set status='confirmed'
      where booking_date=$1 returning id`, [bookingDate.date])).rows;
    assert.equal(confirmed.length, 2);
    await db.exec('reset role');
    assert.equal((await db.query(`select count(distinct photographer_id)::int as n
      from public.booking_photographer_assignments where booking_id = any($1::uuid[])`,
      [confirmed.map(({ id }) => id)])).rows[0].n, 2);
    await asUser(third);
    assert.deepEqual(await availability(), ['after buffer']);
    await assert.rejects(() => availability(confirmed[0].id), { code: '42501' });
    await assert.rejects(() => reserve(third, catalog), { code: '23P01', constraint: 'regular_booking_capacity' });
    await asUser(admin);
    await db.query("update public.bookings set status='cancelled' where id=$1", [confirmed[0].id]);
    await asUser(third);
    assert.ok((await availability()).includes('same'));
    console.log('PASS: two regular services can share a start time and receive different photographers, a third is denied, buffers are enforced, and cancellation reopens capacity.');
    await db.exec('reset role');
    const archivedStaff = (await db.query("insert into public.photographers(display_name,is_active) values('Former Secretary',false) returning id")).rows[0].id;
    const roster = (await db.query('select id, regular_position from public.photographers order by regular_position')).rows;
    const owner = roster.find((person) => person.regular_position === 'owner').id;
    const brother = roster.find((person) => person.regular_position === 'owners_brother').id;
    const setting = (service, ids, preferred) => db.query('select public.set_photographer_service_settings($1,$2,$3)', [service, ids, preferred]);
    const at = async (offset) => (await db.query('select ($1::date+$2::int)::text as date', [bookingDate.date, offset])).rows[0].date;
    const dateWithDefault = await at(2);
    const dateWithInactiveDefault = await at(3);
    const request = async (user, service, date, end = '11:00') => (await db.query(
      'insert into public.bookings(client_id,service_id,package_id,booking_date,start_time,end_time) values($1,$2,$3,$4,$5,$6) returning id',
      [user,service.service_id,service.package_id,date,'10:00',end])).rows[0].id;
    const confirmRequest = (id) => db.query("update public.bookings set status='confirmed' where id=$1", [id]);
    const serviceAvailability = async (service, date) => (await db.query(
      'select public.get_service_regular_booking_availability($1,$2,15,null,$3) as slots',
      [date, JSON.stringify(windows), service])).rows[0].slots;
    const savedAssignment = async (id) => (await db.query(
      'select photographer_id, photographer_name, reserved_during from public.booking_photographer_assignments where booking_id=$1', [id])).rows[0];

    await asUser(client);
    await assert.rejects(() => setting(catalog.service_id, [owner], owner), { code: '42501' });
    await assert.rejects(() => db.query('select * from public.get_photographer_service_settings()'), { code:'42501' });
    await assert.rejects(() => db.query('select public.set_regular_photographer_position($1,null)', [owner]), { code:'42501' });

    await asUser(admin);
    const extra = (await db.query("insert into public.photographers(display_name) values('Unqualified staff') returning id")).rows[0].id;
    await assert.rejects(() => setting(catalog.service_id, [extra], extra), { code:'22023' });
    await assert.rejects(() => setting(catalog.service_id, [owner], brother), { code:'22023' });
    await assert.rejects(() => db.query("select public.set_regular_photographer_position($1,'owner')",[extra]), { code:'23505' });
    await assert.rejects(() => db.query("insert into public.photographers(display_name) values('Secretary')"), { code:'23514' });
    await assert.rejects(() => db.query("select public.set_regular_photographer_position($1,'owner')",[archivedStaff]), { code:'23514' });
    await setting(catalog.service_id,[owner,brother],owner);
    await setting(graduation.service_id,[owner],owner);
    await asUser(client);
    const firstPreferred = await request(client,catalog,dateWithDefault);
    await asUser(admin);
    await confirmRequest(firstPreferred);
    await asUser(other);
    assert.ok(!(await serviceAvailability(graduation.service_id,dateWithDefault)).includes('same'));
    await assert.rejects(() => request(other,graduation,dateWithDefault), { code:'23P01',constraint:'regular_booking_capacity' });
    await asUser(admin);
    await setting(graduation.service_id,[owner,brother],owner);
    await asUser(other);
    assert.ok((await serviceAvailability(graduation.service_id,dateWithDefault)).includes('same'));
    const fallback = await request(other,graduation,dateWithDefault);
    await asUser(admin);
    await confirmRequest(fallback);
    await assert.rejects(() => db.query('select public.assign_booking_photographer($1,$2)',[fallback,owner]), { code:'23P01' });

    await db.exec('reset role');
    assert.equal((await savedAssignment(firstPreferred)).photographer_id, owner);
    assert.equal((await savedAssignment(fallback)).photographer_id, brother);
    const snapshot = await savedAssignment(firstPreferred);
    await asUser(admin);
    await db.query("update public.photographers set display_name='Edited Owner',is_active=false where id=$1",[owner]);
    await setting(catalog.service_id,[owner],owner);
    await asUser(client);
    assert.deepEqual(await serviceAvailability(catalog.service_id,dateWithInactiveDefault), []);
    await assert.rejects(() => request(client,catalog,dateWithInactiveDefault), { code:'23P01' });
    await asUser(admin);
    await setting(catalog.service_id,[owner,brother],owner);
    await asUser(client);
    await assert.rejects(() => request(client,catalog,dateWithInactiveDefault,'13:00'), { code:'23514' });
    const onlyActive = await request(client,catalog,dateWithInactiveDefault);
    await asUser(admin);
    await confirmRequest(onlyActive);
    await db.query('update public.photographers set is_active=true where id=$1',[owner]);
    const largeService = (await db.query("update public.services set service_category='large_event' where slug='wedding-photography' returning id")).rows[0].id;
    await assert.rejects(() => setting(largeService,[brother],brother), { code:'22023' });
    await db.exec('reset role');
    assert.deepEqual(await savedAssignment(firstPreferred),snapshot);
    assert.equal((await savedAssignment(onlyActive)).photographer_id,brother);
    const dateWithPending = await at(4);
    await asUser(admin);
    await setting(graduation.service_id,[owner],owner);
    await asUser(client);
    const flexible = await request(client,catalog,dateWithPending);
    await asUser(other);
    const needsOwner = await request(other,graduation,dateWithPending);
    await asUser(admin);
    await confirmRequest(flexible);
    await confirmRequest(needsOwner);
    await db.exec('reset role');
    assert.equal((await savedAssignment(flexible)).photographer_id,brother);
    assert.equal((await savedAssignment(needsOwner)).photographer_id,owner);

    const eventPackage = (await db.query("insert into public.packages(service_id,name,price) values($1,'Assignment settings event',1000) returning id as package_id, service_id",[largeService])).rows[0];
    const eventDate = await at(12);
    await asUser(client);
    const eventRequest = await request(client,eventPackage,eventDate,'14:00');
    await asUser(admin);
    await confirmRequest(eventRequest);
    await assert.rejects(() => db.query('select public.assign_booking_photographer($1,$2)',[eventRequest,owner]), { code:'22023' });
    await db.exec('reset role');
    assert.equal(await savedAssignment(eventRequest),undefined);
    assert.equal((await db.query('select count(*)::int as n from public.booking_event_member_reservations where booking_id=$1',[eventRequest])).rows[0].n,5);
    console.log('PASS: service eligibility on submission, default selection and fallback, inactive roster enforcement, administrator permissions, and unchanged confirmed assignments.');
    console.log('Offline bootstrap verification passed. Actual Supabase Auth/JWTs, Storage API, private Realtime connections, and devices still require staging tests.');
  } finally { await db.close(); }
}
main().catch((error) => {
  console.error(error.message);
  if (error.cause?.where) console.error(error.cause.where);
  if (error.where) console.error(error.where);
  process.exitCode = 1;
});
