begin;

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

commit;
