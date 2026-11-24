# PhotoSync messaging implementation plan

Date: 2026-10-11 (Asia/Manila). Status: implemented with a two-account staging text/Realtime pilot. Automated real Auth/JWT, mixed-sender concurrency and authenticated private Realtime tests have passed in an isolated local Docker stack. The user subsequently authorized a reduced-scope main-project/demo rollout: main text/Realtime are enabled, push is off, and the EAS main APK is installed on the physical V2318 after explicit approval to clear local data. See [the main rollout record](messaging-main-rollout-2026-10-11.md). The original release gates below describe the broader target; native interaction, measured performance, physical push and comprehensive booking/login checks remain unverified.

Build client-to-studio text messaging in small, reversible stages. Preserve the existing authentication, booking, calendar, service catalog, notification, and logout behavior. The first release should include persistent local history and an outgoing queue, with performance verified on real devices before rollout.

The user subsequently authorized implementation and staging verification. The app modules, dependency/configuration change, additive SQL, push worker and verification scripts are in this checkout. Messaging schema and text/Realtime are enabled only for the two internal staging accounts; no messaging push worker, scheduler or public rollout has been deployed. See the implementation record below, [messaging setup](messaging-setup.md) and [release validation](messaging-release-validation.md).

## 1. Current foundation and integration points

| Area | Confirmed in this checkout | Implication |
| --- | --- | --- |
| Framework | Expo SDK 57, React Native 0.86, Expo Router; npm lockfile | Check SDK 57 documentation and install compatible packages through Expo. |
| Authentication | Supabase; `client` and `admin` roles; protected root routes | Reuse the current identity and route guards; enforce message access on the server too. |
| Data access | Account-scoped booking and notification stores, shared pending reads, cursor pagination, late-result guards | Reuse these patterns without refactoring the existing stores into a new global system. |
| Push | `push-notifications.ts`, `PushNotificationBootstrap`, and `send-push-notification` Edge Function | Reuse device registration and session checks. Booking notification routing currently depends on booking IDs and titles, so message push needs a separate typed path. |
| Navigation | Five bottom navigation items for each role | Add Messages entry points to existing screens initially; keep the current tab structure. |
| Platforms | Android, iOS, and static web output | Storage must work on native and web, including web builds without browser globals. |
| Local message storage | No messaging database, outgoing queue, or chat subscriptions found; `expo-sqlite` is not installed in this app | Introduce an isolated messaging module and verify its dependency/build impact before integration. |

Primary integration files are `src/app/_layout.tsx`, the client and photographer layouts, `src/services/auth-session-scope.ts`, `src/services/auth.ts`, `src/services/notification-inbox-store.ts`, and `src/services/push-notifications.ts`. Most new code should live outside these files.

## 2. Proposed first release

The local implementation follows this first-release scope:

- One conversation per client with the studio, available before a booking exists. Current authorized studio admins can respond; clients cannot message other clients.
- A client Messages entry point and a photographer/admin inbox. A booking can open the same conversation with a validated booking reference.
- Text only, with a proposed maximum of 2,000 characters per message, timestamps, pagination, and per-user unread counts.
- Persistent recent history, drafts, and pending outgoing messages. Queued messages resume when the same account is authenticated and the app is active with a working connection.
- Visible outgoing states: queued, sending, sent, and failed. Sent means the server confirmed persistence. Recipient delivery acknowledgments and public read receipts are deferred.
- Read positions are private per user. One admin reading a conversation does not mark it read for every other admin.
- Photos, files, voice messages, calls, group conversations, typing indicators, presence, search, message editing/deletion, and end-to-end encryption are outside this first release.

Existing booking notification counts and messaging unread counts remain separate. A message does not change a booking's status, schedule, or availability.

## 3. Isolation and release controls

