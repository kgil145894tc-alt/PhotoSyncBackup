# Fresh staging database bootstrap

This bootstrap prepares a separate, empty PhotoSync staging project for the current app. It creates the existing app dependencies and sample catalog, then installs messaging with `enabled`, `realtime_enabled`, `push_enabled`, and `allow_all` all false. The messaging allowlist and admin enrollment stay empty. It does not deploy Edge Functions, configure webhooks, start cron, or copy production users or records.

The canonical order is [scripts/staging-bootstrap.manifest.json](../scripts/staging-bootstrap.manifest.json). This is a fresh project recipe, not an upgrade migration: the base schema contains non-idempotent policies, and the catalog seed overwrites defaults if replayed against populated tables. Before any remote application, verify the project name/ref and that application tables are absent. Do not use the repository's existing production CLI link.

The initial live bootstrap and follow-up function-access, extension-placement, and foreign-key-index migrations were applied to **PhotoSync-Staging** on 2026-10-11. All four messaging rollout flags remain false and enrollment remains empty. Real JWT/concurrency, private Realtime, and device tests remain required before any pilot enablement.

## Ordered SQL

1. `docs/supabase-schema.sql` — profiles, catalog tables, bookings/contact fields/status/history, calendar, notifications, audit, settings, fixed-client-role auth trigger, RLS, and confirmed-booking overlap protection.
2. `docs/supabase-services-packages.sql` — six sample services and five portrait packages. No customer data.
3. `docs/supabase-catalog-archives.sql` — archive constraints, partial indexes, reference guards, atomic archive RPC.
4. `docs/supabase-service-images.sql` — catalog image columns and admin-managed public image bucket.
5. `docs/supabase-profile-images.sql` — account-owned profile-image storage policies.
6. `docs/supabase-booking-conflicts.sql` — active slot protection and availability RPC. `docs/supabase-photographer-assignments.sql` adds the photographer roster and assignment controls for confirmed bookings.
7. `docs/supabase-calendar-date-guards.sql` — Philippine studio-time calendar write guards.
8. `docs/supabase-calendar-summaries.sql` — bounded month summary RPC and date index.
9. `docs/supabase-booking-expiration.sql` — atomic expiration/history RPC and corrected Manila-time policy.
10. `docs/supabase-studio-settings.sql` — default singleton studio settings.
11. `docs/supabase-admin-notification-rpc.sql` — owner-checked booking notification RPC.
12. `docs/supabase-scheduled-booking-reminders.sql` — caller-owned reminder RPC and dedupe index; this file only defines server routines and does not schedule a job.
13. `docs/supabase-mark-notification-read.sql` — single/bulk ownership-checked read RPCs.
14. `docs/supabase-usernames.sql` and `docs/supabase-signup-username-availability.sql` — username uniqueness and the server-only registration availability lookup. Email lookup is denied to app callers. Deploy the registration Edge Function separately before testing signup.
15. `docs/supabase-push-notifications.sql` — session-bound push registration and service-only delivery lookup.
16. `docs/supabase-booking-pagination.sql` — paged client/admin bookings and exact counts; requires catalog image columns.
17. `docs/supabase-messaging.sql` — private messaging backend and rollout controls, all disabled.
18. `scripts/staging-bootstrap.access.sql` — explicit minimum table/function access for current app callers, preserving RLS and messaging's separate grants.
19. `scripts/staging-bootstrap.extensions.sql` — move `btree_gist` into the unexposed `extensions` schema while retaining existing index/constraint dependencies.
20. `docs/supabase-staging-indexes.sql` — additive foreign-key indexes for fresh staging bookings, history, audit, notifications, and message push recipients.
21. `docs/supabase-security-hardening.sql` — server-enforced booking transitions/availability, private email protection, canonical booking notifications, and image upload limits.

Duplicate historical feature files are deliberately omitted because the current base schema already includes their tables, columns, states, constraints, and policies. The manifest records every excluded SQL file and its reason. `supabase-catalog-legacy-deletions.sql` is existing-data recovery and `supabase-reminder-schedule.sql` starts an operational cron job; neither belongs in this fresh setup.

## App dependencies and permissions

The current app directly uses `profiles`, `services`, `packages`, `bookings`, `time_slots`, `notifications`, `audit_logs`, `booking_status_history`, and `studio_settings`; it uploads to `profile-images` and `service-images`. Messaging is accessed through its RPCs and private broadcast topics. Push registration also uses RPCs, without a direct client grant on `push_tokens`.

The access overlay grants anonymous catalog reads. Email/Google login replaces username login, and username-to-email lookup is denied to all app callers. Authenticated accounts receive the existing app's read/write operations, with RLS and server booking guards deciding ownership and permitted changes. The existing booking push worker receives notification reads; the isolated staging Auth verifier receives profile reads/updates for disposable account role setup. Messaging's own migration separately grants its trusted worker and client operations.

