# Booking push repair — 2026-10-12

Production: `ywjlbiivyhedsephkhih`.

New bookings and their in-app notification rows were being saved. Ten recent database webhook responses (requests 97–106) returned HTTP 401, so the push function did not reach the Expo provider. Function version 5's security change required the webhook bearer to equal the runtime's managed service-role key. The existing webhook uses a different, still-valid legacy service-role key. A service-only RPC probe using that credential returned HTTP 200 with an empty sentinel result.

Function version 6 preserves exclusive custom-secret authentication when configured and the exact runtime-key fast path. Other JWT-shaped credentials must pass the existing service-role-only RPC with a zero UUID. Both headers contain the candidate credential; no privileged runtime key is mixed into its verification request. The request has a timeout and failures deny access. No booking, notification, account, registration, or webhook configuration was changed, and old alerts were not replayed.

## Validation

- 29 notification/authentication tests passed, including legacy-key mismatch, forged/anon/user credentials, verification failure, and custom-secret exclusivity.
- Expo lint without cache and TypeScript typecheck passed.
- Live database requests using the actual webhook URL and headers: empty body returned HTTP 400 (request 108); nonexistent notification returned HTTP 404 (request 109). Neither request can send a push.
- Live missing-server-credential and anonymous-bearer probes remain HTTP 401.
- Service-only RPC grants were checked: anon and authenticated execution denied; service_role execution allowed.

## Device follow-up

At inspection, production had five active client push registrations and no studio/admin registrations. The studio must sign into the Android app and allow notifications to register a phone. Signing into the website does not register a native push token. New-booking alerts go to the studio; client confirmation alerts require studio approval. Physical delivery and Expo receipts remain unverified because this repair used no-delivery probes. No APK rebuild is required for this server change.

Message push remains disabled separately; this repair concerns booking alerts.