1. Add new messaging tables, RPCs, modules, routes, and functions. Avoid changing existing booking schemas, policies, or RPC contracts.
2. Keep messaging disabled by default. Introduce a server-controlled enablement switch and independent realtime and push switches, with an internal account allowlist for the pilot. Enforce these controls on the server as well as in the UI.
3. Read feature capability asynchronously after authentication, outside startup loading. Unknown, incompatible, or unavailable capability keeps messaging unavailable and does not block other screens. A cached client setting cannot authorize a server write.
4. Initialize message history storage when an enabled user enters messaging. A small account-scoped pending-work marker may also trigger deferred recovery of an existing queue after authentication, without blocking startup or downloading history. Otherwise an unopened feature should not initialize its history database. Any badge listener must remain small and stop in the background.
5. Guard direct message routes as well as entry buttons. A missing migration, unsupported native binary, denied access, or storage failure should produce a contained messaging state, not an application-wide exception.
6. Keep chat state and event subscriptions separate from booking/catalog stores. A new message must not emit booking-change events or invalidate unrelated caches.
7. Keep each area reviewable and stop exposure at any failing gate. The current changes are uncommitted. Keep production messaging disabled until its release gates pass; staging remains restricted to the authorized two-account verification pilot.

## 4. Backend contract

Prepare an additive `docs/supabase-messaging.sql` migration and a reproducible verification script, following the repository's current SQL conventions. Apply and verify these in a development/staging project first.

| Proposed table | Purpose |
| --- | --- |
| `messaging_conversations` | Unique client-to-studio thread, latest message metadata, and per-conversation sequence allocation. |
| `messaging_participants` | Server-managed participant access, per-user read position, and inbox/unread summary. |
| `messaging_messages` | Immutable text messages, authenticated sender, stable client send ID, server ID, and conversation sequence. |
| `messaging_push_jobs` | Durable asynchronous push work, uniquely keyed by message and recipient. |

Server operations should cover get-or-create conversation, paged inbox summaries, paged message history, catch-up after a sequence, send message, and advance read position. The inbox must return previews/counts without fetching each conversation separately.

Required invariants:

- The server derives the sender from the authenticated session. Clients cannot set another sender, change membership, or update another user's read state.
- Row-level security covers every table, and RPCs enforce the same access. Conversation membership alone cannot preserve an admin's access after that admin loses the required role.
- Participant enrollment is server-controlled and idempotent. Define new-admin enrollment and removal explicitly; new admins can access authorized history, with their unread baseline initialized when enrolled.
- An optional booking reference must belong to the conversation's client and be accessible to the sender. It does not grant additional message permissions.
- A send transaction checks capability, membership, role, text length, and a server-side rate limit; saves the message; updates inbox summaries; and queues recipient push jobs atomically.
- Each outgoing message gets one client-generated send ID before its first network attempt. A uniqueness constraint on sender/send ID makes retries return the original result without incrementing unread counts or queuing push again. Reusing the ID with different content is rejected.
- Allocate increasing conversation sequences under a per-conversation transaction lock, so a catch-up cursor cannot skip a late commit. A timestamp alone is not the synchronization boundary.
- History uses sequence-based cursors and matching indexes. Inbox sorting and membership lookups also need indexes; inspect query plans with representative data.
- Read positions advance monotonically to messages actually displayed in the focused, active conversation. Concurrent sends and read updates cannot lose unread messages or make counts negative.
- Ordinary authenticated requests must not expose service-role credentials. Index access checks and test them with real restricted user tokens, not just a privileged SQL connection.

## 5. Local storage and synchronization

Use a repository interface shared by native and web. Keep transport, persistence, synchronization, and UI state separate, with one coordinator for the current account.

### Storage

- Native: evaluate SDK-compatible `expo-sqlite`, installed later with `npx expo install expo-sqlite`. Use asynchronous, parameterized operations and bounded transactions in a separate messaging database. Rebuild a development binary if its native runtime does not include the module.
- Web: use an IndexedDB adapter behind `.web.ts` files. Expo SDK 57 documents SQLite web support as alpha and requiring WASM/SharedArrayBuffer setup; do not introduce those hosting changes into the existing static web app for this feature.
- Do not open either database during static rendering or through the root startup path. Database migration failures must remain inside messaging.
- Store messages, pending sends, drafts, and synchronization cursors by account. Commit received messages and their accepted cursor together; commit a pending send before reporting that it is safely queued. Set the recovery marker before durable enqueue and clear it only after a coordinated, verified-empty outbox; a crash must not leave a queued message invisible to restart recovery.
- Version local migrations and apply them transactionally. Do not recover from an error by blindly deleting a database that may contain unsent messages.
- If durable storage is unavailable, show that offline queuing is unavailable. Permit an explicitly online-only fallback only if it cannot claim that a volatile message will survive an app restart.

### Sending and catch-up

