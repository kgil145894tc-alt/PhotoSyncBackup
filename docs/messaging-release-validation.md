# Messaging release validation

Updated 2026-10-12 (Asia/Manila). The user subsequently authorized a reduced-scope main-project/demo rollout: main text/Realtime are enabled and push remains off. See [the main rollout record](messaging-main-rollout-2026-10-11.md) for current status and limits. The evidence below records the earlier staging validation and full-production gates; unmeasured device performance remains unmeasured. The separate staging pilot is limited to two internal accounts, with text/Realtime enabled, `allow_all=false` and `push_enabled=false`. Its 24 saved messages and both participants were intact at the last access-recovery verification.

## Evidence completed

| Check | Evidence and limits |
| --- | --- |
| JavaScript regression suite | Latest complete suite passed 704 tests, zero failed or skipped. Includes startup bootstrap/deadline/retry and stale-session regressions, native storage diagnostics and Android byte-contract recovery, existing authentication, booking, calendar, notifications and logout behavior, messaging behavior, verifier/build guards and 15 Realtime verification tests. |
| Lint, typecheck and main web export | Final uncached Expo lint and TypeScript no-emit passed after the auth byte-contract repair; the updated main web export also passed. Web bundling does not establish native startup behavior. |
| Staging exports | Fresh Android/iOS Hermes and static web export passed with the staging config guard active. Five exported JavaScript bundles were checked: staging backend present, production backend absent. This is bundling evidence, not an installed native build or device execution. |
| Updated Android preparation | Expo-compatible SDK 57 patches installed; Expo Doctor passed 21/21 checks. The new Android Hermes export contains the staging backend and no production backend. Isolated Expo-generated native configuration passed with a separate staging package/scheme, no Google Services configuration, and both Nitro libraries still autolinked. APK compilation and installed execution are separate checks. |
| Main Android demo installation and startup | The initial main APK reproduced an indefinite loading screen. A diagnostic build identified the saved-auth path; source inspection and regression tests found the Android sealed-data byte contract mismatch. Fixed EAS build [cccc60bc-4b7a-4733-b4e5-5ea8d276360b](https://expo.dev/accounts/kirl123/projects/PhotoSync/builds/cccc60bc-4b7a-4733-b4e5-5ea8d276360b) finished October 12 at 01:00 Asia/Manila and passed package/signature/main-backend checks. It installed in place on V2318 without clearing local data. Cold launch reached the welcome screen after the startup observation window, with no loading or startup error; tapping Login opened the email/password form. No credentials were entered. Signed-in session restoration, main messaging interaction and performance remain unverified. The main rollout record includes artifact hashes and app-scoped evidence. |
| Actual local PostgreSQL | The real migrations execute in isolated PGlite: RLS/role isolation, enrollment/revocation, immutable messages, idempotency, payload/rate limits, private read positions, indexed history and worker leases/receipts pass. Auth and Realtime helpers are test doubles. |
| Real local Auth/API and concurrency | A separate Docker Supabase stack runs the actual fresh schema with real restricted Auth JWTs and modern publishable/server keys. Five disposable identities exercise foreign-conversation denial, forged writes, enrollment, role/allowlist revocation, 12 simultaneous same-ID retries, same-sender and mixed-sender concurrent sends, contiguous catch-up, independent read positions, rate rejection and rollback. Accepted rows and rejected-send sequence behavior are checked. |
| Authenticated private Realtime | Actual conversation and per-user private WebSockets deliver database-generated hints in both directions. Foreign conversation/user, anonymous private and public joins are denied; an acknowledged client Broadcast forgery is rejected. Existing-token authoritative reads and fresh joins are denied after access revocation. Previously authorized channel access may remain cached; this does not establish immediate channel invalidation. |
| Fresh schema | All 21 ordered sources install atomically; an injected failure rolls back installation; repeated fresh installation is refused; grants and application dependencies pass. |
| Disabled feature and lifecycle | Coordinator tests verify no message history/storage/subscriptions while disabled, at most two channels through 50 focus/background cycles, zero channels in background, and no remaining timers after disposal. These are instrumented unit checks, not phone memory measurements. |
| Anonymous staging access | Actual HTTP denies messaging config, queue and capability access. Actual WebSocket public joins return `PrivateOnly`; anonymous private joins return `Unauthorized`. |
| Staging policy audit | All messaging tables have RLS; control/worker tables have no client SELECT grants. The single scoped private Broadcast read policy remains in place. |
| Web interaction | User-reported send/reply, reload, offline retry, account/draft isolation, automatic delivery, unread badges, reconnect and missed-message catch-up passed. |
| Rollback and access recovery | User-reported global disable/recovery and individual-client new-content denial/recovery passed; the individual check also verified the actual newly persisted studio message while client access was revoked. It does not establish immediate invalidation of cached WebSocket authorization. |
| Secret scan | 385 current source/config files contained no detected private keys, service-role JWTs or secret Supabase keys; environment files remain untracked. This does not cover Git history or external settings. |

Subsequent source inspection confirmed a saved-auth read contract mismatch in `expo-crypto` 57.0.3: its JavaScript wrapper preserves a base64 string, but Android's `fromCombined` bridge requires `Uint8Array`. The source repair converts that stored base64 to bytes without changing the encrypted record or key. Nine storage tests using the installed wrapper and a strict Android bridge stub passed, including failure of the former read and successful cold-restart restoration of unchanged encrypted data. The complete suite then passed 704 tests (`.expo/main-auth-bytes-regressions.tap`), with final lint/typecheck passing. The [fixed EAS preview](https://expo.dev/accounts/kirl123/projects/PhotoSync/builds/cccc60bc-4b7a-4733-b4e5-5ea8d276360b) is installed on V2318 and reaches the welcome screen and sign-in form successfully. No credentials were entered, so signed-in native session restoration and main messaging checks remain pending.

The participant read policy now uses `(select auth.uid())`, allowing PostgreSQL to evaluate the account ID once per query. The narrow staging migration `messaging_participant_identity_initplan` passed owner/excluded-account checks under simulated authenticated database roles, preserving both pilot accounts and data. The messaging-specific [RLS initialization advisor notice](https://supabase.com/docs/guides/database/database-linter?lint=0003_auth_rls_initplan) cleared. Existing unrelated RLS notices remain outside this messaging change.

The advisor's [no-policy notices](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy) for server-only controls/jobs are intentional denial, not a reason to add public policies. Required authenticated [definer RPC notices](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable) require reviewing their ownership/access checks; indiscriminately revoking them would break the API. Push indexes remain present despite [unused-index notices](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index), because push is disabled. Staging also reports [leaked-password protection](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection) disabled; it was not changed or purchased as part of this pass.

## Reproducible local performance checks

`scripts/messaging-performance.verify.cjs` uses synthetic data in isolated PGlite and the actual migration/RPC definitions, with the existing optional `MESSAGING_PGLITE_PATH` runtime convention. It does not contact either live project. The benchmark covers 3,000 studio inbox conversations, 50,000 messages in one history, 30 timing samples per case, and indexed 30-row windows with one lookahead row. The comparison mode also traverses every inbox page, including tied timestamps, and inspects forced generic plans.

```powershell
node scripts/messaging-performance.verify.cjs
$env:MESSAGING_PERF_COMPARE_INBOX = '1'
node scripts/messaging-performance.verify.cjs
```

The benchmark found that the former deep inbox cursor scanned 1,532 participant rows for 31 candidates. The final initial/cursor `UNION ALL` branches use the composite participant index and preserve bounded 31-row access even with PostgreSQL's generic plans. Every one of the 100 inbox pages preserved its ordered unique conversation IDs, including tied timestamps. The staged RPC keeps the same API, access guards and cursor format; the narrow `messaging_inbox_bounded_cursor` migration passed client/studio/excluded-role and cursor checks, preserving all 24 messages and both participants.

Actual-source local medians were 1.62–2.49 ms for history and 10.61–10.69 ms for inbox cases. This is a bounded-scaling result, not a guarantee of uniformly faster requests: the isolated comparison's first-page timing was slightly higher after the change. Read [the performance report](messaging-performance-2026-10-11.md) and [raw measurements/plans](messaging-performance-2026-10-11.json) for the full distributions and limitations. These synthetic workstation timings do not establish phone startup/frame/memory/network/disk budgets or hosted RPC latency. Device performance remains pending.

## Real-token automation completed in an exclusive local environment

The current account has production and PhotoSync-Staging. Keep both projects intact. No third paid project is required to retain or use the staging pilot.

`scripts/messaging-backend-auth.verify.cjs` deliberately refuses both existing project references. Temporary admin enrollment can grant existing conversation history, so disabling pilot flags alone does not make that project an isolated fixture environment. Twelve local tests verify the runner refuses unsafe targets before mutation and attempts/validates cleanup after failures.

After Docker installation, an independent local Supabase Auth/API stack was initialized under `.expo/messaging-supabase-local`, without linking a hosted project. The pinned Supabase CLI is 2.120.0; Docker Desktop is 4.94.0, PostgreSQL is 17.11 and Realtime is v2.140.10. Local API requests use `http://127.0.0.1:55421`. The root app configuration, root Supabase function configuration and both hosted databases were untouched by this test pass. This environment satisfies the real-token prerequisite without a third hosted project.

The actual compiled fresh schema installed atomically through client-loaded SQL sent to `psql` inside the fixture database container with `ON_ERROR_STOP=1`. The CLI's `db query --file` rejected the multi-command transaction before execution; it is still suitable for individual read-only queries. Storage and Realtime were included for the schema dependencies; Studio, email UI, Edge Functions, analytics, image proxy and pooler were omitted.

Private-only Realtime was configured and verified through the existing local tenant's internal management API, using GET before PUT and GET after PUT. No managed Realtime schema objects were changed. The tests request replication readiness and validate actual subsequent database delivery. Read-only inspection of the installed `realtime.send` definition confirmed Supabase appends a generated UUID `id` to the identifier hint; the verifier accepts only that UUID metadata plus `conversation_id`/`message_id`, and rejects message bodies and unknown fields. PhotoSync already treats hints as a reason to perform an authoritative read.

`MESSAGING_VERIFY_REALTIME=yes` enables the local authenticated WebSocket checks in `messaging-backend-auth.verify.cjs`; it refuses hosted origins before creating clients. Real Auth/API, concurrent transaction and authenticated Realtime checks passed. The runner signed out/deleted only its five returned fixture identities, verified empty Auth/profiles/bookings/push/messaging state and restored all four messaging flags to false. No email or push delivery was sent. The test stack is stopped after verification, preserving its disposable local schema/volumes for reruns.

An independent read-only postflight confirmed zero Auth users/sessions and zero rows in every required fixture table, with all four flags false. [Sanitized local evidence](messaging-local-security-2026-10-11.json) records the runtime versions, counts and SHA-256 fingerprints of the executed bootstrap/verification sources. Local concurrency checks establish correctness for these fixture requests, not hosted capacity, mobile responsiveness or production load limits.

The generated workstation controls keep credentials in process memory and suppress CLI key output. With Docker running, the existing local fixture can be reused from the repository root:

```powershell
node .expo/messaging-supabase-local/control.cjs start
node .expo/messaging-supabase-local/realtime-private.cjs
$env:MESSAGING_VERIFY_REALTIME = 'yes'
node .expo/messaging-supabase-local/control.cjs verify
Remove-Item Env:MESSAGING_VERIFY_REALTIME
node .expo/messaging-supabase-local/control.cjs stop
```

These generated controls/config/runtime are ignored local artifacts, not application dependencies. If that folder is removed, recreate an exclusive local configuration using the [Supabase CLI setup](https://supabase.com/docs/guides/local-development/cli/getting-started) and the fixture requirements above; do not initialize/reset the hosted pilot or production project. Preserve the installed CLI/config versions when reproducing this evidence.

Direct runner inputs are environment-only: `MESSAGING_VERIFY_SUPABASE_URL`, `MESSAGING_VERIFY_EXPECTED_ORIGIN` (the same exact origin), `MESSAGING_VERIFY_ANON_KEY`, `MESSAGING_VERIFY_SERVICE_KEY` and `MESSAGING_VERIFY_ALLOW_STAGING_MUTATIONS=yes`, plus the optional local-only Realtime flag above. Keep server credentials out of chat, source files and `EXPO_PUBLIC_*` variables. The preflight requires all four flags false and empty Auth/profile/booking/push/messaging state. Unexpected cleanup data prevents a pass and requires fixture inspection before rerun; an unreturned account-creation response must not lead to deleting an unknown account.

## Native staging preparation

Profiles `staging-development` and `staging-preview` in `eas.json` require `PHOTOSYNC_BUILD_ENV=staging`, the exact staging URL and the verified staging publishable key. `app.config.js` checks the key's SHA-256 fingerprint. A missing/wrong key or production URL fails configuration. Normal profiles keep their incoming configuration. Twenty-two variant/hook tests, nine launcher tests and actual Expo/native configuration checks passed.

The staging **public publishable key** from ignored `.env.staging` is provisioned as the distinct project variable `PHOTOSYNC_STAGING_PUBLISHABLE_KEY` with sensitive visibility in EAS `development` and `preview`. Existing normal Supabase variables were preserved. A staging-only Node pre-install hook validates the fingerprint and uses EAS `set-env` to select that public key as `EXPO_PUBLIC_SUPABASE_ANON_KEY` for subsequent build phases. Normal builds are a silent no-op. A public-key rotation requires updating the reviewed fingerprint; service/secret keys are rejected.

Because the user already has PhotoSync installed, Android staging now uses **PhotoSync Staging**, package `com.kirl123.PhotoSync.staging` and scheme `photosync-staging`. The shared generated development scheme is disabled. Its package storage is separate from the existing app. The production Firebase configuration and Nitro Google Expo plugin are omitted for this email/password test variant; the Android libraries remain autolinked. Explicit native capability flags hide/block Google sign-in and skip push registration before permission/token/FCM work. Seven new service/UI tests verify those guards and preserve normal build behavior. Local notification behavior remains available. Google login and physical push require their own valid staging configuration and tests before they can be claimed as validated.

Isolated Android CNG prebuild with Expo 57.0.27 confirmed the application ID/namespace, staging-only activity scheme, missing native Google Services plugin/file, and both Nitro Android autolinks. Existing root `android/` files date to October 6 and were untouched. Actual EAS CLI 24.12.1 helpers confirmed those ignored native files resolve as a managed workflow and select the staging application ID for signing. `.easignore` excludes local environment files, generated native folders, `.expo/` and `tmp/`; archive inspection found no files from the excluded environment/temporary folders before native prebuild generated its own ignored artifacts. iOS still requires a separate owner-approved identifier, Apple signing and provisioning; no iOS build was requested.

Use the verified launcher because EAS resolves local config before fetching cloud variables:

```powershell
node scripts/build-staging.cjs --profile staging-development
node scripts/start-staging.cjs --dev-client
node scripts/build-staging.cjs --profile staging-preview
```

The launcher permits only the two staging Android profiles and known boolean flags, supplies verified values in the child environment, redacts the public key from output, and invokes `npx eas-cli@latest`. The staging development server also selects the staging marker/capabilities. The development binary is for interaction/debugging; the bundled preview binary is suitable for subsequent release performance measurements. EAS initialized versionCode 1 and created signing credentials for the separate staging application ID; staging build `7110854a-d145-43ee-97c2-a19d4ef2da53` finished successfully. The user subsequently authorized the separate main-project/demo rollout recorded above. No store submission was requested. See [EAS environments](https://docs.expo.dev/eas/environment-variables/usage/), [build hooks](https://docs.expo.dev/build-reference/npm-hooks/), [internal distribution](https://docs.expo.dev/build/internal-distribution/) and [app variants](https://docs.expo.dev/build-reference/variants/).

Initial device discovery found an Android 17 emulator (`sdk_gphone16k_x86_64`). The user subsequently connected a physical V2318 over wireless debugging. The original loading regression was reproduced and its native auth byte-contract cause repaired. The fixed main EAS APK installed in place and reached the welcome screen and sign-in form. Signed-in session restoration, real-phone performance, main native messaging interaction and iOS validation remain pending.

### Android emulator functional check

Use only PhotoSync Staging with the existing pilot accounts. These checks are pending until the APK installs and the user signs in:

1. Sign in with email/password and open Messages. Confirm native storage opens without an error, Google sign-in is absent, and no remote push registration prompt appears.
2. Type a disposable draft, wait at least one second for its debounced save, then force-stop and reopen the app online without clearing app data. Confirm the account and draft recover.
3. With the conversation already open, disconnect emulator internet and send one uniquely named test message. After Queued/Failed appears, force-stop. Restore internet and reopen online; the same message should become Sent once. A Failed message requires Retry.
4. Background the app, send a studio reply from web, and resume. Confirm catch-up once, keyboard/composer visibility, scrolling and Back navigation.
5. Create a disposable unsent draft/queued message and attempt logout. Cancel should preserve it; confirmed logout should purge that account's local work. Signing into the other account must not reveal it. Shared server history remains visible to authorized participants.

Cold offline startup requires online role/capability reauthorization and may show Login or unavailable. Restore connectivity before judging session/outbox recovery. Do not clear data or uninstall either app during the persistence checks. These checks do not validate Google login, remote push, iOS or physical-phone performance.

The compatibility patches resolved the recorded Expo Doctor lag. `npm audit` still reports 19 high propagated findings chiefly from two pre-existing base advisories, [braces](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm) and [node-forge](https://github.com/advisories/GHSA-86w9-cpqp-85rv), whose installed versions match the earlier lockfile and whose advisories list no patched version. Observed paths are Node build tooling; this is not proof of every possible exposure being absent. No incompatible Worklets/Reanimated downgrade or force audit fix was applied. Review compatible upstream fixes before production release.

## Physical and production release gates

1. Test native SQLite history/outbox survival after process termination, offline retry, account/draft isolation, auth restoration and logout using staging accounts.
2. Exercise keyboard, long-message scrolling, accessibility, background/resume, reconnect and access-revocation recovery on Android and iOS.
3. Measure at least 30 comparable cold-start/navigation runs on the same device. Compare a pre-integration baseline with the candidate using compatible SDK/dependencies, and also compare candidate flags off/on. Flags alone do not measure added binary/startup-code cost. The provisional median regression limit is the larger of 5% or 50 ms.
4. Record frame timing, memory, network and SQLite/database/WAL bytes. Run 50 open/close/background cycles and check for continuing growth or leaked channels/workers. Confirm the active/cache/disk/queue caps with representative synthetic data in an isolated fixture environment.
5. Complete broader login/booking/cancel/reschedule regression and resolve/review compatible fixes for the recorded dependency advisories before production release. SDK 57 compatibility checks now pass.
6. Keep push off until its trusted worker/scheduler, native credentials, tickets/receipts, invalid-token behavior and wrong-account/cold-start notification taps pass on physical devices.

[Expo profiling guidance](https://docs.expo.dev/debugging/tools/) and [React Native performance guidance](https://reactnative.dev/docs/performance) distinguish debugging observations from release performance. The user authorized the main-project/demo scope described above; broader public release remains unvalidated. No messaging worker, scheduler or store release was deployed.


