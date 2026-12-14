-- Generated from scripts/staging-bootstrap.manifest.json for an empty PhotoSync staging project.
-- Keep messaging disabled. Never run on the production project or an existing application schema.
begin;
do $$ begin if to_regclass('public.profiles') is not null or exists(select 1 from auth.users) then raise exception 'Fresh staging bootstrap requires an empty application database.'; end if; end $$;
-- docs/supabase-schema.sql
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'client' check (role in ('client', 'admin')),
  avatar_url text,
  email text,
  full_name text,
  phone text,
  username text,
  created_at timestamptz not null default now()
);

create table if not exists public.services (
  id uuid primary key default gen_random_uuid(),
  slug text unique,
  name text not null,
  description text,
  duration_minutes integer,
  buffer_minutes integer not null default 30,
  minimum_notice_days integer not null default 1,
  price numeric(10, 2),
  is_active boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.packages (
  id uuid primary key default gen_random_uuid(),
  service_id uuid not null references public.services(id) on delete cascade,
  name text not null,
  badge text,
  price numeric(10, 2) not null,
  inclusions text[] not null default '{}',
  is_active boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.profiles(id) on delete cascade,
  service_id uuid references public.services(id),
  package_id uuid references public.packages(id),
  contact_name text,
  contact_email text,
  contact_phone text,
  booking_date date not null,
  start_time time not null,
  end_time time not null,
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'completed', 'rejected', 'cancelled', 'expired')),
  rejection_reason text,
  notes text,
  people_count text,
  shoot_location text,
  session_theme text,
  special_requests text,
  created_at timestamptz not null default now()
);

create table if not exists public.time_slots (
  id uuid primary key default gen_random_uuid(),
  slot_date date not null,
  start_time time not null,
  end_time time not null,
  status text not null default 'available' check (status in ('available', 'unavailable')),
  reason text,
  created_at timestamptz not null default now(),
  unique (slot_date, start_time, end_time)
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  booking_id uuid references public.bookings(id) on delete cascade,
  title text not null,
  message text not null,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.booking_status_history (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  status text not null check (status in ('pending', 'confirmed', 'completed', 'rejected', 'cancelled', 'expired')),
  changed_by uuid references public.profiles(id) on delete set null,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

insert into public.booking_status_history (booking_id, status, changed_by, reason, metadata, created_at)
select
  b.id,
  b.status,
  null,
  b.rejection_reason,
  jsonb_build_object(
    'bookingDate', b.booking_date,
    'startTime', b.start_time,
    'endTime', b.end_time,
    'backfilled', true
  ),
  b.created_at
from public.bookings b
where not exists (
  select 1
  from public.booking_status_history h
  where h.booking_id = b.id
);

create extension if not exists btree_gist;

alter table public.bookings
drop constraint if exists no_overlapping_confirmed_bookings;

alter table public.bookings
add constraint no_overlapping_confirmed_bookings
exclude using gist (
  tsrange(
    (booking_date + start_time)::timestamp,
    (booking_date + end_time)::timestamp,
    '[)'
  ) with &&
)
where (status = 'confirmed');

create table if not exists public.studio_settings (
  id boolean primary key default true,
  studio_name text not null default 'PhotoSync Studio',
  studio_address text,
  contact_phone text,
  contact_email text,
  default_shoot_location text,
  business_hours text,
  updated_at timestamptz not null default now(),
  constraint studio_settings_singleton check (id)
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, role, email, full_name, username)
  values (
    new.id,
    'client',
    lower(new.email),
    new.raw_user_meta_data ->> 'full_name',
    lower(nullif(trim(new.raw_user_meta_data ->> 'username'), ''))
  )
  on conflict (id) do update
  set
    email = coalesce(excluded.email, public.profiles.email),
    full_name = coalesce(excluded.full_name, public.profiles.full_name),
    username = coalesce(excluded.username, public.profiles.username);

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;

create trigger on_auth_user_created
after insert on auth.users
for each row execute procedure public.handle_new_user();

create or replace function public.is_admin(user_id uuid default auth.uid())
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = user_id
      and role = 'admin'
  );
$$;

alter table public.profiles enable row level security;
alter table public.services enable row level security;
alter table public.packages enable row level security;
alter table public.bookings enable row level security;
alter table public.time_slots enable row level security;
alter table public.notifications enable row level security;
alter table public.audit_logs enable row level security;
alter table public.booking_status_history enable row level security;
alter table public.studio_settings enable row level security;

create policy "Users can read their own profile"
on public.profiles for select
to authenticated
using (auth.uid() = id);

create policy "Admins can read all profiles"
on public.profiles for select
to authenticated
using (public.is_admin());

create policy "Users can update their own profile without changing role"
on public.profiles for update
to authenticated
using (auth.uid() = id)
with check (
  auth.uid() = id
  and role = (select role from public.profiles where id = auth.uid())
);

create policy "Users can insert their own client profile"
on public.profiles for insert
to authenticated
with check (
  auth.uid() = id
  and role = 'client'
);

create unique index if not exists profiles_username_unique_idx
on public.profiles (lower(username))
where username is not null and username <> '';

create policy "Active services are public"
on public.services for select
to anon, authenticated
using (is_active = true);

create policy "Active packages are public"
on public.packages for select
to anon, authenticated
using (is_active = true);

create policy "Admins can manage services"
on public.services for all
to authenticated
using (public.is_admin())
with check (public.is_admin());

create policy "Admins can manage packages"
on public.packages for all
to authenticated
using (public.is_admin())
with check (public.is_admin());

create policy "Clients can create their own bookings"
on public.bookings for insert
to authenticated
with check (auth.uid() = client_id);

create policy "Clients can read their own bookings"
on public.bookings for select
to authenticated
using (auth.uid() = client_id);

create policy "Admins can read all bookings"
on public.bookings for select
to authenticated
using (public.is_admin());

create policy "Admins can update booking status"
on public.bookings for update
to authenticated
using (public.is_admin())
with check (public.is_admin());

create policy "Clients can cancel their own bookings"
on public.bookings for update
to authenticated
using (
  auth.uid() = client_id
  and status = 'pending'
)
with check (
  auth.uid() = client_id
  and status = 'cancelled'
);

create policy "Clients can reschedule their own bookings"
on public.bookings for update
to authenticated
using (
  auth.uid() = client_id
  and status in ('pending', 'confirmed')
)
with check (
  auth.uid() = client_id
  and status = 'pending'
);

create policy "Clients can expire their own pending bookings"
on public.bookings for update
to authenticated
using (
  auth.uid() = client_id
  and status = 'pending'
  and (booking_date + start_time) < (clock_timestamp() at time zone 'Asia/Manila')
)
with check (
  auth.uid() = client_id
  and status = 'expired'
);

create policy "Time slots are readable by signed-in users"
on public.time_slots for select
to authenticated
using (true);

create policy "Admins can manage time slots"
on public.time_slots for all
to authenticated
using (public.is_admin())
with check (public.is_admin());

create policy "Users can read their own notifications"
on public.notifications for select
to authenticated
using (auth.uid() = user_id);

create policy "Users can update their own notifications"
on public.notifications for update
to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

create policy "Clients can create admin booking notifications"
on public.notifications for insert
to authenticated
with check (
  exists (
    select 1
    from public.bookings b
    join public.profiles recipient on recipient.id = notifications.user_id
    where b.id = notifications.booking_id
      and b.client_id = auth.uid()
      and recipient.role = 'admin'
  )
);

create policy "Admins can create client booking notifications"
on public.notifications for insert
to authenticated
with check (
  exists (
    select 1
    from public.bookings b
    where b.id = notifications.booking_id
      and b.client_id = notifications.user_id
  )
  and public.is_admin()
);

create policy "Admins can read audit logs"
on public.audit_logs for select
to authenticated
using (public.is_admin());

create policy "Admins can create audit logs"
on public.audit_logs for insert
to authenticated
with check (public.is_admin());

create policy "Clients can read their own booking status history"
on public.booking_status_history for select
to authenticated
using (
  exists (
    select 1
    from public.bookings b
    where b.id = booking_status_history.booking_id
      and b.client_id = auth.uid()
  )
);

create policy "Admins can read booking status history"
on public.booking_status_history for select
to authenticated
using (public.is_admin());

create policy "Users can create status history for their own bookings"
on public.booking_status_history for insert
to authenticated
with check (
  changed_by = auth.uid()
  and exists (
    select 1
    from public.bookings b
    where b.id = booking_status_history.booking_id
      and b.client_id = auth.uid()
  )
);

create policy "Admins can create booking status history"
on public.booking_status_history for insert
to authenticated
with check (
  public.is_admin()
  and changed_by = auth.uid()
);

create policy "Admins can manage studio settings"
on public.studio_settings for all
to authenticated
using (public.is_admin())
with check (public.is_admin());

create policy "Signed in users can read studio settings"
on public.studio_settings for select
to authenticated
using (true);

-- docs/supabase-services-packages.sql
alter table public.services
add column if not exists slug text;

alter table public.services add column if not exists archived_at timestamptz;
alter table public.packages add column if not exists archived_at timestamptz;

alter table public.packages
add column if not exists badge text;

alter table public.services
add column if not exists buffer_minutes integer not null default 30;

alter table public.services
add column if not exists minimum_notice_days integer not null default 1;

create unique index if not exists services_slug_key
on public.services (slug);

create unique index if not exists packages_service_name_key
on public.packages (service_id, name);

drop policy if exists "Admins can manage services" on public.services;
create policy "Admins can manage services"
on public.services for all
to authenticated
using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists "Admins can manage packages" on public.packages;
create policy "Admins can manage packages"
on public.packages for all
to authenticated
using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

update public.services
set slug = case name
  when 'Portrait Photography' then 'portrait-photography'
  when 'Wedding Photography' then 'wedding-photography'
  when 'Event Photography' then 'event-photography'
  when 'Graduation Photography' then 'graduation-photography'
  when 'Family Photography' then 'family-photography'
  when 'Videography' then 'videography'
  else slug
end
where slug is null
  and name in (
    'Portrait Photography',
    'Wedding Photography',
    'Event Photography',
    'Graduation Photography',
    'Family Photography',
    'Videography'
  );

insert into public.services (slug, name, description, duration_minutes, buffer_minutes, minimum_notice_days, price, is_active)
values
  ('portrait-photography', 'Portrait Photography', 'Individual, family and creative portraits.', 60, 30, 1, 500, true),
  ('wedding-photography', 'Wedding Photography', 'Timeless photos for your love story.', 180, 30, 7, 800, true),
  ('event-photography', 'Event Photography', 'Birthdays, debuts, corporate events, and more.', 120, 30, 3, 700, true),
  ('graduation-photography', 'Graduation Photography', 'Capture the moments behind your achievement.', 90, 30, 3, 1000, true),
  ('family-photography', 'Family Photography', 'Meaningful portraits with the people you love.', 90, 30, 2, 900, true),
  ('videography', 'Videography', 'Relive your special moments through film.', 120, 30, 3, 1200, true)
on conflict (slug) where archived_at is null do update set
  name = excluded.name,
  description = excluded.description,
  duration_minutes = excluded.duration_minutes,
  buffer_minutes = excluded.buffer_minutes,
  minimum_notice_days = excluded.minimum_notice_days,
  price = excluded.price,
  is_active = excluded.is_active;

with portrait_service as (
  select id from public.services where slug = 'portrait-photography' and archived_at is null
)
insert into public.packages (service_id, name, badge, price, inclusions, is_active)
select
  portrait_service.id,
  package_data.name,
  package_data.badge,
  package_data.price,
  package_data.inclusions,
  true
from portrait_service
cross join (
  values
    ('Basic Portrait Package', 'Most Preferred', 500::numeric, array['1 hour session', '3 hard copies', '15 edited photos', 'Soft copy (high resolution)']),
    ('Couple Portrait Package', null, 800::numeric, array['1 hour session', '2 outfit', '10 edited photos', 'Soft copy high-resolution']),
    ('Standard Portrait Package', null, 1000::numeric, array['1-2 hours session', '10 hard copies', '20 edited photos', 'Soft copy (high resolution)']),
    ('Group Portrait Package', null, 1850::numeric, array['1-2 hours session', 'Individual Shots', '10 printed photos', '20 edited photos', 'Soft copy (high resolution)']),
    ('Premium Portrait Package', null, 2000::numeric, array['2-3 hours session', '30 edited photos', '20 printed photos', '1 album', '15 poses', 'Soft copy (high resolution)'])
) as package_data(name, badge, price, inclusions)
on conflict (service_id, name) where archived_at is null do update set
  badge = excluded.badge,
  price = excluded.price,
  inclusions = excluded.inclusions,
  is_active = excluded.is_active;

-- docs/supabase-catalog-archives.sql
alter table public.services add column if not exists archived_at timestamptz;
alter table public.packages add column if not exists archived_at timestamptz;

-- Names/slugs can be reused after deletion, without touching historical IDs.
do $$ begin
  if exists (select 1 from pg_index where indexrelid = to_regclass('public.services_slug_key') and indpred is null) then
    alter table public.services drop constraint if exists services_slug_key;
    drop index if exists public.services_slug_key;
  end if;
  if exists (select 1 from pg_index where indexrelid = to_regclass('public.packages_service_name_key') and indpred is null) then
    alter table public.packages drop constraint if exists packages_service_name_key;
    drop index if exists public.packages_service_name_key;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.services'::regclass and conname = 'services_archive_inactive') then
    alter table public.services add constraint services_archive_inactive check (archived_at is null or not is_active);
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.packages'::regclass and conname = 'packages_archive_inactive') then
    alter table public.packages add constraint packages_archive_inactive check (archived_at is null or not is_active);
  end if;
end; $$;
create unique index if not exists services_slug_key on public.services(slug) where archived_at is null;
create unique index if not exists packages_service_name_key on public.packages(service_id, name) where archived_at is null;

-- Deleted records keep their IDs and history. A stale edit cannot restore them.
create or replace function public.guard_catalog_archive()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if old.archived_at is not null and
    (new.archived_at is distinct from old.archived_at or new.is_active) then
    raise exception 'This item has been deleted. Create a new item instead.' using errcode = '23514';
  end if;
  if old.archived_at is null and new.archived_at is not null then
    if tg_table_name = 'services' then
      if exists (select 1 from public.bookings b where b.service_id = old.id
        or b.package_id in (select p.id from public.packages p where p.service_id = old.id)) then
        raise exception 'This service has existing bookings and cannot be deleted.' using errcode = '23514';
      end if;
      -- Lock parent before children, also protecting concurrent booking inserts.
      perform p.id from public.packages p where p.service_id = old.id order by p.id for update;
      update public.packages set archived_at = new.archived_at, is_active = false
        where service_id = old.id and archived_at is null;
    elsif exists (select 1 from public.bookings b where b.package_id = old.id) then
      raise exception 'This package has existing bookings and cannot be deleted.' using errcode = '23514';
    end if;
    new.is_active := false;
  end if;
  return new;
end; $$;
revoke all on function public.guard_catalog_archive() from public, anon, authenticated;
drop trigger if exists services_archive_guard on public.services;
create trigger services_archive_guard before update on public.services
for each row execute function public.guard_catalog_archive();
drop trigger if exists packages_archive_guard on public.packages;
create trigger packages_archive_guard before update on public.packages
for each row execute function public.guard_catalog_archive();

-- Share locks conflict with archival updates and are held through commit.
-- Historical booking status updates do not run this trigger.
create or replace function public.guard_archived_catalog_reference()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare archived timestamptz; parent_id uuid;
begin
  parent_id := new.service_id;
  if parent_id is not null then
    select s.archived_at into archived from public.services s where s.id = parent_id for share;
    if archived is not null then
      raise exception 'This service has been deleted. Choose another service.' using errcode = '23514';
    end if;
  end if;
  if tg_table_name = 'bookings' then
    if new.package_id is not null then
      -- Also check the package's parent if a booking omitted/mismatched service_id.
      select p.service_id into parent_id from public.packages p where p.id = new.package_id;
      if parent_id is distinct from new.service_id then
        select s.archived_at into archived from public.services s where s.id = parent_id for share;
        if archived is not null then
          raise exception 'This service has been deleted. Choose another service.' using errcode = '23514';
        end if;
      end if;
      select p.archived_at into archived from public.packages p where p.id = new.package_id for share;
      if archived is not null then
        raise exception 'This package has been deleted. Choose another package.' using errcode = '23514';
      end if;
    end if;
  end if;
  return new;
end; $$;
revoke all on function public.guard_archived_catalog_reference() from public, anon, authenticated;
drop trigger if exists bookings_archived_catalog_guard on public.bookings;
create trigger bookings_archived_catalog_guard before insert or update of service_id, package_id on public.bookings
for each row execute function public.guard_archived_catalog_reference();
drop trigger if exists packages_archived_parent_guard on public.packages;
create trigger packages_archived_parent_guard before insert or update of service_id on public.packages
for each row execute function public.guard_archived_catalog_reference();

create or replace function public.archive_catalog_item(p_entity text, p_id uuid)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
declare archived timestamptz; parent_id uuid; archive_time timestamptz := statement_timestamp();
begin
  if auth.uid() is null or not exists
    (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin') then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_entity = 'service' then
    select s.archived_at into archived from public.services s where s.id = p_id for update;
    if not found then return false; end if;
    if archived is not null then return true; end if;
    update public.services set archived_at = archive_time, is_active = false where id = p_id;
  elsif p_entity = 'package' then
    select p.service_id into parent_id from public.packages p where p.id = p_id;
    perform s.id from public.services s where s.id = parent_id for share;
    select p.archived_at into archived from public.packages p where p.id = p_id for update;
    if not found then return false; end if;
    if archived is not null then return true; end if;
    update public.packages set archived_at = archive_time, is_active = false where id = p_id;
  else
    raise exception 'Invalid catalog entity' using errcode = '22023';
  end if;
  insert into public.audit_logs(actor_id, action, entity_type, entity_id, metadata)
    values(auth.uid(), p_entity || '.archived', p_entity, p_id::text,
      jsonb_build_object('archivedAt', archive_time, 'isActive', false));
  return true;
end; $$;
revoke all on function public.archive_catalog_item(text, uuid) from public, anon;
grant execute on function public.archive_catalog_item(text, uuid) to authenticated;

-- docs/supabase-service-images.sql
alter table public.services
add column if not exists image_url text;

alter table public.packages
add column if not exists image_url text;

insert into storage.buckets (id, name, public)
values ('service-images', 'service-images', true)
on conflict (id) do update set
  public = excluded.public;

drop policy if exists "Service images are public" on storage.objects;
create policy "Service images are public"
on storage.objects for select
to public
using (bucket_id = 'service-images');

drop policy if exists "Admins can upload service images" on storage.objects;
create policy "Admins can upload service images"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'service-images'
  and exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and role = 'admin'
  )
);

