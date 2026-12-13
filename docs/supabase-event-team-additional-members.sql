begin;

-- Keep the existing team ID and historical assignment snapshots.
alter table public.event_teams drop constraint event_team_single_name;
update public.event_teams set name = 'Event Team' where name = 'Event Team 1';
alter table public.event_teams add constraint event_team_single_name check (name = 'Event Team');

-- Existing positions remain the five required slots. Extra active members join future assignments.
alter table public.event_team_members drop constraint event_team_one_position_per_role;
alter table public.event_team_members add column is_required_position boolean not null default true;
create unique index event_team_required_role_key
  on public.event_team_members(team_id, role) where is_required_position;

create or replace function public.save_additional_event_team_member(
  p_team_id uuid, p_person_id uuid, p_display_name text, p_role text
) returns void language plpgsql security definer set search_path = pg_catalog as $$
declare
  member_id uuid := p_person_id;
  member_name text := btrim(p_display_name);
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_role is null or not (p_role = any(photographer_assignment_internal.required_team_positions())) then
    raise exception 'Choose an event team role' using errcode = '22023';
  end if;
  perform 1 from public.event_teams where id = p_team_id and name = 'Event Team' for update;
  if not found then raise exception 'Event team unavailable' using errcode = '22023'; end if;

  if member_id is null then
    if member_name is null or char_length(member_name) not between 1 and 100 or member_name ~* '\msecretary\M' then
      raise exception 'Enter a valid event team member name' using errcode = '22023';
    end if;
    insert into public.event_personnel (display_name) values (member_name) returning id into member_id;
    insert into public.event_team_members (team_id, person_id, role, is_required_position)
      values (p_team_id, member_id, p_role, false);
  else
    update public.event_team_members set role = p_role
      where team_id = p_team_id and person_id = member_id and not is_required_position;
    if not found then raise exception 'Additional team member unavailable' using errcode = '22023'; end if;
  end if;
end;
$$;
revoke all on function public.save_additional_event_team_member(uuid,uuid,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.save_additional_event_team_member(uuid,uuid,text,text) to authenticated;

create or replace function public.swap_event_team_roles(p_team_id uuid, p_person_id uuid, p_target_role text)
returns void language plpgsql security definer set search_path = pg_catalog as $$
declare source_role text;
declare target_person uuid;
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  perform 1 from public.event_teams where id = p_team_id and name = 'Event Team' for update;
  if not found then raise exception 'Event team unavailable' using errcode = '22023'; end if;
  select role into source_role from public.event_team_members where team_id = p_team_id and person_id = p_person_id and is_required_position;
  select person_id into target_person from public.event_team_members where team_id = p_team_id and role = p_target_role and is_required_position;
  if source_role is null or target_person is null then
    raise exception 'Choose a member and an existing team role' using errcode = '22023';
  end if;
  if p_person_id = target_person then return; end if;
  delete from public.event_team_members where team_id = p_team_id and person_id in (p_person_id, target_person);
  insert into public.event_team_members(team_id, person_id, role)
    values (p_team_id, p_person_id, p_target_role), (p_team_id, target_person, source_role);
end;
$$;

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
    count(*) filter (where m.is_required_position) = cardinality(photographer_assignment_internal.required_team_positions())
    and photographer_assignment_internal.required_team_positions() <@ array_agg(m.role) filter (where m.is_required_position)
    and bool_and(p.is_active and not exists (
      select 1 from public.booking_event_member_reservations r
      where r.person_id = p.id and r.booking_id <> booking.id and r.reserved_during && requested
    ))
  into lineup, available
  from public.event_team_members m join public.event_personnel p on p.id = m.person_id where m.team_id = team.id and (m.is_required_position or p.is_active);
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

commit;
