# Client Management

Apply [supabase-client-management.sql](supabase-client-management.sql) in Supabase after [supabase-client-contacts.sql](supabase-client-contacts.sql). Existing deployments can apply the new migration by itself if the client contacts migration is already installed. The staging bootstrap installs both for a new database.

Open **Admin → Clients**. The directory searches names and emails on the server, shows totals and registration dates when available, and keeps historical studio contacts visible. Open **View / Edit** to see or update contact information. Booking history follows the saved account link or the existing profile ID.

**Import Clients** accepts UTF-8 CSV, XLS, and XLSX files up to 5 MB and 200 client rows. Use one worksheet with the headers email, full_name, phone, and username. Save phone and username cells as text. The admin import checks each email against an existing client account, reports unmatched rows, and updates the client profile and its studio record. Blank phone and username cells retain existing values. The existing historical import RPC remains available for its established callers. Contact linking still requires verified identity, and import never creates Auth users or passwords.

To verify, sign in as an admin, import a file containing an existing client and an unmatched address, then search for the updated client. The unmatched row should report a reason and create no record. Check that the same route is protected when signed in as a client.
