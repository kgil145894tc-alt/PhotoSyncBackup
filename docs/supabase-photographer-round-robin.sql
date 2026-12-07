begin;

alter table public.booking_photographer_assignments
  add column if not exists assignment_type text not null default 'manual'
  check (assignment_type in ('automatic', 'manual'));
grant select (assignment_type) on public.booking_photographer_assignments to authenticated;

create schema if not exists photographer_assignment_internal;
revoke all on schema photographer_assignment_internal from public, anon, authenticated, service_role;

create table if not exists photographer_assignment_internal.rotation (
  singleton boolean primary key default true check (singleton),
  last_photographer_id uuid
);
alter table photographer_assignment_internal.rotation enable row level security;
insert into photographer_assignment_internal.rotation (singleton) values (true)
on conflict (singleton) do nothing;

-- The caller holds the booking row lock. Automatic writers also serialize on the rotation row.
create or replace function photographer_assignment_internal.assign_next(
  booking public.bookings, admin_id uuid, backfill boolean
)
returns boolean language plpgsql security definer set search_path = pg_catalog
as $$
declare last_id uuid;
declare candidate record;
declare requested_range tsrange;
declare notice text;
begin
  if booking.status <> 'confirmed' or booking.booking_date is null
    or booking.start_time is null or booking.end_time is null
    or booking.start_time >= booking.end_time then
    return false;
  end if;

  if exists (select 1 from public.booking_photographer_assignments a
    where a.booking_id = booking.id and (backfill or a.released_at is null)) then
    return false;
  end if;

  select last_photographer_id into strict last_id
    from photographer_assignment_internal.rotation where singleton for update;
  requested_range := tsrange(booking.booking_date + booking.start_time,
    booking.booking_date + booking.end_time, '[)');

  for candidate in
    select p.id from public.photographers p
    where p.is_active and not exists (
      select 1 from public.booking_photographer_assignments a
      where a.photographer_id = p.id and a.booking_id <> booking.id
        and a.reserved_during && requested_range
    )
    order by (last_id is not null and p.id <= last_id), p.id
  loop
    begin
      -- The same save path validates active staff and protects the full reservation for both writers.
      if not photographer_assignment_internal.save_assignment(booking, candidate.id, 'automatic') then
        continue;
      end if;
    exception when exclusion_violation then
      -- A concurrent manual assignment may have reserved this photographer after the scan.
      continue;
    end;

    update photographer_assignment_internal.rotation
      set last_photographer_id = candidate.id where singleton;
    if backfill and admin_id is not null then
      notice := case when upper(requested_range) <= timezone('Asia/Manila', now())
        then 'A photographer assignment was recorded for a past booking.'
        else 'A photographer was automatically assigned to an existing confirmed booking.' end;
      insert into public.notifications (user_id, booking_id, title, message)
      values (admin_id, booking.id, 'New booking assignment recorded', notice);
    end if;
    return true;
  end loop;

  if not backfill and admin_id is not null then
    insert into public.notifications (user_id, booking_id, title, message)
    values (admin_id, booking.id, 'New booking needs a photographer',
      'No photographer was available. The booking is confirmed and awaiting assignment.');
  end if;
  return false;
end;
$$;