New Supabase projects no longer automatically expose new public tables through API grants. An RLS policy alone does not make a table reachable. This is why this recipe explicitly grants access after the table policies are installed. See [Supabase's default-grants changelog](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically) and [Securing your API](https://supabase.com/docs/guides/api/securing-your-api). The recipe does not change project-wide default privileges or grant access to all future tables.

Function permissions are verified separately: live staging retained explicit default `EXECUTE` grants to Supabase roles. Revoking only `PUBLIC` therefore does not remove anonymous access. The access overlay explicitly revokes unintended `anon` execution on authenticated helpers/RPCs and both `anon` and `authenticated` execution on the Auth trigger and email lookup functions.

## Local verification

For this checkout, `.env.staging` holds the staging URL and public publishable key. It is ignored by Git. The explicit launcher reads those two values, checks the exact staging project URL, and uses `EXPO_NO_DOTENV=1` so the normal `.env` is untouched. It does not use `NODE_ENV` to select an environment. See [Expo's environment guidance](https://docs.expo.dev/guides/environment-variables/).

```powershell
node scripts/start-staging.cjs --check-config
node scripts/start-staging.cjs --verify-api
node scripts/start-staging.cjs --dev-client
```

Use an SDK-compatible development binary containing SQLite for native testing. A web preview can instead use `node scripts/start-staging.cjs --web --port 8083`. The API probe is read-only and verifies the real public catalog plus denied anonymous access to messaging config, queue, and capability. Account login, Google/email redirect configuration, authenticated messaging, and physical devices still need separate staging tests.

The live security advisor's remaining definer notices concern intended authenticated app RPCs with ownership/admin checks. No anonymous app definer remains exposed. Deny-by-default messaging configuration, enrollment, rate-limit, and worker tables intentionally have RLS without client policies. Performance advisors still flag existing app policies that reevaluate caller identity per row and overlapping client/admin policies. Newly created indexes report no usage until a workload runs; no indexes were removed based on an empty database. These observations do not replace measured release performance gates.

Run `node scripts/staging-bootstrap.verify.cjs`. The optional isolated runtime convention matches the messaging SQL runner: set `MESSAGING_PGLITE_PATH` to a PGlite `dist/index.cjs` that includes the `btree_gist` bundle, or use the ignored cache runtime already used by that runner. This is a developer test dependency, not an app dependency.

To verify the compiled SQL Editor artifact instead of individual files, set `STAGING_BOOTSTRAP_SQL_PATH` to the absolute path of `docs/staging-bootstrap.sql` before running the same verifier. It checks the artifact contains the normalized manifest sources in order and only one outer transaction. Every removed `BEGIN;`/`COMMIT;` line is checked against SQL lexical state, ensuring no function body, quoted string, or comment is stripped. The compiled mode also injects a terminal runtime error to verify the entire app schema and image buckets roll back, then installs the unchanged artifact and confirms its fresh guard rejects a second application.

The runner executes each selected SQL file unmodified in an empty, in-memory PostgreSQL database. Only Supabase-managed Auth, Storage and Realtime contracts are substituted with local fixtures. Public tables begin without automatic role grants, matching new-project table defaults. Functions model the explicit role `EXECUTE` defaults observed in live staging, along with PostgreSQL's `PUBLIC` default, so missing anonymous revocations cannot be hidden by the fixture. It checks:

- Every literal app table, bucket, and RPC dependency exists; all 18 literal RPCs have grants for their expected authenticated caller.
- Anonymous callers cannot execute public app definers; the Auth trigger and email lookup functions are denied to both anonymous and authenticated API callers while normal account creation still works.
- All public tables have RLS, both image buckets exist, and repeated messaging installation preserves the disabled rollout and empty enrollment.
- User-editable Auth metadata cannot create an admin; ordinary clients can read/update their own profile and cannot promote themselves.
- Clients can create/read their booking and paged data, other clients cannot read it, and admins can view bookings and create normal settings/calendar/audit data.
- Caller-owned reminder/expiration/read/push RPCs work with the minimum grants.
- Profile uploads obey account path ownership and catalog uploads require an admin.

This verifies schema, grants and representative database behavior. It cannot validate real Auth/JWT expiration or concurrency, HTTP API configuration, email/Google login settings, actual Storage uploads, private Realtime connections, native device performance, or push delivery. Those remain staging/device gates in [messaging-setup.md](messaging-setup.md). Run the real Auth/concurrency verifier only against isolated staging with disposable accounts and its explicit opt-in; it temporarily enrolls only those fixtures, then restores disabled rollout flags.
