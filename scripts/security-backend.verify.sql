-- Transaction-only live check using synthetic rows; no Auth emails or pushes.
begin;
do $$
declare
  actor uuid:=gen_random_uuid(); other_actor uuid:=gen_random_uuid();
  service uuid:=gen_random_uuid(); package uuid:=gen_random_uuid(); booking uuid:=gen_random_uuid();
  affected integer;
begin
  insert into auth.users(id,email,raw_user_meta_data) values
    (actor,'security-check-'||actor||'@example.invalid',jsonb_build_object('username','security_'||replace(actor::text,'-',''),'role','admin')),
    (other_actor,'security-check-'||other_actor||'@example.invalid','{}');
  if (select role from public.profiles where id=actor)<>'client' then raise exception 'Metadata privilege escalation'; end if;
  insert into public.services(id,name,duration_minutes,buffer_minutes,minimum_notice_days) values(service,'Security test fixture',60,0,1);
  insert into public.packages(id,service_id,name,price) values(package,service,'Security test fixture',1);
  insert into public.bookings(id,client_id,service_id,package_id,booking_date,start_time,end_time)
    values(booking,actor,service,package,(statement_timestamp() at time zone 'Asia/Manila')::date+500,'10:00','11:00');
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  set local role authenticated;
  begin
    insert into public.bookings(client_id,service_id,package_id,booking_date,start_time,end_time,status)
      values(actor,service,package,(statement_timestamp() at time zone 'Asia/Manila')::date+501,'10:00','11:00','confirmed');
    raise exception 'Self-approved booking accepted';
  exception when insufficient_privilege then null; end;
  begin
    update public.bookings set status='cancelled',package_id=null where id=booking;
    raise exception 'Protected booking tampering accepted';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.booking_status_history(booking_id,status,changed_by) values(booking,'confirmed',actor);
    raise exception 'Forged confirmation history accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.create_admin_booking_notification(booking,'Booking confirmed','Forged alert');
    raise exception 'Forged notification accepted';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',other_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',other_actor,'role','authenticated')::text,true);
  if exists(select 1 from public.bookings where id=booking) then raise exception 'Foreign booking disclosed'; end if;
  update public.bookings set status='cancelled' where id=booking;
  get diagnostics affected=row_count;
  if affected<>0 then raise exception 'Foreign booking updated'; end if;
  reset role;
  if has_function_privilege('anon','public.get_email_for_username(text)','execute') or
    has_function_privilege('authenticated','public.get_email_for_username(text)','execute') or
    has_function_privilege('anon','public.get_active_booking_slots(date,uuid)','execute') or
    has_function_privilege('authenticated','public.handle_new_user()','execute') then
    raise exception 'Privileged API function exposed';
  end if;
end;
$$;
select 'PASS: live grants, metadata role safety, self-approval, protected fields, fabricated history/alerts, and foreign-account isolation. Synthetic rows rolled back.' result;
rollback;
