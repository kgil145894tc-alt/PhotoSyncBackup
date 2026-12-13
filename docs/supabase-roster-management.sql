begin;

-- This roster contains qualified regular photographers. Leave assignment snapshots intact.
update public.photographers set is_active = false
  where is_active and display_name ~* '\msecretary\M';
update public.event_personnel set is_active = false
  where is_active and display_name ~* '\msecretary\M';

alter table public.photographers drop constraint if exists photographers_no_active_secretary;
alter table public.photographers add constraint photographers_no_active_secretary
  check (not is_active or display_name !~* '\msecretary\M');
alter table public.event_personnel drop constraint if exists event_personnel_no_active_secretary;
alter table public.event_personnel add constraint event_personnel_no_active_secretary
  check (not is_active or display_name is null or display_name !~* '\msecretary\M');

grant update (display_name, is_active) on public.photographers to authenticated;
drop policy if exists photographer_roster_admin_update on public.photographers;
create policy photographer_roster_admin_update on public.photographers for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- Keep exactly the five required positions. Move an existing member by swapping roles.
-- The team-row lock serializes swaps with event assignment. Reservation rows use the
-- person ID and a saved role, so swaps have no effect on historical bookings.
create or replace function public.swap_event_team_roles(p_team_id uuid, p_person_id uuid, p_target_role text)
returns void language plpgsql security definer set search_path = pg_catalog as $$
declare source_role text;
declare target_person uuid;
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  perform 1 from public.event_teams where id = p_team_id and name = 'Event Team 1' for update;
  if not found then raise exception 'Event team unavailable' using errcode = '22023'; end if;
  select role into source_role from public.event_team_members where team_id = p_team_id and person_id = p_person_id;
  select person_id into target_person from public.event_team_members where team_id = p_team_id and role = p_target_role;
  if source_role is null or target_person is null then
    raise exception 'Choose a member and an existing team role' using errcode = '22023';
  end if;
  if p_person_id = target_person then return; end if;
  delete from public.event_team_members where team_id = p_team_id and person_id in (p_person_id, target_person);
  insert into public.event_team_members(team_id, person_id, role)
    values (p_team_id, p_person_id, p_target_role), (p_team_id, target_person, source_role);
end;
$$;
revoke all on function public.swap_event_team_roles(uuid,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.swap_event_team_roles(uuid,uuid,text) to authenticated;

commit;
