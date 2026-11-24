// Isolated PostgreSQL attack/retest harness. No network or real customer data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const runtime = process.env.MESSAGING_PGLITE_PATH || path.join(root, 'node_modules/.cache/messaging-sql-runtime/package/dist/index.cjs');
const { PGlite } = require(runtime);
const { btree_gist } = require(path.join(path.dirname(runtime), 'contrib/btree_gist.cjs'));
const client = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const admin = '33333333-3333-4333-8333-333333333333';
const hardening = fs.readFileSync(path.join(root, 'docs/supabase-security-hardening.sql'), 'utf8');
async function main() {
  const db = new PGlite({ extensions: { btree_gist } });
  const asUser = async (id, role = 'authenticated') => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
    await db.exec(`set role ${role}`);
  };
  const denied = (sql, args = []) => assert.rejects(() => db.query(sql, args), e => ['42501','23514'].includes(e.code), sql);
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema storage; create schema realtime;
      grant usage on schema public,auth,storage,realtime to anon,authenticated,service_role;
      alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;
      create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);
      create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create function auth.jwt() returns jsonb language sql stable as $$select '{}'::jsonb$$;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
      alter table storage.objects enable row level security;
      create table realtime.messages(extension text,topic text,payload jsonb,event text);
      alter table realtime.messages enable row level security;
      create function realtime.topic() returns text language sql as $$select current_setting('realtime.topic',true)$$;
      create function realtime.send(payload jsonb,event text,topic text,private boolean) returns void language sql as $$select$$;`);
    for (const file of require('./staging-bootstrap.manifest.json').sql.filter(x => !x.endsWith('supabase-security-hardening.sql'))) {
      await db.exec(fs.readFileSync(path.join(root, file), 'utf8'));
    }
    for (const [id, username] of [[client,'client'],[other,'other'],[admin,'admin']]) {
      await db.query("insert into auth.users values($1,$2,jsonb_build_object('username',$3::text,'role','admin'))", [id,`${username}@example.test`,username]);
    }
    await db.query("update public.profiles set role='admin' where id=$1", [admin]);
    const catalog = (await db.query("select p.id,p.service_id from public.packages p join public.services s on s.id=p.service_id where s.slug='portrait-photography' limit 1")).rows[0];
    const insert = `insert into public.bookings(client_id,package_id,service_id,booking_date,start_time,end_time,status)
      values($1,$2,$3,(statement_timestamp() at time zone 'Asia/Manila')::date+$4::int,'10:00','12:00',$5) returning id`;
    const params = (day, status='pending') => [client,catalog.id,catalog.service_id,day,status];
    await asUser(client);
    await db.exec('begin');
    const forged = (await db.query(insert,params(30,'confirmed'))).rows[0];
    assert(forged.id, 'Baseline must reproduce self-approval');
    await db.exec('rollback');
    const booking = (await db.query(insert,params(31))).rows[0].id;
    await db.exec('begin');
    await db.query('update public.bookings set package_id=null where id=$1',[booking]);
    await db.query("insert into public.booking_status_history(booking_id,status,changed_by) values($1,'confirmed',$2)",[booking,client]);
    await db.query("select public.create_admin_booking_notification($1,'Admin approved this','Attacker-controlled official alert')",[booking]);
    await db.exec('rollback');
    await db.exec('reset role; grant execute on function public.get_email_for_username(text) to anon');
    await asUser('','anon');
    assert.equal((await db.query("select public.get_email_for_username('client') as email")).rows[0].email,'client@example.test');
    console.log('REPRODUCED: self-approved bookings, package tampering, forged status history/admin alerts, anonymous email lookup. All use synthetic data.');
    await db.exec('reset role');
    await db.exec(hardening);
    await db.exec(hardening);
    await asUser('','anon');
    for (const sql of ["select public.get_email_for_username('client')","select public.get_active_booking_slots(current_date,null)","select public.handle_new_user()"])
      await denied(sql);
    await asUser(client);
    await denied("select public.get_email_for_username('other')");
    await denied(insert,params(32,'confirmed'));
    await denied(insert,params(32,'completed'));
    await denied('update public.bookings set package_id=null where id=$1',[booking]);
    await denied("update public.bookings set status='cancelled',contact_email='spoof@example.test' where id=$1",[booking]);
    await denied("update public.bookings set status='expired' where id=$1",[booking]);
    await denied("insert into public.booking_status_history(booking_id,status,changed_by) values($1,'confirmed',$2)",[booking,client]);
    await denied("select public.create_admin_booking_notification($1,'Booking confirmed','spoof')",[booking]);
    await denied('update public.profiles set role=\'admin\' where id=$1',[client]);
    await denied("insert into public.notifications(user_id,booking_id,title,message) values($1,$2,'spoof','spoof')",[admin,booking]);
    await denied(insert,params(31)); // Direct overlap; no client-side checks.
    await denied(insert,params(0)); // Minimum notice.
    await denied(insert.replace("'10:00','12:00'","'10:00','10:01'"),params(33));
    await denied(insert.replace("'10:00','12:00'","'01:00','03:00'"),params(33));
    await denied(insert.replace("'10:00','12:00'","'21:00','23:50'"),params(33)); // Buffer cannot wrap midnight.
    await db.query("update public.bookings set booking_date=booking_date+1,status='pending' where id=$1",[booking]);
    await db.query("select public.create_admin_booking_notification($1,'Booking rescheduled','untrusted body')",[booking]);
    await db.query("select public.create_admin_booking_notification($1,'Booking rescheduled','another untrusted body')",[booking]);
    await db.query("update public.bookings set status='cancelled' where id=$1",[booking]);
    await db.query("insert into public.booking_status_history(booking_id,status,changed_by) values($1,'cancelled',$2)",[booking,client]);
    await asUser(other);
    assert.equal((await db.query('select count(*)::int n from public.bookings')).rows[0].n,0);
    assert.equal((await db.query('update public.bookings set status=\'pending\' where id=$1 returning id',[booking])).rows.length,0);
    await denied("select public.create_admin_booking_notification($1,'New booking request','spoof')",[booking]);
    await asUser(admin);
    const alerts=(await db.query('select title,message from public.notifications')).rows;
    assert.equal(alerts.length,1); assert.equal(alerts[0].title,'Booking rescheduled');
    assert(!alerts[0].message.includes('untrusted'));
    await db.query("update public.bookings set status='confirmed' where id=$1",[booking]);
    await asUser(client);
    await db.query("update public.bookings set booking_date=booking_date+1,status='pending' where id=$1",[booking]);
    await db.exec('reset role');
    await db.query(insert,params(-2)); // Trusted historical fixture.
    await asUser(client);
    assert.equal((await db.query('select public.expire_past_pending_bookings() n')).rows[0].n,1);
    await db.exec('reset role');
    const buckets=(await db.query('select file_size_limit,allowed_mime_types from storage.buckets')).rows;
    assert(buckets.every(b=>Number(b.file_size_limit)===8388608 && !b.allowed_mime_types.includes('text/html') && !b.allowed_mime_types.includes('image/svg+xml')));
    console.log('PASS: all reproduced bypasses denied; foreign-account access denied; normal submit/reschedule/cancel/admin approval/expiration still work; alert retries deduplicate; upload MIME/size limits configured; migration repeats safely.');
  } finally { await db.close(); }
}
main().catch(e=>{console.error(e.message); if(e.where)console.error(e.where);process.exitCode=1;});
