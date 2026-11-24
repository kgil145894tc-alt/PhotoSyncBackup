-- Additive messaging migration. Apply to staging first; no booking policies change.
-- Requires profiles/bookings and docs/supabase-push-notifications.sql.
-- Every flag is OFF and the pilot allowlist is empty on first installation.
begin;

create table if not exists public.messaging_config (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  realtime_enabled boolean not null default false,
  push_enabled boolean not null default false,
  allow_all boolean not null default false
);
insert into public.messaging_config(id) values(true) on conflict do nothing;
create table if not exists public.messaging_allowlist (
  user_id uuid primary key references public.profiles(id) on delete cascade
);
-- Enrollment is a service operation, independent of the existing admin role.
-- A newly promoted admin receives no chat access until explicitly enrolled.
create table if not exists public.messaging_admins (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  enrolled_at timestamptz not null default now()
);
create table if not exists public.messaging_conversations (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null unique references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  latest_sequence bigint not null default 0 check (latest_sequence between 0 and 9007199254740991),
  last_message_preview text,
  last_message_at timestamptz
);
create table if not exists public.messaging_participants (
  conversation_id uuid not null references public.messaging_conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  read_sequence bigint not null default 0 check (read_sequence between 0 and 9007199254740991),
  unread_count bigint not null default 0 check (unread_count between 0 and 9007199254740991),
  sort_at timestamptz not null default now(),
  primary key(conversation_id,user_id)
);
create index if not exists messaging_participants_inbox_idx
  on public.messaging_participants(user_id,sort_at desc,conversation_id desc);
