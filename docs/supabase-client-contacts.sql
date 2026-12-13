begin;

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

commit;
