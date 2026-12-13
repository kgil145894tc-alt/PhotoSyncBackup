begin;

alter table public.photographers add column if not exists regular_position text
  check (regular_position is null or
    (regular_position in ('owner', 'owners_brother') and display_name !~* '\msecretary\M'));
create unique index if not exists photographers_regular_position_key on public.photographers(regular_position)
  where regular_position is not null;

-- Seed the two known roster labels only when each matches exactly one row.
with matches as (
  select p.id, labels.position, count(*) over (partition by labels.position) as matches
  from public.photographers p
  join (values ('owner', 'owner'), ('studio owner', 'owner'), ('owner''s brother', 'owners_brother')) labels(name, position)
    on lower(btrim(replace(p.display_name, '’', ''''))) = labels.name
)
update public.photographers p set regular_position = m.position from matches m
  where p.id = m.id and p.regular_position is null and m.matches = 1
    and not exists (select from public.photographers where regular_position = m.position);

create table if not exists photographer_assignment_internal.service_settings (
  service_id uuid primary key references public.services(id) on delete cascade,
  eligible_photographer_ids uuid[] not null check (cardinality(eligible_photographer_ids) <= 2),
  default_photographer_id uuid references public.photographers(id),
  check (default_photographer_id is null or default_photographer_id = any(eligible_photographer_ids))
);
alter table photographer_assignment_internal.service_settings enable row level security;
revoke all on photographer_assignment_internal.service_settings from public, anon, authenticated, service_role;

create or replace function public.set_regular_photographer_position(p_photographer_id uuid, p_position text)
returns void language plpgsql security definer set search_path = pg_catalog as $$
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  update public.photographers set regular_position = p_position where id = p_photographer_id;
  if not found then raise exception 'Photographer unavailable' using errcode = '22023'; end if;
end;
$$;

create or replace function public.get_photographer_service_settings()
returns table(service_id uuid, service_name text, eligible_photographer_ids uuid[], default_photographer_id uuid)
language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return query select s.id, s.name, config.eligible_photographer_ids, config.default_photographer_id
    from public.services s left join photographer_assignment_internal.service_settings config on config.service_id = s.id
    where s.service_category = 'regular' and s.archived_at is null order by lower(s.name), s.id;
end;
$$;

create or replace function public.set_photographer_service_settings(
  p_service_id uuid, p_photographer_ids uuid[], p_default_id uuid
) returns void language plpgsql security definer set search_path = pg_catalog as $$
declare qualified_count integer;
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(72616, hashtext(p_service_id::text));
  perform 1 from public.services where id = p_service_id and service_category = 'regular' and archived_at is null for share;
  if not found then raise exception 'Choose a regular photography service' using errcode = '22023'; end if;

  select count(*) into qualified_count from (
    select p.id from public.photographers p
    where p.id = any(p_photographer_ids) and p.regular_position is not null
    order by p.id for share
  ) qualified;
  if p_photographer_ids is null or qualified_count <> cardinality(p_photographer_ids)
    or (p_default_id is not null and not (p_default_id = any(p_photographer_ids))) then
    raise exception 'Choose eligible photographers from the regular studio positions, including the default' using errcode = '22023';
  end if;

  insert into photographer_assignment_internal.service_settings values (p_service_id, p_photographer_ids, p_default_id)
  on conflict (service_id) do update set eligible_photographer_ids = excluded.eligible_photographer_ids,
    default_photographer_id = excluded.default_photographer_id;
end;
$$;

create or replace function photographer_assignment_internal.eligible_regular_photographers(p_service_id uuid)
returns table(id uuid, is_default boolean)
language sql stable set search_path = pg_catalog as $$
  select p.id, coalesce(settings.default_photographer_id = p.id, false)
  from public.photographers p
  left join photographer_assignment_internal.service_settings settings on settings.service_id = p_service_id
  where p.is_active and p.regular_position is not null
    and (settings.service_id is null or p.id = any(settings.eligible_photographer_ids));
$$;

create or replace function photographer_assignment_internal.free_regular_photographers(
  p_service_id uuid, requested tsrange, excluded uuid
) returns table(id uuid, is_default boolean)
language sql stable set search_path = pg_catalog as $$
  select eligible.* from photographer_assignment_internal.eligible_regular_photographers(p_service_id) eligible
  where not exists (
    select from public.booking_photographer_assignments a
    join public.bookings b on b.id = a.booking_id
    where a.photographer_id = eligible.id and a.booking_id is distinct from excluded
      and a.reserved_during is not null
      and requested && photographer_assignment_internal.booking_window(b)
  );
$$;

create or replace function photographer_assignment_internal.regular_capacity_available(
  p_date date, requested tsrange, excluded uuid, p_service_id uuid
) returns boolean language sql volatile set search_path = pg_catalog as $$
  with conflicts as materialized (
    select b.id, b.service_category, b.service_id, photographer_assignment_internal.booking_window(b) as window,
      active_assignment.photographer_id, active_assignment.booking_id is not null as assigned
    from public.bookings b
    left join public.booking_photographer_assignments active_assignment
      on b.status = 'confirmed' and active_assignment.booking_id = b.id and active_assignment.reserved_during is not null
    where b.booking_date = p_date and b.id is distinct from excluded and b.status in ('pending', 'confirmed')
      and requested && photographer_assignment_internal.booking_window(b)
  ), pending_staff as materialized (
    select * from conflicts where not assigned
  )
  select not exists (select from conflicts where service_category is distinct from 'regular')
    and (select count(distinct photographer_id) + count(*) filter (where not assigned) from conflicts) < 2
    and exists (
      select from photographer_assignment_internal.free_regular_photographers(p_service_id, requested, excluded) available
      where not exists (
        select from pending_staff pending
        where not exists (
          select from photographer_assignment_internal.free_regular_photographers(pending.service_id, pending.window, pending.id) other
          where other.id <> available.id
        )
      )
    );
$$;

-- The service-aware endpoint accepts the requested service without exposing individual calendars.
create or replace function photographer_assignment_internal.regular_capacity_available(
  p_date date, requested tsrange, excluded uuid
) returns boolean language sql volatile set search_path = pg_catalog as $$
  select photographer_assignment_internal.regular_capacity_available(p_date, requested, excluded,
    (select b.service_id from public.bookings b where b.id = excluded));
$$;

create or replace function public.get_service_regular_booking_availability(
  p_booking_date date, p_windows jsonb, p_buffer_minutes integer, p_excluded_booking_id uuid, p_service_id uuid
) returns text[] language plpgsql security definer set search_path = pg_catalog
as $$
declare margin interval;
declare service_id uuid := p_service_id;
begin
  if auth.uid() is null or (p_excluded_booking_id is not null and not exists (
    select from public.bookings b where b.id = p_excluded_booking_id
      and (b.client_id = auth.uid() or public.is_admin())
  )) then raise exception 'Booking access required' using errcode = '42501'; end if;
  if p_excluded_booking_id is not null then
    select b.service_id into service_id from public.bookings b where b.id = p_excluded_booking_id;
  end if;
  if service_id is not null and not exists (
    select from public.services s where s.id = service_id and s.service_category = 'regular'
  ) and p_excluded_booking_id is null then return array[]::text[]; end if;
  if jsonb_array_length(p_windows) > 100 then raise exception 'Too many time options' using errcode = '22023'; end if;
  margin := make_interval(mins => least(1440, greatest(0, p_buffer_minutes)));
  return array(
    select w.id from jsonb_to_recordset(p_windows) as w(id text, start_time time, end_time time)
    where case when w.start_time < w.end_time and w.end_time - w.start_time <= interval '2 hours'
      then photographer_assignment_internal.regular_capacity_available(p_booking_date,
        tsrange(p_booking_date + w.start_time - margin, p_booking_date + w.end_time + margin, '[)'),
        p_excluded_booking_id, service_id)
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
    if (old.booking_date, old.start_time, old.end_time, old.service_category, old.service_id)
      is not distinct from (new.booking_date, new.start_time, new.end_time, new.service_category, new.service_id)
      and old.status = new.status then
      return new;
    end if;
  end if;
  -- Match the advisory lock used by the existing client scheduling guard.
  perform pg_advisory_xact_lock(72614, new.booking_date - date '2000-01-01');
  if new.service_category = 'regular' and new.service_id is not null then
    perform pg_advisory_xact_lock(72616, hashtext(new.service_id::text));
  end if;
  -- A same-time confirmation already holds its place as a pending request.
  if tg_op = 'UPDATE' and new.service_category = 'regular'
    and old.status = 'pending' and new.status = 'confirmed'
    and (old.booking_date, old.start_time, old.end_time, old.service_category, old.service_id)
      is not distinct from (new.booking_date, new.start_time, new.end_time, new.service_category, new.service_id) then
    return new;
  end if;
  requested := photographer_assignment_internal.booking_window(new);
  if new.service_category = 'regular' then
    if not photographer_assignment_internal.regular_capacity_available(new.booking_date, requested, new.id, new.service_id) then
      raise exception 'No eligible regular photographer is available for this time. Please choose another time.'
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
  if booking.status <> 'confirmed' or booking.service_category = 'large_event' or booking.booking_date is null
    or booking.start_time is null or booking.end_time is null
    or booking.start_time >= booking.end_time then
    return false;
  end if;

  if exists (select 1 from public.booking_photographer_assignments a
    where a.booking_id = booking.id and (backfill or a.released_at is null)) then
    return false;
  end if;

  if backfill and not pg_try_advisory_xact_lock(72614, booking.booking_date - date '2000-01-01') then
    return false;
  end if;
  if booking.service_id is not null then
    if backfill and not pg_try_advisory_xact_lock(72616, hashtext(booking.service_id::text)) then return false; end if;
    if not backfill then perform pg_advisory_xact_lock(72616, hashtext(booking.service_id::text)); end if;
  end if;
  select last_photographer_id into strict last_id
    from photographer_assignment_internal.rotation where singleton for update;
  requested_range := tsrange(booking.booking_date + booking.start_time,
    booking.booking_date + booking.end_time, '[)');

  for candidate in
    select p.id from photographer_assignment_internal.free_regular_photographers(
      booking.service_id, photographer_assignment_internal.booking_window(booking), booking.id
    ) p
    -- An overlapping pending request may depend on one photographer.
    order by exists (
      select from public.bookings pending
      where pending.id <> booking.id and pending.booking_date = booking.booking_date
        and pending.status = 'pending' and pending.service_category = 'regular'
        and photographer_assignment_internal.booking_window(pending)
          && photographer_assignment_internal.booking_window(booking)
        and not exists (
          select from photographer_assignment_internal.free_regular_photographers(
            pending.service_id, photographer_assignment_internal.booking_window(pending), pending.id
          ) available where available.id <> p.id
        )
    ), p.is_default desc, (last_id is not null and p.id <= last_id), p.id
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
  if booking.service_category = 'large_event' then
    raise exception 'This booking requires an event team' using errcode = '22023';
  end if;
  select p.display_name into selected_name from public.photographers p
    where p.id = selected_id and p.is_active and p.regular_position is not null
      and exists (select from photographer_assignment_internal.eligible_regular_photographers(booking.service_id)
        eligible where eligible.id = p.id) for share;
  if not found then return false; end if;

  if exists (select 1 from public.booking_photographer_assignments a
    where a.booking_id = booking.id and a.photographer_id = selected_id and a.released_at is null) then
    return true;
  end if;

  if not exists (select from photographer_assignment_internal.free_regular_photographers(booking.service_id,
    photographer_assignment_internal.booking_window(booking), booking.id) available where available.id = selected_id) then
    raise exception 'Photographer is unavailable for this schedule' using errcode = '23P01',
      constraint = 'photographer_assignment_no_overlap';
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
  perform pg_advisory_xact_lock(72614, booking.booking_date - date '2000-01-01');
  if booking.service_id is not null then
    perform pg_advisory_xact_lock(72616, hashtext(booking.service_id::text));
  end if;
  if not photographer_assignment_internal.save_assignment(booking, p_photographer_id, 'manual') then
    raise exception 'Photographer is not available' using errcode = '22023';
  end if;
end;
$$;

create or replace function public.get_booking_photographer_options(p_booking_id uuid)
returns table (id uuid, display_name text, available boolean, assigned boolean)
language plpgsql stable security definer set search_path = pg_catalog
as $$
declare b public.bookings%rowtype;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  select * into b from public.bookings where bookings.id = p_booking_id;
  if not found or b.status <> 'confirmed' or b.service_category = 'large_event' or b.start_time >= b.end_time then
    raise exception 'Booking is not assignable' using errcode = '22023';
  end if;

  return query select p.id, p.display_name, available.id is not null,
    coalesce(current_assignment.photographer_id = p.id, false)
  from public.photographers p
  left join photographer_assignment_internal.eligible_regular_photographers(b.service_id) eligible on eligible.id = p.id
  left join photographer_assignment_internal.free_regular_photographers(
    b.service_id, photographer_assignment_internal.booking_window(b), b.id) available on available.id = p.id
  left join public.booking_photographer_assignments current_assignment
    on current_assignment.booking_id = b.id and current_assignment.released_at is null
  where eligible.id is not null or current_assignment.photographer_id = p.id
  order by lower(p.display_name), p.id;
end;
$$;

revoke all on all functions in schema photographer_assignment_internal from public, anon, authenticated, service_role;
revoke all on function public.get_service_regular_booking_availability(date,jsonb,integer,uuid,uuid),
  public.set_regular_photographer_position(uuid,text), public.get_photographer_service_settings(),
  public.set_photographer_service_settings(uuid,uuid[],uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_service_regular_booking_availability(date,jsonb,integer,uuid,uuid),
  public.set_regular_photographer_position(uuid,text), public.get_photographer_service_settings(),
  public.set_photographer_service_settings(uuid,uuid[],uuid) to authenticated;

commit;