create table if not exists public.messaging_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.messaging_conversations(id) on delete cascade,
  -- Historical sender identity survives studio-account removal. The RPC derives
  -- it from the current authenticated profile; direct client inserts are denied.
  sender_id uuid not null,
  client_send_id uuid not null,
  sequence bigint not null check (sequence between 1 and 9007199254740991),
  body text not null check (char_length(body) between 1 and 2000 and char_length(btrim(body)) > 0),
  created_at timestamptz not null default clock_timestamp(),
  -- Preserve the accepted send payload if a booking is later deleted. New
  -- references are validated by the send RPC, and a historical link may expire.
  booking_id uuid,
  unique(sender_id,client_send_id),
  unique(conversation_id,sequence)
);
create table if not exists public.messaging_rate_limits (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  window_started_at timestamptz not null default clock_timestamp(),
  send_count integer not null default 0
);
create table if not exists public.messaging_push_jobs (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.messaging_messages(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  phase text not null default 'send' check (phase in ('send','receipt')),
  status text not null default 'queued' check (status in ('queued','processing','complete','skipped','failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  claim_id uuid,
  lease_until timestamptz,
  deliveries jsonb not null default '[]'::jsonb check (jsonb_typeof(deliveries)='array'),
  error_code text,
  unique(message_id,recipient_id)
);
create index if not exists messaging_push_jobs_due_idx
  on public.messaging_push_jobs(next_attempt_at,id) where status in ('queued','processing');

-- Private helpers: caller-supplied identities are never granted to app roles.
create or replace function public.messaging_account_enabled(p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.messaging_config c join public.profiles p on p.id=p_user_id
    where c.id and c.enabled and (p.role='client' or
      (p.role='admin' and exists(select 1 from public.messaging_admins a where a.user_id=p_user_id)))
      and (c.allow_all or exists(select 1 from public.messaging_allowlist a where a.user_id=p_user_id)));
$$;
create or replace function public.messaging_recipient_access(p_conversation_id uuid,p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.messaging_account_enabled(p_user_id) and exists(
    select 1 from public.messaging_participants m
    join public.messaging_conversations c on c.id=m.conversation_id
    join public.profiles p on p.id=m.user_id
    where m.conversation_id=p_conversation_id and m.user_id=p_user_id
      and ((p.role='client' and c.client_id=p_user_id) or
        (p.role='admin' and exists(select 1 from public.messaging_admins a where a.user_id=p_user_id))));
$$;
create or replace function public.messaging_can_access(p_conversation_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and public.messaging_recipient_access(p_conversation_id,auth.uid());
$$;
create or replace function public.get_my_messaging_capability()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('enabled',public.messaging_account_enabled(auth.uid()),
    'realtime_enabled',public.messaging_account_enabled(auth.uid()) and c.realtime_enabled,
    'push_enabled',public.messaging_account_enabled(auth.uid()) and c.push_enabled,
    'role',coalesce((select role from public.profiles where id=auth.uid()),'client'),
    'user_id',auth.uid(),'schema_version',1)
  from public.messaging_config c where c.id;
$$;

create or replace function public.enroll_messaging_admin(p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  perform 1 from public.messaging_config where id for update;
  perform 1 from public.profiles where id=p_user_id and role='admin' for share;
  if not found then raise exception using errcode='22023',message='A current admin is required.'; end if;
  insert into public.messaging_admins(user_id) values(p_user_id) on conflict do nothing;
  if not found then return; end if; -- Idempotent enrollment never resets reads.
  -- Lock each conversation in a stable order, matching send/read locking.
  for c in select id,latest_sequence,coalesce(last_message_at,created_at) as sort_at
    from public.messaging_conversations order by id for update loop
    insert into public.messaging_participants(conversation_id,user_id,read_sequence,sort_at)
      values(c.id,p_user_id,c.latest_sequence,c.sort_at) on conflict(conversation_id,user_id)
      do update set read_sequence=excluded.read_sequence,unread_count=0,sort_at=excluded.sort_at;
  end loop;
end;
$$;

create or replace function public.messaging_remove_revoked_admin()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Do not acquire the config row here: the profile UPDATE already holds a
  -- profile lock, while sends/enrollment lock config before the profile.
  delete from public.messaging_admins where user_id=new.id;
  delete from public.messaging_participants where user_id=new.id;
  return new;
end;
$$;
drop trigger if exists messaging_admin_role_revoked on public.profiles;
create trigger messaging_admin_role_revoked after update of role on public.profiles
  for each row when(old.role='admin' and new.role<>'admin')
  execute function public.messaging_remove_revoked_admin();
create or replace function public.remove_messaging_admin(p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.messaging_config where id for update;
  delete from public.messaging_admins where user_id=p_user_id;
  delete from public.messaging_participants where user_id=p_user_id;
end;
$$;

create or replace function public.get_my_messaging_unread_count()
returns bigint language plpgsql stable security definer set search_path = '' as $$
declare total bigint;
begin
  if not public.messaging_account_enabled(auth.uid()) then
    raise exception using errcode='42501',message='Messaging is unavailable.';
  end if;
  select coalesce(sum(unread_count),0) into total from public.messaging_participants
    where user_id=auth.uid() and public.messaging_can_access(conversation_id);
  return least(total,9007199254740991);
end;
$$;
-- Serializes admin enrollment with new-conversation membership creation.
-- Both operations hold this singleton row lock only for their transaction.
create or replace function public.get_or_create_my_conversation(p_booking_id uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid(); conversation uuid; c public.messaging_conversations;
begin
  perform 1 from public.messaging_config where id for update;
  perform 1 from public.profiles where id=actor and role='client' for share;
  if not found or not public.messaging_account_enabled(actor) then
    raise exception using errcode='42501',message='Messaging is unavailable.';
  end if;
  if p_booking_id is not null and not exists(select 1 from public.bookings where id=p_booking_id and client_id=actor) then
    raise exception using errcode='42501',message='Booking is unavailable.';
  end if;
  insert into public.messaging_conversations(client_id) values(actor) on conflict(client_id) do nothing;
  select * into c from public.messaging_conversations where client_id=actor for update;
  conversation := c.id;
  insert into public.messaging_participants(conversation_id,user_id,sort_at)
    values(conversation,actor,coalesce(c.last_message_at,c.created_at)) on conflict do nothing;
  insert into public.messaging_participants(conversation_id,user_id,read_sequence,sort_at)
    select conversation,a.user_id,c.latest_sequence,coalesce(c.last_message_at,c.created_at)
    from public.messaging_admins a join public.profiles p on p.id=a.user_id and p.role='admin'
    on conflict do nothing;
  return conversation;
end;
$$;

create or replace function public.get_my_messaging_inbox(p_limit integer default 30,p_cursor text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare lim integer := least(30,greatest(1,coalesce(p_limit,30))); boundary jsonb;
  boundary_at timestamptz; boundary_id uuid; result jsonb; more boolean; next_value text;
begin
  if not public.messaging_account_enabled(auth.uid()) then
    raise exception using errcode='42501',message='Messaging is unavailable.';
  end if;
  if p_cursor is not null then
    begin
      boundary := p_cursor::jsonb; boundary_at := (boundary->>'at')::timestamptz; boundary_id := (boundary->>'id')::uuid;
      if boundary_at is null or boundary_id is null then raise exception 'Missing cursor fields'; end if;
    exception when others then raise exception using errcode='22023',message='Invalid inbox cursor.'; end;
  end if;
  with candidates as not materialized (
    select m.conversation_id as id,c.client_id,
      case when p.role='admin' then coalesce(nullif(client.full_name,''),nullif(client.username,''),'Client') else 'PhotoSync Studio' end as title,
      c.last_message_preview,c.last_message_at,c.latest_sequence,m.unread_count,m.sort_at
    from public.messaging_participants m join public.messaging_conversations c on c.id=m.conversation_id
    join public.profiles p on p.id=m.user_id join public.profiles client on client.id=c.client_id
    where m.user_id=auth.uid() and public.messaging_can_access(c.id)
  ), page as materialized (
    (select * from candidates where boundary_at is null
      order by sort_at desc,id desc limit lim+1)
    union all
    (select * from candidates where boundary_at is not null
      and (sort_at,id)<(boundary_at,boundary_id)
      order by sort_at desc,id desc limit lim+1)
  ), selected as (select * from page order by sort_at desc,id desc limit lim)
  select coalesce(jsonb_agg(to_jsonb(selected)-'sort_at' order by sort_at desc,id desc),'[]'::jsonb),
    (select count(*)>lim from page),
    (select jsonb_build_object('at',sort_at,'id',id)::text from selected order by sort_at,id limit 1)
  into result,more,next_value from selected;
  return jsonb_build_object('items',result,'has_more',more,'next_cursor',case when more then next_value else null end);
end;
$$;

create or replace function public.get_messaging_messages(p_conversation_id uuid,p_limit integer default 30,
  p_before_sequence bigint default null,p_after_sequence bigint default null)
returns jsonb language plpgsql security definer set search_path = '' set plan_cache_mode = force_custom_plan as $$
declare lim integer := least(30,greatest(1,coalesce(p_limit,30))); result jsonb; more boolean; next_value text;
begin
  if not public.messaging_can_access(p_conversation_id) then
    raise exception using errcode='42501',message='Conversation is unavailable.';
  end if;
  if (p_before_sequence is not null and p_after_sequence is not null) or
    coalesce(p_before_sequence,0)<0 or coalesce(p_after_sequence,0)<0 or
    coalesce(p_before_sequence,0)>9007199254740991 or coalesce(p_after_sequence,0)>9007199254740991 then
    raise exception using errcode='22023',message='Invalid history boundary.';
  end if;
  with page as materialized (
    select * from public.messaging_messages where conversation_id=p_conversation_id
      and (p_before_sequence is null or sequence<p_before_sequence)
      and (p_after_sequence is null or sequence>p_after_sequence)
    order by case when p_after_sequence is not null then sequence end asc,
      case when p_after_sequence is null then sequence end desc limit lim+1
  ), selected as (
    select * from page order by case when p_after_sequence is not null then sequence end asc,
      case when p_after_sequence is null then sequence end desc limit lim
  )
  select coalesce(jsonb_agg(to_jsonb(selected) order by sequence),'[]'::jsonb),
    (select count(*)>lim from page),
    (case when p_after_sequence is not null then max(sequence) else min(sequence) end)::text
  into result,more,next_value from selected;
  return jsonb_build_object('items',result,'has_more',more,'next_cursor',case when more then next_value else null end);
end;
$$;

-- Hints contain identifiers only. Realtime access is cached until JWT refresh;
-- every authoritative read still verifies current permissions in PostgreSQL.
create or replace function public.messaging_emit_changed(p_conversation_id uuid,p_message_id uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare recipient record; hint jsonb := jsonb_build_object('conversation_id',p_conversation_id,'message_id',p_message_id);
begin
  if not exists(select 1 from public.messaging_config where id and enabled and realtime_enabled) then return; end if;
  begin
    perform realtime.send(hint,'changed','messaging:conversation:' || p_conversation_id::text,true);
    for recipient in select user_id from public.messaging_participants where conversation_id=p_conversation_id
      and public.messaging_recipient_access(p_conversation_id,user_id) loop
      perform realtime.send(hint,'changed','messaging:user:' || recipient.user_id::text,true);
    end loop;
  exception when others then
    -- Broadcast is an optimization. Its outage must not undo accepted text.
    raise warning 'Messaging change hint unavailable';
  end;
end;
$$;

create or replace function public.send_messaging_message(p_conversation_id uuid,p_client_send_id uuid,
  p_body text,p_booking_id uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid(); existing public.messaging_messages; saved public.messaging_messages;
  conversation public.messaging_conversations; throttle public.messaging_rate_limits;
begin
  perform 1 from public.messaging_config where id for share;
  perform 1 from public.profiles where id=actor for share;
  if not public.messaging_can_access(p_conversation_id) then
    raise exception using errcode='42501',message='Conversation is unavailable.';
  end if;
  if p_client_send_id is null or p_body is null or char_length(p_body)>2000 or char_length(btrim(p_body))=0 then
    raise exception using errcode='22023',message='Message must contain 1 to 2000 characters.';
  end if;
  -- The sender lock covers cross-conversation send-ID races and rate limits.
  insert into public.messaging_rate_limits(user_id) values(actor) on conflict do nothing;
  select * into throttle from public.messaging_rate_limits where user_id=actor for update;
  select * into existing from public.messaging_messages where sender_id=actor and client_send_id=p_client_send_id;
  if found then
    if existing.conversation_id<>p_conversation_id or existing.body<>p_body or existing.booking_id is distinct from p_booking_id then
      raise exception using errcode='22023',message='Send identifier was already used with a different payload.';
    end if;
    return to_jsonb(existing);
  end if;
  select * into conversation from public.messaging_conversations where id=p_conversation_id for update;
  if p_booking_id is not null and not exists(select 1 from public.bookings where id=p_booking_id and client_id=conversation.client_id) then
    raise exception using errcode='42501',message='Booking is unavailable.';
  end if;
  if throttle.window_started_at<=clock_timestamp()-interval '1 minute' then
    update public.messaging_rate_limits set window_started_at=clock_timestamp(),send_count=1 where user_id=actor;
  elsif throttle.send_count>=30 then
    raise exception using errcode='P0001',message='Message rate limit reached. Please try again shortly.';
  else
    update public.messaging_rate_limits set send_count=send_count+1 where user_id=actor;
  end if;
  if conversation.latest_sequence>=9007199254740991 then
    raise exception using errcode='22003',message='Conversation sequence limit reached.';
  end if;
  insert into public.messaging_messages(conversation_id,sender_id,client_send_id,sequence,body,booking_id)
    values(p_conversation_id,actor,p_client_send_id,conversation.latest_sequence+1,p_body,p_booking_id) returning * into saved;
  update public.messaging_conversations set latest_sequence=saved.sequence,
    last_message_preview=left(saved.body,140),last_message_at=saved.created_at where id=p_conversation_id;
  update public.messaging_participants set sort_at=saved.created_at,
    unread_count=unread_count+case when user_id<>actor then 1 else 0 end where conversation_id=p_conversation_id;
  -- Queue atomically even while push is disabled. A disabled worker claims no work.
  insert into public.messaging_push_jobs(message_id,recipient_id)
    select saved.id,m.user_id from public.messaging_participants m
    where m.conversation_id=p_conversation_id and m.user_id<>actor
      and public.messaging_recipient_access(p_conversation_id,m.user_id) on conflict do nothing;
  perform public.messaging_emit_changed(p_conversation_id,saved.id);
  return to_jsonb(saved);
end;
$$;

create or replace function public.mark_messaging_read(p_conversation_id uuid,p_sequence bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
declare latest bigint; prior bigint; target bigint;
begin
  if not public.messaging_can_access(p_conversation_id) then
    raise exception using errcode='42501',message='Conversation is unavailable.';
  end if;
  select latest_sequence into latest from public.messaging_conversations where id=p_conversation_id for update;
  if p_sequence is null or p_sequence<0 or p_sequence>latest then
    raise exception using errcode='22023',message='Invalid read position.';
  end if;
  select read_sequence into prior from public.messaging_participants
    where conversation_id=p_conversation_id and user_id=auth.uid() for update;
  target := greatest(prior,p_sequence);
  update public.messaging_participants set read_sequence=target,
    unread_count=(select count(*) from public.messaging_messages where conversation_id=p_conversation_id
      and sequence>target and sender_id<>auth.uid())
    where conversation_id=p_conversation_id and user_id=auth.uid();
  -- A read hint belongs only to this user's summary channel.
  if exists(select 1 from public.messaging_config where id and realtime_enabled) then
    begin perform realtime.send(jsonb_build_object('conversation_id',p_conversation_id),'changed','messaging:user:' || auth.uid()::text,true);
    exception when others then raise warning 'Messaging read hint unavailable'; end;
  end if;
  return true;
end;
$$;

-- No app role receives direct write grants; server messages cannot be edited.
-- Deletion remains a service operation for account deletion/retention only.
create or replace function public.messaging_reject_message_update()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception using errcode='42501',message='Accepted messages are immutable.';
end;
$$;
drop trigger if exists messaging_message_immutable on public.messaging_messages;
create trigger messaging_message_immutable before update on public.messaging_messages
  for each row execute function public.messaging_reject_message_update();

-- Trusted queue API. Lease IDs fence late workers; SKIP LOCKED supports multiple
-- invocations without claiming the same job. Per-device checkpoints avoid
-- resending accepted tickets after partial provider failures.
create or replace function public.claim_messaging_push_jobs(p_limit integer default 5)
returns setof public.messaging_push_jobs language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select 1 from public.messaging_config where id and enabled and push_enabled) then return; end if;
  -- Claims count attempts before network work, so a repeatedly crashing worker
  -- cannot retry forever. Preserve accepted tickets for their receipt phase.
  update public.messaging_push_jobs j set
    phase=case when j.phase='send' and exists(select 1 from jsonb_array_elements(j.deliveries) d where d->>'state'='accepted') then 'receipt' else j.phase end,
    status=case when j.phase='send' and exists(select 1 from jsonb_array_elements(j.deliveries) d where d->>'state'='accepted') then 'queued' else 'failed' end,
    attempts=0,next_attempt_at=clock_timestamp()+interval '15 minutes',claim_id=null,lease_until=null,error_code='WorkerAttemptLimit'
    where j.status='processing' and j.lease_until<clock_timestamp() and j.attempts>=8;
  return query with due as (
    select id from public.messaging_push_jobs where next_attempt_at<=clock_timestamp()
      and (status='queued' or (status='processing' and lease_until<clock_timestamp()))
    order by next_attempt_at,id for update skip locked limit least(5,greatest(1,coalesce(p_limit,5)))
  ) update public.messaging_push_jobs j set status='processing',attempts=j.attempts+1,claim_id=gen_random_uuid(),
    lease_until=clock_timestamp()+interval '2 minutes' from due where j.id=due.id returning j.*;
end;
$$;
create or replace function public.get_messaging_push_context(p_job_id uuid,p_claim_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('message_id',m.id,'conversation_id',m.conversation_id,
    'user_id',j.recipient_id,'role',p.role,
    'allowed',public.messaging_recipient_access(m.conversation_id,j.recipient_id) and m.sender_id<>j.recipient_id,
    'enabled',exists(select 1 from public.messaging_config where id and enabled and push_enabled))
  from public.messaging_push_jobs j join public.messaging_messages m on m.id=j.message_id
    join public.profiles p on p.id=j.recipient_id
  where j.id=p_job_id and j.claim_id=p_claim_id and j.status='processing' and j.lease_until>clock_timestamp();
$$;
create or replace function public.checkpoint_messaging_push_job(p_job_id uuid,p_claim_id uuid,p_deliveries jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare recipient uuid;
begin
  if jsonb_typeof(p_deliveries)<>'array' or jsonb_array_length(p_deliveries)>1000 then
    raise exception using errcode='22023',message='Invalid delivery checkpoint.';
  end if;
  update public.messaging_push_jobs set deliveries=p_deliveries,lease_until=clock_timestamp()+interval '2 minutes'
    where id=p_job_id and claim_id=p_claim_id and status='processing' and lease_until>clock_timestamp()
    returning recipient_id into recipient;
  if not found then return false; end if;
  delete from public.push_tokens t using jsonb_array_elements(p_deliveries) d
    where t.user_id=recipient and t.expo_push_token=d->>'token' and t.session_id::text=d->>'session_id'
      and d->>'error_code'='DeviceNotRegistered';
  return true;
end;
$$;
create or replace function public.finish_messaging_push_job(p_job_id uuid,p_claim_id uuid,p_outcome text,p_error_code text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare job public.messaging_push_jobs; has_accepted boolean; next_phase text; next_status text;
  next_attempts integer; delay_seconds double precision;
begin
  select * into job from public.messaging_push_jobs where id=p_job_id and claim_id=p_claim_id
    and status='processing' and lease_until>clock_timestamp() for update;
  if not found then return false; end if;
  if p_outcome not in ('sent','retry','continue','complete','skip','pause') then
    raise exception using errcode='22023',message='Invalid delivery outcome.';
  end if;
  has_accepted := exists(select 1 from jsonb_array_elements(job.deliveries) d where d->>'state'='accepted');
  next_phase := job.phase; next_attempts := job.attempts; next_status := 'queued';
  delay_seconds := least(3600,30*power(2,least(next_attempts,7)))+random()*15;
  if p_outcome='continue' then next_attempts:=greatest(0,job.attempts-1); delay_seconds:=1;
  elsif p_outcome='pause' then next_attempts:=greatest(0,job.attempts-1); delay_seconds:=60;
  elsif p_outcome='skip' then next_status:='skipped';
  elsif p_outcome='complete' then next_status:='complete';
  elsif p_outcome='sent' or (p_outcome='retry' and next_attempts>=8 and job.phase='send' and has_accepted) then
    if has_accepted then next_phase:='receipt'; next_attempts:=0; delay_seconds:=900;
    else next_status:='complete'; end if;
  elsif next_attempts>=8 then next_status:='failed'; end if;
  if p_outcome='retry' and job.attempts>=8 then
    update public.messaging_push_jobs set deliveries=(
      select coalesce(jsonb_agg(case when d->>'state'='retry' or (job.phase='receipt' and d->>'state'='accepted')
        then d || jsonb_build_object('state','failed','error_code',coalesce(d->>'error_code','AttemptLimit')) else d end),'[]'::jsonb)
      from jsonb_array_elements(job.deliveries) d) where id=p_job_id;
  end if;
  update public.messaging_push_jobs set phase=next_phase,status=next_status,attempts=next_attempts,
    next_attempt_at=clock_timestamp()+make_interval(secs=>delay_seconds),claim_id=null,lease_until=null,
    error_code=left(p_error_code,80) where id=p_job_id;
  return true;
end;
$$;

create or replace function public.messaging_can_receive_topic(p_topic text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare conversation uuid;
begin
  if auth.uid() is null or not public.messaging_account_enabled(auth.uid()) or not exists(
    select 1 from public.messaging_config where id and realtime_enabled) then return false; end if;
  if p_topic='messaging:user:' || auth.uid()::text then return true; end if;
  if p_topic !~ '^messaging:conversation:[0-9a-fA-F-]{36}$' then return false; end if;
  begin conversation:=substring(p_topic from 24)::uuid; exception when invalid_text_representation then return false; end;
  return public.messaging_can_access(conversation);
end;
$$;

-- Enforce RLS even on otherwise non-queryable config/queue tables.
alter table public.messaging_config enable row level security;
alter table public.messaging_allowlist enable row level security;
alter table public.messaging_admins enable row level security;
alter table public.messaging_conversations enable row level security;
alter table public.messaging_participants enable row level security;
alter table public.messaging_messages enable row level security;
alter table public.messaging_rate_limits enable row level security;
alter table public.messaging_push_jobs enable row level security;
revoke all on public.messaging_config,public.messaging_allowlist,public.messaging_admins,
  public.messaging_conversations,public.messaging_participants,public.messaging_messages,
  public.messaging_rate_limits,public.messaging_push_jobs from public,anon,authenticated;
grant select on public.messaging_conversations,public.messaging_participants,public.messaging_messages to authenticated;
grant all on public.messaging_config,public.messaging_allowlist,public.messaging_admins,
  public.messaging_conversations,public.messaging_participants,public.messaging_messages,
  public.messaging_rate_limits,public.messaging_push_jobs to service_role;
drop policy if exists messaging_conversation_read on public.messaging_conversations;
create policy messaging_conversation_read on public.messaging_conversations for select to authenticated
  using (public.messaging_can_access(id));
drop policy if exists messaging_participant_read on public.messaging_participants;
create policy messaging_participant_read on public.messaging_participants for select to authenticated
  using (user_id=(select auth.uid()) and public.messaging_can_access(conversation_id));
drop policy if exists messaging_message_read on public.messaging_messages;
create policy messaging_message_read on public.messaging_messages for select to authenticated
  using (public.messaging_can_access(conversation_id));
-- Do NOT ALTER realtime.messages: Supabase owns its already-enabled RLS.
drop policy if exists photosync_messaging_broadcast_read on realtime.messages;
create policy photosync_messaging_broadcast_read on realtime.messages for select to authenticated
  using (extension='broadcast' and public.messaging_can_receive_topic((select realtime.topic())));
-- No INSERT policy is added: clients cannot publish trusted change hints.

-- Explicit grants avoid PostgreSQL's default PUBLIC EXECUTE on definers.
revoke all on function public.messaging_account_enabled(uuid),public.messaging_recipient_access(uuid,uuid),
  public.messaging_emit_changed(uuid,uuid),public.enroll_messaging_admin(uuid),public.remove_messaging_admin(uuid),
  public.claim_messaging_push_jobs(integer),public.get_messaging_push_context(uuid,uuid),
  public.checkpoint_messaging_push_job(uuid,uuid,jsonb),public.finish_messaging_push_job(uuid,uuid,text,text),
  public.messaging_reject_message_update(),public.messaging_remove_revoked_admin() from public,anon,authenticated;
revoke all on function public.get_my_messaging_capability(),public.messaging_can_access(uuid),
  public.get_my_messaging_unread_count(),
  public.get_or_create_my_conversation(uuid),public.get_my_messaging_inbox(integer,text),
  public.get_messaging_messages(uuid,integer,bigint,bigint),public.send_messaging_message(uuid,uuid,text,uuid),
  public.mark_messaging_read(uuid,bigint),public.messaging_can_receive_topic(text) from public,anon;
grant execute on function public.get_my_messaging_capability(),public.messaging_can_access(uuid),
  public.get_my_messaging_unread_count(),
  public.get_or_create_my_conversation(uuid),public.get_my_messaging_inbox(integer,text),
  public.get_messaging_messages(uuid,integer,bigint,bigint),public.send_messaging_message(uuid,uuid,text,uuid),
  public.mark_messaging_read(uuid,bigint),public.messaging_can_receive_topic(text) to authenticated;
grant execute on function public.enroll_messaging_admin(uuid),public.remove_messaging_admin(uuid),
  public.claim_messaging_push_jobs(integer),public.get_messaging_push_context(uuid,uuid),
  public.checkpoint_messaging_push_job(uuid,uuid,jsonb),public.finish_messaging_push_job(uuid,uuid,text,text) to service_role;

commit;

-- Staging/pilot setup (execute separately as a trusted operator):
-- insert into messaging_allowlist(user_id) values('<client>'),('<admin>');
-- select enroll_messaging_admin('<admin>');
-- update messaging_config set enabled=true where id; -- realtime/push stay off
-- Later, enable realtime only after checking that unrelated realtime.messages
-- policies cannot authorize messaging:* topics and public channel access is off.
-- A profile-role trigger removes enrollment on admin revocation. For removing
-- chat access while keeping the admin role, call remove_messaging_admin(user_id).
