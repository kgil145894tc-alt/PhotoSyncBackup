begin;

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

commit;
