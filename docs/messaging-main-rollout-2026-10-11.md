# Main project messaging rollout

The user authorized a reduced-scope project/demo rollout on October 11, 2026. The main project is `ywjlbiivyhedsephkhih`; staging remains separate at `unhpqrgbpxjozsiitiiq`. This rollout does not claim physical-phone performance, iOS, Google sign-in, or message push validation.

## Database completed

- Applied the tested additive `photosync_text_messaging` migration to the main project. The first management request expired without applying anything; read-only inspection confirmed absence before a successful retry.
- Preserved all 18 existing profiles and 46 bookings. No staging identities, conversations, messages, or catalog data were copied.
- Enrolled the one existing studio admin. Enabled text and private Realtime for current/future client accounts and explicitly enrolled admins: `enabled=true`, `allow_all=true`, `realtime_enabled=true`, `push_enabled=false`.
- Confirmed RLS on all eight messaging tables. Anonymous callers cannot execute messaging RPCs; authenticated callers cannot read server controls or write messages directly.
- A transaction using simulated authenticated roles checked client conversation creation, client send, idempotent resend, studio reply/history and foreign-client denial. It rolled back all test data. This checks database behavior, not real user login or browser delivery.
- Actual anonymous HTTP returned 401 for the capability RPC. Actual anonymous private WebSocket subscription was denied. The signed-in manual send/reply and login/booking smoke checks remain pending.
- Postflight had zero messages/conversations, one enrolled admin, unchanged 18 profiles/46 bookings, and the expected four flags. No messaging push worker or scheduler was deployed.

The security advisor reports intentional server-only RLS tables without policies and authenticated SECURITY DEFINER RPCs. The messaging functions retain explicit access checks and grants. Existing leaked-password protection remains disabled; see [Supabase password security](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection). Server-only denial is described in [the no-policy advisor](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy); callable RPC review is described in [the definer advisor](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable).

## App distribution

