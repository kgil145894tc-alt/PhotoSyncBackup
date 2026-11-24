# Messaging worker (kept disabled)

`docs/supabase-messaging.sql` is additive and starts with every capability off and
an empty allowlist. No migration or deployment is performed by application code.
Apply it to an isolated staging project after the existing session-owned push
registration migration. The existing booking function and notification tables
are not part of this worker.

For reproducible local PostgreSQL execution, download the test-only runtime
outside application dependencies (PowerShell example):

```powershell
$messagingRuntime = Join-Path $env:TEMP 'photosync-messaging-pglite-0.5.8'
New-Item -ItemType Directory -Force $messagingRuntime | Out-Null
npm pack @electric-sql/pglite@0.5.8 --pack-destination $messagingRuntime
tar -xf (Join-Path $messagingRuntime 'electric-sql-pglite-0.5.8.tgz') -C $messagingRuntime
$env:MESSAGING_PGLITE_PATH = Join-Path $messagingRuntime 'package/dist/index.cjs'
node scripts/messaging-backend.verify.cjs
Remove-Item Env:MESSAGING_PGLITE_PATH
```

The download is an optional developer test tool; it does not change package.json
or the app lockfile. The runner provides minimal auth/Realtime doubles, executes the real
migration twice and the SQL fixture with actual PostgreSQL roles, permissions,
RLS and RPC behavior. It does not validate real Supabase JWTs or simultaneous
database connections. The `.verify.sql` fixture also runs with an owner SQL
connection on staging and rolls its disposable identities and flag changes back.
Run `node --test scripts/messaging-backend-push.test.cjs` for the seven behavioral
worker checks without downloading another runtime or contacting a live service.
New booking references are checked against current ownership. Accepted messages
retain their historical booking UUID even if the booking is deleted, keeping
retries idempotent without preventing booking deletion; old booking links can
return the existing contained unavailable state.
Historical sender UUIDs also survive removal of a studio account, so deleting
that account does not erase accepted replies or introduce holes in conversation
sequences. Deleting the client account removes its entire owned conversation
through the explicit conversation cascade.

For real restricted JWT and concurrency checks, use
`node scripts/messaging-backend-auth.verify.cjs` with environment-only values:
`MESSAGING_VERIFY_SUPABASE_URL`, `MESSAGING_VERIFY_ANON_KEY`,
`MESSAGING_VERIFY_SERVICE_KEY`, and
`MESSAGING_VERIFY_ALLOW_STAGING_MUTATIONS=yes`. It refuses any project with an
enabled flag or nonempty allowlist. It temporarily enables only its disposable
allowlisted users, exercises real sign-ins and concurrent requests, then deletes
fixtures and restores flags. Run this only on an isolated staging project with
no concurrent rollout/configuration changes. The service credential stays in the
operator environment; never add it to app configuration or commit it.

Stage the `send-message-push` function using Supabase's normal deployment tools.
Its `[functions.send-message-push]` configuration disables gateway JWT checking
because the trusted scheduler authenticates with a dedicated, required
`MESSAGE_PUSH_WORKER_SECRET` through `x-photosync-message-worker-secret`. The
function fails closed when that secret is missing. Configure the secret server
side; do not reuse the booking webhook secret or put it in `EXPO_PUBLIC_*`.
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are server environment values.
Set optional `EXPO_ACCESS_TOKEN` when enhanced Expo Push security is enabled.

Configure a trusted scheduler separately to POST to the function frequently
enough for the expected queue latency. Each call claims one job; multiple calls
can safely run concurrently through `FOR UPDATE SKIP LOCKED` and fenced two-minute
leases. Start with one invocation every few seconds for a small pilot and measure
queue age before choosing production concurrency. Nothing in this change
installs a scheduler, enables flags, sends a push, or publishes an app.

Push-disabled workers claim nothing. Accepted messages queue recipient work
atomically even when push is off. A later enablement may deliver that pending
work, so clear/skip stale staging jobs through a trusted operator before a pilot
if old fixture alerts are unwanted. Jobs are uniquely keyed by recipient/message.
The worker validates current capability, membership, role, and active device
sessions before sending. Payloads contain a generic alert and typed IDs, account,
session, and a role-specific conversation route; no message text is sent to the
lock screen or written to logs.

Device intent is saved before Expo calls, and each successful batch's ticket IDs
are checkpointed. Batches contain at most 100 devices; subsequent invocations
continue remaining devices without consuming failure attempts. Transient errors
use exponential backoff plus jitter, with eight attempts per send/receipt phase.
Accepted devices are not resent when another device fails. Receipts start after
15 minutes; `DeviceNotRegistered` removes only the original recipient/session's
registration. Other permanent failures remain recorded for operator diagnosis.
An ambiguous provider timeout or crash between provider acceptance and the
database checkpoint can still duplicate an alert; the app must deduplicate by
message ID. Provider acceptance and receipts are not recipient read receipts.

Monitor `messaging_push_jobs` status, `error_code`, attempts, oldest queued age,
expired leases, and the count of accepted deliveries awaiting receipts. Inspect
only aggregate/code metadata in telemetry; token-bearing delivery JSON is
restricted to server credentials. Define a retention job for completed/failed
job rows according to the studio's policy before broad rollout; it must retain
unresolved receipt work and must never delete accepted message rows.

Enable client/admin accounts through `messaging_allowlist`; enroll each current
admin explicitly with service-only `enroll_messaging_admin(user_id)`. Enrollment
gives authorized history with an unread baseline at the current sequence. Role
checks deny a revoked admin immediately, and an additive profile-role trigger
removes enrollment/memberships on revocation. `remove_messaging_admin(user_id)`
also supports removing chat access while keeping the admin role. A new or re-promoted admin requires deliberate
enrollment. Server controls live in the singleton `messaging_config` row:
`enabled`, `allow_all`, `realtime_enabled`, and `push_enabled`. Enable text first,
then separately verify and enable realtime/push.

Before realtime enablement, inspect existing policies on `realtime.messages`:
PostgreSQL permissive policies combine with OR, so another broad SELECT policy
could bypass the new scoped policy. Disable public-channel access in Realtime
settings. Channel access is cached until a new JWT/expiry; hints carry IDs only,
and every content RPC checks current authorization. Test revocation using real
connected clients and clear/lock local content on a denied authoritative read.

Rollback begins by setting `enabled=false` and `push_enabled=false`, then
`realtime_enabled=false`. Keep accepted data and local pending-send IDs. Disabled
RPCs return `42501`, including previously accepted retry acknowledgments; after
re-enable the same send ID returns the original record without another unread
increment or push job. Rate limiting returns `P0001` with the message
`Message rate limit reached. Please try again shortly.`; only new messages count
toward the 30-per-minute account limit. No table drop or booking rollback is
needed.

Local/mocked checks cannot establish physical-device delivery, cached-channel
revocation, release-build performance, or production query latency. Those remain
required staging/pilot gates before enabling this feature for users.