1. Persist the draft/send ID and pending message locally; immediately display its queued/sending state.
2. Run one bounded outgoing worker per current account, preserving order within each conversation. Capture the session scope for every request; a request must never silently acquire a different account's credentials.
3. Retry transient failures with exponential backoff and jitter, bounded attempts, and a manual retry state. Pause for authentication, permission, capability, or permanent validation failures. Preserve the send ID after a timeout because the server may already have accepted it.
4. Replace the pending row with the acknowledged server record transactionally. Acknowledge persistence independently of push delivery.
5. On entering chat or reconnecting, establish the authorized subscription and reconcile with authoritative paged reads. Buffer/deduplicate overlapping events and reads; test a message arriving between subscription and initial fetch.
6. Use persisted sequence cursors for subsequent catch-up, in bounded batches that yield to the UI and stop at a captured high-water mark. If a long offline backlog exceeds the cache budget, refresh the recent window and retain explicit missing-range markers for on-demand history instead of downloading the entire backlog. Neither an initial latest-page load nor an evicted range may be labeled as contiguous cached history.
7. Refresh inbox summaries on relevant events/resume, merge by stable IDs, and invalidate affected pagination boundaries when conversations move. Handle missed summary events through server reconciliation.

The live connection provides change hints; database reads remain authoritative. Prefer private Supabase Broadcast channels carrying limited IDs/sequence hints, with current permissions enforced on the subsequent message fetch. Do not assume channel authorization automatically reflects a later role or membership change; verify revocation behavior and clear/lock local views when access is denied.

### Lifecycle and account safety

- While active, own at most one account summary channel and one open-conversation channel through the existing Supabase client. Do not create a channel for every inbox row.
- On leaving a conversation, remove its detail subscription. On background, pause the worker and release messaging subscriptions/timers. On resume, recheck the session/capability and reconcile; do not depend on a continuously running background socket.
- On logout/account change, stop old work immediately, revoke its in-memory scope, and schedule local cleanup outside the auth callback. Late responses cannot publish to a new session or recreate the old account's cleared data.
- Purge the outgoing account's message cache, drafts, and outbox on completed logout. If pending sends exist, explain their loss in the existing logout confirmation. Storage cleanup must be bounded and must not break or indefinitely delay the current logout flow.
- If sign-out fails, retain isolation and resume only after verifying the same authenticated session. Same-account token refreshes should preserve valid cache and not create duplicate workers.
- On feature disablement, pause pending sends rather than deleting them. A later re-enable must verify the account and use the existing send IDs before retrying.
- Web tabs need coordination for outgoing work and logout. Server idempotency is still required even with a tab lease; no tab may continue old-account work after a shared sign-out.

## 6. UI and initial performance budgets

Use thin Expo Router screens under `src/app/(client)/messages/` and `src/app/photographer/messages/`. Place reusable views, hooks, repositories, and synchronization code outside `src/app/`, for example under `src/features/messaging/` and `src/services/messaging/`.

Start entry points in existing client/admin screens; add booking-context buttons after core chat is verified. Preserve the current bottom navigation, protected routing, and notification links.

| Area | Proposed acceptance target |
| --- | --- |
| Feature disabled | Zero message-history queries, messaging channels, outgoing workers, or message-database initialization. |
| Other foreground screens | At most one small account summary channel after messaging initialization; no periodic history polling or booking/catalog invalidation. |
| Inbox and history | Initial and older pages of at most 30 rows; no unbounded history download or per-row profile/history query. |
| Rendering | Virtualized list, stable message keys/props, focused state subscriptions; typing updates the composer rather than the full application tree. |
| Memory | Initial cap of five cached threads with 300 acknowledged messages each; keep a bounded active window with stable scroll anchors. Pending sends have a separate cap. |
| Disk | Initial cap of 5,000 acknowledged cached messages per account, with byte usage monitored; evict acknowledged history safely and fetch it again on demand. |
| Outgoing queue | Initial cap of 100 pending sends per account; reaching the cap preserves the draft and shows a clear queue-full state. Never silently evict pending sends. |
| Lifecycle | After 50 open/close or foreground/background cycles, subscriptions/workers return to their expected count and memory shows no continuing growth trend. |
| Startup/navigation | Provisional median regression budget of the larger of 5% or 50 ms, measured against the same device/build baseline over at least 30 comparable runs. Confirm the budget in Phase 0. |

