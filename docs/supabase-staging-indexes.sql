-- Additive FK indexes identified on the fresh PhotoSync staging bootstrap.
-- Apply after the base, booking pagination, and messaging SQL. No policies,
-- privileges, feature flags, worker configuration, or stored rows are changed.
-- These ordinary indexes are intended for the newly created staging database;
-- plan index creation separately before applying to a large production table.
begin;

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

commit;
