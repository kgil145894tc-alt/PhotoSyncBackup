# PhotoSync security audit — 2026-10-11

## Scope and evidence

Reviewed the Expo SDK 57 app, authentication/session persistence, Supabase grants/RLS/functions, booking transitions, notifications, image storage, disabled messaging, and installed dependency advisories. Production is `ywjlbiivyhedsephkhih`; staging is `unhpqrgbpxjozsiitiiq`. Email/Google-only login and the npm registry audit were approved by the owner.

Attack reproductions used the repository's real SQL in isolated PostgreSQL and synthetic rows in rollback-only transactions on both live databases. Public production HTTP probes supplied no customer username or notification identifier. No customer booking was changed and no test push was sent. Severity below describes application impact and is not a calculated CVSS score.

## Confirmed findings and fixes

| Severity | Easy attack path / evidence | Fix and current status |
| --- | --- | --- |
| High | A signed-in client could insert their own booking with `status=confirmed`, bypassing approval. The insert policy checked ownership but not the initial status. | Database trigger requires pending submission and reserves approval/completion for admins. Deployed to production and staging; synthetic direct API-role writes are denied. |
| High | Cancellation/rescheduling policies allowed changing protected fields, and direct submissions bypassed duration, notice, package/service matching, hours, and availability checks in the screen. | Database guard protects identity/contact/package/decision fields and validates active catalog, schedule, buffers, and working hours. Per-date advisory locking serializes client submissions. Normal submit/reschedule/cancel/expire/admin flows pass. |
| High | Public `get_email_for_username` disclosed a private email from a known username. | Revoked PUBLIC, anonymous and authenticated execution; removed the app lookup and signup precheck. Login now accepts email or Google, as requested. Production HTTP returns 401. Usernames remain profile data. Existing mobile binaries using username login need the updated app. |
| High | The booking push function had JWT verification disabled and only checked its custom secret when configured. The production custom secret was absent, allowing public replay attempts using notification IDs. | Fail-closed authentication accepts the configured custom secret or, when absent, a verified server service-role bearer. Version 5's exact-key comparison rejected the production webhook's valid legacy key because it differed from the runtime managed key. Version 6 fixes that regression by verifying mismatches through a service-role-only RPC, using the candidate in both request headers. Live trusted webhook probes now return 400 for an empty body and 404 for a nonexistent notification; missing and anonymous credentials remain 401. No physical push was sent. |
| Medium | Clients could insert fabricated confirmed history and arbitrary notification titles/body text, including through a direct-insert fallback. | History must match the owned booking's current permitted client state. The server derives canonical alert text/recipients, validates state, and deduplicates retries under a row lock. Removed the permissive notification insert policy and client fallback. Deployed to both databases. |
| Medium | Auth sessions, including refresh tokens, persisted as plaintext in native AsyncStorage. A reader of app storage could recover them. | Native sessions use AES-256-GCM ciphertext in AsyncStorage; a small encryption key is protected by SecureStore/Keychain/Keystore. Authenticated encryption binds ciphertext to its storage key. Legacy plaintext migrates before use, logout removes the key, and failures do not fall back to plaintext. Source is fixed; an updated native binary is required. Web keeps browser storage and does not claim protection against browser script access. |
| Medium | Image buckets had no upload size or MIME allowlist, permitting storage abuse and non-image declared content. This did not establish a browser XSS exploit. | Both buckets restrict uploads to 8 MiB and JPEG/PNG/WebP/AVIF/HEIC/HEIF MIME types. Public avatar/catalog access and existing files remain supported. Applied to both databases; MIME declarations are not a complete image-content validation service. |
| Low | Several authenticated helper/trigger RPCs retained anonymous execution grants. A disconnected signup also returned a prototype `/home` success route. | Revoked unintended grants (including direct Auth-trigger execution), kept required authenticated RPCs, and made disconnected signup fail closed. Verified role escalation through Auth metadata/profile edits is denied. |

The hardening migration is `docs/supabase-security-hardening.sql`. It is rerunnable and does not rewrite historical bookings. Production migration: `security_booking_and_privacy_hardening`. Staging includes that migration plus `security_booking_time_bounds_fix`. The compiled fresh-staging recipe includes the final hardening as source 21 and passed atomic rollback and fresh-database checks.

## Dependency findings

Initial npm audit reported **33 affected package entries: 1 critical, 21 high, 11 moderate**. Final audit reports **20 high, 0 critical, 0 moderate**. Counts include packages inheriting an advisory through their dependencies; they are not separately demonstrated app exploits. The remaining entries trace to the two upstream issues below.

Patched dependencies:

