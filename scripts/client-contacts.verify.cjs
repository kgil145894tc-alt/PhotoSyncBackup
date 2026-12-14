const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const runtime = process.env.MESSAGING_PGLITE_PATH ||
  path.join(__dirname, '../node_modules/.cache/messaging-sql-runtime/package/dist/index.cjs');
const { PGlite } = require(runtime);
const { btree_gist } = require(path.join(path.dirname(runtime), 'contrib/btree_gist.cjs'));
const sql = (name) => readFileSync(path.join(__dirname, '../docs', name), 'utf8');
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

test('historical clients import without Auth, keep private records, and link only to verified identities', async () => {
  const db = new PGlite({ extensions: { btree_gist } });
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      grant usage on schema public, auth to anon, authenticated;
      alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;
      create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb,raw_app_meta_data jsonb,
        email_confirmed_at timestamptz,confirmation_sent_at timestamptz,created_at timestamptz default now());
      create table auth.identities(user_id uuid references auth.users(id), provider text, identity_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid;
      $$;
    `);
    await db.exec(sql('supabase-schema.sql'));
    const addAuth = (n, email) => db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)",
      [id(n), email, JSON.stringify({ full_name: 'Account ' + n })]);
    const setIdentity = (n, email, provider = 'email', verified = false) => db.query(
      'insert into auth.identities values ($1,$2,$3)', [id(n), provider, JSON.stringify({ email, email_verified: verified })]);
    const confirm = async (n, email) => {
      await db.query("update auth.users set confirmation_sent_at=now()-interval '1 minute',email_confirmed_at=now() where id=$1", [id(n)]);
      await db.query('update auth.identities set identity_data=$2 where user_id=$1', [id(n), JSON.stringify({ email, email_verified: true })]);
    };
    const as = async (n, role = 'authenticated') => {
      await db.exec('reset role');
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [n ? id(n) : '']);
      await db.exec('set role ' + role);
    };
    const record = (email, full_name = 'Studio Client', username = '', phone = '') => ({ email, full_name, username, phone });
    const run = async (...rows) => (await db.query('select public.import_client_profiles($1) as result', [JSON.stringify(rows)])).rows[0].result;
    const list = async () => (await db.query('select * from public.list_client_records(0)')).rows;
    const contacts = async () => (await db.query('select email,auth_user_id from public.client_contacts order by email')).rows;
    await addAuth(1, 'admin@example.com');
    await addAuth(2, 'registered@example.com');
    await setIdentity(2, 'registered@example.com');
    await confirm(2, 'registered@example.com');
    await db.query("update public.profiles set role='admin' where id=$1", [id(1)]);
    await db.query("insert into public.bookings (id,client_id,booking_date,start_time,end_time) values($1,$2,current_date+5,'10:00','11:00')", [id(90),id(2)]);
    await db.exec(sql('supabase-client-import.sql'));
    await db.exec(sql('supabase-client-contacts.sql'));

    await as(null,'anon');
    await assert.rejects(() => list(), { code: '42501' });
    await as(2);
    await assert.rejects(() => run(record('a@example.com')), { code: '42501' });
    await assert.rejects(() => db.query("select public.update_client_record($1,'profile','Hacked','','')", [id(2)]), { code: '42501' });
    assert.deepEqual(await contacts(), []);

    await as(1);
    assert.deepEqual((await list()).map((row) => [row.email,row.account_status]), [['registered@example.com','registered']]);
    const first = await run(record(' HISTORICAL@example.com ', 'Historical Record', 'studio.old', '09171234567'),
      record('registered@example.com', 'Registered Studio Record'), record('admin@example.com'),
      record('double@example.com'),record('DOUBLE@example.com'),
      record('a@example.com','A','duplicate'), record('b@example.com','B','DUPLICATE'),
      record('bad-email'),record('missing@example.com',''));
    assert.deepEqual(first.map((row) => row.status), ['imported','imported','failed','failed','failed','failed','failed','failed','failed']);
    assert.match(first[2].reason,/Only client/);
    assert.match(first[3].reason,/Duplicate email/);
    assert.match(first[5].reason,/Duplicate username/);
    assert.match(first[7].reason,/Invalid email/);
    assert.match(first[8].reason,/required/);
    assert.deepEqual(await contacts(), [{ email:'historical@example.com',auth_user_id:null },
      { email:'registered@example.com',auth_user_id:id(2) }]);
    assert.equal((await run(record('historical@example.com','Historical Record')))[0].status, 'skipped');
    assert.equal((await run(record('historical@example.com','Historical Updated')))[0].status, 'updated');
    assert.match((await run(record('another@example.com','Duplicate','studio.old')))[0].reason,/already used/);
    const historic = (await list()).find((x) => x.email === 'historical@example.com');
    assert.equal(historic.account_status,'no_account');
    assert.equal(historic.phone,'09171234567');
    await db.query("select public.update_client_record($1,'contact','Edited Client','0202','historical@example.com')",[historic.id]);

    await db.exec('reset role');
    assert.equal((await db.query('select count(*)::int as n from auth.users')).rows[0].n, 2);
    await addAuth(3, 'historical@example.com');
    await setIdentity(3, 'historical@example.com', 'email', true);
    // A forged signup metadata value plus automatic confirmation is not proof.
    await db.query('update auth.users set email_confirmed_at=now() where id=$1',[id(3)]);
    assert.equal((await contacts())[0].auth_user_id,null);
    await confirm(3, 'historical@example.com');
    assert.equal((await contacts())[0].auth_user_id,id(3));
    await as(3);
    assert.deepEqual(await contacts(), []);
    await as(1);
    const after = await list();
    assert.equal(after.length,2);
    assert.equal(after.find((row) => row.id === historic.id).account_status,'registered');
    assert.equal(after.find((row) => row.id === historic.id).full_name,'Edited Client');
    await db.exec('reset role');
    assert.deepEqual((await db.query('select id, full_name from public.profiles where id=any($1::uuid[]) order by id', [[id(2),id(3)]])).rows,
      [{id:id(2),full_name:'Account 2'},{id:id(3),full_name:'Account 3'}]);
    assert.equal((await db.query('select client_id from public.bookings where id=$1',[id(90)])).rows[0].client_id,id(2));
    await assert.rejects(() => db.query("insert into public.client_contacts (email,full_name,auth_user_id) values('second@example.com','Second',$1)",[id(3)]), { code:'23505' });
    await db.exec(sql('supabase-client-management.sql'));
    const directory = async (page = 0, search = '') => (await db.query(
      'select public.get_client_directory_page($1,$2) as result', [page, search])).rows[0].result;
    const strict = async (...rows) => (await db.query('select public.import_registered_client_profiles($1) as result',
      [JSON.stringify(rows)])).rows[0].result;
    await as(null, 'anon');
    await assert.rejects(() => directory(), { code: '42501' });
    await as(2);
    await assert.rejects(() => directory(), { code: '42501' });
    await assert.rejects(() => strict(record('registered@example.com')), { code: '42501' });
    await as(1);
    const registeredOnly = await strict(record('registered@example.com','Updated Profile'), record('missing@example.com'), record('admin@example.com'));
    assert.deepEqual(registeredOnly.map((row) => row.status), ['updated','failed','failed']);
    assert.match(registeredOnly[1].reason,/No existing client authentication account/);
    assert.match(registeredOnly[2].reason,/Only client accounts/);
    await db.exec('reset role');
    assert.equal((await db.query('select full_name from public.profiles where id=$1',[id(2)])).rows[0].full_name,'Updated Profile');
    await as(1);
    assert.equal((await directory(0, 'HISTORICAL@')).rows[0].booking_profile_id, id(3));
    assert.equal((await directory(0, 'no match')).filteredTotal, 0);
    assert.equal((await directory(0, '%')).filteredTotal, 0);
    const filtered = await directory(99, 'updated profile');
    assert.equal(filtered.page, 0);
    assert.equal(filtered.total, 2);
    assert.equal(filtered.filteredTotal, 1);
    assert.equal(filtered.rows[0].booking_profile_id, id(2));
    assert.ok(filtered.rows[0].registered_at);
    await db.exec('reset role');
    await db.exec("insert into public.client_contacts(email,full_name) select x || '@directory.test','Directory Client ' || x from generate_series(1,51) x");
    await as(1);
    const firstPage = await directory(0, '@directory.test');
    const secondPage = await directory(1, '@directory.test');
    assert.equal(firstPage.rows.length, 50);
    assert.equal(secondPage.rows.length, 1);
    assert.equal(secondPage.total, 53);
    assert.equal(secondPage.filteredTotal, 51);
    assert.ok(!firstPage.rows.some((row) => row.id === secondPage.rows[0].id));
    assert.equal((await directory(999,'@directory.test')).page, 1);

    await db.exec('reset role');
    await db.exec(sql('supabase-client-directory-profile-ownership.sql'));
    await db.exec('grant select, update on public.profiles to authenticated');
    await as(2);
    await db.query("update public.profiles set full_name='Client Saved Name', phone='09171230000', username='client.saved' where id=$1", [id(2)]);
    await as(1);
    const currentProfile = await directory(0, 'client saved name');
    assert.deepEqual(currentProfile.rows.map(({ id: profileId, source, full_name, phone, username, booking_profile_id }) =>
      [profileId,source,full_name,phone,username,booking_profile_id]),
      [[id(2),'profile','Client Saved Name','09171230000','client.saved',id(2)]]);
    assert.equal((await directory(0, 'Updated Profile')).filteredTotal, 0);
    const linkedHistorical = await directory(0, 'historical@example.com');
    assert.deepEqual(linkedHistorical.rows.map((row) => [row.id,row.full_name,row.booking_profile_id]), [[id(3),'Account 3',id(3)]]);
    const edit = (recordId, source, address) => db.query(
      "select public.update_client_record($1,$2,'Studio Edited','0203',$3)", [recordId,source,address]);
    await assert.rejects(() => edit(id(2),'profile','registered@example.com'), {code:'22023'});
    await assert.rejects(() => edit(historic.id,'contact','historical@example.com'), {code:'22023'});
    const studioContact = (await directory(0,'51@directory.test')).rows[0];
    assert.equal(studioContact.account_status,'no_account');
    await edit(studioContact.id,'contact',studioContact.email);
    assert.equal((await directory(0,'51@directory.test')).rows[0].full_name,'Studio Edited');
    await as(2);
    await assert.rejects(() => edit(studioContact.id,'contact',studioContact.email), {code:'42501'});
  } finally {
    await db.close();
  }
});