drop policy if exists "Admins can update service images" on storage.objects;
create policy "Admins can update service images"
on storage.objects for update
to authenticated
using (
  bucket_id = 'service-images'
  and exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and role = 'admin'
  )
)
with check (
  bucket_id = 'service-images'
  and exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and role = 'admin'
  )
);

drop policy if exists "Admins can delete service images" on storage.objects;
create policy "Admins can delete service images"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'service-images'
  and exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and role = 'admin'
  )
);

-- docs/supabase-profile-images.sql
alter table public.profiles
add column if not exists avatar_url text;

insert into storage.buckets (id, name, public)
values ('profile-images', 'profile-images', true)
on conflict (id) do update set
  public = excluded.public;

drop policy if exists "Profile images are public" on storage.objects;
create policy "Profile images are public"
on storage.objects for select
to public
using (bucket_id = 'profile-images');

drop policy if exists "Users can upload their own profile images" on storage.objects;
create policy "Users can upload their own profile images"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'profile-images'
  and split_part(name, '/', 1) = auth.uid()::text
);

drop policy if exists "Users can update their own profile images" on storage.objects;
create policy "Users can update their own profile images"
on storage.objects for update
to authenticated
using (
  bucket_id = 'profile-images'
  and split_part(name, '/', 1) = auth.uid()::text
)
with check (
  bucket_id = 'profile-images'
  and split_part(name, '/', 1) = auth.uid()::text
);

drop policy if exists "Users can delete their own profile images" on storage.objects;
create policy "Users can delete their own profile images"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'profile-images'
  and split_part(name, '/', 1) = auth.uid()::text
);

-- docs/supabase-booking-conflicts.sql
create unique index if not exists bookings_active_slot_key
on public.bookings (booking_date, start_time, end_time)
where status in ('pending', 'confirmed');

create or replace function public.get_active_booking_slots(
  p_booking_date date,
  p_excluded_booking_id uuid default null
)
returns table (
  id uuid,
  start_time time,
  end_time time
)
language sql
security definer
set search_path = public
as $$
  select bookings.id, bookings.start_time, bookings.end_time
  from public.bookings
  where bookings.booking_date = p_booking_date
    and bookings.status in ('pending', 'confirmed')
    and (
      p_excluded_booking_id is null
      or bookings.id <> p_excluded_booking_id
    );
$$;

revoke all on function public.get_active_booking_slots(date, uuid) from public;
grant execute on function public.get_active_booking_slots(date, uuid) to authenticated;

-- docs/supabase-photographer-assignments.sql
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

-- docs/supabase-photographer-round-robin.sql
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

-- docs/supabase-calendar-date-guards.sql
-- Apply after supabase-calendar.sql, on existing and new projects.
-- Preserves historical rows. Uses the same studio timezone as calendar-date-guards.ts.
create or replace function public.guard_calendar_slot_date()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  studio_now timestamp := clock_timestamp() at time zone 'Asia/Manila';
  full_day_closure boolean;
begin
  -- Guard the original record too: an UPDATE cannot move a historical row forward.
  if tg_op in ('UPDATE', 'DELETE') then
    if old.slot_date < studio_now::date then
      raise exception using errcode = '23514', message = 'Past dates are read-only. Select today or a future date.';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;

  if new.slot_date < studio_now::date then
    raise exception using errcode = '23514', message = 'Past dates are read-only. Select today or a future date.';
  end if;
  if new.start_time >= new.end_time then
    raise exception using errcode = '23514', message = 'End time must be later than start time.';
  end if;

  -- This existing sentinel closes a whole day, including today's remaining time.
  full_day_closure := new.status = 'unavailable'
    and new.start_time = time '00:00:00' and new.end_time = time '23:59:00';
  if new.slot_date = studio_now::date and not full_day_closure
    and new.start_time <= studio_now::time then
    raise exception using errcode = '23514', message = 'This start time has already passed. Choose a later time.';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_calendar_slot_date on public.time_slots;
create trigger guard_calendar_slot_date
before insert or update or delete on public.time_slots
for each row execute function public.guard_calendar_slot_date();

-- docs/supabase-calendar-summaries.sql
create index if not exists time_slots_summary_date_idx on public.time_slots(slot_date);

-- Aggregate before PostgREST's row limit; preserve each caller's existing RLS.
create or replace function public.get_calendar_day_summaries(p_month date)
returns table(date date, has_available boolean, has_booked boolean, has_full_day_unavailable boolean, has_unavailable boolean)
language plpgsql stable security invoker set search_path = pg_catalog as $$
declare month_end date;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_month is null or extract(day from p_month) <> 1 then
    raise exception 'A month must start on its first day' using errcode = '22023';
  end if;
  month_end := (p_month + interval '1 month')::date;
  return query
  select flags.day, bool_or(flags.available), bool_or(flags.booked), bool_or(flags.closed), bool_or(flags.unavailable)
  from (
    select b.booking_date as day, false as available, true as booked, false as closed, false as unavailable
    from public.bookings b where b.status = 'confirmed' and b.booking_date >= p_month and b.booking_date < month_end
    union all
    select s.slot_date, s.status = 'available', false,
      s.status = 'unavailable' and s.start_time = time '00:00' and s.end_time = time '23:59', s.status = 'unavailable'
    from public.time_slots s where s.slot_date >= p_month and s.slot_date < month_end
  ) flags
  group by flags.day order by flags.day;
end;
$$;
revoke all on function public.get_calendar_day_summaries(date) from public, anon;
grant execute on function public.get_calendar_day_summaries(date) to authenticated;

-- docs/supabase-booking-expiration.sql
-- Keep the existing client/owner scope, using the studio clock for due requests.
alter policy "Clients can expire their own pending bookings" on public.bookings
using (
  auth.uid() = client_id
  and status = 'pending'
  and (booking_date + start_time) < (clock_timestamp() at time zone 'Asia/Manila')
);

create or replace function public.expire_past_pending_bookings()
returns integer
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  actor_id uuid := auth.uid();
  expired_at timestamptz := clock_timestamp();
  studio_now timestamp := expired_at at time zone 'Asia/Manila';
  expired_count integer;
begin
  if actor_id is null then
    raise exception 'Please sign in before checking bookings.' using errcode = '42501';
  end if;

  -- UPDATE/RETURNING is the only source of history rows. Concurrent calls cannot
  -- write history twice; a history failure rolls the status updates back too.
  with expired as (
    update public.bookings
    set status = 'expired'
    where status = 'pending'
      and (booking_date, start_time) < (studio_now::date, studio_now::time)
      and (client_id = actor_id or (select public.is_admin()))
    returning id, booking_date, start_time, end_time
  )
  insert into public.booking_status_history (booking_id, status, changed_by, reason, metadata, created_at)
  select id, 'expired', actor_id,
    'Booking request expired after the scheduled start time passed.',
    jsonb_build_object('bookingDate', booking_date, 'startTime', start_time,
      'endTime', end_time, 'expiredAt', expired_at), expired_at
  from expired;

  get diagnostics expired_count = row_count;
  return expired_count;
end;
$$;

revoke all on function public.expire_past_pending_bookings() from public, anon;
grant execute on function public.expire_past_pending_bookings() to authenticated;

-- docs/supabase-studio-settings.sql
create table if not exists public.studio_settings (
  id boolean primary key default true,
  studio_name text not null default 'PhotoSync Studio',
  studio_address text,
  contact_phone text,
  contact_email text,
  default_shoot_location text,
  business_hours text,
  updated_at timestamptz not null default now(),
  constraint studio_settings_singleton check (id)
);

alter table public.studio_settings enable row level security;