- `shell-quote` → 1.12.0 for [GHSA-pqg4-j6r4-53mv](https://github.com/advisories/GHSA-pqg4-j6r4-53mv).
- `source-map-js` → 1.2.2 for [GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q).
- `query-string` → 9.5.1, pulling the fixed `decode-uri-component` 0.5 series for [GHSA-vcc3-ghjq-m6fr](https://github.com/advisories/GHSA-vcc3-ghjq-m6fr). SDK 57's four path helpers require a default-export compatibility patch, persisted in the existing postinstall script and checked against installed routing code. Review this patch when upgrading Expo Router.
- Xcode tooling's `uuid` → 11.1.1 for [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq), scoped to that dependency. Its existing UUID v4 project-ID integration and the repaired buffer check are tested.

Remaining upstream issues:

| Package | Advisory / reachability | Required next step |
| --- | --- | --- |
| `braces` 3.0.3 | [Nested-pattern stack exhaustion](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm), propagated through Metro/Jest/React Native tooling. No customer-controlled app route to this API was established. | No patched published release was available during review. Update the compatible tooling once upstream ships a fix; avoid untrusted glob patterns in build automation. |
| `node-forge` 1.4.0 | [RSA verification parser flaw](https://github.com/advisories/GHSA-86w9-cpqp-85rv) in Expo certificate/development tooling. No app login/booking exploit was established. | No patched published release was available during review. Adopt the upstream fix when released. |

The audit's force-fix suggestions include incompatible React Native Worklets/Reanimated versions. They were not applied because they would break the SDK 57 dependency set. Dependency pins and the lockfile are updated through Expo's installer.

## Remaining project and release work

- **Production Postgres upgrade:** production runs 17.6.1.166, while staging runs 17.11.0.003. Supabase's [17.11 upgrade notice](https://supabase.com/changelog/postgres-15-19-17-11-breaking-changes) describes security fixes and compatibility changes. Review the documented changes and schedule the production infrastructure upgrade in the Dashboard; the connected tools do not expose this operation. No database-engine exploit was attempted.
- **Leaked-password protection:** the production security advisor reports it disabled. Enable it in Auth settings if the project plan supports it; see [Supabase password protection](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection). This review did not purchase/upgrade a plan. The connected tools do not expose Auth configuration updates.
- **Mobile release:** SecureStore is a new native module. Build and test a new SDK 57 Android/iOS binary with EAS, including email/Google login, session restoration, plaintext migration, background/locked-device behavior, logout, and push delivery. Do not ship this storage change as an OTA update to a binary without SecureStore. No build was uploaded or app release published during this audit.
- **Definer advisor notices:** nine production RPCs intentionally remain callable by authenticated users with ownership/admin checks. See [the advisor explanation](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable). Revoking them indiscriminately would disable app features. No anonymous app definer remains exposed. Staging messaging control/worker tables have RLS and no client policies by design. A subsequent two-account staging text/Realtime pilot is documented in [messaging setup](messaging-setup.md); production messaging and staging push remain disabled.

## Verification

- All 622 existing/new JavaScript regression tests passed before the final UUID tooling update. All 26 targeted auth/storage/push/routing/tooling tests passed after that update, including the two added UUID integration/security tests.
- `scripts/security-backend.verify.cjs`: reproduced the original booking/privacy/notification weaknesses, applied hardening twice, and verified denial plus legitimate booking flows. Includes buffer arithmetic near midnight, role escalation, fabricated history, direct alerts, and expiration.
- `scripts/security-backend.verify.sql`: rollback-only synthetic denial checks passed on production and staging. This does not substitute for a multi-connection client concurrency test.
- `scripts/security-live-http.verify.cjs`: production push endpoint rejects missing/anonymous credentials; private email lookup is denied (HTTP 401).
- `scripts/staging-bootstrap.verify.cjs` in compiled mode: 21 sources install, required table/bucket dependencies and 18 authenticated RPCs exist, customer isolation holds, and an injected terminal error rolls the complete schema back.
- `scripts/messaging-backend.verify.cjs`: disabled gates, enrollment, owner isolation, payload validation, rate limits, private topics, push leases/receipts and retry behavior pass locally. Real Realtime/JWT/device pilot gates remain in `messaging-setup.md`.
- `scripts/security-secrets.verify.cjs`: scanned 370 current source/config files for private keys, secret Supabase keys and service-role JWTs; found none. Local environment files are untracked. Git history and external service settings were not scanned.
- Native storage tests exercise large Unicode sessions, nonce randomness, plaintext migration, deletion, missing keys, tampering, keystore errors and overlapping logout.
- Installed routing tests exercise email-recovery links, encoded/Unicode query values, malformed percent sequences, repeated parameters, and Expo path/hash serialization.
- `npx expo lint` and `npx tsc --noEmit` both completed successfully after the final dependency update.
- `npx expo export --platform all --max-workers 2 --output-dir dist/security-audit`: Android/iOS Hermes bytecode and web production export succeeded, including 52 statically rendered routes. The first export hit a sandbox temp-directory write denial; using `.expo/security-build-temp` resolved it. This verifies bundling, not device execution.

Audit JSON is saved in `tmp/security-npm-audit-final.json`; npm exits 1 because the 20 upstream high entries remain. This audit reduces the demonstrated attack surface; it is not a guarantee that the app has no other vulnerabilities.
