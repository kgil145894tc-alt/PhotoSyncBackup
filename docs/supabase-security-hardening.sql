-- Apply after the schema and feature SQL. Safe to repeat; no historical data is rewritten.
begin;

-- Email/Google are now the supported sign-in methods. Username is display data.
revoke all on function public.get_email_for_username(text) from public,anon,authenticated;

-- Availability is an authenticated feature; Auth triggers are never RPC endpoints.
revoke execute on function public.is_admin(uuid),
  public.create_admin_booking_notification(uuid,text,text),
  public.get_active_booking_slots(date,uuid), public.mark_my_notification_read(uuid)
  from public, anon;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
grant execute on function public.is_admin(uuid),
  public.create_admin_booking_notification(uuid,text,text),
  public.get_active_booking_slots(date,uuid), public.mark_my_notification_read(uuid)
  to authenticated;

create or replace function public.guard_client_booking_write()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
declare
  actor uuid := auth.uid();
  duration integer; notice integer; buffer integer;
  hours text; parsed_hours text[];
  opens time := time '08:00'; closes time := time '17:00';
  studio_today date := (statement_timestamp() at time zone 'Asia/Manila')::date;
begin
  -- Check the caller's database role, not user-editable profile/JWT metadata.
  -- Trusted maintenance jobs retain their existing ability to manage old rows.
  if current_setting('role',true) not in ('anon','authenticated') then return new; end if;
  if actor is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if public.is_admin(actor) then return new; end if;
  if new.client_id is distinct from actor then
    raise exception 'You may only write your own bookings' using errcode='42501';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'pending' or new.rejection_reason is not null then
      raise exception 'New bookings require admin approval' using errcode='42501';
    end if;
    new.created_at := statement_timestamp();
  else
    -- Clients may reschedule, cancel, or expire; none of those actions changes
    -- the identity, package, contact information, or admin decision fields.
    if old.client_id is distinct from actor or
      (to_jsonb(new) - array['booking_date','start_time','end_time','status']) is distinct from
      (to_jsonb(old) - array['booking_date','start_time','end_time','status']) then
      raise exception 'Protected booking fields cannot be changed' using errcode='42501';
    end if;
    if new.status in ('cancelled','expired') then
      if old.status <> 'pending' or
        (new.booking_date,new.start_time,new.end_time) is distinct from (old.booking_date,old.start_time,old.end_time) or
        (new.status='expired' and old.booking_date+old.start_time >= (clock_timestamp() at time zone 'Asia/Manila')) then
        raise exception 'Invalid booking transition' using errcode='42501';
      end if;
      return new;
    end if;
    if new.status <> 'pending' or old.status not in ('pending','confirmed') then
      raise exception 'Only admins can approve or complete bookings' using errcode='42501';
    end if;
  end if;

  select s.duration_minutes, greatest(1,s.minimum_notice_days), greatest(0,s.buffer_minutes)
    into duration, notice, buffer
    from public.packages p join public.services s on s.id=p.service_id
    where p.id=new.package_id and s.id=new.service_id and p.is_active and s.is_active
      and p.archived_at is null and s.archived_at is null;
  if not found then raise exception 'Choose an active package belonging to this service' using errcode='23514'; end if;
  if new.start_time >= new.end_time or
    extract(epoch from (new.end_time-new.start_time))/60 < coalesce(duration,0) then
    raise exception 'The selected time must fit the service duration' using errcode='23514';
  end if;
  if new.booking_date < studio_today+notice then
    raise exception 'The selected date does not meet the service minimum notice' using errcode='23514';
  end if;

  -- Serialize client submissions on a date so direct/concurrent API calls
  -- cannot bypass the same availability rules enforced by the booking screen.
  perform pg_advisory_xact_lock(72614,new.booking_date-date '2000-01-01');
  if exists (select 1 from public.bookings b
    where b.id<>new.id and b.booking_date=new.booking_date and b.status in ('pending','confirmed')
      and new.booking_date+new.start_time - make_interval(mins=>buffer) < b.booking_date+b.end_time
      and new.booking_date+new.end_time + make_interval(mins=>buffer) > b.booking_date+b.start_time) or
    exists (select 1 from public.time_slots t
      where t.slot_date=new.booking_date and t.status='unavailable'
        and new.booking_date+new.start_time - make_interval(mins=>buffer) < t.slot_date+t.end_time
        and new.booking_date+new.end_time + make_interval(mins=>buffer) > t.slot_date+t.start_time) then
    raise exception 'That time is no longer available' using errcode='23514';
  end if;
  select business_hours into hours from public.studio_settings where id;
  parsed_hours := regexp_match(coalesce(hours,''),'([0-9]{1,2}:[0-9]{2} [AP]M)\s*-\s*([0-9]{1,2}:[0-9]{2} [AP]M)','i');
  if parsed_hours is not null then
    opens := parsed_hours[1]::time; closes := parsed_hours[2]::time;
  end if;
  if exists(select 1 from public.time_slots where slot_date=new.booking_date and status='available') then
    if not exists(select 1 from public.time_slots t where t.slot_date=new.booking_date and t.status='available'
      and new.start_time>=t.start_time and new.booking_date+new.end_time+make_interval(mins=>buffer)<=t.slot_date+t.end_time) then
      raise exception 'That time is outside studio availability' using errcode='23514';
    end if;
  elsif new.start_time<opens or new.booking_date+new.end_time+make_interval(mins=>buffer)>new.booking_date+closes then
    raise exception 'That time is outside studio working hours' using errcode='23514';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_client_booking_write() from public,anon,authenticated;
