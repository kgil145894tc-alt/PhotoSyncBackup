// Optional local PostgreSQL behavioral runner. No network, tokens, live project,
// app dependency, or Expo runtime is used. PGlite is supplied externally:
// MESSAGING_PGLITE_PATH=/absolute/path/to/pglite/dist/index.cjs node scripts/messaging-backend.verify.cjs
const fs = require('node:fs');
const path = require('node:path');
const runtimePath = process.env.MESSAGING_PGLITE_PATH || path.join(__dirname, '../node_modules/.cache/messaging-sql-runtime/package/dist/index.cjs');

async function main() {
  if (!fs.existsSync(runtimePath)) throw new Error('Supply MESSAGING_PGLITE_PATH pointing to an isolated @electric-sql/pglite runtime.');
  const { PGlite } = require(runtimePath);
  const db = new PGlite();
  try {
    // Minimal external Supabase schemas; PostgreSQL itself executes the actual
    // migration, definer grants, transactions, RPCs, triggers, and RLS policies.
    // auth.uid()/Realtime below are test doubles, not real restricted JWT tests.
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema realtime;
      grant usage on schema auth,realtime,public to authenticated,anon,service_role;
      create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);
      create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id) on delete cascade,not_after timestamptz);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid;
      $$;
      create function auth.jwt() returns jsonb language sql stable as $$
        select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb);
      $$;
      create table public.profiles(id uuid primary key references auth.users(id) on delete cascade,
        role text not null default 'client',full_name text,username text);
      create table public.bookings(id uuid primary key,client_id uuid references public.profiles(id));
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
    await db.exec(fs.readFileSync(path.join(__dirname, '../docs/supabase-push-notifications.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../docs/supabase-messaging.sql'), 'utf8'));
    // Installation is repeatable and preserves existing feature flags/data.
    await db.exec(fs.readFileSync(path.join(__dirname, '../docs/supabase-messaging.sql'), 'utf8'));
    const result = await db.exec(fs.readFileSync(path.join(__dirname, 'messaging-backend.verify.sql'), 'utf8'));
    console.log(result.at(-1).rows[0].result);
    await db.exec(`begin; do $$
      declare actor uuid:=gen_random_uuid(); booking uuid:=gen_random_uuid(); conversation uuid;
        send_id uuid:=gen_random_uuid(); accepted jsonb; retried jsonb;
      begin
        insert into auth.users(id) values(actor);
        insert into public.profiles(id,role) values(actor,'client');
        insert into public.bookings(id,client_id) values(booking,actor);
        update public.messaging_config set enabled=true,allow_all=true where id;
        perform set_config('request.jwt.claim.sub',actor::text,true);
        set local role authenticated;
        conversation:=public.get_or_create_my_conversation(booking);
        accepted:=public.send_messaging_message(conversation,send_id,'Historical booking',booking);
        reset role;
        delete from public.bookings where id=booking;
        set local role authenticated;
        retried:=public.send_messaging_message(conversation,send_id,'Historical booking',booking);
        if retried<>accepted then raise exception 'Booking deletion changed accepted retry payload.'; end if;
        begin perform public.send_messaging_message(conversation,gen_random_uuid(),'Deleted reference',booking);
          raise exception 'New send accepted deleted booking'; exception when insufficient_privilege then null; end;
        reset role;
      end; $$; rollback;`);
    console.log('PASS: deleting a booking preserves an accepted timeout-retry acknowledgment; new references to deleted bookings are denied.');
    console.log('Local PostgreSQL execution passed. Real Supabase JWT, concurrent connections, Realtime delivery, and device push still require staging.');
  } finally { await db.close(); }
}
main().catch((error) => { console.error(error.message); if (error.where) console.error(error.where); process.exitCode = 1; });
