# PhotoSync client import fixtures

- **PhotoSync_Valid_Clients.csv** contains 20 fictional Filipino client records that pass CSV validation. Emails are under the reserved `example.com` domain and phone values use an illustrative zero-only prefix. Phone validation is limited to 40 characters and excludes control characters.
- **PhotoSync_Invalid_Clients.csv** contains 20 data rows. It exercises field validation, duplicate checks, a blank-row skip, and the missing-account response. Rows 11, 12, 20, and 21 pass the preview and are evaluated by Supabase when you select **Import Clients**.

Both files use the same four headers as the project template. `email` and `full_name` are required. `phone` and `username` are optional, although their headers are required. `role` and Auth IDs are assigned outside the CSV. The files use UTF-8 with a BOM and comma delimiters. When importing through Excel or Google Sheets, keep all columns as text and retain all four headers when saving back to CSV.

## Before testing a successful import

The **Import Clients** action uses the `import_registered_client_profiles` RPC. Choose that action for the unmatched-email test cases. It requires administrator access, the client management SQL migration to be installed, and a case-insensitive match to one existing Supabase Auth account with a **client** profile per email. It does not create accounts. The fictional emails will fail on a live database unless those accounts already exist. To test success, use a copy of the CSV with existing client test-account emails and unused usernames, or usernames already owned by the matching clients, in a staging environment. Existing profiles can be updated by an import. To import the fictional records as studio contacts without Auth accounts, choose **Import as Studio Contacts**.

## Expected invalid rows

Row 1 is the header. The numbers below match PhotoSync’s reported CSV rows. With the current registered-client RPC available, expect **19 failed** and **1 skipped**.

| CSV row | Case | Stage | Expected result |
|---:|---|---|---|
| 2 | Missing email | Preview | **Failed** · Email and full name are required. |
| 3 | Empty full name | Preview | **Failed** · Email and full name are required. |
| 4 | Whitespace-only full name | Preview | **Failed** · Email and full name are required. |
| 5 | Email without an @ sign | Preview | **Failed** · Invalid email address. |
| 6 | Email domain without a dot suffix | Preview | **Failed** · Invalid email address. |
| 7 | Email contains a space | Preview | **Failed** · Invalid email address. |
| 8 | Email is 255 characters | Preview | **Failed** · Invalid email address. |
| 9 | Duplicate email, paired with row 10 | Preview | **Failed** · Duplicate email address in this file. |
| 10 | Duplicate email with different capitalization | Preview | **Failed** · Duplicate email address in this file. |
| 11 | Duplicate username, paired with row 12 | Supabase | **Failed** · Duplicate username in this file. |
| 12 | Duplicate username with different capitalization | Supabase | **Failed** · Duplicate username in this file. |
| 13 | Username has two characters | Preview | **Failed** · Username must be 3–30 letters, numbers, periods or underscores. |
| 14 | Username has 31 characters | Preview | **Failed** · Username must be 3–30 letters, numbers, periods or underscores. |
| 15 | Username contains a space | Preview | **Failed** · Username must be 3–30 letters, numbers, periods or underscores. |
| 16 | Username contains a hyphen | Preview | **Failed** · Username must be 3–30 letters, numbers, periods or underscores. |
| 17 | Phone is 41 characters | Preview | **Failed** · Phone must be 40 characters or fewer and contain no control characters. |
| 18 | Full name is 151 characters | Preview | **Failed** · Full name must be 150 characters or fewer and contain no control characters. |
| 19 | Blank row with all four fields empty | Preview | **Skipped** · Blank row. |
| 20 | Well-formed row with an unmatched Auth email | Supabase | **Failed** · No existing client authentication account matches this email. |
| 21 | Unmatched Auth email with both optional fields empty | Supabase | **Failed** · No existing client authentication account matches this email. |

The CSV layout itself is valid in both files. The importer rejects unsupported headers such as `role` at the file level, so role is not a row-level fixture.
