begin;

create or replace function photographer_assignment_internal.booking_window(
  booking public.bookings
) returns tsrange language sql stable set search_path = pg_catalog
as $$
  select tsrange(booking.booking_date + booking.start_time - margin,
                 booking.booking_date + booking.end_time + margin, '[)')
  from (select make_interval(mins => greatest(0, coalesce(
    (select s.buffer_minutes from public.services s where s.id = booking.service_id), 0))) as margin) buffer;
$$;

create or replace function photographer_assignment_internal.regular_capacity_available(
  p_date date, requested tsrange, excluded uuid
) returns boolean language sql volatile set search_path = pg_catalog
as $$
  with conflicts as (
    select b.service_category, p.id as photographer_id
    from public.bookings b
    left join public.booking_photographer_assignments a
      on b.status = 'confirmed' and a.booking_id = b.id and a.reserved_during is not null
    left join public.photographers p on p.id = a.photographer_id and p.is_active
    where b.booking_date = p_date and b.id is distinct from excluded
      and b.status in ('pending', 'confirmed')
      and requested && photographer_assignment_internal.booking_window(b)
  )
  select not exists (select from conflicts where service_category is distinct from 'regular')
    and (select count(distinct photographer_id) + count(*) filter (where photographer_id is null)
         from conflicts) < least(2, (select count(*) from public.photographers where is_active));
$$;

create or replace function public.get_regular_booking_availability(
  p_booking_date date, p_windows jsonb, p_buffer_minutes integer, p_excluded_booking_id uuid default null
) returns text[] language plpgsql security definer set search_path = pg_catalog
as $$
declare margin interval;
begin
  if auth.uid() is null or (p_excluded_booking_id is not null and not exists (
    select from public.bookings b where b.id = p_excluded_booking_id
      and (b.client_id = auth.uid() or public.is_admin())
  )) then raise exception 'Booking access required' using errcode = '42501'; end if;
  if jsonb_array_length(p_windows) > 100 then raise exception 'Too many time options' using errcode = '22023'; end if;
  margin := make_interval(mins => least(1440, greatest(0, p_buffer_minutes)));
  return array(
    select w.id from jsonb_to_recordset(p_windows) as w(id text, start_time time, end_time time)
    where case when w.start_time < w.end_time and w.end_time - w.start_time <= interval '2 hours'
      then photographer_assignment_internal.regular_capacity_available(p_booking_date,
        tsrange(p_booking_date + w.start_time - margin, p_booking_date + w.end_time + margin, '[)'),
        p_excluded_booking_id)
      else false end
  );
end;
$$;

create or replace function photographer_assignment_internal.guard_booking_capacity()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
declare requested tsrange;
begin
  if new.status not in ('pending', 'confirmed') then return new; end if;
  if tg_op = 'UPDATE' then
    if (old.booking_date, old.start_time, old.end_time, old.service_category)
      is not distinct from (new.booking_date, new.start_time, new.end_time, new.service_category)
      and old.status = new.status then
      return new;
    end if;
  end if;
  -- Match the advisory lock used by the existing client scheduling guard.
  perform pg_advisory_xact_lock(72614, new.booking_date - date '2000-01-01');
  -- A same-time confirmation already holds its place as a pending request.
  if tg_op = 'UPDATE' and new.service_category = 'regular'
    and old.status = 'pending' and new.status = 'confirmed'
    and (old.booking_date, old.start_time, old.end_time, old.service_category)
      is not distinct from (new.booking_date, new.start_time, new.end_time, new.service_category) then
    return new;
  end if;
  requested := photographer_assignment_internal.booking_window(new);
  if new.service_category = 'regular' then
    if not photographer_assignment_internal.regular_capacity_available(new.booking_date, requested, new.id) then
      raise exception 'Both regular booking places are unavailable for this time. Please choose another time.'
        using errcode = '23P01', constraint = 'regular_booking_capacity';
    end if;
  elsif exists (select from public.bookings b
    where b.booking_date = new.booking_date and b.id <> new.id and b.status in ('pending', 'confirmed')
      and requested && photographer_assignment_internal.booking_window(b)) then
    raise exception 'That time overlaps another booking' using errcode = '23P01';
  end if;
  return new;
end;
$$;

