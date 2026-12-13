begin;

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

commit;
