begin;

alter table public.services
  add column if not exists service_category text,
  add column if not exists required_event_roles text[] not null default '{}';
alter table public.services add constraint services_category_configuration check (
  case when service_category is null then cardinality(required_event_roles) = 0
  else (
    service_category in ('regular', 'large_event') and duration_minutes is not null and duration_minutes > 0
    and (
      (service_category = 'regular' and duration_minutes <= 120 and cardinality(required_event_roles) = 0)
      or (service_category = 'large_event' and duration_minutes < 1440 and cardinality(required_event_roles) > 0
        and required_event_roles <@ array['photographer', 'videographer', 'assistant_photographer', 'video_assistant', 'same_day_editor'])
    )
  ) end
);

create or replace function photographer_assignment_internal.require_service_category()
returns trigger language plpgsql set search_path = pg_catalog
as $$
begin
  if new.service_category is null then
    raise exception 'Select a service category' using errcode = '23514';
  end if;
  return new;
end;
$$;

-- Existing rows may still be archived without changing their configuration.
create trigger require_service_category before insert or update of service_category on public.services
  for each row execute function photographer_assignment_internal.require_service_category();

alter table public.bookings
  add column if not exists service_category text,
  add column if not exists service_duration_minutes integer,
  add column if not exists required_event_roles text[] not null default '{}';

create or replace function photographer_assignment_internal.validate_booking_service()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
declare service public.services%rowtype;
declare duration interval;
begin
  if tg_op = 'INSERT' then
    select s.* into service from public.services s where s.id = new.service_id;
    new.service_category := service.service_category;
    new.service_duration_minutes := service.duration_minutes;
    new.required_event_roles := coalesce(service.required_event_roles, '{}');
  else
    if new.service_id is distinct from old.service_id and old.service_category is not null then
      raise exception 'Service cannot be changed for this booking' using errcode = '23514';
    end if;
    new.service_category := old.service_category;
    new.service_duration_minutes := old.service_duration_minutes;
    new.required_event_roles := old.required_event_roles;
  end if;

  if new.service_category is not null and (tg_op = 'INSERT' or new.status in ('pending', 'confirmed')) then
    duration := new.end_time - new.start_time;
    if duration < make_interval(mins => new.service_duration_minutes)
      or (new.service_category = 'regular' and duration > interval '2 hours') then
      raise exception 'Booking times do not meet the service duration requirements' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

create trigger validate_booking_service before insert or update on public.bookings
  for each row execute function photographer_assignment_internal.validate_booking_service();

create table public.event_personnel (
  id uuid primary key default gen_random_uuid(),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 100),
  is_active boolean not null default true
);
create unique index event_personnel_name_key on public.event_personnel (lower(btrim(display_name)));

create table public.event_teams (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  is_active boolean not null default true
);
create unique index event_teams_name_key on public.event_teams (lower(btrim(name)));

create table public.event_team_members (
  team_id uuid not null references public.event_teams(id),
  person_id uuid not null references public.event_personnel(id),
  role text not null check (role in ('photographer', 'videographer', 'assistant_photographer', 'video_assistant', 'same_day_editor')),
  primary key (team_id, person_id)
);

create table public.booking_event_assignments (
  booking_id uuid primary key references public.bookings(id) on delete cascade,
  team_id uuid not null references public.event_teams(id),
  team_name text not null,
  released_at timestamptz
);

create table public.booking_event_member_reservations (
  booking_id uuid not null references public.booking_event_assignments(booking_id) on delete cascade,
  person_id uuid not null references public.event_personnel(id),
  display_name text not null,
  role text not null,
  reserved_during tsrange,
  primary key (booking_id, person_id),
  constraint event_member_no_overlap exclude using gist (person_id with =, reserved_during with &&)
    where (reserved_during is not null)
);

alter table public.event_personnel enable row level security;
alter table public.event_teams enable row level security;
alter table public.event_team_members enable row level security;
alter table public.booking_event_assignments enable row level security;
alter table public.booking_event_member_reservations enable row level security;
revoke all on public.event_personnel, public.event_teams, public.event_team_members,
  public.booking_event_assignments, public.booking_event_member_reservations from public, anon, authenticated;
grant select, insert, update on public.event_personnel, public.event_teams to authenticated;
grant select, insert, update, delete on public.event_team_members to authenticated;
grant select (booking_id, team_name) on public.booking_event_assignments to authenticated;
grant select (booking_id, display_name, role) on public.booking_event_member_reservations to authenticated;

create policy event_personnel_admin on public.event_personnel for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy event_teams_admin on public.event_teams for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy event_team_members_admin on public.event_team_members for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy event_assignment_read on public.booking_event_assignments for select to authenticated using (
  released_at is null and exists (
    select 1 from public.bookings b where b.id = booking_id and (b.client_id = (select auth.uid()) or public.is_admin())
  )
);
create policy event_members_read on public.booking_event_member_reservations for select to authenticated using (
  exists (select 1 from public.booking_event_assignments a where a.booking_id = booking_event_member_reservations.booking_id)
);