-- The client write guard still verifies identity, service duration, and calendar closures.
-- Move its booking-overlap check to the category-aware trigger, which sees the saved snapshot.
do $$
declare definition text := pg_get_functiondef('public.guard_client_booking_write()'::regprocedure);
declare old_start text := 'if exists (select 1 from public.bookings b';
declare old_end text := 'exists (select 1 from public.time_slots t';
begin
  if strpos(definition, 'if ' || old_end) > 0 then return; end if;
  if strpos(definition, old_start) = 0 or strpos(definition, old_end) <= strpos(definition, old_start) then
    raise exception 'Booking availability guard differs from the expected definition';
  end if;
  execute substring(definition for strpos(definition, old_start) - 1) || 'if '
    || substring(definition from strpos(definition, old_end));
end;
$$;

alter table public.bookings drop constraint if exists no_overlapping_confirmed_bookings;
alter table public.bookings add constraint no_overlapping_confirmed_bookings
  exclude using gist (tsrange(booking_date + start_time, booking_date + end_time, '[)') with &&)
  where (status = 'confirmed' and service_category is distinct from 'regular');
drop index if exists public.bookings_active_slot_key;
create unique index bookings_active_slot_key on public.bookings (booking_date, start_time, end_time)
  where status in ('pending', 'confirmed') and service_category is distinct from 'regular';
create unique index if not exists bookings_regular_client_slot_key on public.bookings (client_id, booking_date, start_time, end_time)
  where status in ('pending', 'confirmed') and service_category = 'regular';
drop trigger if exists zz_guard_booking_capacity on public.bookings;
create trigger zz_guard_booking_capacity before insert or update on public.bookings
  for each row execute function photographer_assignment_internal.guard_booking_capacity();

create or replace function photographer_assignment_internal.guard_regular_photographer_buffer()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
declare booking public.bookings%rowtype;
begin
  if new.reserved_during is null then return new; end if;
  select * into strict booking from public.bookings b where b.id = new.booking_id;
  if booking.service_category is distinct from 'regular' then return new; end if;
  perform pg_advisory_xact_lock(72614, booking.booking_date - date '2000-01-01');
  if exists (select from public.booking_photographer_assignments a join public.bookings b on b.id = a.booking_id
    where b.booking_date = booking.booking_date and a.booking_id <> new.booking_id
      and a.photographer_id = new.photographer_id and a.reserved_during is not null
      and photographer_assignment_internal.booking_window(b) && photographer_assignment_internal.booking_window(booking)) then
    raise exception 'Photographer is unavailable for the booking or its preparation time'
      using errcode = '23P01', constraint = 'photographer_assignment_no_overlap';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_regular_photographer_buffer on public.booking_photographer_assignments;
create trigger guard_regular_photographer_buffer before insert or update of photographer_id, reserved_during
  on public.booking_photographer_assignments for each row
  execute function photographer_assignment_internal.guard_regular_photographer_buffer();

-- A backfill can hold the rotation row across several dates. Skip contested dates
-- rather than waiting on a confirmation that may already hold the date lock.
do $$
declare definition text := pg_get_functiondef('photographer_assignment_internal.assign_next(public.bookings,uuid,boolean)'::regprocedure);
declare anchor text := '  select last_photographer_id into strict last_id';
begin
  if strpos(definition, 'pg_try_advisory_xact_lock(72614') > 0 then return; end if;
  if strpos(definition, anchor) = 0 then raise exception 'Unexpected round-robin function definition'; end if;
  execute replace(definition, anchor,
    '  if booking.service_category = ''regular'' and backfill
        and not pg_try_advisory_xact_lock(72614, booking.booking_date - date ''2000-01-01'') then
        return false;
      end if;
' || anchor);
end;
$$;

revoke all on function photographer_assignment_internal.booking_window(public.bookings),
  photographer_assignment_internal.regular_capacity_available(date,tsrange,uuid),
  photographer_assignment_internal.guard_booking_capacity(),
  photographer_assignment_internal.guard_regular_photographer_buffer()
  from public, anon, authenticated, service_role;
revoke all on function public.get_regular_booking_availability(date,jsonb,integer,uuid) from public, anon;
grant execute on function public.get_regular_booking_availability(date,jsonb,integer,uuid) to authenticated;

commit;