These are design budgets, not measured results. Record actual disk/WAL overhead, frame timing, memory, and network traffic. Adjust budgets only with a documented reason before rollout.

Support variable-height text, keyboard visibility, safe areas, accessibility font sizes, reduced motion, and older-history scroll position. Do not force a fixed message-row height to achieve virtualization. Keep messages visible during refresh failures and distinguish a failed load from an empty conversation.

## 7. Push integration

Add a separate `send-message-push` function/worker backed by `messaging_push_jobs`. Reuse session-validated token lookup and registration rather than changing booking notification rows or their title-based routing.

- Use a typed payload containing message/conversation ID, recipient account, and a validated role-appropriate message route. Default to a generic new-message preview on the lock screen.
- Keep the existing current-account checks and logout cleanup. Message arrival should notify messaging stores without causing booking cache invalidations.
- Resolve current recipient access and active device sessions on the server. Exclude the sender and invalid/revoked recipients.
- Require trusted server invocation, bound retries, record push tickets/receipts, and handle invalid tokens. Deduplicate jobs while recognizing that an ambiguous provider timeout can still result in duplicate delivery; the app deduplicates handling by message ID.
- A push failure never undoes an accepted message. A push is an alert, not proof of delivery or the only source of conversation updates.
- Test cold-start taps, background taps, foreground receipt, expired sessions, permission denial, and wrong-account taps. Keep booking push behavior covered by its existing tests.
- Preserve authenticated deep-link intent until account/role restoration completes, then verify access before opening the conversation. A stale or forbidden link returns a contained error.

## 8. Implementation stages and gates

| Stage | Work | Gate before proceeding |
| --- | --- | --- |
| 0. Baseline | Record Git state; run lint/typecheck and existing regression checks; measure startup, navigation, booking, and memory on release builds. | Existing failures are understood; performance baseline and storage/native build strategy are recorded. |
| 1. Server foundation | Add tables/indexes, capability controls, RLS, transactional RPCs, and staging fixtures. App stays unchanged. | Two clients and multiple admins pass isolation, role revocation, sequence concurrency, idempotency, unread-race, rate-limit, and older-client compatibility checks. |
| 2. Local engine | Add versioned storage adapters, account isolation, outbox, and cursor-based reconciliation behind the disabled feature. | Restart/offline/timeout/account-switch/quota/migration/multi-tab tests pass; installing the native module does not regress startup or static web export. |
| 3. Text UI | Add guarded routes and entry points; cached history, paginated reads, sending/retry, and manual refresh. Realtime and push remain disabled. | Client/admin chat works with staging accounts; existing booking/navigation flows pass; keyboard, scrolling, and accessibility verified. |
| 4. Live updates | Add private channels, badge updates, lifecycle cleanup, and authoritative resume catch-up. | Duplicate/out-of-order/missed events, subscription-fetch races, reconnect storms, token refresh, and 50 lifecycle cycles pass within the budgets. |
| 5. Message push | Add the separate worker, typed payloads, and conversation routing. | Real-device push scenarios pass; booking alerts, notification counts, token ownership, and logout behavior are unchanged. |
| 6. Regression and pilot | Run complete automated checks, platform smoke checks, representative load/device measurements, and an internal account pilot. | No unresolved data-isolation, duplicate-send, booking-regression, migration, or performance failure; rollback drill succeeds. |
| 7. Gradual release | Apply the verified additive backend first, ship the compatible app with flags off, then enable a small cohort and expand. | Observed crash/error rates, sync failures, queue age, query latency, frame timing, and support feedback remain acceptable. |

Do not expose the feature before its offline/retry and integration gates pass. This local implementation does not authorize production migration, publication, or enablement before the release checks below.

## 9. Verification checklist

Run `npx expo lint` and `npx tsc --noEmit` after every implementation stage. Add behavioral tests for the new repository, coordinator, storage adapters, RPC permissions, and push path, following the current `node --test` test style. Test actual outcomes and races; source-text assertions alone are insufficient.

Retain this focused existing regression command for integration changes:

```powershell
node --test scripts/auth-routing.test.cjs scripts/logout.test.cjs scripts/push-notifications.test.cjs scripts/send-push-notification.test.cjs scripts/notification-inbox-cache.test.cjs scripts/booking-pagination.test.cjs scripts/client-booking-actions.test.cjs
```

