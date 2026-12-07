begin;

alter table public.event_teams
  add constraint event_team_single_name check (name = 'Event Team 1');
alter table public.event_personnel alter column display_name drop not null;
alter table public.event_team_members add constraint event_team_one_position_per_role unique (team_id, role);
alter table public.booking_event_member_reservations alter column display_name drop not null;

alter table public.booking_event_assignments add column reserved_during tsrange;
update public.booking_event_assignments a set reserved_during = (
  select r.reserved_during from public.booking_event_member_reservations r
  where r.booking_id = a.booking_id and r.reserved_during is not null limit 1
) where a.released_at is null;
alter table public.booking_event_assignments add constraint event_team_no_overlap
  exclude using gist (team_id with =, reserved_during with &&) where (reserved_during is not null);

create or replace function photographer_assignment_internal.required_team_positions()
returns text[] language sql immutable set search_path = pg_catalog
as $$
  select array['photographer', 'videographer', 'assistant_photographer', 'video_assistant', 'same_day_editor'];
$$;

insert into public.event_teams (name) values ('Event Team 1')
on conflict ((lower(btrim(name)))) do nothing;

do $$
declare team uuid;
declare position_role text;
declare position_person uuid;
begin
  select id into strict team from public.event_teams where name = 'Event Team 1';
  foreach position_role in array photographer_assignment_internal.required_team_positions() loop
    if not exists (select 1 from public.event_team_members m where m.team_id = team and m.role = position_role) then
      insert into public.event_personnel (display_name) values (null) returning id into position_person;
      insert into public.event_team_members (team_id, person_id, role) values (team, position_person, position_role);
    end if;
  end loop;
end;
$$;

create or replace function photographer_assignment_internal.configure_event_service_positions()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if new.service_category = 'large_event' then
    new.required_event_roles := photographer_assignment_internal.required_team_positions();
  end if;
  return new;
end;
$$;

create trigger configure_event_service_positions before insert or update of service_category, required_event_roles on public.services
  for each row execute function photographer_assignment_internal.configure_event_service_positions();

update public.services set required_event_roles = photographer_assignment_internal.required_team_positions()
  where service_category = 'large_event'
    and required_event_roles is distinct from photographer_assignment_internal.required_team_positions();

create or replace function photographer_assignment_internal.save_event_team(
  booking public.bookings, selected_team uuid
) returns boolean language plpgsql security definer set search_path = pg_catalog
as $$
declare team public.event_teams%rowtype;
declare lineup jsonb;
declare available boolean;
declare requested tsrange;
begin
  if exists (
    select 1 from public.booking_event_assignments a where a.booking_id = booking.id
      and a.team_id = selected_team and a.released_at is null
  ) then return true; end if;

  -- All assignment attempts for this team take the same lock before checking its schedule.
  select * into team from public.event_teams t where t.id = selected_team and t.is_active for update;
  if not found then return false; end if;
  requested := tsrange(booking.booking_date + booking.start_time, booking.booking_date + booking.end_time, '[)');
  if exists (select 1 from public.booking_event_assignments a where a.team_id = team.id
    and a.booking_id <> booking.id and a.reserved_during && requested) then return false; end if;

  perform 1 from public.event_team_members m join public.event_personnel p on p.id = m.person_id
    where m.team_id = team.id order by p.id for share of m, p;
  select jsonb_agg(jsonb_build_object('person_id', p.id, 'display_name', p.display_name, 'role', m.role) order by p.id),
    count(*) = cardinality(photographer_assignment_internal.required_team_positions())
    and photographer_assignment_internal.required_team_positions() <@ array_agg(m.role)
    and bool_and(p.is_active and not exists (
      select 1 from public.booking_event_member_reservations r
      where r.person_id = p.id and r.booking_id <> booking.id and r.reserved_during && requested
    ))
  into lineup, available
  from public.event_team_members m join public.event_personnel p on p.id = m.person_id where m.team_id = team.id;
  if not coalesce(available, false) then return false; end if;

  insert into public.booking_event_assignments (booking_id, team_id, team_name, reserved_during)
    values (booking.id, team.id, team.name, requested)
    on conflict (booking_id) do update set team_id = excluded.team_id, team_name = excluded.team_name,
      reserved_during = excluded.reserved_during, released_at = null;
  delete from public.booking_event_member_reservations where booking_id = booking.id;
  insert into public.booking_event_member_reservations (booking_id, person_id, display_name, role, reserved_during)
    select booking.id, m.person_id, m.display_name, m.role, requested
    from jsonb_to_recordset(lineup) as m(person_id uuid, display_name text, role text);
  insert into public.notifications (user_id, booking_id, title, message)
    values (booking.client_id, booking.id, 'Event team updated', format('%s is assigned to your booking.', team.name));
  return true;
end;
$$;

create or replace function photographer_assignment_internal.release_event_team()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  update public.booking_event_member_reservations set reserved_during = null where booking_id = new.id;
  update public.booking_event_assignments
    set reserved_during = null, released_at = case when new.status = 'completed' then null else now() end
    where booking_id = new.id and released_at is null;
  return new;
end;
$$;

revoke insert, update on public.event_teams, public.event_personnel from authenticated;
grant update (is_active) on public.event_teams to authenticated;
grant update (is_active, display_name) on public.event_personnel to authenticated;
revoke insert, update, delete on public.event_team_members from authenticated;
revoke all on function photographer_assignment_internal.required_team_positions(),
  photographer_assignment_internal.configure_event_service_positions() from public, anon, authenticated, service_role;

commit;