drop policy if exists "Admins can manage studio settings" on public.studio_settings;
create policy "Admins can manage studio settings"
on public.studio_settings for all
to authenticated
using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists "Signed in users can read studio settings" on public.studio_settings;
create policy "Signed in users can read studio settings"
on public.studio_settings for select
to authenticated
using (true);

insert into public.studio_settings (id, studio_name)
values (true, 'PhotoSync Studio')
on conflict (id) do nothing;

-- docs/supabase-admin-notification-rpc.sql
create or replace function public.create_admin_booking_notification(
  p_booking_id uuid,
  p_title text,
  p_message text
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.notifications (booking_id, title, message, user_id)
  select p_booking_id, p_title, p_message, profiles.id
  from public.profiles
  join public.bookings on bookings.id = p_booking_id
  where profiles.role = 'admin'
    and bookings.client_id = auth.uid();
$$;

grant execute on function public.create_admin_booking_notification(uuid, text, text) to authenticated;

-- docs/supabase-scheduled-booking-reminders.sql
-- Existing reminder rows are preserved. Concurrent app/job inserts are deduped
-- atomically by the partial unique index, not by a check-then-insert race.
create unique index if not exists notifications_booking_reminder_key
on public.notifications(user_id, booking_id) where title = 'Booking reminder';

create or replace function public.generate_booking_reminders(
  p_recipient uuid default null, p_now timestamptz default statement_timestamp()
) returns integer language plpgsql security definer set search_path = pg_catalog as $$
declare inserted_count integer; reminder_date date := (p_now at time zone 'Asia/Manila')::date + 1;
begin
  insert into public.notifications (booking_id, title, message, user_id)
  select b.id, 'Booking reminder',
    case when recipient.role = 'admin' then
      concat(coalesce(b.contact_name, client.full_name, 'A client'), ' has a ', coalesce(pkg.name, 'booking'),
        ' appointment tomorrow at ', to_char(b.start_time, 'FMHH12:MI AM'), '.')
    else concat('Your ', coalesce(pkg.name, 'booking'), ' appointment is tomorrow at ',
        to_char(b.start_time, 'FMHH12:MI AM'), '.') end,
    recipient.id
  from public.bookings b
  join public.profiles recipient on (recipient.id = b.client_id or recipient.role = 'admin')
  left join public.profiles client on client.id = b.client_id
  left join public.packages pkg on pkg.id = b.package_id
  where b.status = 'confirmed' and b.booking_date = reminder_date
    and (p_recipient is null or recipient.id = p_recipient)
    and not exists (select 1 from public.notifications n
      where n.user_id = recipient.id and n.booking_id = b.id and n.title = 'Booking reminder')
  on conflict (user_id, booking_id) where title = 'Booking reminder' do nothing;
  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$$;
revoke all on function public.generate_booking_reminders(uuid, timestamptz) from public, anon, authenticated, service_role;

-- Preserve the existing app API, restricted to the authenticated recipient.
create or replace function public.ensure_booking_reminder_notifications()
returns void language plpgsql security definer set search_path = pg_catalog as $$
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  perform public.generate_booking_reminders(auth.uid());
end;
$$;
revoke all on function public.ensure_booking_reminder_notifications() from public, anon;
grant execute on function public.ensure_booking_reminder_notifications() to authenticated;

create or replace function public.run_scheduled_booking_reminders()
returns integer language sql security definer set search_path = pg_catalog as $$
  select public.generate_booking_reminders();
$$;
revoke all on function public.run_scheduled_booking_reminders() from public, anon, authenticated;
grant execute on function public.run_scheduled_booking_reminders() to service_role;

-- docs/supabase-mark-notification-read.sql
create or replace function public.mark_my_notification_read(
  p_notification_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  updated_count integer;
begin
  if auth.uid() is null then
    return false;
  end if;

  update public.notifications
  set is_read = true
  where id = p_notification_id
    and user_id = auth.uid();

  get diagnostics updated_count = row_count;

  return updated_count > 0;
end;
$$;

grant execute on function public.mark_my_notification_read(uuid) to authenticated;

-- Bulk writes use the same ownership check as individual reads. No user ID
-- parameter is accepted, so callers cannot mark another account's inbox read.
create or replace function public.mark_all_my_notifications_read()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  updated_count integer;
begin
  if current_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  update public.notifications
  set is_read = true
  where user_id = current_user_id
    and is_read = false;

  get diagnostics updated_count = row_count;
  return updated_count;
end;
$$;

revoke all on function public.mark_all_my_notifications_read() from public, anon;
grant execute on function public.mark_all_my_notifications_read() to authenticated;

-- docs/supabase-usernames.sql
alter table public.profiles
add column if not exists username text;

create unique index if not exists profiles_username_unique_idx
on public.profiles (lower(username))
where username is not null and username <> '';

update public.profiles as profile
set username = lower(split_part(coalesce(profile.email, profile.id::text), '@', 1))
where profile.username is null
  and profile.email is not null
  and not exists (
    select 1
    from public.profiles existing
    where lower(existing.username) = lower(split_part(profile.email, '@', 1))
  );

create or replace function public.get_email_for_username(p_username text)
returns text
language sql
security definer
stable
set search_path = public
as $$
  select email
  from public.profiles
  where lower(username) = lower(trim(p_username))
  limit 1;
$$;

-- Username is profile display data, never a public email-directory endpoint.
revoke all on function public.get_email_for_username(text) from public, anon, authenticated;

-- docs/supabase-signup-username-availability.sql
-- Expose only availability for valid signup usernames. The unique index on
-- lower(username) still makes the profile write atomic under concurrent signups.
create or replace function public.is_signup_username_available(p_username text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog
as $$
  with requested as (select lower(btrim(p_username)) as username)
  select case
    when username ~ '^[a-z0-9._]{3,30}$' then not exists (
      select 1
      from public.profiles as profile
      where profile.username is not null
        and profile.username <> ''
        and lower(profile.username) = requested.username
    )
    else null
  end
  from requested;
$$;

revoke all on function public.is_signup_username_available(text) from public, anon, authenticated;
grant execute on function public.is_signup_username_available(text) to service_role;

-- docs/supabase-push-notifications.sql
create table if not exists public.push_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  expo_push_token text not null unique,
  platform text not null check (platform in ('ios', 'android')),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

-- NULL is reserved for older registrations. Delivery excludes them until the
-- device registers again; never guess which login owns an existing token.
alter table public.push_tokens add column if not exists session_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint
    where conrelid = 'public.push_tokens'::regclass and conname = 'push_tokens_session_id_fkey') then
    alter table public.push_tokens add constraint push_tokens_session_id_fkey
      foreign key (session_id) references auth.sessions(id) on delete cascade;
  end if;
end;
$$;

alter table public.push_tokens enable row level security;

drop policy if exists "Users can manage their own push tokens" on public.push_tokens;
create policy "Users can manage their own push tokens"
on public.push_tokens for all
to authenticated
using (auth.uid() = user_id and (session_id is null or session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid))
with check (auth.uid() = user_id and session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid);

drop policy if exists "Service role can manage all push tokens" on public.push_tokens;
create policy "Service role can manage all push tokens"
on public.push_tokens for all
to service_role
using (true)
with check (true);

create index if not exists push_tokens_user_id_idx on public.push_tokens(user_id);
create index if not exists push_tokens_last_seen_at_idx on public.push_tokens(last_seen_at);
create index if not exists push_tokens_session_id_idx on public.push_tokens(session_id);

create or replace function public.register_my_push_token(
  p_expo_push_token text,
  p_platform text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_session_id uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if p_platform is null or p_platform not in ('ios', 'android') then
    raise exception 'Unsupported push token platform.';
  end if;

  if nullif(trim(p_expo_push_token), '') is null then
    raise exception 'Push token required.';
  end if;

  -- Lock the session until this registration commits. A simultaneous logout
  -- then cascades its deletion instead of allowing a token to be recreated.
  perform 1 from auth.sessions
  where id = current_session_id and user_id = auth.uid()
    and (not_after is null or not_after > now())
  for key share;
  if not found then
    raise exception 'Active login session required.';
  end if;

  insert into public.push_tokens (user_id, expo_push_token, platform, session_id, last_seen_at)
  values (auth.uid(), p_expo_push_token, p_platform, current_session_id, now())
  on conflict (expo_push_token) do update set
    user_id = excluded.user_id, platform = excluded.platform,
    session_id = excluded.session_id, last_seen_at = excluded.last_seen_at;
end;
$$;

revoke all on function public.register_my_push_token(text, text) from public, anon;
grant execute on function public.register_my_push_token(text, text) to authenticated;

create or replace function public.unregister_my_push_session()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_session_id uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  removed_count integer;
begin
  if auth.uid() is null or current_session_id is null then
    raise exception 'Authentication required.';
  end if;
  delete from public.push_tokens
  where user_id = auth.uid() and session_id = current_session_id;
  get diagnostics removed_count = row_count;
  return removed_count;
end;
$$;
revoke all on function public.unregister_my_push_session() from public, anon;
grant execute on function public.unregister_my_push_session() to authenticated;

-- Only the push delivery service may enumerate another user's active devices.
create or replace function public.get_active_push_tokens_for_user(p_user_id uuid)
returns table (expo_push_token text, session_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select tokens.expo_push_token, tokens.session_id
  from public.push_tokens tokens
  join auth.sessions sessions on sessions.id = tokens.session_id and sessions.user_id = tokens.user_id
  where tokens.user_id = p_user_id and (sessions.not_after is null or sessions.not_after > now());
$$;
revoke all on function public.get_active_push_tokens_for_user(uuid) from public, anon, authenticated;
grant execute on function public.get_active_push_tokens_for_user(uuid) to service_role;

-- docs/supabase-booking-pagination.sql
-- Bounded booking reads, exact counts, and a small dashboard payload.
-- SECURITY INVOKER preserves existing row-level security on every table.
create index if not exists bookings_created_page_idx on public.bookings(created_at desc, id desc);
create index if not exists bookings_client_page_idx on public.bookings(client_id, created_at desc, id desc);
create index if not exists bookings_status_page_idx on public.bookings(status, created_at desc, id desc);
create index if not exists bookings_status_date_idx on public.bookings(status, booking_date, start_time);
create index if not exists notifications_user_page_idx on public.notifications(user_id, created_at desc, id desc);
create index if not exists notifications_unread_page_idx on public.notifications(user_id, created_at desc, id desc) where not is_read;

create or replace function public.get_booking_page(
  p_scope text default 'client', p_status text default 'all', p_date_filter text default 'all',
  p_search text default '', p_booking_id uuid default null, p_dashboard boolean default false,
  p_cursor_created_at timestamptz default null, p_cursor_id uuid default null, p_limit integer default 30
) returns jsonb language plpgsql stable security invoker
set search_path = pg_catalog
-- Choose the matching paging/date index for each filter and dashboard request.
-- This setting is local to the function, never changed globally.
set plan_cache_mode = force_custom_plan as $$
declare
  actor uuid := auth.uid();
  today date := (statement_timestamp() at time zone 'Asia/Manila')::date;
  page_size integer := least(greatest(coalesce(p_limit, 30), 1), 30);
  counts jsonb := null;
  rows jsonb;
  visible_rows jsonb;
  last_row jsonb;
  needle text := lower(trim(coalesce(p_search, '')));
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_scope is null or p_scope not in ('client', 'admin') or (p_scope = 'admin' and not public.is_admin(actor))
    or (p_dashboard and p_scope <> 'admin') then
    raise exception 'Booking scope is not authorized' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('all', 'approved', 'pending', 'confirmed', 'completed', 'cancelled', 'rejected', 'expired')
    or p_date_filter is null or p_date_filter not in ('all', 'today', 'tomorrow', 'thisWeek', 'upcoming') then
    raise exception 'Invalid booking filter' using errcode = '22023';
  end if;
  if (p_cursor_created_at is null) <> (p_cursor_id is null) then
    raise exception 'Incomplete booking cursor' using errcode = '22023';
  end if;
  if p_booking_id is null and p_cursor_id is null then
    select jsonb_build_object('all', count(*), 'pending', count(*) filter(where status = 'pending'),
      'confirmed', count(*) filter(where status = 'confirmed'), 'completed', count(*) filter(where status = 'completed'),
      'cancelled', count(*) filter(where status = 'cancelled'), 'rejected', count(*) filter(where status = 'rejected'),
      'expired', count(*) filter(where status = 'expired'), 'approved', count(*) filter(where status in ('confirmed','completed')),
      'closed', count(*) filter(where status in ('cancelled','rejected','expired')),
      'today', count(*) filter(where status = 'confirmed' and booking_date = today),
      'upcoming', count(*) filter(where status = 'confirmed' and booking_date > today)) into counts
    from public.bookings where p_scope = 'admin' or client_id = actor;
  end if;
  if p_dashboard then page_size := 3; end if;
  select coalesce(jsonb_agg(row_data order by
    case when p_dashboard then booking_date end asc, case when p_dashboard then start_time end asc,
    case when not p_dashboard then created_at end desc, id desc), '[]'::jsonb) into rows from (
    select jsonb_build_object('id', b.id, 'created_at', b.created_at, 'client_id', b.client_id,
      'booking_date', b.booking_date, 'start_time', b.start_time, 'end_time', b.end_time, 'status', b.status,
      'contact_name', b.contact_name, 'contact_email', b.contact_email, 'contact_phone', b.contact_phone,
      'notes', b.notes, 'people_count', b.people_count, 'session_theme', b.session_theme,
      'shoot_location', b.shoot_location, 'special_requests', b.special_requests, 'rejection_reason', b.rejection_reason,
      'profiles', jsonb_build_object('avatar_url', pr.avatar_url, 'email', pr.email, 'phone', pr.phone, 'full_name', pr.full_name),
      'services', jsonb_build_object('name', s.name),
      'packages', jsonb_build_object('name', pk.name, 'price', pk.price, 'inclusions', pk.inclusions, 'image_url', pk.image_url)) as row_data,
      b.booking_date, b.start_time, b.created_at, b.id
    from public.bookings b
      left join public.profiles pr on pr.id = b.client_id
      left join public.services s on s.id = b.service_id
      left join public.packages pk on pk.id = b.package_id
    where (p_scope = 'admin' or b.client_id = actor)
      and (p_booking_id is null or b.id = p_booking_id)
      and (not p_dashboard or (b.status = 'confirmed' and b.booking_date >= today
        and (coalesce((counts->>'today')::bigint, 0) = 0 or b.booking_date = today)))
      and (p_status = 'all' or b.status = p_status or (p_scope = 'client' and p_status = 'cancelled' and b.status in ('cancelled','rejected','expired'))
        or (p_status = 'approved' and b.status in ('confirmed','completed')))
      and (p_date_filter = 'all' or (p_date_filter = 'today' and b.booking_date = today)
        or (p_date_filter = 'tomorrow' and b.booking_date = today + 1)
        or (p_date_filter = 'upcoming' and b.booking_date >= today)
        or (p_date_filter = 'thisWeek' and b.booking_date between today - extract(dow from today)::integer and today - extract(dow from today)::integer + 6))
      and (needle = '' or strpos(lower(coalesce(b.contact_name, pr.full_name, 'Client')), needle) > 0
        or strpos(lower(coalesce(s.name, 'Service')), needle) > 0 or strpos(lower(coalesce(pk.name, 'Package')), needle) > 0
        or strpos(lower(to_char(b.booking_date, 'Mon FMDD, YYYY')), needle) > 0 or strpos(b.booking_date::text, needle) > 0)
      and (p_cursor_id is null or (b.created_at, b.id) < (p_cursor_created_at, p_cursor_id))
    order by case when p_dashboard then b.booking_date end asc, case when p_dashboard then b.start_time end asc,
      case when not p_dashboard then b.created_at end desc, b.id desc
    limit case when p_booking_id is not null then 1 else page_size + 1 end
  ) page;
  select coalesce(jsonb_agg(value order by ordinality), '[]'::jsonb) into visible_rows
    from jsonb_array_elements(rows) with ordinality where ordinality <= page_size;
  last_row := visible_rows->(jsonb_array_length(visible_rows) - 1);
  return jsonb_build_object('items', visible_rows, 'counts', counts,
    'hasMore', not p_dashboard and jsonb_array_length(rows) > page_size,
    'nextCursor', case when not p_dashboard and jsonb_array_length(rows) > page_size
      then jsonb_build_object('createdAt', last_row->>'created_at', 'id', last_row->>'id') else null end);
end;
$$;
revoke all on function public.get_booking_page(text,text,text,text,uuid,boolean,timestamptz,uuid,integer) from public, anon;
grant execute on function public.get_booking_page(text,text,text,text,uuid,boolean,timestamptz,uuid,integer) to authenticated;

-- docs/supabase-messaging.sql
-- Additive messaging migration. Apply to staging first; no booking policies change.
-- Requires profiles/bookings and docs/supabase-push-notifications.sql.
-- Every flag is OFF and the pilot allowlist is empty on first installation.
create table if not exists public.messaging_config (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  realtime_enabled boolean not null default false,
  push_enabled boolean not null default false,
  allow_all boolean not null default false
);
insert into public.messaging_config(id) values(true) on conflict do nothing;
create table if not exists public.messaging_allowlist (
  user_id uuid primary key references public.profiles(id) on delete cascade
);
-- Enrollment is a service operation, independent of the existing admin role.
-- A newly promoted admin receives no chat access until explicitly enrolled.
create table if not exists public.messaging_admins (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  enrolled_at timestamptz not null default now()
);
create table if not exists public.messaging_conversations (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null unique references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  latest_sequence bigint not null default 0 check (latest_sequence between 0 and 9007199254740991),
  last_message_preview text,
  last_message_at timestamptz
);
create table if not exists public.messaging_participants (
  conversation_id uuid not null references public.messaging_conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  read_sequence bigint not null default 0 check (read_sequence between 0 and 9007199254740991),
  unread_count bigint not null default 0 check (unread_count between 0 and 9007199254740991),
  sort_at timestamptz not null default now(),
  primary key(conversation_id,user_id)
);
create index if not exists messaging_participants_inbox_idx
  on public.messaging_participants(user_id,sort_at desc,conversation_id desc);
create table if not exists public.messaging_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.messaging_conversations(id) on delete cascade,
  -- Historical sender identity survives studio-account removal. The RPC derives
  -- it from the current authenticated profile; direct client inserts are denied.
  sender_id uuid not null,
  client_send_id uuid not null,
  sequence bigint not null check (sequence between 1 and 9007199254740991),
  body text not null check (char_length(body) between 1 and 2000 and char_length(btrim(body)) > 0),
  created_at timestamptz not null default clock_timestamp(),
  -- Preserve the accepted send payload if a booking is later deleted. New
  -- references are validated by the send RPC, and a historical link may expire.
  booking_id uuid,
  unique(sender_id,client_send_id),
  unique(conversation_id,sequence)
);
create table if not exists public.messaging_rate_limits (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  window_started_at timestamptz not null default clock_timestamp(),
  send_count integer not null default 0
);
create table if not exists public.messaging_push_jobs (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.messaging_messages(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  phase text not null default 'send' check (phase in ('send','receipt')),
  status text not null default 'queued' check (status in ('queued','processing','complete','skipped','failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  claim_id uuid,
  lease_until timestamptz,
  deliveries jsonb not null default '[]'::jsonb check (jsonb_typeof(deliveries)='array'),
  error_code text,
  unique(message_id,recipient_id)
);
create index if not exists messaging_push_jobs_due_idx
  on public.messaging_push_jobs(next_attempt_at,id) where status in ('queued','processing');

-- Private helpers: caller-supplied identities are never granted to app roles.
create or replace function public.messaging_account_enabled(p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.messaging_config c join public.profiles p on p.id=p_user_id
    where c.id and c.enabled and (p.role='client' or
      (p.role='admin' and exists(select 1 from public.messaging_admins a where a.user_id=p_user_id)))
      and (c.allow_all or exists(select 1 from public.messaging_allowlist a where a.user_id=p_user_id)));
$$;
create or replace function public.messaging_recipient_access(p_conversation_id uuid,p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.messaging_account_enabled(p_user_id) and exists(
    select 1 from public.messaging_participants m
    join public.messaging_conversations c on c.id=m.conversation_id
    join public.profiles p on p.id=m.user_id
    where m.conversation_id=p_conversation_id and m.user_id=p_user_id
      and ((p.role='client' and c.client_id=p_user_id) or
        (p.role='admin' and exists(select 1 from public.messaging_admins a where a.user_id=p_user_id))));
$$;
create or replace function public.messaging_can_access(p_conversation_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and public.messaging_recipient_access(p_conversation_id,auth.uid());
$$;
create or replace function public.get_my_messaging_capability()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('enabled',public.messaging_account_enabled(auth.uid()),
    'realtime_enabled',public.messaging_account_enabled(auth.uid()) and c.realtime_enabled,
    'push_enabled',public.messaging_account_enabled(auth.uid()) and c.push_enabled,
    'role',coalesce((select role from public.profiles where id=auth.uid()),'client'),
    'user_id',auth.uid(),'schema_version',1)
  from public.messaging_config c where c.id;
$$;

create or replace function public.enroll_messaging_admin(p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  perform 1 from public.messaging_config where id for update;
  perform 1 from public.profiles where id=p_user_id and role='admin' for share;
  if not found then raise exception using errcode='22023',message='A current admin is required.'; end if;
  insert into public.messaging_admins(user_id) values(p_user_id) on conflict do nothing;
  if not found then return; end if; -- Idempotent enrollment never resets reads.
  -- Lock each conversation in a stable order, matching send/read locking.
  for c in select id,latest_sequence,coalesce(last_message_at,created_at) as sort_at
    from public.messaging_conversations order by id for update loop
    insert into public.messaging_participants(conversation_id,user_id,read_sequence,sort_at)
      values(c.id,p_user_id,c.latest_sequence,c.sort_at) on conflict(conversation_id,user_id)
      do update set read_sequence=excluded.read_sequence,unread_count=0,sort_at=excluded.sort_at;
  end loop;
end;
$$;

create or replace function public.messaging_remove_revoked_admin()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Do not acquire the config row here: the profile UPDATE already holds a
  -- profile lock, while sends/enrollment lock config before the profile.
  delete from public.messaging_admins where user_id=new.id;
  delete from public.messaging_participants where user_id=new.id;
  return new;
end;
$$;
drop trigger if exists messaging_admin_role_revoked on public.profiles;
create trigger messaging_admin_role_revoked after update of role on public.profiles
  for each row when(old.role='admin' and new.role<>'admin')
  execute function public.messaging_remove_revoked_admin();
create or replace function public.remove_messaging_admin(p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.messaging_config where id for update;
  delete from public.messaging_admins where user_id=p_user_id;
  delete from public.messaging_participants where user_id=p_user_id;
end;
$$;

create or replace function public.get_my_messaging_unread_count()
returns bigint language plpgsql stable security definer set search_path = '' as $$
declare total bigint;
begin
  if not public.messaging_account_enabled(auth.uid()) then
    raise exception using errcode='42501',message='Messaging is unavailable.';
  end if;
  select coalesce(sum(unread_count),0) into total from public.messaging_participants
    where user_id=auth.uid() and public.messaging_can_access(conversation_id);
  return least(total,9007199254740991);
end;
$$;
-- Serializes admin enrollment with new-conversation membership creation.
-- Both operations hold this singleton row lock only for their transaction.
create or replace function public.get_or_create_my_conversation(p_booking_id uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid(); conversation uuid; c public.messaging_conversations;
begin
  perform 1 from public.messaging_config where id for update;
  perform 1 from public.profiles where id=actor and role='client' for share;
  if not found or not public.messaging_account_enabled(actor) then
    raise exception using errcode='42501',message='Messaging is unavailable.';
  end if;
  if p_booking_id is not null and not exists(select 1 from public.bookings where id=p_booking_id and client_id=actor) then
    raise exception using errcode='42501',message='Booking is unavailable.';
  end if;
  insert into public.messaging_conversations(client_id) values(actor) on conflict(client_id) do nothing;
  select * into c from public.messaging_conversations where client_id=actor for update;
  conversation := c.id;
  insert into public.messaging_participants(conversation_id,user_id,sort_at)
    values(conversation,actor,coalesce(c.last_message_at,c.created_at)) on conflict do nothing;
  insert into public.messaging_participants(conversation_id,user_id,read_sequence,sort_at)
    select conversation,a.user_id,c.latest_sequence,coalesce(c.last_message_at,c.created_at)
    from public.messaging_admins a join public.profiles p on p.id=a.user_id and p.role='admin'
    on conflict do nothing;
  return conversation;
end;
$$;

create or replace function public.get_my_messaging_inbox(p_limit integer default 30,p_cursor text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare lim integer := least(30,greatest(1,coalesce(p_limit,30))); boundary jsonb;
  boundary_at timestamptz; boundary_id uuid; result jsonb; more boolean; next_value text;
begin
  if not public.messaging_account_enabled(auth.uid()) then
    raise exception using errcode='42501',message='Messaging is unavailable.';
  end if;
  if p_cursor is not null then
    begin
      boundary := p_cursor::jsonb; boundary_at := (boundary->>'at')::timestamptz; boundary_id := (boundary->>'id')::uuid;
      if boundary_at is null or boundary_id is null then raise exception 'Missing cursor fields'; end if;
    exception when others then raise exception using errcode='22023',message='Invalid inbox cursor.'; end;
  end if;
  with candidates as not materialized (
    select m.conversation_id as id,c.client_id,
      case when p.role='admin' then coalesce(nullif(client.full_name,''),nullif(client.username,''),'Client') else 'PhotoSync Studio' end as title,
      c.last_message_preview,c.last_message_at,c.latest_sequence,m.unread_count,m.sort_at
    from public.messaging_participants m join public.messaging_conversations c on c.id=m.conversation_id
    join public.profiles p on p.id=m.user_id join public.profiles client on client.id=c.client_id
    where m.user_id=auth.uid() and public.messaging_can_access(c.id)
  ), page as materialized (
    (select * from candidates where boundary_at is null
      order by sort_at desc,id desc limit lim+1)
    union all
    (select * from candidates where boundary_at is not null
      and (sort_at,id)<(boundary_at,boundary_id)
      order by sort_at desc,id desc limit lim+1)
  ), selected as (select * from page order by sort_at desc,id desc limit lim)
  select coalesce(jsonb_agg(to_jsonb(selected)-'sort_at' order by sort_at desc,id desc),'[]'::jsonb),
    (select count(*)>lim from page),
    (select jsonb_build_object('at',sort_at,'id',id)::text from selected order by sort_at,id limit 1)
  into result,more,next_value from selected;
  return jsonb_build_object('items',result,'has_more',more,'next_cursor',case when more then next_value else null end);
end;
$$;

create or replace function public.get_messaging_messages(p_conversation_id uuid,p_limit integer default 30,
  p_before_sequence bigint default null,p_after_sequence bigint default null)
returns jsonb language plpgsql security definer set search_path = '' set plan_cache_mode = force_custom_plan as $$
declare lim integer := least(30,greatest(1,coalesce(p_limit,30))); result jsonb; more boolean; next_value text;
begin
  if not public.messaging_can_access(p_conversation_id) then
    raise exception using errcode='42501',message='Conversation is unavailable.';
  end if;
  if (p_before_sequence is not null and p_after_sequence is not null) or
    coalesce(p_before_sequence,0)<0 or coalesce(p_after_sequence,0)<0 or
    coalesce(p_before_sequence,0)>9007199254740991 or coalesce(p_after_sequence,0)>9007199254740991 then
    raise exception using errcode='22023',message='Invalid history boundary.';
  end if;
  with page as materialized (
    select * from public.messaging_messages where conversation_id=p_conversation_id
      and (p_before_sequence is null or sequence<p_before_sequence)
      and (p_after_sequence is null or sequence>p_after_sequence)
    order by case when p_after_sequence is not null then sequence end asc,
      case when p_after_sequence is null then sequence end desc limit lim+1
  ), selected as (
    select * from page order by case when p_after_sequence is not null then sequence end asc,
      case when p_after_sequence is null then sequence end desc limit lim
  )
  select coalesce(jsonb_agg(to_jsonb(selected) order by sequence),'[]'::jsonb),
    (select count(*)>lim from page),
    (case when p_after_sequence is not null then max(sequence) else min(sequence) end)::text
  into result,more,next_value from selected;
  return jsonb_build_object('items',result,'has_more',more,'next_cursor',case when more then next_value else null end);
end;
$$;

-- Hints contain identifiers only. Realtime access is cached until JWT refresh;
-- every authoritative read still verifies current permissions in PostgreSQL.
create or replace function public.messaging_emit_changed(p_conversation_id uuid,p_message_id uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare recipient record; hint jsonb := jsonb_build_object('conversation_id',p_conversation_id,'message_id',p_message_id);
begin
  if not exists(select 1 from public.messaging_config where id and enabled and realtime_enabled) then return; end if;
  begin
    perform realtime.send(hint,'changed','messaging:conversation:' || p_conversation_id::text,true);
    for recipient in select user_id from public.messaging_participants where conversation_id=p_conversation_id
      and public.messaging_recipient_access(p_conversation_id,user_id) loop
      perform realtime.send(hint,'changed','messaging:user:' || recipient.user_id::text,true);
    end loop;
  exception when others then
    -- Broadcast is an optimization. Its outage must not undo accepted text.
    raise warning 'Messaging change hint unavailable';
  end;
end;
$$;

create or replace function public.send_messaging_message(p_conversation_id uuid,p_client_send_id uuid,
  p_body text,p_booking_id uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid(); existing public.messaging_messages; saved public.messaging_messages;
  conversation public.messaging_conversations; throttle public.messaging_rate_limits;
begin
  perform 1 from public.messaging_config where id for share;
  perform 1 from public.profiles where id=actor for share;
  if not public.messaging_can_access(p_conversation_id) then
    raise exception using errcode='42501',message='Conversation is unavailable.';
  end if;
  if p_client_send_id is null or p_body is null or char_length(p_body)>2000 or char_length(btrim(p_body))=0 then
    raise exception using errcode='22023',message='Message must contain 1 to 2000 characters.';
  end if;
  -- The sender lock covers cross-conversation send-ID races and rate limits.
  insert into public.messaging_rate_limits(user_id) values(actor) on conflict do nothing;
  select * into throttle from public.messaging_rate_limits where user_id=actor for update;
  select * into existing from public.messaging_messages where sender_id=actor and client_send_id=p_client_send_id;
  if found then
    if existing.conversation_id<>p_conversation_id or existing.body<>p_body or existing.booking_id is distinct from p_booking_id then
      raise exception using errcode='22023',message='Send identifier was already used with a different payload.';
    end if;
    return to_jsonb(existing);
  end if;
  select * into conversation from public.messaging_conversations where id=p_conversation_id for update;
  if p_booking_id is not null and not exists(select 1 from public.bookings where id=p_booking_id and client_id=conversation.client_id) then
    raise exception using errcode='42501',message='Booking is unavailable.';
  end if;
  if throttle.window_started_at<=clock_timestamp()-interval '1 minute' then
    update public.messaging_rate_limits set window_started_at=clock_timestamp(),send_count=1 where user_id=actor;
  elsif throttle.send_count>=30 then
    raise exception using errcode='P0001',message='Message rate limit reached. Please try again shortly.';
  else
    update public.messaging_rate_limits set send_count=send_count+1 where user_id=actor;
  end if;
  if conversation.latest_sequence>=9007199254740991 then
    raise exception using errcode='22003',message='Conversation sequence limit reached.';
  end if;
  insert into public.messaging_messages(conversation_id,sender_id,client_send_id,sequence,body,booking_id)
    values(p_conversation_id,actor,p_client_send_id,conversation.latest_sequence+1,p_body,p_booking_id) returning * into saved;
  update public.messaging_conversations set latest_sequence=saved.sequence,
    last_message_preview=left(saved.body,140),last_message_at=saved.created_at where id=p_conversation_id;
  update public.messaging_participants set sort_at=saved.created_at,
    unread_count=unread_count+case when user_id<>actor then 1 else 0 end where conversation_id=p_conversation_id;
  -- Queue atomically even while push is disabled. A disabled worker claims no work.
  insert into public.messaging_push_jobs(message_id,recipient_id)
    select saved.id,m.user_id from public.messaging_participants m
    where m.conversation_id=p_conversation_id and m.user_id<>actor
      and public.messaging_recipient_access(p_conversation_id,m.user_id) on conflict do nothing;
  perform public.messaging_emit_changed(p_conversation_id,saved.id);
  return to_jsonb(saved);
end;
$$;

create or replace function public.mark_messaging_read(p_conversation_id uuid,p_sequence bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
declare latest bigint; prior bigint; target bigint;
begin
  if not public.messaging_can_access(p_conversation_id) then
    raise exception using errcode='42501',message='Conversation is unavailable.';
  end if;
  select latest_sequence into latest from public.messaging_conversations where id=p_conversation_id for update;
  if p_sequence is null or p_sequence<0 or p_sequence>latest then
    raise exception using errcode='22023',message='Invalid read position.';
  end if;
  select read_sequence into prior from public.messaging_participants
    where conversation_id=p_conversation_id and user_id=auth.uid() for update;
  target := greatest(prior,p_sequence);
  update public.messaging_participants set read_sequence=target,
    unread_count=(select count(*) from public.messaging_messages where conversation_id=p_conversation_id
      and sequence>target and sender_id<>auth.uid())
    where conversation_id=p_conversation_id and user_id=auth.uid();
  -- A read hint belongs only to this user's summary channel.
  if exists(select 1 from public.messaging_config where id and realtime_enabled) then
    begin perform realtime.send(jsonb_build_object('conversation_id',p_conversation_id),'changed','messaging:user:' || auth.uid()::text,true);
    exception when others then raise warning 'Messaging read hint unavailable'; end;
  end if;
  return true;
end;
$$;

-- No app role receives direct write grants; server messages cannot be edited.
-- Deletion remains a service operation for account deletion/retention only.
create or replace function public.messaging_reject_message_update()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception using errcode='42501',message='Accepted messages are immutable.';
end;
$$;
drop trigger if exists messaging_message_immutable on public.messaging_messages;
create trigger messaging_message_immutable before update on public.messaging_messages
  for each row execute function public.messaging_reject_message_update();

-- Trusted queue API. Lease IDs fence late workers; SKIP LOCKED supports multiple
-- invocations without claiming the same job. Per-device checkpoints avoid
-- resending accepted tickets after partial provider failures.
create or replace function public.claim_messaging_push_jobs(p_limit integer default 5)
returns setof public.messaging_push_jobs language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select 1 from public.messaging_config where id and enabled and push_enabled) then return; end if;
  -- Claims count attempts before network work, so a repeatedly crashing worker
  -- cannot retry forever. Preserve accepted tickets for their receipt phase.
  update public.messaging_push_jobs j set
    phase=case when j.phase='send' and exists(select 1 from jsonb_array_elements(j.deliveries) d where d->>'state'='accepted') then 'receipt' else j.phase end,
    status=case when j.phase='send' and exists(select 1 from jsonb_array_elements(j.deliveries) d where d->>'state'='accepted') then 'queued' else 'failed' end,
    attempts=0,next_attempt_at=clock_timestamp()+interval '15 minutes',claim_id=null,lease_until=null,error_code='WorkerAttemptLimit'
    where j.status='processing' and j.lease_until<clock_timestamp() and j.attempts>=8;
  return query with due as (
    select id from public.messaging_push_jobs where next_attempt_at<=clock_timestamp()
      and (status='queued' or (status='processing' and lease_until<clock_timestamp()))
    order by next_attempt_at,id for update skip locked limit least(5,greatest(1,coalesce(p_limit,5)))
  ) update public.messaging_push_jobs j set status='processing',attempts=j.attempts+1,claim_id=gen_random_uuid(),
    lease_until=clock_timestamp()+interval '2 minutes' from due where j.id=due.id returning j.*;
end;
$$;
create or replace function public.get_messaging_push_context(p_job_id uuid,p_claim_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('message_id',m.id,'conversation_id',m.conversation_id,
    'user_id',j.recipient_id,'role',p.role,
    'allowed',public.messaging_recipient_access(m.conversation_id,j.recipient_id) and m.sender_id<>j.recipient_id,
    'enabled',exists(select 1 from public.messaging_config where id and enabled and push_enabled))
  from public.messaging_push_jobs j join public.messaging_messages m on m.id=j.message_id
    join public.profiles p on p.id=j.recipient_id
  where j.id=p_job_id and j.claim_id=p_claim_id and j.status='processing' and j.lease_until>clock_timestamp();
$$;
create or replace function public.checkpoint_messaging_push_job(p_job_id uuid,p_claim_id uuid,p_deliveries jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare recipient uuid;
begin
  if jsonb_typeof(p_deliveries)<>'array' or jsonb_array_length(p_deliveries)>1000 then
    raise exception using errcode='22023',message='Invalid delivery checkpoint.';
  end if;
  update public.messaging_push_jobs set deliveries=p_deliveries,lease_until=clock_timestamp()+interval '2 minutes'
    where id=p_job_id and claim_id=p_claim_id and status='processing' and lease_until>clock_timestamp()
    returning recipient_id into recipient;
  if not found then return false; end if;
  delete from public.push_tokens t using jsonb_array_elements(p_deliveries) d
    where t.user_id=recipient and t.expo_push_token=d->>'token' and t.session_id::text=d->>'session_id'
      and d->>'error_code'='DeviceNotRegistered';
  return true;
end;
$$;
create or replace function public.finish_messaging_push_job(p_job_id uuid,p_claim_id uuid,p_outcome text,p_error_code text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare job public.messaging_push_jobs; has_accepted boolean; next_phase text; next_status text;
  next_attempts integer; delay_seconds double precision;
begin
  select * into job from public.messaging_push_jobs where id=p_job_id and claim_id=p_claim_id
    and status='processing' and lease_until>clock_timestamp() for update;
  if not found then return false; end if;
  if p_outcome not in ('sent','retry','continue','complete','skip','pause') then
    raise exception using errcode='22023',message='Invalid delivery outcome.';
  end if;
  has_accepted := exists(select 1 from jsonb_array_elements(job.deliveries) d where d->>'state'='accepted');
  next_phase := job.phase; next_attempts := job.attempts; next_status := 'queued';
  delay_seconds := least(3600,30*power(2,least(next_attempts,7)))+random()*15;
  if p_outcome='continue' then next_attempts:=greatest(0,job.attempts-1); delay_seconds:=1;
  elsif p_outcome='pause' then next_attempts:=greatest(0,job.attempts-1); delay_seconds:=60;
  elsif p_outcome='skip' then next_status:='skipped';
  elsif p_outcome='complete' then next_status:='complete';
  elsif p_outcome='sent' or (p_outcome='retry' and next_attempts>=8 and job.phase='send' and has_accepted) then
    if has_accepted then next_phase:='receipt'; next_attempts:=0; delay_seconds:=900;
    else next_status:='complete'; end if;
  elsif next_attempts>=8 then next_status:='failed'; end if;
  if p_outcome='retry' and job.attempts>=8 then
    update public.messaging_push_jobs set deliveries=(
      select coalesce(jsonb_agg(case when d->>'state'='retry' or (job.phase='receipt' and d->>'state'='accepted')
        then d || jsonb_build_object('state','failed','error_code',coalesce(d->>'error_code','AttemptLimit')) else d end),'[]'::jsonb)
      from jsonb_array_elements(job.deliveries) d) where id=p_job_id;
  end if;
  update public.messaging_push_jobs set phase=next_phase,status=next_status,attempts=next_attempts,
    next_attempt_at=clock_timestamp()+make_interval(secs=>delay_seconds),claim_id=null,lease_until=null,
    error_code=left(p_error_code,80) where id=p_job_id;
  return true;
end;
$$;

create or replace function public.messaging_can_receive_topic(p_topic text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare conversation uuid;
begin
  if auth.uid() is null or not public.messaging_account_enabled(auth.uid()) or not exists(
    select 1 from public.messaging_config where id and realtime_enabled) then return false; end if;
  if p_topic='messaging:user:' || auth.uid()::text then return true; end if;
  if p_topic !~ '^messaging:conversation:[0-9a-fA-F-]{36}$' then return false; end if;
  begin conversation:=substring(p_topic from 24)::uuid; exception when invalid_text_representation then return false; end;
  return public.messaging_can_access(conversation);
end;
$$;

-- Enforce RLS even on otherwise non-queryable config/queue tables.
alter table public.messaging_config enable row level security;
alter table public.messaging_allowlist enable row level security;
alter table public.messaging_admins enable row level security;
alter table public.messaging_conversations enable row level security;
alter table public.messaging_participants enable row level security;
alter table public.messaging_messages enable row level security;
alter table public.messaging_rate_limits enable row level security;
alter table public.messaging_push_jobs enable row level security;
revoke all on public.messaging_config,public.messaging_allowlist,public.messaging_admins,
  public.messaging_conversations,public.messaging_participants,public.messaging_messages,
  public.messaging_rate_limits,public.messaging_push_jobs from public,anon,authenticated;
grant select on public.messaging_conversations,public.messaging_participants,public.messaging_messages to authenticated;
grant all on public.messaging_config,public.messaging_allowlist,public.messaging_admins,
  public.messaging_conversations,public.messaging_participants,public.messaging_messages,
  public.messaging_rate_limits,public.messaging_push_jobs to service_role;
drop policy if exists messaging_conversation_read on public.messaging_conversations;
create policy messaging_conversation_read on public.messaging_conversations for select to authenticated
  using (public.messaging_can_access(id));
drop policy if exists messaging_participant_read on public.messaging_participants;
create policy messaging_participant_read on public.messaging_participants for select to authenticated
  using (user_id=(select auth.uid()) and public.messaging_can_access(conversation_id));
drop policy if exists messaging_message_read on public.messaging_messages;
create policy messaging_message_read on public.messaging_messages for select to authenticated
  using (public.messaging_can_access(conversation_id));
-- Do NOT ALTER realtime.messages: Supabase owns its already-enabled RLS.
drop policy if exists photosync_messaging_broadcast_read on realtime.messages;
create policy photosync_messaging_broadcast_read on realtime.messages for select to authenticated
  using (extension='broadcast' and public.messaging_can_receive_topic((select realtime.topic())));
-- No INSERT policy is added: clients cannot publish trusted change hints.

-- Explicit grants avoid PostgreSQL's default PUBLIC EXECUTE on definers.
revoke all on function public.messaging_account_enabled(uuid),public.messaging_recipient_access(uuid,uuid),
  public.messaging_emit_changed(uuid,uuid),public.enroll_messaging_admin(uuid),public.remove_messaging_admin(uuid),
  public.claim_messaging_push_jobs(integer),public.get_messaging_push_context(uuid,uuid),
  public.checkpoint_messaging_push_job(uuid,uuid,jsonb),public.finish_messaging_push_job(uuid,uuid,text,text),
  public.messaging_reject_message_update(),public.messaging_remove_revoked_admin() from public,anon,authenticated;
revoke all on function public.get_my_messaging_capability(),public.messaging_can_access(uuid),
  public.get_my_messaging_unread_count(),
  public.get_or_create_my_conversation(uuid),public.get_my_messaging_inbox(integer,text),
  public.get_messaging_messages(uuid,integer,bigint,bigint),public.send_messaging_message(uuid,uuid,text,uuid),
  public.mark_messaging_read(uuid,bigint),public.messaging_can_receive_topic(text) from public,anon;
grant execute on function public.get_my_messaging_capability(),public.messaging_can_access(uuid),
  public.get_my_messaging_unread_count(),
  public.get_or_create_my_conversation(uuid),public.get_my_messaging_inbox(integer,text),
  public.get_messaging_messages(uuid,integer,bigint,bigint),public.send_messaging_message(uuid,uuid,text,uuid),
  public.mark_messaging_read(uuid,bigint),public.messaging_can_receive_topic(text) to authenticated;
grant execute on function public.enroll_messaging_admin(uuid),public.remove_messaging_admin(uuid),
  public.claim_messaging_push_jobs(integer),public.get_messaging_push_context(uuid,uuid),
  public.checkpoint_messaging_push_job(uuid,uuid,jsonb),public.finish_messaging_push_job(uuid,uuid,text,text) to service_role;
-- Staging/pilot setup (execute separately as a trusted operator):
-- insert into messaging_allowlist(user_id) values('<client>'),('<admin>');
-- select enroll_messaging_admin('<admin>');
-- update messaging_config set enabled=true where id; -- realtime/push stay off
-- Later, enable realtime only after checking that unrelated realtime.messages
-- policies cannot authorize messaging:* topics and public channel access is off.
-- A profile-role trigger removes enrollment on admin revocation. For removing
-- chat access while keeping the admin role, call remove_messaging_admin(user_id).

-- scripts/staging-bootstrap.access.sql
-- Explicit app access for new Supabase projects with deny-by-default grants.
-- Run only after the full staging manifest. RLS remains the authorization layer.
-- Do not grant ALL TABLES: messaging config/queues must stay inaccessible to clients.
grant usage on schema public to anon, authenticated, service_role;
grant select on public.services, public.packages to anon;
grant select, insert, update on public.profiles, public.services, public.packages,
  public.bookings, public.notifications, public.studio_settings to authenticated;
grant select, insert, update, delete on public.time_slots to authenticated;
grant select, insert on public.audit_logs, public.booking_status_history to authenticated;
-- Push registration is RPC-only. Its SECURITY DEFINER functions own the table writes.
grant select on public.notifications to service_role;
-- Staging Auth verification sets and revokes disposable users' application roles.
grant select, update on public.profiles to service_role;
grant execute on function public.is_admin(uuid) to authenticated;
revoke all on function public.get_email_for_username(text) from public, anon, authenticated;
grant execute on function public.create_admin_booking_notification(uuid, text, text),
  public.mark_my_notification_read(uuid) to authenticated;
-- Function defaults can grant each Supabase role directly. Revoking PUBLIC
-- alone does not remove those explicit anonymous privileges.
revoke execute on function public.is_admin(uuid),
  public.create_admin_booking_notification(uuid, text, text),
  public.get_active_booking_slots(date, uuid), public.mark_my_notification_read(uuid)
  from public, anon;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
-- Current feature migrations already grant all other app RPCs individually.

-- scripts/staging-bootstrap.extensions.sql
-- Keep extension APIs outside the application's exposed public schema.
-- Existing exclusion constraints retain their operator/index dependencies by OID.
create schema if not exists extensions;
alter extension btree_gist set schema extensions;

-- docs/supabase-staging-indexes.sql
-- Additive FK indexes identified on the fresh PhotoSync staging bootstrap.
-- Apply after the base, booking pagination, and messaging SQL. No policies,
-- privileges, feature flags, worker configuration, or stored rows are changed.
-- These ordinary indexes are intended for the newly created staging database;
-- plan index creation separately before applying to a large production table.
create index if not exists audit_logs_actor_id_idx
  on public.audit_logs(actor_id);

-- The leading booking_id also supports FK checks; trailing keys support
-- retrieving a booking's most recent history without a separate sort/index.
create index if not exists booking_status_history_booking_page_idx
  on public.booking_status_history(booking_id,created_at desc,id desc);
create index if not exists booking_status_history_changed_by_idx
  on public.booking_status_history(changed_by);

create index if not exists bookings_package_id_idx
  on public.bookings(package_id);
create index if not exists bookings_service_id_idx
  on public.bookings(service_id);

-- The existing (message_id,recipient_id) unique key cannot efficiently serve
-- recipient-only FK checks. Keep the existing due-job partial index as well.
create index if not exists messaging_push_jobs_recipient_id_idx
  on public.messaging_push_jobs(recipient_id);

-- The reminder key covers only reminder rows, not every linked notification.
create index if not exists notifications_booking_id_idx
  on public.notifications(booking_id);

-- docs/supabase-security-hardening.sql
-- Apply after the schema and feature SQL. Safe to repeat; no historical data is rewritten.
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

-- docs/supabase-service-categories.sql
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

-- docs/supabase-booking-page-service-category.sql
-- Keep the live paging function's filters, grants and configuration. Add only the booking snapshot field.
do $$
declare
  definition text := pg_get_functiondef(
    'public.get_booking_page(text,text,text,text,uuid,boolean,timestamptz,uuid,integer)'::regprocedure
  );
  anchor constant text := '''booking_date'', b.booking_date, ''start_time'', b.start_time,';
begin
  if strpos(definition, '''service_category'', b.service_category') > 0 then return; end if;
  if strpos(definition, anchor) = 0 then
    raise exception 'Booking page projection differs from the expected schema';
  end if;
  execute replace(definition, anchor, '''service_category'', b.service_category, ' || anchor);
end;
$$;

-- docs/supabase-single-event-team.sql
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

-- docs/supabase-regular-booking-capacity.sql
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

-- docs/supabase-client-import.sql
create or replace function public.import_client_profiles(p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  entry record;
  matched record;
  profile public.profiles%rowtype;
  result jsonb := '[]'::jsonb;
  email_key text;
  name_value text;
  phone_value text;
  username_value text;
  match_count integer;
  target_id uuid;
  canonical_email text;
  protected_account boolean;
  row_status text;
  reason text;
  violated_constraint text;
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Expected an array of client rows' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 200 or octet_length(p_rows::text) > 262144 then
    raise exception 'Client import exceeds the batch limit' using errcode = '22023';
  end if;

  -- Serialize imports so two administrators receive consistent outcomes for the same profile.
  perform pg_advisory_xact_lock(72615, 1);

  for entry in
    select value as item, count(*) over (partition by lower(btrim(value ->> 'email'))) as email_count
    from jsonb_array_elements(p_rows) with ordinality
    order by ordinality
  loop
    row_status := 'failed';
    reason := null;
    begin
      if jsonb_typeof(entry.item) <> 'object' then
        reason := 'Expected a client record.';
      elsif entry.item - array['email', 'full_name', 'phone', 'username'] <> '{}'::jsonb then
        reason := 'Only email, full_name, phone and username can be imported.';
      elsif exists (
        select from jsonb_each(entry.item) as field
        where jsonb_typeof(field.value) not in ('null', 'string')
      ) then
        reason := 'Client fields must be text.';
      else
        email_key := lower(nullif(btrim(entry.item ->> 'email'), ''));
        name_value := nullif(btrim(entry.item ->> 'full_name'), '');
        phone_value := nullif(btrim(entry.item ->> 'phone'), '');
        username_value := lower(nullif(btrim(entry.item ->> 'username'), ''));
        case
          when email_key is null or name_value is null then
            reason := 'Email and full name are required.';
          when length(email_key) > 254 or email_key ~ '[[:cntrl:]]' or email_key !~ '^[^[:space:]@]+@[^[:space:]@.]+([.][^[:space:]@.]+)+$' then
            reason := 'Invalid email address.';
          when entry.email_count > 1 then
            reason := 'Duplicate email address in this file.';
          when length(name_value) > 150 or name_value ~ '[[:cntrl:]]' then
            reason := 'Full name must be 150 characters or fewer and contain no control characters.';
          when phone_value is not null and (length(phone_value) > 40 or phone_value ~ '[[:cntrl:]]') then
            reason := 'Phone must be 40 characters or fewer and contain no control characters.';
          when username_value is not null and username_value !~ '^[a-z0-9._]{3,30}$' then
            reason := 'Username must be 3–30 letters, numbers, periods or underscores.';
          else
            match_count := 0;
            for matched in
              select u.id, u.email,
                coalesce(to_jsonb(u) -> 'raw_app_meta_data' ->> 'role', '') = 'admin' or
                coalesce(to_jsonb(u) ->> 'is_super_admin', '') = 'true' as protected
              from auth.users u
              where lower(u.email) = email_key
              order by u.id limit 2
              for share
            loop
              match_count := match_count + 1;
              target_id := matched.id;
              canonical_email := matched.email;
              protected_account := matched.protected;
            end loop;

            if match_count = 0 then
              reason := 'No Supabase Auth account matches this email.';
            elsif match_count > 1 then
              reason := 'More than one Auth account matches this email.';
            elsif protected_account then
              reason := 'Only client accounts can be imported.';
            elsif exists (select from public.profiles p where lower(p.email) = email_key and p.id <> target_id) then
              reason := 'This email belongs to a different profile.';
            else
              insert into public.profiles (id, role, email, full_name, phone, username)
                select target_id, 'client', canonical_email, name_value, phone_value, username_value
                where not exists (select from public.profiles p where p.id = target_id)
                on conflict (id) do nothing;
              if found then
                row_status := 'imported';
              else
                select * into strict profile from public.profiles where id = target_id for update;
                if profile.role is distinct from 'client' then
                  reason := 'Only client accounts can be imported.';
                elsif (profile.email, profile.full_name, profile.phone, profile.username) is not distinct from
                  (canonical_email, name_value, coalesce(phone_value, profile.phone), coalesce(username_value, profile.username)) then
                  row_status := 'skipped';
                  reason := 'This client profile already contains the same information.';
                else
                  update public.profiles
                  set email = canonical_email, full_name = name_value,
                    phone = coalesce(phone_value, profile.phone), username = coalesce(username_value, profile.username)
                  where id = target_id and role = 'client';
                  row_status := 'updated';
                end if;
              end if;
            end if;
        end case;
      end if;
    exception
      when unique_violation then
        get stacked diagnostics violated_constraint = constraint_name;
        reason := case when violated_constraint = 'profiles_username_unique_idx'
          then 'This username is already used by another profile.'
          else 'A unique field conflicts with an existing record.' end;
        row_status := 'failed';
      when others then
        reason := 'The database could not save this client profile.';
        row_status := 'failed';
    end;
    result := result || jsonb_build_array(jsonb_build_object('status', row_status, 'reason', reason));
  end loop;

  return result;
end;
$$;

revoke all on function public.import_client_profiles(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.import_client_profiles(jsonb) to authenticated;

-- docs/supabase-client-contacts.sql
-- Preserve profiles.id and all existing foreign keys. Historical records use their own IDs.
create table if not exists public.client_contacts (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid unique references auth.users(id) on delete set null,
  email text not null unique check (email = lower(btrim(email)) and length(email) <= 254),
  full_name text not null check (char_length(btrim(full_name)) between 1 and 150 and full_name !~ '[[:cntrl:]]'),
  phone text check (char_length(phone) <= 40 and phone !~ '[[:cntrl:]]'),
  username text check (username ~ '^[a-z0-9._]{3,30}$'),
  created_at timestamptz not null default now()
);
create unique index if not exists client_contacts_username_key on public.client_contacts(username) where username is not null;

alter table public.client_contacts enable row level security;
revoke all on public.client_contacts from public, anon, authenticated;
grant select on public.client_contacts to authenticated;
drop policy if exists client_contacts_admin_read on public.client_contacts;
create policy client_contacts_admin_read on public.client_contacts for select to authenticated
  using ((select public.is_admin()));

create schema if not exists client_contacts_internal;
revoke all on schema client_contacts_internal from public, anon, authenticated;

-- GoTrue may set email_confirmed_at with email confirmation disabled. Require a
-- matching verified identity and, for password signups, evidence that mail was sent.
create or replace function client_contacts_internal.verified_email(p_user uuid, p_email text)
returns boolean language sql stable set search_path = pg_catalog as $$
  select exists (
    select 1 from auth.users u join auth.identities i on i.user_id = u.id
    where u.id = p_user and lower(u.email) = p_email and u.email_confirmed_at is not null
      and coalesce(to_jsonb(u) -> 'raw_app_meta_data' ->> 'role', '') <> 'admin'
      and coalesce(to_jsonb(u) ->> 'is_super_admin', '') <> 'true'
      and lower(i.identity_data->>'email') = p_email
      and i.identity_data->'email_verified' = 'true'::jsonb
      and (i.provider = 'google' or (i.provider = 'email'
        and u.confirmation_sent_at <= u.email_confirmed_at))
  );
$$;

-- Identity verification follows profile creation. Deferred execution also covers
-- Google signup and avoids relying on the order of writes within Auth transactions.
create or replace function client_contacts_internal.link_verified_contact()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare
  email_key text := lower(new.identity_data->>'email');
begin
  if email_key is null or new.identity_data->'email_verified' is distinct from 'true'::jsonb then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(email_key, 913782));
  if not client_contacts_internal.verified_email(new.user_id, email_key)
    or not exists (select from public.profiles where id = new.user_id and role = 'client')
    or exists (select from auth.users where lower(email) = email_key and id <> new.user_id)
    or exists (select from public.client_contacts where auth_user_id = new.user_id)
  then return new; end if;

  update public.client_contacts set auth_user_id = new.user_id
    where email = email_key and auth_user_id is null;
  return new;
exception when unique_violation then
  return new;
when others then
  -- Keep Auth verification working if the studio directory is temporarily unavailable.
  raise warning 'PhotoSync contact linking failed (%).', sqlstate;
  return new;
end;
$$;
drop trigger if exists photosync_link_verified_client on auth.identities;
create constraint trigger photosync_link_verified_client
  after insert or update on auth.identities deferrable initially deferred
  for each row execute function client_contacts_internal.link_verified_contact();

-- Keep registered clients visible even if they never appeared in an import.
create or replace function public.list_client_records(p_offset integer default 0)
returns table(id uuid, source text, email text, full_name text, phone text, username text, account_status text)
language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return query
    select listing.* from (
      select c.id, 'contact'::text as source, c.email, c.full_name, c.phone, c.username,
        case when c.auth_user_id is not null and p.role = 'client' then 'registered'::text
          when exists (select from auth.users u join public.profiles cp on cp.id = u.id
            where cp.role = 'client' and lower(u.email) = c.email) then 'unlinked'
          else 'no_account' end as account_status
      from public.client_contacts c left join public.profiles p on p.id = c.auth_user_id
      union all
      select p.id, 'profile', coalesce(u.email, p.email), p.full_name, p.phone, p.username,
        case when u.email_confirmed_at is null and u.email is not null then 'unlinked' else 'registered' end
      from public.profiles p join auth.users u on u.id = p.id
      where p.role = 'client' and not exists (select from public.client_contacts c where
        c.auth_user_id = p.id or (c.auth_user_id is null and c.email = lower(u.email)))
    ) listing
    order by lower(coalesce(listing.full_name, listing.email)), listing.id
    limit 51 offset greatest(0, coalesce(p_offset, 0));
end;
$$;

-- Edits on historical records cannot change their matched email once linked.
-- Registered account email changes continue to go through the existing Auth flow.
create or replace function public.update_client_record(
  p_id uuid, p_source text, p_full_name text, p_phone text, p_email text
) returns void language plpgsql security definer set search_path = pg_catalog as $$
declare
  name_value text := nullif(btrim(p_full_name), '');
  phone_value text := nullif(btrim(p_phone), '');
  email_key text := lower(nullif(btrim(p_email), ''));
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if name_value is null or char_length(name_value) > 150 or name_value ~ '[[:cntrl:]]'
    or char_length(phone_value) > 40 or phone_value ~ '[[:cntrl:]]' then
    raise exception 'Enter a valid name and phone number.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(72615, 1);
  if p_source = 'contact' then
    if email_key is null or char_length(email_key) > 254 or email_key !~ '^[^[:space:]@]+@[^[:space:]@.]+([.][^[:space:]@.]+)+$' then
      raise exception 'Enter a valid email address.' using errcode = '22023';
    end if;
    update public.client_contacts c set full_name = name_value, phone = phone_value, email = email_key
      where c.id = p_id and (c.auth_user_id is null or c.email = email_key)
        and (c.email = email_key or not exists (select from auth.users u where lower(u.email) = email_key));
  elsif p_source = 'profile' then
    update public.profiles set full_name = name_value, phone = phone_value where id = p_id and role = 'client';
  else
    raise exception 'Invalid client record type.' using errcode = '22023';
  end if;
  if not found then raise exception 'This client could not be updated. The email may already belong to an account.' using errcode = '22023'; end if;
end;
$$;

create or replace function public.import_client_profiles(p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  entry record;
  matched record;
  contact public.client_contacts%rowtype;
  result jsonb := '[]'::jsonb;
  email_key text;
  name_value text;
  phone_value text;
  username_value text;
  match_count integer;
  target_id uuid;
  verified_id uuid;
  protected_account boolean;
  row_status text;
  reason text;
  violated_constraint text;
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Expected an array of client rows' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 200 or octet_length(p_rows::text) > 262144 then
    raise exception 'Client import exceeds the batch limit' using errcode = '22023';
  end if;

  -- Serialize imports so two administrators receive consistent outcomes for the same profile.
  perform pg_advisory_xact_lock(72615, 1);

  for entry in
    select value as item, count(*) over (partition by lower(btrim(value ->> 'email'))) as email_count,
      count(*) over (partition by lower(btrim(value ->> 'username'))) as username_count
    from jsonb_array_elements(p_rows) with ordinality
    order by ordinality
  loop
    row_status := 'failed';
    reason := null;
    begin
      if jsonb_typeof(entry.item) <> 'object' then
        reason := 'Expected a client record.';
      elsif entry.item - array['email', 'full_name', 'phone', 'username'] <> '{}'::jsonb then
        reason := 'Only email, full_name, phone and username can be imported.';
      elsif exists (
        select from jsonb_each(entry.item) as field
        where jsonb_typeof(field.value) not in ('null', 'string')
      ) then
        reason := 'Client fields must be text.';
      else
        email_key := lower(nullif(btrim(entry.item ->> 'email'), ''));
        name_value := nullif(btrim(entry.item ->> 'full_name'), '');
        phone_value := nullif(btrim(entry.item ->> 'phone'), '');
        username_value := lower(nullif(btrim(entry.item ->> 'username'), ''));
        case
          when email_key is null or name_value is null then
            reason := 'Email and full name are required.';
          when length(email_key) > 254 or email_key ~ '[[:cntrl:]]' or email_key !~ '^[^[:space:]@]+@[^[:space:]@.]+([.][^[:space:]@.]+)+$' then
            reason := 'Invalid email address.';
          when entry.email_count > 1 then
            reason := 'Duplicate email address in this file.';
          when length(name_value) > 150 or name_value ~ '[[:cntrl:]]' then
            reason := 'Full name must be 150 characters or fewer and contain no control characters.';
          when phone_value is not null and (length(phone_value) > 40 or phone_value ~ '[[:cntrl:]]') then
            reason := 'Phone must be 40 characters or fewer and contain no control characters.';
          when username_value is not null and username_value !~ '^[a-z0-9._]{3,30}$' then
            reason := 'Username must be 3–30 letters, numbers, periods or underscores.';
          when username_value is not null and entry.username_count > 1 then
            reason := 'Duplicate username in this file.';
          else
            perform pg_advisory_xact_lock(hashtextextended(email_key, 913782));
            match_count := 0;
            for matched in
              select u.id,
                coalesce(to_jsonb(u) -> 'raw_app_meta_data' ->> 'role', '') = 'admin' or
                coalesce(to_jsonb(u) ->> 'is_super_admin', '') = 'true' or
                exists (select from public.profiles p where p.id = u.id and p.role <> 'client') as protected
              from auth.users u
              where lower(u.email) = email_key
              order by u.id limit 2
            loop
              match_count := match_count + 1;
              target_id := matched.id;
              protected_account := matched.protected;
            end loop;

            if match_count > 1 then
              reason := 'More than one Auth account matches this email.';
            elsif match_count = 1 and protected_account then
              reason := 'Only client accounts can be imported.';
            elsif username_value is not null and exists (
              select from public.profiles p where lower(p.username) = username_value and
                (match_count <> 1 or p.id <> target_id)
            ) then
              reason := 'This username is already used by another profile.';
            else
              verified_id := null;
              if match_count = 1 and client_contacts_internal.verified_email(target_id, email_key)
                and exists (select from public.profiles where id = target_id and role = 'client') then
                verified_id := target_id;
              end if;

              select * into contact from public.client_contacts where email = email_key for update;
              if not found then
                insert into public.client_contacts(email, full_name, phone, username, auth_user_id)
                  values (email_key, name_value, phone_value, username_value, verified_id);
                row_status := 'imported';
              elsif contact.auth_user_id is not null and match_count = 1 and contact.auth_user_id <> target_id then
                reason := 'This email is linked to a different account.';
              elsif (contact.full_name, contact.phone, contact.username, contact.auth_user_id) is not distinct from
                (name_value, coalesce(phone_value, contact.phone), coalesce(username_value, contact.username),
                  coalesce(contact.auth_user_id, verified_id)) then
                row_status := 'skipped';
                reason := 'This client record already contains the same information.';
              else
                update public.client_contacts set full_name = name_value,
                  phone = coalesce(phone_value, contact.phone), username = coalesce(username_value, contact.username),
                  auth_user_id = coalesce(contact.auth_user_id, verified_id) where id = contact.id;
                row_status := 'updated';
              end if;
            end if;
        end case;
      end if;
    exception
      when unique_violation then
        get stacked diagnostics violated_constraint = constraint_name;
        reason := case when violated_constraint in ('profiles_username_unique_idx', 'client_contacts_username_key')
          then 'This username is already used by another profile.'
          when violated_constraint = 'client_contacts_auth_user_id_key' then 'This Auth account is already linked to another client record.'
          else 'A unique field conflicts with an existing record.' end;
        row_status := 'failed';
      when others then
        reason := 'The database could not save this client record.';
        row_status := 'failed';
    end;
    result := result || jsonb_build_array(jsonb_build_object('status', row_status, 'reason', reason));
  end loop;

  return result;
end;
$$;

revoke all on function public.import_client_profiles(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.import_client_profiles(jsonb) to authenticated;

revoke all on all functions in schema client_contacts_internal from public, anon, authenticated, service_role;
revoke all on function public.list_client_records(integer),
  public.update_client_record(uuid,text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.list_client_records(integer),
  public.update_client_record(uuid,text,text,text,text) to authenticated;

-- docs/supabase-roster-management.sql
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

-- docs/supabase-photographer-service-settings.sql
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

-- docs/supabase-event-team-additional-members.sql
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

-- docs/supabase-client-management.sql
create or replace function public.get_client_directory_page(p_page integer, p_search text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  search_term text := lower(left(btrim(coalesce(p_search, '')), 254));
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return (
    with directory as (
      select c.id, 'contact'::text as source, c.email, c.full_name, c.phone, c.username,
        case when linked.id is not null then 'registered'
          when exists (select from auth.users u join public.profiles p on p.id = u.id
            where p.role = 'client' and lower(u.email) = c.email) then 'unlinked'
          else 'no_account' end as account_status, linked.created_at as registered_at, linked.id as booking_profile_id
      from public.client_contacts c
      left join public.profiles p on p.id = c.auth_user_id and p.role = 'client'
      left join auth.users linked on linked.id = p.id
      union all
      select p.id, 'profile', coalesce(u.email, p.email), p.full_name, p.phone, p.username,
        case when u.email_confirmed_at is null and u.email is not null then 'unlinked' else 'registered' end,
        u.created_at, p.id
      from public.profiles p join auth.users u on u.id = p.id
      where p.role = 'client' and not exists (select from public.client_contacts c where
        c.auth_user_id = p.id or (c.auth_user_id is null and c.email = lower(u.email)))
    ), filtered as (
      select * from directory
      where search_term = '' or strpos(lower(coalesce(full_name,'')), search_term) > 0
        or strpos(lower(coalesce(email,'')), search_term) > 0
    ), counts as (
      select (select count(*) from directory) as total, (select count(*) from filtered) as filtered_total
    ), pagination as (
      select *, least(greatest(0, coalesce(p_page, 0)), greatest(0, (filtered_total - 1) / 50)) as page
      from counts
    ), results as (
      select * from filtered order by lower(coalesce(full_name, email)), id, source
      limit 50 offset (select page * 50 from pagination)
    )
    select jsonb_build_object('total', total, 'filteredTotal', filtered_total, 'page', page,
      'rows', coalesce((select jsonb_agg(to_jsonb(results) order by lower(coalesce(full_name, email)), id, source)
        from results), '[]'::jsonb)) from pagination
  );
end;
$$;

revoke all on function public.get_client_directory_page(integer,text) from public, anon, authenticated, service_role;
grant execute on function public.get_client_directory_page(integer,text) to authenticated;

create or replace function client_contacts_internal.import_clients(p_rows jsonb, p_require_account boolean)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  entry record;
  matched record;
  contact public.client_contacts%rowtype;
  result jsonb := '[]'::jsonb;
  email_key text;
  name_value text;
  phone_value text;
  username_value text;
  match_count integer;
  target_id uuid;
  verified_id uuid;
  protected_account boolean;
  row_status text;
  reason text;
  violated_constraint text;
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Expected an array of client rows' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 200 or octet_length(p_rows::text) > 262144 then
    raise exception 'Client import exceeds the batch limit' using errcode = '22023';
  end if;

  -- Serialize imports so two administrators receive consistent outcomes for the same profile.
  perform pg_advisory_xact_lock(72615, 1);

  for entry in
    select value as item, count(*) over (partition by lower(btrim(value ->> 'email'))) as email_count,
      count(*) over (partition by lower(btrim(value ->> 'username'))) as username_count
    from jsonb_array_elements(p_rows) with ordinality
    order by ordinality
  loop
    row_status := 'failed';
    reason := null;
    begin
      if jsonb_typeof(entry.item) <> 'object' then
        reason := 'Expected a client record.';
      elsif entry.item - array['email', 'full_name', 'phone', 'username'] <> '{}'::jsonb then
        reason := 'Only email, full_name, phone and username can be imported.';
      elsif exists (
        select from jsonb_each(entry.item) as field
        where jsonb_typeof(field.value) not in ('null', 'string')
      ) then
        reason := 'Client fields must be text.';
      else
        email_key := lower(nullif(btrim(entry.item ->> 'email'), ''));
        name_value := nullif(btrim(entry.item ->> 'full_name'), '');
        phone_value := nullif(btrim(entry.item ->> 'phone'), '');
        username_value := lower(nullif(btrim(entry.item ->> 'username'), ''));
        case
          when email_key is null or name_value is null then
            reason := 'Email and full name are required.';
          when length(email_key) > 254 or email_key ~ '[[:cntrl:]]' or email_key !~ '^[^[:space:]@]+@[^[:space:]@.]+([.][^[:space:]@.]+)+$' then
            reason := 'Invalid email address.';
          when entry.email_count > 1 then
            reason := 'Duplicate email address in this file.';
          when length(name_value) > 150 or name_value ~ '[[:cntrl:]]' then
            reason := 'Full name must be 150 characters or fewer and contain no control characters.';
          when phone_value is not null and (length(phone_value) > 40 or phone_value ~ '[[:cntrl:]]') then
            reason := 'Phone must be 40 characters or fewer and contain no control characters.';
          when username_value is not null and username_value !~ '^[a-z0-9._]{3,30}$' then
            reason := 'Username must be 3–30 letters, numbers, periods or underscores.';
          when username_value is not null and entry.username_count > 1 then
            reason := 'Duplicate username in this file.';
          else
            perform pg_advisory_xact_lock(hashtextextended(email_key, 913782));
            match_count := 0;
            for matched in
              select u.id,
                coalesce(to_jsonb(u) -> 'raw_app_meta_data' ->> 'role', '') = 'admin' or
                coalesce(to_jsonb(u) ->> 'is_super_admin', '') = 'true' or
                exists (select from public.profiles p where p.id = u.id and p.role <> 'client') as protected
              from auth.users u
              where lower(u.email) = email_key
              order by u.id limit 2
            loop
              match_count := match_count + 1;
              target_id := matched.id;
              protected_account := matched.protected;
            end loop;

            if match_count > 1 then
              reason := 'More than one Auth account matches this email.';
            elsif match_count = 1 and protected_account then
              reason := 'Only client accounts can be imported.';
            elsif p_require_account and (match_count = 0 or not exists (
              select from public.profiles p where p.id = target_id and p.role = 'client'
            )) then
              reason := 'No existing client authentication account matches this email.';
            elsif username_value is not null and exists (
              select from public.profiles p where lower(p.username) = username_value and
                (match_count <> 1 or p.id <> target_id)
            ) then
              reason := 'This username is already used by another profile.';
            else
              verified_id := null;
              if match_count = 1 and client_contacts_internal.verified_email(target_id, email_key)
                and exists (select from public.profiles where id = target_id and role = 'client') then
                verified_id := target_id;
              end if;

              select * into contact from public.client_contacts where email = email_key for update;
              if not found then
                insert into public.client_contacts(email, full_name, phone, username, auth_user_id)
                  values (email_key, name_value, phone_value, username_value, verified_id);
                row_status := 'imported';
              elsif contact.auth_user_id is not null and match_count = 1 and contact.auth_user_id <> target_id then
                reason := 'This email is linked to a different account.';
              elsif (contact.full_name, contact.phone, contact.username, contact.auth_user_id) is not distinct from
                (name_value, coalesce(phone_value, contact.phone), coalesce(username_value, contact.username),
                  coalesce(contact.auth_user_id, verified_id)) then
                row_status := 'skipped';
                reason := 'This client record already contains the same information.';
              else
                update public.client_contacts set full_name = name_value,
                  phone = coalesce(phone_value, contact.phone), username = coalesce(username_value, contact.username),
                  auth_user_id = coalesce(contact.auth_user_id, verified_id) where id = contact.id;
                row_status := 'updated';
              end if;
              if p_require_account and row_status in ('imported', 'updated', 'skipped') then
                update public.profiles p set full_name = name_value, phone = coalesce(phone_value, p.phone),
                  username = coalesce(username_value, p.username)
                  where p.id = target_id and p.role = 'client' and
                    (p.full_name, p.phone, p.username) is distinct from
                    (name_value, coalesce(phone_value, p.phone), coalesce(username_value, p.username));
                if found and row_status = 'skipped' then
                  row_status := 'updated';
                  reason := null;
                end if;
              end if;
            end if;
        end case;
      end if;
    exception
      when unique_violation then
        get stacked diagnostics violated_constraint = constraint_name;
        reason := case when violated_constraint in ('profiles_username_unique_idx', 'client_contacts_username_key')
          then 'This username is already used by another profile.'
          when violated_constraint = 'client_contacts_auth_user_id_key' then 'This Auth account is already linked to another client record.'
          else 'A unique field conflicts with an existing record.' end;
        row_status := 'failed';
      when others then
        reason := 'The database could not save this client record.';
        row_status := 'failed';
    end;
    result := result || jsonb_build_array(jsonb_build_object('status', row_status, 'reason', reason));
  end loop;

  return result;
end;
$$;

revoke all on function client_contacts_internal.import_clients(jsonb,boolean)
  from public, anon, authenticated, service_role;

create or replace function public.import_client_profiles(p_rows jsonb)
returns jsonb language sql security definer set search_path = pg_catalog as $$
  select client_contacts_internal.import_clients(p_rows, false);
$$;

create or replace function public.import_registered_client_profiles(p_rows jsonb)
returns jsonb language sql security definer set search_path = pg_catalog as $$
  select client_contacts_internal.import_clients(p_rows, true);
$$;
revoke all on function public.import_registered_client_profiles(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.import_registered_client_profiles(jsonb) to authenticated;

-- docs/supabase-client-directory-profile-ownership.sql
create or replace function public.get_client_directory_page(p_page integer, p_search text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  search_term text := lower(left(btrim(coalesce(p_search, '')), 254));
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return (
    with directory as (
      select c.id, 'contact'::text as source, c.email, c.full_name, c.phone, c.username,
        'no_account'::text as account_status, null::timestamptz as registered_at, null::uuid as booking_profile_id
      from public.client_contacts c
      where c.auth_user_id is null and not exists (
        select from auth.users u join public.profiles p on p.id = u.id
        where p.role = 'client' and lower(u.email) = c.email
      )
      union all
      select p.id, 'profile', coalesce(u.email, p.email), p.full_name, p.phone, p.username,
        case when u.email_confirmed_at is null and u.email is not null then 'unlinked' else 'registered' end,
        u.created_at, p.id
      from public.profiles p join auth.users u on u.id = p.id
      where p.role = 'client'
    ), filtered as (
      select * from directory
      where search_term = '' or strpos(lower(coalesce(full_name,'')), search_term) > 0
        or strpos(lower(coalesce(email,'')), search_term) > 0
    ), counts as (
      select (select count(*) from directory) as total, (select count(*) from filtered) as filtered_total
    ), pagination as (
      select *, least(greatest(0, coalesce(p_page, 0)), greatest(0, (filtered_total - 1) / 50)) as page
      from counts
    ), results as (
      select * from filtered order by lower(coalesce(full_name, email)), id, source
      limit 50 offset (select page * 50 from pagination)
    )
    select jsonb_build_object('total', total, 'filteredTotal', filtered_total, 'page', page,
      'rows', coalesce((select jsonb_agg(to_jsonb(results) order by lower(coalesce(full_name, email)), id, source)
        from results), '[]'::jsonb)) from pagination
  );
end;
$$;

revoke all on function public.get_client_directory_page(integer,text) from public, anon, authenticated, service_role;
grant execute on function public.get_client_directory_page(integer,text) to authenticated;


create or replace function public.update_client_record(
  p_id uuid, p_source text, p_full_name text, p_phone text, p_email text
) returns void language plpgsql security definer set search_path = pg_catalog as $$
declare
  name_value text := nullif(btrim(p_full_name), '');
  phone_value text := nullif(btrim(p_phone), '');
  email_key text := lower(nullif(btrim(p_email), ''));
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_source = 'profile' then
    raise exception 'Registered clients edit their own profile.' using errcode = '22023';
  end if;
  if p_source is distinct from 'contact' then
    raise exception 'Invalid client record type.' using errcode = '22023';
  end if;
  if name_value is null or char_length(name_value) > 150 or name_value ~ '[[:cntrl:]]'
    or char_length(phone_value) > 40 or phone_value ~ '[[:cntrl:]]' then
    raise exception 'Enter a valid name and phone number.' using errcode = '22023';
  end if;
  if email_key is null or char_length(email_key) > 254 or email_key !~ '^[^[:space:]@]+@[^[:space:]@.]+([.][^[:space:]@.]+)+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(72615, 1);
  update public.client_contacts c set full_name = name_value, phone = phone_value, email = email_key
    where c.id = p_id and c.auth_user_id is null
      and not exists (select from auth.users u where lower(u.email) in (c.email, email_key));
  if not found then
    raise exception 'This contact could not be updated. Its email may belong to an account.' using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.update_client_record(uuid,text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.update_client_record(uuid,text,text,text,text) to authenticated;

commit;