Before pilot, also run the broader existing suite and verify a web export and compatible Android/iOS builds. SDK/dependency changes require `npx expo-doctor`. Keep live-project integration tests separate from mocked tests and run SQL fixtures in staging with cleanup.

Required user-flow checks:

- Login, role routing, account creation, password recovery, logout/relogin, and switching between client/admin accounts.
- Browse services/packages; create, cancel, and reschedule a booking; approve/reject requests; view calendar and availability conflicts.
- Existing booking notifications, reminders, unread counts, and notification links.
- New inquiry, booking-context conversation, multiple admins, independent unread state, empty history, and loading older pages.
- Airplane mode, intermittent connection, server timeout after persistence, app termination while queued, and restart/reconnect.
- Logout while sending, signing in as another user, same-account token refresh, revoked admin access, and duplicate web-tab workers.
- Storage quota/failure, local schema upgrade, unavailable backend migration, feature disable/re-enable, and native binary missing the new module.
- Seed at least 10,000 remote messages and a representative admin inbox; verify page limits, bounded local storage, query plans, scrolling, and no message work on booking screens.

Use physical Android and iOS devices and the supported web browsers. Measure performance in release builds, including a lower-end Android device; passing unit tests does not establish device performance or push delivery. Log durations/counts/error categories rather than message bodies, drafts, credentials, or push tokens.

## 10. Rollback and stop conditions

- Stop rollout for cross-account content, duplicate persisted sends, lost pending messages outside the documented logout behavior, broken booking/auth/notification flows, repeated crashes, or failed performance budgets.
- Disable server sends and message push first; disable realtime/UI enablement next. The server gate protects against old client flags and pending sends replaying after reconnect.
- Preserve accepted server messages and pause existing local queues. Keep new tables in place; disabling chat must not require dropping data or undoing booking migrations.
- If an application rollback is necessary, return to the last verified build/update. The older app must continue functioning against the additive backend. Local storage versioning must not corrupt data if an older messaging-capable binary opens it.
- Exercise the rollback on staging, including a device with stale flags and a queued send, before enabling the pilot.
- Record the rollout owner, flag locations, rollback build/update reference, and observed results in this document as implementation progresses.

## 11. Planning-time verification record

On 2026-10-11, `npx --no-install expo lint` and `npx --no-install tsc --noEmit` both exited successfully. The focused existing regression command above completed with 94 passing tests and no failures. These checks assess the current application code; they do not validate the proposed messaging feature.

That was the planning baseline. The implementation adds runtime code, the SDK-compatible SQLite dependency/config plugin, SQL and worker source. The subsequent staging web pilot and rollback/recovery checks passed, followed by isolated real Auth/API and Realtime automation. Physical-device behavior, release performance, physical push and comprehensive booking/login checks remain release gates.

## 12. Implementation record

- Added guarded client/admin inbox and conversation routes; profile and booking entry points; text composer, private unread count, drafts, queued/sending/sent/failed states and retry. Existing bottom navigation is preserved.
- One account-scoped coordinator owns current work. The account/permission generation and captured request token fence late responses. Disabled messaging opens no history storage and performs no history reads or messaging subscriptions. A deferred capability RPC and lightweight account recovery marker read are the intentional overhead outside the feature.
- Native storage uses lazy SDK 57 `expo-sqlite`; web uses IndexedDB. Transactional acknowledgments/cursors, stable enqueue order, 5,000 acknowledged-message disk cap and 100 pending-send cap are tested. The active history uses a rolling 300-message window and five cached threads; the admin inbox uses a rolling 300-summary window. Explicit refresh returns to the newest page. Keystrokes stay in the composer; storage is debounced.
- Browser workers use an exclusive account Web Lock when supported. Without Web Locks, competing workers can retry the same ID; server idempotency and durable account generations remain required. Markers are conservative in this fallback so a false-empty marker cannot hide queued work.
- Private realtime carries change hints only, with at most one account channel and one focused thread channel. Events during a pending read trigger a coalesced authoritative follow-up. Background stops messaging channels and retry/read timers; resume checks capability and reconciles. Short sequence gaps are filled in bounded pages; long gaps use the recent window and a noncontiguous cache cursor.
- Added default-off `messaging_config`, pilot allowlist and explicit studio admin enrollment, RLS and transactional RPCs. Booking references are validated when first sent and retained in accepted messages for idempotent retries after booking deletion. A revoked/deleted admin does not remove accepted studio replies or preserve message access.
- Added separate trusted push worker with fenced job leases, per-device ticket checkpoints, bounded retries and receipt processing. Typed notification handling deduplicates IDs, verifies restored account/role and conversation access, and does not invalidate booking notifications.
- Logout warns using exact known pending count or a durable recovery hint without opening history. It clears account memory immediately and schedules cache/draft/outbox purge outside the auth callback. Storage failures remain contained; successfully fetched online history can be read while durable sending remains unavailable.

