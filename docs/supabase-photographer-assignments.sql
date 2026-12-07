begin;

create extension if not exists btree_gist;

create table if not exists public.photographers (
  id uuid primary key default gen_random_uuid(),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 100),
  is_active boolean not null default true
);
create unique index if not exists photographers_display_name_key
  on public.photographers (lower(btrim(display_name)));

create table if not exists public.booking_photographer_assignments (
  booking_id uuid primary key references public.bookings(id) on delete cascade,
  photographer_id uuid not null references public.photographers(id),
  photographer_name text not null,
  reserved_during tsrange,
  released_at timestamptz,
  constraint photographer_assignment_no_overlap exclude using gist
    (photographer_id with =, reserved_during with &&)
    where (reserved_during is not null)
);

alter table public.photographers enable row level security;
alter table public.booking_photographer_assignments enable row level security;
revoke all on public.photographers, public.booking_photographer_assignments from public, anon, authenticated;
grant select on public.photographers to authenticated;
grant insert (display_name) on public.photographers to authenticated;
grant select (booking_id, photographer_name) on public.booking_photographer_assignments to authenticated;

drop policy if exists photographer_roster_admin_read on public.photographers;
create policy photographer_roster_admin_read on public.photographers
  for select to authenticated using (public.is_admin());
drop policy if exists photographer_roster_admin_add on public.photographers;
create policy photographer_roster_admin_add on public.photographers
  for insert to authenticated with check (public.is_admin());

drop policy if exists photographer_assignment_booking_read on public.booking_photographer_assignments;
create policy photographer_assignment_booking_read on public.booking_photographer_assignments
  for select to authenticated using (
    released_at is null and exists (
      select 1 from public.bookings b where b.id = booking_id
        and (b.client_id = (select auth.uid()) or public.is_admin())
    )
  );

create or replace function public.get_booking_photographer_options(p_booking_id uuid)
returns table (id uuid, display_name text, available boolean, assigned boolean)
language plpgsql stable security definer set search_path = pg_catalog
as $$
declare b public.bookings%rowtype;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  select * into b from public.bookings where bookings.id = p_booking_id;
  if not found or b.status <> 'confirmed' or b.start_time >= b.end_time then
    raise exception 'Booking is not assignable' using errcode = '22023';
  end if;

  return query select p.id, p.display_name,
    p.is_active and not exists (
      select 1 from public.booking_photographer_assignments a where a.photographer_id = p.id
        and a.booking_id <> b.id
        and a.reserved_during && tsrange(b.booking_date + b.start_time, b.booking_date + b.end_time, '[)')
    ),
    coalesce(current_assignment.photographer_id = p.id, false)
  from public.photographers p
  left join public.booking_photographer_assignments current_assignment
    on current_assignment.booking_id = b.id and current_assignment.released_at is null
  where p.is_active or current_assignment.photographer_id = p.id
  order by lower(p.display_name), p.id;
end;
$$;

create or replace function public.assign_booking_photographer(p_booking_id uuid, p_photographer_id uuid)
returns void language plpgsql security definer set search_path = pg_catalog
as $$
declare b public.bookings%rowtype;
declare photographer_name text;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;

  select * into b from public.bookings where id = p_booking_id for update;
  if not found or b.status <> 'confirmed' or b.start_time >= b.end_time then
    raise exception 'Booking is not assignable' using errcode = '22023';
  end if;

  select display_name into photographer_name from public.photographers
    where id = p_photographer_id and is_active for share;
  if not found then raise exception 'Photographer is not available' using errcode = '22023'; end if;

  insert into public.booking_photographer_assignments
    (booking_id, photographer_id, photographer_name, reserved_during, released_at)
  values (b.id, p_photographer_id, photographer_name,
    tsrange(b.booking_date + b.start_time, b.booking_date + b.end_time, '[)'), null)
  on conflict (booking_id) do update set photographer_id = excluded.photographer_id,
    photographer_name = excluded.photographer_name, reserved_during = excluded.reserved_during, released_at = null;
end;
$$;

create or replace function public.release_booking_photographer()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if old.status = 'confirmed' and (new.status <> 'confirmed' or
    (new.booking_date, new.start_time, new.end_time) is distinct from
      (old.booking_date, old.start_time, old.end_time)) then
    update public.booking_photographer_assignments
      set reserved_during = null,
        released_at = case when new.status = 'completed' then null else now() end
      where booking_id = new.id and released_at is null;
  end if;
  return new;
end;
$$;

drop trigger if exists release_booking_photographer on public.bookings;
create trigger release_booking_photographer after update of status, booking_date, start_time, end_time
  on public.bookings for each row execute function public.release_booking_photographer();

revoke all on function public.get_booking_photographer_options(uuid), public.assign_booking_photographer(uuid, uuid),
  public.release_booking_photographer() from public, anon, authenticated;
grant execute on function public.get_booking_photographer_options(uuid), public.assign_booking_photographer(uuid, uuid) to authenticated;

commit;
