-- STAGING ONLY: owner connection, temporary disposable identities, rollback.
-- Executes actual RPC behavior under authenticated PostgreSQL role and RLS.
-- This is not proof of real JWT/auth session or multi-connection behavior.
begin;
do $$
declare
  client_a uuid:=gen_random_uuid(); client_b uuid:=gen_random_uuid();
  admin_a uuid:=gen_random_uuid(); admin_b uuid:=gen_random_uuid(); unenrolled uuid:=gen_random_uuid();
  conversation_a uuid; conversation_b uuid; send_id uuid:=gen_random_uuid();
  original jsonb; result jsonb; page jsonb; cursor bigint; job public.messaging_push_jobs;
  next_page jsonb; before_unread bigint; current_sequence bigint; index_value integer;
  plan jsonb; load_client uuid; seen uuid[]:='{}'; item jsonb;
begin
  if has_function_privilege('anon','public.get_my_messaging_capability()','execute') or
    has_function_privilege('authenticated','public.claim_messaging_push_jobs(integer)','execute') or
    has_function_privilege('authenticated','public.messaging_account_enabled(uuid)','execute') or
    has_table_privilege('authenticated','public.messaging_messages','insert') then
    raise exception 'Messaging grants expose privileged operations.';
  end if;
  insert into auth.users(id,email,raw_user_meta_data)
    select value,value::text||'@example.invalid','{}'::jsonb from unnest(array[client_a,client_b,admin_a,admin_b,unenrolled]) value;
  insert into public.profiles(id,role,full_name) values(client_a,'client','Fixture A'),(client_b,'client','Fixture B'),
    (admin_a,'admin','Fixture Admin A'),(admin_b,'admin','Fixture Admin B'),(unenrolled,'admin','Unenrolled')
    on conflict(id) do update set role=excluded.role,full_name=excluded.full_name;
  update public.messaging_config set enabled=false,realtime_enabled=false,push_enabled=false,allow_all=false where id;
  insert into public.messaging_allowlist(user_id) select unnest(array[client_a,client_b,admin_a,admin_b,unenrolled]);
  perform set_config('request.jwt.claim.sub',client_a::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',client_a,'role','authenticated')::text,true);
  set local role authenticated;
  if (public.get_my_messaging_capability()->>'enabled')::boolean then raise exception 'Disabled feature leaked capability.'; end if;
  begin perform public.get_or_create_my_conversation(); raise exception 'Disabled feature accepted creation.';
  exception when insufficient_privilege then null; end;
  reset role;
  perform public.enroll_messaging_admin(admin_a); perform public.enroll_messaging_admin(admin_b);
  update public.messaging_config set enabled=true where id;
  set local role authenticated;
  conversation_a:=public.get_or_create_my_conversation();
  if public.get_or_create_my_conversation()<>conversation_a then raise exception 'Multiple threads created.'; end if;
  original:=public.send_messaging_message(conversation_a,send_id,'Hello studio');
  if public.send_messaging_message(conversation_a,send_id,'Hello studio')<>original then raise exception 'Retry changed acknowledgment.'; end if;
  begin perform public.send_messaging_message(conversation_a,send_id,'Changed text'); raise exception 'Changed retry accepted.';
  exception when invalid_parameter_value then null; end;
  begin perform public.send_messaging_message(conversation_a,gen_random_uuid(),repeat('x',2001)); raise exception 'Oversized body accepted.';
  exception when invalid_parameter_value then null; end;
  begin perform public.send_messaging_message(conversation_a,gen_random_uuid(),'  '); raise exception 'Empty body accepted.';
  exception when invalid_parameter_value then null; end;
  begin perform public.send_messaging_message(conversation_a,gen_random_uuid(),'Booking',gen_random_uuid()); raise exception 'Foreign booking accepted.';
  exception when insufficient_privilege then null; end;
  reset role;
  if (select count(*) from public.messaging_push_jobs where message_id=(original->>'id')::uuid)<>2 then
    raise exception 'Retry duplicated push work or enrolled recipients are missing.';
  end if;
  if (select unread_count from public.messaging_participants where conversation_id=conversation_a and user_id=admin_a)<>1 then
    raise exception 'Retry duplicated unread count.';
  end if;
  perform set_config('request.jwt.claim.sub',client_b::text,true);
  set local role authenticated;
  conversation_b:=public.get_or_create_my_conversation();
  begin perform public.get_messaging_messages(conversation_a); raise exception 'Foreign history leaked.';
  exception when insufficient_privilege then null; end;
  if exists(select 1 from public.messaging_messages where conversation_id=conversation_a) then raise exception 'Direct SELECT bypassed RLS.'; end if;
  if exists(select 1 from public.messaging_conversations where id=conversation_a) then raise exception 'Conversation RLS leaked.'; end if;
  begin perform public.claim_messaging_push_jobs(); raise exception 'Client claimed trusted push work.';
  exception when insufficient_privilege then null; end;
  begin insert into public.messaging_messages(conversation_id,sender_id,client_send_id,sequence,body)
    values(conversation_b,client_b,gen_random_uuid(),1,'Forged'); raise exception 'Direct message insertion accepted.';
  exception when insufficient_privilege then null; end;
  reset role;

  perform set_config('request.jwt.claim.sub',admin_a::text,true);
  set local role authenticated;
  if public.get_my_messaging_unread_count()<>1 then raise exception 'Count-only unread summary incorrect.'; end if;
  perform public.mark_messaging_read(conversation_a,1);
  perform public.mark_messaging_read(conversation_a,0);
  if public.get_my_messaging_unread_count()<>0 then raise exception 'Read cursor moved backward.'; end if;
  begin perform public.mark_messaging_read(conversation_a,2); raise exception 'Future read accepted.';
  exception when invalid_parameter_value then null; end;
  reset role;
  if (select unread_count from public.messaging_participants where conversation_id=conversation_a and user_id=admin_b)<>1 then
    raise exception 'Reading marked another admin read.';
  end if;
  perform public.enroll_messaging_admin(admin_b);
  if (select unread_count from public.messaging_participants where conversation_id=conversation_a and user_id=admin_b)<>1 then
    raise exception 'Repeated admin enrollment reset unread state.';
  end if;
  update public.profiles set role='client' where id=admin_a;
  set local role authenticated;
  begin perform public.get_messaging_messages(conversation_a); raise exception 'Revoked admin retained history.';
  exception when insufficient_privilege then null; end;
  if exists(select 1 from public.messaging_messages) then raise exception 'Revoked admin bypassed direct RLS.'; end if;
  reset role;
  update public.profiles set role='admin' where id=admin_a;
  set local role authenticated;
  if (public.get_my_messaging_capability()->>'enabled')::boolean then raise exception 'Re-promoted admin regained access without enrollment.'; end if;
  reset role;
  perform public.enroll_messaging_admin(admin_a);
  perform set_config('request.jwt.claim.sub',unenrolled::text,true);
  set local role authenticated;
  if (public.get_my_messaging_capability()->>'enabled')::boolean then raise exception 'New admin auto-enrolled.'; end if;
  reset role;
  perform public.enroll_messaging_admin(unenrolled);
  set local role authenticated;
  if public.get_my_messaging_unread_count()<>0 then raise exception 'New admin received historical unread backlog.'; end if;
  if jsonb_array_length(public.get_messaging_messages(conversation_a)->'items')<>1 then raise exception 'Enrolled admin missing history.'; end if;
  reset role;

  -- Pagination is tested through real sends and authoritative RPCs, not SQL text.
  perform set_config('request.jwt.claim.sub',client_a::text,true);
  for index_value in 1..64 loop
    update public.messaging_rate_limits set window_started_at=clock_timestamp()-interval '2 minutes' where user_id=client_a;
    set local role authenticated;
    result:=public.send_messaging_message(conversation_a,gen_random_uuid(),'Fixture message '||index_value);
    reset role;
  end loop;
  set local role authenticated;
  page:=public.get_messaging_messages(conversation_a,p_limit:=9999);
  if jsonb_array_length(page->'items')<>30 or not (page->>'has_more')::boolean or
    (page->'items'->0->>'sequence')::bigint<>36 or (page->'items'->29->>'sequence')::bigint<>65 then
    raise exception 'Latest history is unbounded or out of order.';
  end if;
  cursor:=(page->>'next_cursor')::bigint;
  next_page:=public.get_messaging_messages(conversation_a,p_before_sequence:=cursor);
  if (next_page->'items'->0->>'sequence')::bigint<>6 or (next_page->'items'->29->>'sequence')::bigint<>35 then raise exception 'Older-page cursor skipped or repeated history.'; end if;
  page:=public.get_messaging_messages(conversation_a,p_after_sequence:=0);
  if (page->'items'->0->>'sequence')::bigint<>1 or (page->'items'->29->>'sequence')::bigint<>30 or page->>'next_cursor'<>'30' then raise exception 'Catch-up page incorrect.'; end if;
  result:=public.get_my_messaging_inbox();
  if jsonb_array_length(result->'items')<>1 or result->'items'->0->>'title'<>'PhotoSync Studio' then raise exception 'Client inbox leaked or title incorrect.'; end if;
  reset role;

  -- Representative history size; direct fixture seeds avoid spending many
  -- minutes on the production rate limit, while reads use the actual RPC.
  insert into public.messaging_messages(conversation_id,sender_id,client_send_id,sequence,body)
    select conversation_a,client_a,gen_random_uuid(),n,'Load fixture '||n from generate_series(66,10065) n;
  update public.messaging_conversations set latest_sequence=10065 where id=conversation_a;
  analyze public.messaging_messages;
  execute format('explain(format json) select id from public.messaging_messages where conversation_id=%L::uuid order by sequence desc limit 30',conversation_a) into plan;
  if plan::text not like '%Index%' then raise exception 'Recent-history query did not use an index with 10,000 fixture rows.'; end if;
  execute format('explain(format json) select id from public.messaging_messages where conversation_id=%L::uuid and sequence<5000 order by sequence desc limit 30',conversation_a) into plan;
  if plan::text not like '%Index%' then raise exception 'Older-history query did not use the cursor index.'; end if;
  set local role authenticated;
  page:=public.get_messaging_messages(conversation_a,p_limit:=9999);
  if jsonb_array_length(page->'items')<>30 or (page->'items'->0->>'sequence')::bigint<>10036 then raise exception 'Large remote history bypassed page budget.'; end if;
  reset role;

  -- More inbox rows than the page budget, including equal timestamps. Test
  -- opaque keyset cursor traversal without duplicate or missing conversations.
  for index_value in 1..35 loop
    load_client:=gen_random_uuid();
    insert into auth.users(id,email,raw_user_meta_data) values(load_client,load_client::text||'@example.invalid','{}');
    insert into public.profiles(id,role,full_name) values(load_client,'client','Inbox load fixture') on conflict(id) do nothing;
    insert into public.messaging_allowlist(user_id) values(load_client);
    perform set_config('request.jwt.claim.sub',load_client::text,true);
    set local role authenticated;
    perform public.get_or_create_my_conversation();
    reset role;
  end loop;
  perform set_config('request.jwt.claim.sub',admin_b::text,true);
  set local role authenticated;
  page:=public.get_my_messaging_inbox(p_limit:=9999);
  if jsonb_array_length(page->'items')<>30 or not (page->>'has_more')::boolean then raise exception 'Inbox page budget bypassed.'; end if;
  loop
    for item in select value from jsonb_array_elements(page->'items') loop
      if (item->>'id')::uuid=any(seen) then raise exception 'Inbox cursor repeated a row.'; end if;
      seen:=array_append(seen,(item->>'id')::uuid);
    end loop;
    exit when not (page->>'has_more')::boolean;
    page:=public.get_my_messaging_inbox(p_cursor:=page->>'next_cursor');
  end loop;
  if array_length(seen,1)<>37 then raise exception 'Inbox cursor skipped rows.'; end if;
  reset role;
  perform set_config('request.jwt.claim.sub',client_a::text,true);
  update public.messaging_rate_limits set send_count=30,window_started_at=clock_timestamp() where user_id=client_a;
  set local role authenticated;
  begin perform public.send_messaging_message(conversation_a,gen_random_uuid(),'Rate limit probe'); raise exception using errcode='22000',message='Rate limit was bypassed.';
  exception when raise_exception then
    if sqlerrm<>'Message rate limit reached. Please try again shortly.' then raise; end if;
  end;
  -- An accepted retry is free even after the rate limit is exhausted.
  if public.send_messaging_message(conversation_a,send_id,'Hello studio')<>original then raise exception 'Rate-limited retry changed result.'; end if;
  reset role;

  -- User/conversation authorization and current membership checks.
  update public.messaging_config set realtime_enabled=true where id;
  set local role authenticated;
  if not public.messaging_can_receive_topic('messaging:user:'||client_a::text) or
    public.messaging_can_receive_topic('messaging:user:'||client_b::text) or
    not public.messaging_can_receive_topic('messaging:conversation:'||conversation_a::text) or
    public.messaging_can_receive_topic('messaging:conversation:'||conversation_b::text) or
    public.messaging_can_receive_topic('messaging:conversation:------------------------------------') then raise exception 'Private topic authorization incorrect.'; end if;
  reset role;
  update public.messaging_config set realtime_enabled=false where id;
  if exists(select 1 from public.claim_messaging_push_jobs()) then raise exception 'Push-disabled worker claimed jobs.'; end if;
  update public.messaging_config set push_enabled=true where id;
  select * into job from public.claim_messaging_push_jobs(1);
  if job.id is null or job.claim_id is null then raise exception 'Durable push claim missing.'; end if;
  if public.checkpoint_messaging_push_job(job.id,gen_random_uuid(),'[]') then raise exception 'Stale worker checkpoint accepted.'; end if;
  if not public.checkpoint_messaging_push_job(job.id,job.claim_id,
    jsonb_build_array(jsonb_build_object('token','test-token','session_id',gen_random_uuid(),'state','accepted','ticket_id','test-ticket'))) then
    raise exception 'Current lease checkpoint rejected.';
  end if;
  perform public.finish_messaging_push_job(job.id,job.claim_id,'sent');
  if not exists(select 1 from public.messaging_push_jobs where id=job.id and phase='receipt' and status='queued'
    and next_attempt_at>clock_timestamp()+interval '14 minutes') then raise exception 'Tickets not scheduled for durable receipts.'; end if;
  if public.finish_messaging_push_job(job.id,job.claim_id,'complete') then raise exception 'Finished lease remained usable.'; end if;
  begin update public.messaging_messages set body='Tampered' where id=(original->>'id')::uuid; raise exception 'Accepted message edited.';
  exception when insufficient_privilege then null; end;
  -- Removing a studio account must not erase accepted answers or create
  -- missing sequence positions in a surviving client's conversation.
  perform set_config('request.jwt.claim.sub',admin_b::text,true);
  set local role authenticated;
  result:=public.send_messaging_message(conversation_a,gen_random_uuid(),'Accepted studio answer');
  reset role;
  delete from auth.users where id=admin_b;
  if not exists(select 1 from public.messaging_messages where id=(result->>'id')::uuid and sender_id=admin_b) then
    raise exception 'Studio account deletion erased accepted history.';
  end if;
  perform set_config('request.jwt.claim.sub',client_a::text,true);
  update public.messaging_config set enabled=false where id;
  set local role authenticated;
  begin perform public.send_messaging_message(conversation_a,send_id,'Hello studio'); raise exception 'Disabled server acknowledged a write.';
  exception when insufficient_privilege then null; end;
  reset role;
end;
$$;
rollback;
select 'PASS: disabled gates, enrollment, role/RLS isolation, retry idempotency, payload validation, 10,000-row indexed history, 37-thread inbox pagination, private unread state, rate limit, private topics, immutable text, push leases and receipts.' as result;