The existing main Android identity remains `com.kirl123.PhotoSync`. EAS preview variables were checked against the main URL and local public key without printing keys. No staging marker or dangerous application-ID override was present. The [main internal Android preview APK build](https://expo.dev/accounts/kirl123/projects/PhotoSync/builds/a8b14f5d-33b3-4667-9d75-026b476940b3) finished successfully, versionCode 1; no store submission was requested. The separate staging build `7110854a-d145-43ee-97c2-a19d4ef2da53` finished successfully, but cannot be used as the main app because it targets staging.

The complete regression suite passed 689 tests before the rollout. The final uncached lint and TypeScript no-emit rerun passed. The downloaded main APK passed package identity, cryptographic signature and embedded backend checks: main URL/public key present, staging URL absent, four Android ABIs included. It is 150,225,353 bytes, SHA-256 `4E88BDAC4418B80E3DEF75BC25587F2E27F6A3BCBC5A1F71759E9CB82E07FB8B`. The local artifact is `.expo/main-messaging.apk`; sanitized inspection is `.expo/main-apk-evidence.json`.

Before reinstall, the connected V2318 phone had a debug-signed PhotoSync versionCode 1. Its public certificate SHA-256 was `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`, matching the existing root `android/app/debug.keystore`. The EAS release certificate is `05ee512f3894c35e3a5c9d480fa667ccd8d79bf23d668fef6b70ca426da2c01f`. Android rejects a direct data-preserving update between these certificates.

The user explicitly authorized uninstalling the old app and clearing its local data, then installing the EAS APK. After rechecking the exact APK SHA-256, package/backend evidence and V2318 device identity, ADB uninstall and streamed installation both returned Success. Installation completed at 23:13:46 Asia/Manila on October 11, 2026. The installed main activity launched and its process remained running. The app-scoped log query returned zero lines, so it cannot establish an error-free startup. Local sanitized evidence is `.expo/main-phone-installation.json` and `.expo/main-phone-startup-evidence.json`.

The user subsequently reported a stuck loading screen. An app-scoped UI dump on the connected V2318 reproduced “Loading PhotoSync…” with no login screen. This screen renders after fonts finish and before messaging bootstrap mounts. The root auth hook waits indefinitely for an initial auth event; a rejected or stalled session-storage read can prevent that event in the installed Supabase library. The exact device failure is still being diagnosed. Device logging is disabled by the phone's system property, and a reversible attempt to enable it was denied without changing its value. Signed-in native validation remains blocked until the startup regression is fixed and the replacement EAS APK reaches the login screen.

Read-only installation postflight still found 18 profiles, 46 bookings, zero messages and one enrolled admin, with text/Realtime enabled and push disabled. Existing web interaction checks were against staging; main signed-in send/reply and booking smoke checks require the user's existing main accounts. The reinstall cleared the local session, so enter credentials only in PhotoSync. Clients open Profile → Messages → Message studio to create the first conversation; an initially empty studio inbox is expected.

A local main-app web instance is running at `http://localhost:8089` (Expo process session 42229). Its HTML and JavaScript requests returned HTTP 200 without a build error. The actual served bundle contains the main Supabase URL and excludes the staging URL. This verifies build/configuration, not signed-in interaction. The separate existing servers were preserved when port 8082 was already occupied.

## Startup recovery follow-up

The root now explicitly reads the session outside auth callbacks instead of relying exclusively on `INITIAL_SESSION`. Initial restoration has a 15-second total deadline; a rejected or stalled read shows a friendly error and Retry, with protected routes and messaging bootstrap still hidden. Retrying invalidates previous work; sign-out and newer-account events supersede stale snapshots. No sign-out or session deletion was added. A fixed vocabulary describing native storage read phases appears only in the error element's test ID, so an app-scoped UI dump can diagnose the failure without exposing session contents or requiring device logs.

The latest complete suite passed 704 tests with no failures or skips; evidence is `.expo/main-auth-bytes-regressions.tap`. Final uncached Expo lint and TypeScript no-emit passed after the contract repair; the updated main web export also passed. A hidden emulator reproduction attempt could not finish booting under memory pressure and was stopped without installing or wiping anything. These checks do not establish that the original device failure is resolved.

The [replacement main EAS preview build](https://expo.dev/accounts/kirl123/projects/PhotoSync/builds/82942941-8f9e-4a14-a9dc-7e1c1a416dd8) finished at 00:15:24 Asia/Manila on October 12, 2026 (`2026-10-11T16:15:24.974Z`), with version 1.0.0 and versionCode 1. The APK passed package, cryptographic signature and embedded backend checks: `com.kirl123.PhotoSync`, the existing EAS release certificate, main URL/public key present and staging URL absent. All four Android ABIs are present. The artifact is `.expo/main-startup-recovery.apk`, 150,229,085 bytes, SHA-256 `BB72EACCEAD325A1C48058CDD5A053DC9C5D21D3EF670CD5A76F9E2554788E23`; sanitized inspection is `.expo/main-startup-apk-evidence.json`.

The replacement was installed in place on the physical V2318 using `adb install -r`, which returned Success. No uninstall or local-data clearing was performed for this update. The cold activity launch returned `Status: ok`; sanitized installation evidence is `.expo/main-startup-phone-installation.json`. Initial inspection attempts did not find PhotoSync in the foreground. A subsequent foreground check and app-scoped screenshot verified the friendly recovery error and Retry button, replacing the indefinite loading screen. Evidence is `.expo/main-startup-phone-screen.png` and `.expo/main-startup-phone.xml`.

The UI diagnostic is `startup-error-auth-failed-decrypt`, showing a failure in the saved native auth decryption path. In this installed build, the phase covers encryption-key import, combined sealed-data parsing, AES decryption and text decoding; the diagnostic alone did not identify which operation failed. The recovery UI is verified, but the saved session still cannot be read. Reaching Login, restoring a session and signed-in interaction remain unresolved. Stored auth data remains preserved.

Subsequent source inspection and a regression using the installed `expo-crypto` 57.0.3 JavaScript wrapper confirmed the contract mismatch: the wrapper passes a base64 string through, while Android's `fromCombined` bridge requires a byte array (`Uint8Array`). The source repair decodes the stored base64 into bytes before that call, preserving the existing encrypted record and encryption key. Nine storage tests passed; a strict Android bridge stub rejects the former string-based read and verifies that the corrected read restores the same encrypted session after a cold restart without rewriting its ciphertext or key. The complete suite then passed 704 tests. Build `82942941-8f9e-4a14-a9dc-7e1c1a416dd8` contains the bounded recovery UI and diagnostic only; it does not contain this contract repair.

The [new main EAS preview build containing the repair](https://expo.dev/accounts/kirl123/projects/PhotoSync/builds/cccc60bc-4b7a-4733-b4e5-5ea8d276360b) finished at 01:00:44 Asia/Manila on October 12, 2026 (`2026-10-11T17:00:44.866Z`). Its verified artifact is `.expo/main-auth-bytes.apk`, 150,229,197 bytes, SHA-256 `FCC75B31DDCD5E08D2FE36B09CFF870074786EAEAE8508179771A116BFA026F1`. Main package/backend, existing EAS certificate and all four Android ABIs passed inspection; `.expo/main-auth-bytes-apk-evidence.json` records the checks. The [APK download](https://expo.dev/artifacts/eas/2F-9Z3UKTWPMmX6_5XuATZANzgkLVy1lcNF-sKsoej4.apk) is the current artifact for another Android phone.

The fixed APK installed in place on the V2318 with `adb install -r` returning Success, followed by a successful cold launch. No uninstall, clear-data command or explicit auth reset was performed. After 20 seconds, app-scoped UI inspection and a screenshot showed the welcome screen with Login/Create Account, no loading indicator and no startup error. Tapping Login opened the email/password form successfully; no credentials were entered. This verifies resolution of the reported startup block on that phone. It does not establish restoration of a valid signed-in session, main send/reply behavior or device performance. Sanitized evidence is `.expo/main-auth-bytes-phone-installation.json`, `.expo/main-auth-bytes-phone-evidence.json` and `.expo/main-auth-bytes-login-evidence.json`; visual evidence is `.expo/main-auth-bytes-phone-screen.png`.

## Rollback

Run this on the main database to contain messaging while preserving accepted history and ordinary app screens:

```sql
update public.messaging_config
set enabled=false, realtime_enabled=false, push_enabled=false
where id=true;
```

Do not drop the additive tables or reset either database. Reenable the original flags only after resolving the problem. Logout intentionally deletes that account's local unsent work; do not use logout as a rollback operation.

