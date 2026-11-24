-- Explicit app access for new Supabase projects with deny-by-default grants.
-- Run only after the full staging manifest. RLS remains the authorization layer.
-- Do not grant ALL TABLES: messaging config/queues must stay inaccessible to clients.
begin;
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
commit;