Local verification on 2026-10-11:

| Check | Result |
| --- | --- |
| Uncached Expo lint | Passed. |
| TypeScript no-emit check | Passed. |
| Complete `scripts/*.test.cjs` suite | Latest run: 704 passed, zero failed or skipped. Includes startup recovery, auth, booking, calendar, notifications, logout, messaging and isolated-verifier/build/Realtime guards. |
| Actual local PostgreSQL execution via pinned isolated PGlite | Passed existing push migration, messaging migration twice, restricted role/RLS fixtures, gates, enrollment/revocation, idempotency, independent unread state, rate limit, 10,000-row indexed history, 37-thread inbox pagination and push lease/receipt behavior. Auth/Realtime are local fixtures. |
| Real Supabase Auth/API in an isolated local Docker stack | Passed real restricted JWT isolation, concurrent idempotent retries, mixed-sender commit-ordered sequences and exact catch-up, read/send races, independent admin unread state, explicit enrollment, role/allowlist revocation using current tokens, rate limiting without phantom messages and rollback. Five disposable identities were removed; independent postflight found Auth users/sessions, profiles and all owned fixture tables empty, with all four flags false. No hosted projects were changed and no email or push was sent. |
| Authenticated private Realtime in the local stack | Passed actual conversation/user-channel delivery, IDs-only payload checks, foreign/anonymous/public join denials, forged Broadcast denial, and revoked authoritative reads/fresh joins using existing tokens. Previously authorized channels may retain cached authorization and receive identifier hints; immediate cached-channel revocation is not established. |
| Staging exports | Fresh Android/iOS Hermes and static web export passed with the guarded staging config. Exported JavaScript contains the staging backend and excludes production. This does not verify installed native execution; no SQLite/WASM web hosting changes required. |
| Expo Doctor | Latest release preparation passed 21/21 checks after installing the compatible SDK 57 patches. |

The user-reported web pilot, private-channel policy/anonymous probes, individual-access revocation/recovery and global rollback/recovery have passed; their scope and limitations are recorded in [messaging setup](messaging-setup.md). Real Auth/JWT, concurrency and authenticated private-channel automation subsequently passed against local PostgreSQL 17.11 with Supabase CLI 2.120.0, Realtime v2.140.10 and Docker Desktop 4.94.0. The stack was stopped with local volumes preserved. See the [sanitized local security evidence](messaging-local-security-2026-10-11.json).

Still required for the broader public release target: device interaction checks, comprehensive booking/login regression, and startup/frame/memory/network/disk measurements on release builds. Compatible main/staging EAS APK builds and main phone installation/startup checks now pass. Push additionally requires trusted scheduling/deployment and physical ticket/receipt/tap verification. Automated test timings, local server execution and synthetic PostgreSQL plans are not device performance measurements. Main text/Realtime are enabled for the user-authorized project/demo scope; push remains off. See [release validation](messaging-release-validation.md) for current evidence and limits.

## References checked for this plan

- [Expo SDK 57 reference](https://docs.expo.dev/versions/v57.0.0/) and [Expo documentation index](https://docs.expo.dev/llms.txt).
- [Expo SDK 57 SQLite, including native configuration and web limitations](https://docs.expo.dev/versions/v57.0.0/sdk/sqlite/).
- [Expo SDK 57 notifications](https://docs.expo.dev/versions/v57.0.0/sdk/notifications/).
- [Supabase database-change subscriptions and private Broadcast](https://supabase.com/docs/guides/realtime/subscribing-to-database-changes).
- [Supabase Realtime authorization](https://supabase.com/docs/guides/realtime/authorization) and [row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security).
- [React Native performance measurement](https://reactnative.dev/docs/performance).

Recheck the exact SDK documentation before implementing any Expo or React Native API. Keep native behavior in app configuration/config plugins; do not hand-create or hand-edit generated `ios/` or `android/` projects.