create or replace function photographer_assignment_internal.save_event_team(
  booking public.bookings, selected_team uuid
) returns boolean language plpgsql security definer set search_path = pg_catalog
as $$
declare team public.event_teams%rowtype;
declare lineup jsonb;
declare available boolean;
declare requested tsrange;
begin
  select * into team from public.event_teams t where t.id = selected_team and t.is_active for share;
  if not found then return false; end if;
  requested := tsrange(booking.booking_date + booking.start_time, booking.booking_date + booking.end_time, '[)');

  select jsonb_agg(jsonb_build_object('person_id', p.id, 'display_name', p.display_name, 'role', m.role) order by p.id),
    coalesce(bool_and(p.is_active and not exists (
      select 1 from public.booking_event_member_reservations r
      where r.person_id = p.id and r.booking_id <> booking.id and r.reserved_during && requested
    )), false) and booking.required_event_roles <@ array_agg(m.role)
  into lineup, available
  from public.event_team_members m join public.event_personnel p on p.id = m.person_id where m.team_id = team.id;
  if not coalesce(available, false) then return false; end if;

  if exists (
    select 1 from public.booking_event_assignments a where a.booking_id = booking.id
      and a.team_id = team.id and a.released_at is null and a.team_name = team.name
      and lineup = (select jsonb_agg(jsonb_build_object('person_id', r.person_id, 'display_name', r.display_name,
        'role', r.role) order by r.person_id) from public.booking_event_member_reservations r where r.booking_id = booking.id)
  ) then return true; end if;

  insert into public.booking_event_assignments (booking_id, team_id, team_name)
    values (booking.id, team.id, team.name)
    on conflict (booking_id) do update set team_id = excluded.team_id, team_name = excluded.team_name, released_at = null;
  delete from public.booking_event_member_reservations where booking_id = booking.id;
  insert into public.booking_event_member_reservations (booking_id, person_id, display_name, role, reserved_during)
    select booking.id, m.person_id, m.display_name, m.role, requested
    from jsonb_to_recordset(lineup) as m(person_id uuid, display_name text, role text);
  insert into public.notifications (user_id, booking_id, title, message)
    values (booking.client_id, booking.id, 'Event team updated', format('%s is assigned to your booking.', team.name));
  return true;
end;
$$;

create or replace function public.assign_booking_event_team(p_booking_id uuid, p_team_id uuid)
returns void language plpgsql security definer set search_path = pg_catalog
as $$
declare booking public.bookings%rowtype;
begin
  if not coalesce(public.is_admin(), false) then raise exception 'Admin access required' using errcode = '42501'; end if;
  select * into booking from public.bookings where id = p_booking_id for update;
  if not found or booking.status <> 'confirmed' or booking.service_category is distinct from 'large_event' then
    raise exception 'Booking is not eligible for a team' using errcode = '22023';
  end if;
  if not photographer_assignment_internal.save_event_team(booking, p_team_id) then
    raise exception 'Team is unavailable or missing required roles' using errcode = '22023';
  end if;
end;
$$;

create or replace function photographer_assignment_internal.on_confirmation()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
declare team record;
begin
  if not coalesce(public.is_admin(), false) then return new; end if;
  if new.service_category is distinct from 'large_event' then
    perform photographer_assignment_internal.assign_next(new, auth.uid(), false);
    return new;
  end if;

  for team in select t.id from public.event_teams t where t.is_active order by lower(t.name), t.id loop
    begin
      if photographer_assignment_internal.save_event_team(new, team.id) then return new; end if;
    exception when exclusion_violation then
      continue;
    end;
  end loop;
  insert into public.notifications (user_id, booking_id, title, message)
    values (auth.uid(), new.id, 'New booking needs an event team',
      'No complete team is available for the requested time and required roles.');
  return new;
end;
$$;

create or replace function photographer_assignment_internal.release_event_team()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  update public.booking_event_member_reservations set reserved_during = null where booking_id = new.id;
  if new.status <> 'completed' then
    update public.booking_event_assignments set released_at = now() where booking_id = new.id and released_at is null;
  end if;
  return new;
end;
$$;

create trigger release_event_team after update of status, booking_date, start_time, end_time on public.bookings
  for each row when (old.status = 'confirmed' and (new.status <> 'confirmed' or
    (old.booking_date, old.start_time, old.end_time) is distinct from (new.booking_date, new.start_time, new.end_time)))
  execute function photographer_assignment_internal.release_event_team();

-- Route both public manual tools and the retained backfill through the same category boundary.
create or replace function photographer_assignment_internal.guard_assignment_category()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if exists (select 1 from public.bookings b where b.id = new.booking_id and b.service_category = 'large_event') then
    raise exception 'This booking requires an event team' using errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger guard_assignment_category before insert or update of photographer_id on public.booking_photographer_assignments
  for each row execute function photographer_assignment_internal.guard_assignment_category();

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
      where b.status = 'confirmed' and b.service_category is distinct from 'large_event' and not exists (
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

revoke all on all functions in schema photographer_assignment_internal from public, anon, authenticated, service_role;
revoke all on function public.assign_booking_event_team(uuid, uuid) from public, anon, authenticated;
grant execute on function public.assign_booking_event_team(uuid, uuid) to authenticated;

commit;
