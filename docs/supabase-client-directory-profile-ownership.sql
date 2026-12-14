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