create or replace function photographer_assignment_internal.save_assignment(
  booking public.bookings, selected_id uuid, source text
)
returns boolean language plpgsql security definer set search_path = pg_catalog
as $$
declare selected_name text;
declare had_assignment boolean;
declare appointment_end timestamp;
declare notice text;
begin
  select p.display_name into selected_name from public.photographers p
    where p.id = selected_id and p.is_active for share;
  if not found then return false; end if;

  if exists (select 1 from public.booking_photographer_assignments a
    where a.booking_id = booking.id and a.photographer_id = selected_id and a.released_at is null) then
    return true;
  end if;

  select exists (select 1 from public.booking_photographer_assignments a
    where a.booking_id = booking.id and a.released_at is null) into had_assignment;
  appointment_end := booking.booking_date + booking.end_time;

  insert into public.booking_photographer_assignments
    (booking_id, photographer_id, photographer_name, reserved_during, released_at, assignment_type)
  values (booking.id, selected_id, selected_name,
    tsrange(booking.booking_date + booking.start_time, appointment_end, '[)'), null, source)
  on conflict (booking_id) do update set photographer_id = excluded.photographer_id,
    photographer_name = excluded.photographer_name, reserved_during = excluded.reserved_during,
    released_at = null, assignment_type = excluded.assignment_type;

  notice := case
    when appointment_end <= timezone('Asia/Manila', now()) then
      format('%s is now recorded as the photographer for your past booking.', selected_name)
    when had_assignment then format('Your booking photographer has been changed to %s.', selected_name)
    else format('%s has been assigned to your booking.', selected_name)
  end;
  insert into public.notifications (user_id, booking_id, title, message)
  values (booking.client_id, booking.id,
    case when had_assignment then 'Photographer changed' else 'Photographer assigned' end, notice);
  return true;
end;
$$;

create or replace function public.assign_booking_photographer(p_booking_id uuid, p_photographer_id uuid)
returns void language plpgsql security definer set search_path = pg_catalog
as $$
declare booking public.bookings%rowtype;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  select * into booking from public.bookings where id = p_booking_id for update;
  if not found or booking.status <> 'confirmed' or booking.booking_date is null
    or booking.start_time is null or booking.end_time is null or booking.start_time >= booking.end_time then
    raise exception 'Booking is not assignable' using errcode = '22023';
  end if;
  if not photographer_assignment_internal.save_assignment(booking, p_photographer_id, 'manual') then
    raise exception 'Photographer is not available' using errcode = '22023';
  end if;
end;
$$;

create or replace function photographer_assignment_internal.on_confirmation()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if coalesce(public.is_admin(), false) then
    perform photographer_assignment_internal.assign_next(new, auth.uid(), false);
  end if;
  return new;
end;
$$;

-- Runs only from the database owner. Lock eligible bookings before taking the shared rotation lock.
create or replace function photographer_assignment_internal.backfill_confirmed()
returns table (processed integer, assigned integer)
language plpgsql security definer set search_path = pg_catalog
as $$
declare candidate record;
declare admin_id uuid;
begin
  processed := 0;
  assigned := 0;
  for candidate in
    with eligible as materialized (
      select b as booking, h.changed_by as confirming_admin,
        coalesce(h.created_at, b.created_at) as confirmation_time, b.id
      from public.bookings b
      left join lateral (
        select history.created_at, history.changed_by from public.booking_status_history history
        where history.booking_id = b.id and history.status = 'confirmed'
        order by history.created_at desc, history.id desc limit 1
      ) h on true
      where b.status = 'confirmed' and not exists (
        select 1 from public.booking_photographer_assignments a where a.booking_id = b.id
      )
      order by coalesce(h.created_at, b.created_at), b.id
      for update of b skip locked
    )
    select * from eligible order by confirmation_time, id
  loop
    admin_id := candidate.confirming_admin;
    if admin_id is null or not coalesce(public.is_admin(admin_id), false) then
      select p.id into admin_id from public.profiles p where p.role = 'admin' order by p.id limit 1;
    end if;
    processed := processed + 1;
    if photographer_assignment_internal.assign_next(candidate.booking, admin_id, true) then
      assigned := assigned + 1;
    end if;
  end loop;
  return next;
end;
$$;

revoke all on all tables in schema photographer_assignment_internal from public, anon, authenticated, service_role;
revoke all on all functions in schema photographer_assignment_internal from public, anon, authenticated, service_role;

drop trigger if exists assign_photographer_on_confirmation on public.bookings;
create trigger assign_photographer_on_confirmation after update of status on public.bookings
  for each row when (old.status = 'pending' and new.status = 'confirmed')
  execute function photographer_assignment_internal.on_confirmation();

commit;
