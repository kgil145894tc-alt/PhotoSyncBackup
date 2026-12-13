# Historical client contacts and staffing

## Review and deploy

Apply [supabase-client-contacts.sql](supabase-client-contacts.sql) and [supabase-roster-management.sql](supabase-roster-management.sql) on the existing PhotoSync schema. The contacts migration replaces the previous import RPC under its existing signature. The roster migration expects the existing regular photographer and Event Team 1 migrations. Fresh staging installations use both through the generated bootstrap.

For password-based registration, enable **Confirm email** in the Supabase Email provider. The link requires an Auth confirmation timestamp, a matching verified identity and evidence that the confirmation email was sent. A verified Google identity can also link. An account without this evidence remains unlinked. The database does not use profile email, signup metadata, or UUIDs from a spreadsheet as ownership proof. The contact is a studio record and remains visible only to admins after it is linked.

## Identity references reviewed

| Area | Existing identity relationship |
| --- | --- |
| Signup, login, role routing, profile editing and username login | The Auth trigger creates `profiles.id` from the Auth UUID. Role resolution, account caches, username lookup and profile RLS continue to use that UUID. |
| Booking requests, client and admin details, calendar and rescheduling | `bookings.client_id` refers to `profiles.id`. Ownership still uses `auth.uid()`, and contact fields already saved on booking records are unaffected. Assignment visibility still follows the booking owner. |
| Notifications, push sessions, status history and audit | Notification recipients, push tokens, history actors and audit actors retain their profile references. |
| Messaging | Conversation owners, participants, preferences, inbox markers and push recipients retain their profile references and policies. |
| Payments | No payment integration or payment table was found in the tracked application source and migrations. |

An imported record never creates a profile or an Auth account. Existing account profiles remain the source for login and booking flows. The admin directory shows the imported studio contact when one exists and otherwise shows the registered profile. Imported usernames are studio references and cannot be used to sign in.

## Staff

Regular photographers remain in `public.photographers`. Administrators can add a qualified photographer, edit their name or toggle their availability for future assignments. Secretary-labelled entries cannot be active. The existing round-robin and regular booking capacity still apply.

Event Team 1 retains its five required positions. A role change swaps two positions in one transaction and keeps each person's ID and existing booking snapshots. The team still uses the same reservation and conflict checks.

## Staging check

Import a row whose email has no Auth account, then confirm that it appears as **No account**. Register the email with verification enabled and confirm that the same directory row becomes **Registered**. Sign in as a client and confirm that the import and directory RPCs reject the session. On the admin Services page, deactivate a test photographer and confirm they disappear from assignment options. Swap two event roles, then compare an existing event booking with a newly assigned event.