drop trigger if exists client_booking_write_guard on public.bookings;
create trigger client_booking_write_guard before insert or update on public.bookings
for each row execute function public.guard_client_booking_write();

-- A client cannot fabricate a confirmed/completed history entry.
drop policy if exists "Users can create status history for their own bookings" on public.booking_status_history;
create policy "Users can create status history for their own bookings"
on public.booking_status_history for insert to authenticated
with check (changed_by=auth.uid() and status in ('pending','cancelled','expired') and exists(
  select 1 from public.bookings b where b.id=booking_id and b.client_id=auth.uid() and b.status=booking_status_history.status
));

-- A data-modifying CTE shares its pre-update snapshot with the history policy.
-- Insert history in a subsequent statement so the policy sees 'expired'.
create or replace function public.expire_past_pending_bookings()
returns integer language plpgsql security invoker set search_path=pg_catalog
as $$
declare
  actor uuid:=auth.uid(); expired_at timestamptz:=clock_timestamp();
  studio_now timestamp:=expired_at at time zone 'Asia/Manila';
  expired record; expired_count integer:=0;
begin
  if actor is null then raise exception 'Authentication required' using errcode='42501'; end if;
  for expired in
    update public.bookings set status='expired' where status='pending'
      and (booking_date,start_time)<(studio_now::date,studio_now::time)
      and (client_id=actor or (select public.is_admin()))
      returning id,booking_date,start_time,end_time
  loop
    insert into public.booking_status_history(booking_id,status,changed_by,reason,metadata,created_at)
      values(expired.id,'expired',actor,'Booking request expired after the scheduled start time passed.',
        jsonb_build_object('bookingDate',expired.booking_date,'startTime',expired.start_time,
          'endTime',expired.end_time,'expiredAt',expired_at),expired_at);
    expired_count:=expired_count+1;
  end loop;
  return expired_count;
end;
$$;
revoke all on function public.expire_past_pending_bookings() from public,anon;
grant execute on function public.expire_past_pending_bookings() to authenticated;

-- Client notification text is untrusted. Generate official titles/bodies here,
-- validate the booking state, and deduplicate retries under the booking lock.
create or replace function public.create_admin_booking_notification(p_booking_id uuid,p_title text,p_message text)
returns void language plpgsql security definer set search_path=pg_catalog
as $$
declare b public.bookings; label text; package_name text; body text; canonical_title text;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  select * into b from public.bookings where id=p_booking_id and client_id=auth.uid() for update;
  if not found then raise exception 'Booking access denied' using errcode='42501'; end if;
  if p_title='New booking request' and b.status='pending' then canonical_title:='New booking request';
  elsif p_title='Booking rescheduled' and b.status='pending' then canonical_title:='Booking rescheduled';
  elsif p_title='Booking cancelled' and b.status='cancelled' then canonical_title:='Booking cancelled';
  else raise exception 'Invalid booking notification' using errcode='42501'; end if;
  select coalesce(b.contact_name,p.full_name,'A client') into label from public.profiles p where p.id=b.client_id;
  select name into package_name from public.packages where id=b.package_id;
  body := left(label,120)||' — '||coalesce(package_name,'booking')||' ('||b.booking_date::text||', '||b.start_time::text||').';
  insert into public.notifications(booking_id,title,message,user_id)
    select b.id,canonical_title,body,p.id from public.profiles p where p.role='admin'
      and not exists(select 1 from public.notifications n where n.user_id=p.id and n.booking_id=b.id
        and n.title=canonical_title and n.message=body);
end;
$$;
revoke all on function public.create_admin_booking_notification(uuid,text,text) from public,anon;
grant execute on function public.create_admin_booking_notification(uuid,text,text) to authenticated;
drop policy if exists "Clients can create admin booking notifications" on public.notifications;

-- Keep extension functions outside the exposed application schema.
create schema if not exists extensions;
alter extension btree_gist set schema extensions;

-- Public image buckets must not host HTML/SVG/executables or unlimited uploads.
update storage.buckets set
  file_size_limit=least(coalesce(file_size_limit,8388608),8388608),
  allowed_mime_types=array['image/jpeg','image/png','image/webp','image/avif','image/heic','image/heif']
where id in ('profile-images','service-images');
commit;
