const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const runtime = process.env.MESSAGING_PGLITE_PATH ||
  path.join(__dirname, '../node_modules/.cache/messaging-sql-runtime/package/dist/index.cjs');
const { PGlite } = require(runtime);
const { btree_gist } = require(path.join(path.dirname(runtime), 'contrib/btree_gist.cjs'));
const migration = (name) => readFileSync(path.join(__dirname, '../docs', name), 'utf8');
const id = (number) => '00000000-0000-4000-8000-' + String(number).padStart(12, '0');

test('Only admins can import existing client Auth accounts and all rows are accounted for', async () => {
  const db = new PGlite({ extensions: { btree_gist } });
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      grant usage on schema public, auth to authenticated, anon;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
      create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb, raw_app_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
    `);
    await db.exec(migration('supabase-schema.sql'));
    await db.exec(migration('supabase-client-import.sql'));
    const addAuth = (number, email, trustedRole = null) => db.query(
      "insert into auth.users values ($1,$2,'{}',$3)", [id(number), email, JSON.stringify({ role: trustedRole })]);
    await addAuth(1, 'admin@example.com');
    await addAuth(2, 'client@example.com');
    await addAuth(3, 'new-profile@example.com');
    await addAuth(4, 'write-error@example.com');
    await addAuth(5, 'auth-admin@example.com', 'admin');
    await addAuth(6, 'after-error@example.com');
    await addAuth(7, 'ambiguous@example.com');
    await addAuth(8, 'AMBIGUOUS@example.com');
    await db.query("update public.profiles set role='admin', full_name='Admin before' where id=$1", [id(1)]);
    await db.query("update public.profiles set phone='+639171234567', username='old_client', avatar_url='saved' where id=$1", [id(2)]);
    await db.query('delete from public.profiles where id=any($1::uuid[])', [[id(3), id(5)]]);
    await db.exec(`
      create function public.test_block_client_write() returns trigger language plpgsql as $$
      begin
        if new.email = 'write-error@example.com' then raise exception 'Internal details must stay private'; end if;
        return new;
      end;
      $$;
      create trigger test_block_client_write before insert or update on public.profiles
        for each row execute function public.test_block_client_write();
    `);
    const authBefore = (await db.query('select * from auth.users order by id')).rows;
    const as = async (number, role = 'authenticated') => {
      await db.exec('reset role');
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [number ? id(number) : '']);
      await db.exec('set role ' + role);
    };
    const run = async (rows) => (await db.query('select public.import_client_profiles($1::jsonb) as results',
      [JSON.stringify(rows)])).rows[0].results;
    const values = (email, full_name = 'Imported Client', fields = {}) => ({ email, full_name, ...fields });

    await as(null, 'anon');
    await assert.rejects(() => run([]), { code: '42501' });
    await as(2);
    await assert.rejects(() => run([values('client@example.com')]), { code: '42501' });
    await assert.rejects(() => db.query('select id from auth.users'), { code: '42501' });

    await as(1);
    const result = await run([
      values('  CLIENT@EXAMPLE.COM  ', 'Updated Client', { phone: '', username: '' }),
      values('new-profile@example.com', 'New Client', { phone: '09171234567', username: 'New.Client' }),
      values('write-error@example.com'),
      values('after-error@example.com'),
      values('not-an-email'),
      values('missing@example.com', ''),
      values('no-auth@example.com'),
      values('admin@example.com'),
      values('auth-admin@example.com'),
      values('duplicate@example.com'),
      values('DUPLICATE@example.com'),
      values('ambiguous@example.com'),
      values('admin@example.net', 'Invalid override', { id: id(1), role: 'admin' }),
    ]);
    assert.deepEqual(result.map(({ status }) => status), ['updated', 'imported', 'failed', 'updated',
      'failed', 'failed', 'failed', 'failed', 'failed', 'failed', 'failed', 'failed', 'failed']);
    assert.deepEqual(result.slice(4).map(({ reason }) => reason), [
      'Invalid email address.', 'Email and full name are required.', 'No Supabase Auth account matches this email.',
      'Only client accounts can be imported.', 'Only client accounts can be imported.',
      'Duplicate email address in this file.', 'Duplicate email address in this file.',
      'More than one Auth account matches this email.', 'Only email, full_name, phone and username can be imported.',
    ]);
    assert.equal(result[2].reason, 'The database could not save this client profile.');
    assert.equal((await run([values('client@example.com', 'Updated Client')]))[0].status, 'skipped');
    assert.deepEqual(await run([values('client@example.com', 'Test', { username: 'NEW.CLIENT' })]),
      [{ status: 'failed', reason: 'This username is already used by another profile.' }]);
    await db.exec('reset role');
    assert.deepEqual((await db.query('select * from auth.users order by id')).rows, authBefore);
    assert.deepEqual((await db.query('select id,role,full_name,phone,username,avatar_url from public.profiles where id=any($1::uuid[]) order by id', [[id(2), id(3)]])).rows, [
      { id: id(2), role: 'client', full_name: 'Updated Client', phone: '+639171234567', username: 'old_client', avatar_url: 'saved' },
      { id: id(3), role: 'client', full_name: 'New Client', phone: '09171234567', username: 'new.client', avatar_url: null },
    ]);
    assert.deepEqual((await db.query("select role,full_name from public.profiles where id=$1", [id(1)])).rows,
      [{ role: 'admin', full_name: 'Admin before' }]);
    assert.equal((await db.query("select id from public.profiles where id=$1", [id(5)])).rows.length, 0);
  } finally {
    await db.close();
  }
});
