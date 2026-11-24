# PhotoSync Messaging Data Dictionary

Verified: **October 12, 2026 (Asia/Manila)**. Scope: the eight `public.messaging_*` PostgreSQL tables (42 columns), their API contracts, and the app's local messaging stores. The server column types, defaults, constraints, indexes, and RLS status were checked against the main project's live database using metadata only; no message bodies or customer records were retrieved.

The feature supports one client-to-studio text conversation per client. Multiple explicitly enrolled studio admins can participate. It does not implement attachments, public group chats, message editing, or sender-visible read receipts.

## Notation

**PK** = primary key; **FK** = database-enforced foreign key; **UQ** = unique constraint; **NN** = not nullable. A dash in Default means there is no database default. `timestamptz` means PostgreSQL `timestamp with time zone` (an absolute instant); `uuid` is a 128-bit identifier. Sequence/count fields use `bigint` with a maximum of **9,007,199,254,740,991**, matching JavaScript's largest safe integer. Identifiers are strings in the app, and timestamps are serialized as strings.

## Server tables

### 1. `public.messaging_config`

Purpose: one server-controlled row containing feature rollout switches. The initial migration defaults every feature switch to false. **Live main-project values at verification:** `enabled=true`, `realtime_enabled=true`, `push_enabled=false`, `allow_all=true`. Defaults below describe new installations, not those current values.

| Field | PostgreSQL type | Required / key | Default | Meaning and rules |
| --- | --- | --- | --- | --- |
| `id` | boolean | NN, PK | `true` | Must be true (`CHECK (id)`), permitting at most one configuration row. |
| `enabled` | boolean | NN | `false` | Master gate for authoritative messaging operations. |
| `realtime_enabled` | boolean | NN | `false` | Allows private change broadcasts for eligible accounts when messaging is enabled. |
| `push_enabled` | boolean | NN | `false` | Allows the trusted worker to claim/send notification work when messaging is enabled. |
| `allow_all` | boolean | NN | `false` | Removes the per-account allowlist requirement. Admins still require the current admin role and explicit enrollment. |

### 2. `public.messaging_allowlist`

Purpose: eligible pilot accounts when `allow_all=false`. An allowlist entry alone does not enroll an admin.

| Field | PostgreSQL type | Required / key | Default | Meaning and rules |
| --- | --- | --- | --- | --- |
| `user_id` | uuid | NN, PK, FK → `profiles.id` | — | Allowed account. Deleting the profile deletes this entry (`ON DELETE CASCADE`). |

### 3. `public.messaging_admins`

Purpose: deliberate studio-admin enrollment, managed through trusted server operations.

| Field | PostgreSQL type | Required / key | Default | Meaning and rules |
| --- | --- | --- | --- | --- |
| `user_id` | uuid | NN, PK, FK → `profiles.id` | — | Enrolled admin. Enrollment RPC requires a current `profiles.role='admin'`. Profile deletion cascades. |
| `enrolled_at` | timestamptz | NN | `now()` | Time the enrollment row was created. |

Enrollment adds the admin to existing conversations and starts their read position at each conversation's latest sequence. Removing the admin role automatically removes enrollment and participant rows; promotion back to admin requires reenrollment.

### 4. `public.messaging_conversations`

Purpose: the permanent studio thread owned by a client, with a cached latest-message summary.

| Field | PostgreSQL type | Required / key | Default | Meaning and rules |
| --- | --- | --- | --- | --- |
| `id` | uuid | NN, PK | `gen_random_uuid()` | Conversation identifier. |
| `client_id` | uuid | NN, UQ, FK → `profiles.id` | — | Owner; unique across conversations, enforcing at most one conversation per profile. The creation RPC requires a client role. Profile deletion cascades to the conversation. |
| `created_at` | timestamptz | NN | `now()` | Conversation creation time. |
| `latest_sequence` | bigint | NN | `0` | Highest accepted message sequence; 0 for no messages. Database range: 0–9,007,199,254,740,991. |
| `last_message_preview` | text | Nullable | — | First 140 PostgreSQL characters of the most recently accepted message, maintained by the send RPC; null before the first message. |
| `last_message_at` | timestamptz | Nullable | — | Creation time of the latest accepted message; null before the first message. |

### 5. `public.messaging_participants`

Purpose: membership and a private inbox/read position for each account in a conversation.

| Field | PostgreSQL type | Required / key | Default | Meaning and rules |
| --- | --- | --- | --- | --- |
| `conversation_id` | uuid | NN, composite PK, FK → `messaging_conversations.id` | — | Joined conversation. Conversation deletion cascades. |
| `user_id` | uuid | NN, composite PK, FK → `profiles.id` | — | Participant account. Profile deletion cascades. |
| `read_sequence` | bigint | NN | `0` | Highest sequence marked read by this account; never moves backward through the read RPC. Database range: 0–9,007,199,254,740,991; RPC also requires a position no greater than the conversation's latest sequence. |
| `unread_count` | bigint | NN | `0` | Incoming messages after this account's read position. Sending increments other participants; marking read recalculates the caller's count. Same database range as `read_sequence`. |
| `sort_at` | timestamptz | NN | `now()` | Per-account inbox ordering time, updated to the latest message time on send. Membership creation uses the conversation's latest-message time or creation time. |

Composite PK: **(`conversation_id`, `user_id`)**. Participants can read only their own participant row; another account's read position is not a public read receipt.

### 6. `public.messaging_messages`

Purpose: authoritative, accepted message history. A server trigger rejects updates to accepted message rows.

| Field | PostgreSQL type | Required / key | Default | Meaning and rules |
| --- | --- | --- | --- | --- |
| `id` | uuid | NN, PK | `gen_random_uuid()` | Server-generated accepted message identifier. |
| `conversation_id` | uuid | NN, FK → `messaging_conversations.id` | — | Owning thread; conversation deletion cascades to its messages. |
| `sender_id` | uuid | NN, part of UQ | — | Sender identity derived from the authenticated account. Intentionally has **no FK** so accepted studio replies survive sender-profile deletion. |
| `client_send_id` | uuid | NN, part of UQ | — | UUID generated by the app before queuing a send. Reused for every retry of that same payload. |
| `sequence` | bigint | NN, part of UQ | — | Server-assigned ordering position within the conversation; range 1–9,007,199,254,740,991. |
| `body` | text | NN | — | Plain text, 1–2,000 PostgreSQL characters, with a nonempty `btrim(body)`. The app additionally rejects JavaScript-whitespace-only text and measures its length using JavaScript string length. |
| `created_at` | timestamptz | NN | `clock_timestamp()` | Server acceptance timestamp. Ordering uses `sequence`, not the device clock. |
| `booking_id` | uuid | Nullable | — | Optional historical booking context. Intentionally has **no FK**; new references are validated against the conversation owner's current booking by the send RPC. The UUID survives booking deletion. |

Unique constraints:

- **(`sender_id`, `client_send_id`)**: retry idempotency. An identical retry returns the accepted row; changing the body, conversation, or booking for an existing ID is rejected.
- **(`conversation_id`, `sequence`)**: one message per conversation position. Sending locks the conversation before assigning the next position.

### 7. `public.messaging_rate_limits`

Purpose: a server-only per-account send window shared across conversations.

| Field | PostgreSQL type | Required / key | Default | Meaning and rules |
| --- | --- | --- | --- | --- |
| `user_id` | uuid | NN, PK, FK → `profiles.id` | — | Account being throttled. Profile deletion cascades. |
| `window_started_at` | timestamptz | NN | `clock_timestamp()` | Start of the active one-minute send window. |
| `send_count` | integer | NN | `0` | Accepted new sends in that window. The send RPC allows at most 30 per account per minute; retrying an already accepted send does not increment it. |

The 30-message limit and window reset are RPC rules, not a `CHECK` constraint on `send_count`.

### 8. `public.messaging_push_jobs`

Purpose: durable recipient notification work, separate from booking notifications. A send queues jobs atomically even while message push is disabled; disabled workers claim no work.

| Field | PostgreSQL type | Required / key | Default | Meaning and rules |
| --- | --- | --- | --- | --- |
| `id` | uuid | NN, PK | `gen_random_uuid()` | Queue-job identifier. |
| `message_id` | uuid | NN, FK → `messaging_messages.id`, part of UQ | — | Message causing the alert. Message deletion cascades. |
| `recipient_id` | uuid | NN, FK → `profiles.id`, part of UQ | — | Eligible participant other than the sender. Profile deletion cascades. |
| `created_at` | timestamptz | NN | `now()` | Queue insertion time. |
| `phase` | text | NN | `'send'` | Database values: `send` or `receipt`. Receipt phase checks Expo provider outcomes. |
| `status` | text | NN | `'queued'` | Database values: `queued`, `processing`, `complete`, `skipped`, `failed`. |
| `attempts` | integer | NN | `0` | Worker attempts for the current phase; incremented on claim. Worker routines impose an eight-attempt budget with retry/phase rules. |
| `next_attempt_at` | timestamptz | NN | `now()` | Earliest time the job can be claimed again. |
| `claim_id` | uuid | Nullable | — | Random claim token fencing the current worker. Required by checkpoint/finish RPCs; cleared when work is released. |
| `lease_until` | timestamptz | Nullable | — | Expiry of the current two-minute worker lease; checkpoint renews it. |
| `deliveries` | jsonb | NN | `'[]'::jsonb` | Per-device delivery checkpoints. Database constraint requires a JSON array; checkpoint RPC caps it at 1,000 entries. Contains device tokens and is restricted to trusted server access. |
| `error_code` | text | Nullable | — | Job-level diagnostic code. Finish RPC truncates it to 80 characters; the SQL type itself is unrestricted `text`. |

Unique constraint: **(`message_id`, `recipient_id`)** prevents duplicate jobs for the same recipient and message.

`deliveries` is an array of objects with this worker contract:

| JSON field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `token` | string | Yes | Expo push token; confidential delivery routing data. |
| `session_id` | string (UUID) | Yes | Login session owning that registration; current sessions are revalidated before sending. |
| `state` | string | Yes | `retry`, `accepted`, `complete`, or `failed`. These are worker states, not a database enum/check on each JSON object. |
| `ticket_id` | string | Optional | Expo ticket identifier for receipt checks after acceptance. |
| `error_code` | string | Optional | Device-level provider/worker failure code. |

Push `complete`/provider acceptance does not mean the recipient has read the message. Notifications use generic text rather than the message body.

## Relationships and deletion behavior

| Parent | Child / relationship | On deletion |
| --- | --- | --- |
| `profiles.id` | `messaging_conversations.client_id`: profile has at most one owned conversation | Cascade removes that conversation. |
| `messaging_conversations.id` | Many `messaging_messages.conversation_id` | Cascade removes messages and their push jobs. |
| `messaging_conversations.id` | Many `messaging_participants.conversation_id` | Cascade removes participant rows. |
| `profiles.id` | Allowlist, admin enrollment, rate limit, participant, and push-recipient rows | Cascade removes the referencing rows. |
| `messaging_messages.id` | Many `messaging_push_jobs.message_id` | Cascade removes notification jobs. |
| Historical sender UUID | `messaging_messages.sender_id`: logical profile reference, **not an FK** | Accepted messages remain when a studio sender is deleted. Deleting a client still removes their owned conversation through the client FK. |
| Historical booking UUID | `messaging_messages.booking_id`: optional logical reference, **not an FK** | Accepted messages keep the UUID; the linked booking may be unavailable. |

The shared `profiles` and `bookings` tables belong to the existing app schema. The worker also uses shared `push_tokens` registrations and `auth.sessions`; neither is a new messaging table.

## Access rules

All eight server tables have row-level security enabled. Anonymous callers have no messaging table/RPC access. Authentication alone does not grant a conversation: the account must pass the master gate, rollout eligibility, membership, and client-owner or enrolled-admin checks.

| Object | Authenticated app access | Trusted server access |
| --- | --- | --- |
| `messaging_conversations` | SELECT only on authorized conversations | Service role has full table privileges. |
| `messaging_messages` | SELECT only on authorized conversations; send through the RPC | Service role has full table privileges; message-update trigger still applies. |
| `messaging_participants` | SELECT only on the caller's own authorized membership row; read position changes through RPC | Service role has full table privileges. |
| Config, allowlist, admins, rate limits, push jobs | No direct table privileges or client policies | Service role manages them directly or through trusted routines. |

App roles cannot directly insert/update/delete server messaging rows. RPCs derive the acting account from authentication and enforce their own permissions. The client does not publish trusted Realtime change hints.

## RPC data contracts

### App-facing operations

| RPC | Inputs (PostgreSQL types) | Return / meaning |
| --- | --- | --- |
| `get_my_messaging_capability` | None | JSON object: `enabled`, `realtime_enabled`, `push_enabled`, `role`, `user_id`, `schema_version` (currently 1). |
| `get_or_create_my_conversation` | `p_booking_id uuid = null` | Conversation UUID for the current client; optional booking ownership is validated. |
| `get_my_messaging_inbox` | `p_limit integer = 30`, `p_cursor text = null` | JSON page of conversation summaries. Page size clamped to 1–30. |
| `get_messaging_messages` | `p_conversation_id uuid`, `p_limit integer = 30`, `p_before_sequence bigint = null`, `p_after_sequence bigint = null` | JSON history page. Before/after are exclusive boundaries and cannot both be supplied. Items returned in ascending sequence order. Page size clamped to 1–30. |
| `send_messaging_message` | `p_conversation_id uuid`, `p_client_send_id uuid`, `p_body text`, `p_booking_id uuid = null` | Accepted message object with the eight `messaging_messages` fields. Identical retries return the original acceptance. |
| `mark_messaging_read` | `p_conversation_id uuid`, `p_sequence bigint` | Boolean success; advances only the caller's private read position. |
| `get_my_messaging_unread_count` | None | `bigint` total unread across the caller's currently accessible conversations, capped at the safe-integer maximum. |

`messaging_can_access(uuid)` and `messaging_can_receive_topic(text)` are authenticated authorization helpers returning booleans; they are also used by RLS. Other internal identity-based helpers are not app-callable.

All page envelopes use `items` (array), `has_more` (boolean), and `next_cursor` (nullable string). Inbox cursors encode the `(sort_at, conversation_id)` position as JSON text; history cursors are decimal sequence strings. The app maps these to `hasMore` and `nextCursor`.

An inbox item contains `id`, `client_id`, `title`, `last_message_preview`, `last_message_at`, `latest_sequence`, and `unread_count`. `title` is derived, not a stored column: clients see **PhotoSync Studio**; admins see the client's full name, username, or **Client** fallback. Server snake_case fields map to the corresponding camelCase fields in `src/types/messaging.ts`.

### Trusted operations

| RPC | Inputs | Return / purpose |
| --- | --- | --- |
| `enroll_messaging_admin` | `p_user_id uuid` | `void`; enroll a current admin and establish membership/read baselines. |
| `remove_messaging_admin` | `p_user_id uuid` | `void`; remove enrollment and participation. |
| `claim_messaging_push_jobs` | `p_limit integer = 5` | Set of push-job rows; selects due work with fenced leases, limit clamped to 1–5. |
| `get_messaging_push_context` | `p_job_id uuid`, `p_claim_id uuid` | Nullable JSON context: `message_id`, `conversation_id`, `user_id`, `role`, `allowed`, `enabled`. |
| `checkpoint_messaging_push_job` | `p_job_id uuid`, `p_claim_id uuid`, `p_deliveries jsonb` | Boolean; persist delivery intent/results and renew a valid lease. |
| `finish_messaging_push_job` | `p_job_id uuid`, `p_claim_id uuid`, `p_outcome text`, `p_error_code text = null` | Boolean; release/retry/complete work. Outcomes: `sent`, `retry`, `continue`, `complete`, `skip`, `pause`. |

### Realtime data

| Private topic | Event | Payload / meaning |
| --- | --- | --- |
| `messaging:conversation:<conversation UUID>` | `changed` | `conversation_id`, nullable `message_id`: hint to fetch authoritative history. |
| `messaging:user:<account UUID>` | `changed` | `conversation_id` and, for message-change hints, nullable `message_id`: refresh that account's inbox/unread state. Read-position hints contain only `conversation_id`. |

Broadcasts contain identifiers, not message bodies. They are hints rather than the authoritative data store; the subsequent RPC rechecks current permissions.

## Indexes

Primary keys and the unique constraints above create their own indexes. The live main-project schema also has these explicit indexes:

| Index | Keys / condition | Purpose |
| --- | --- | --- |
| `messaging_participants_inbox_idx` | `(user_id, sort_at DESC, conversation_id DESC)` | Per-account inbox pagination. |
| `messaging_push_jobs_due_idx` | `(next_attempt_at, id)` where status is `queued` or `processing` | Find due/reclaimable worker jobs. |

The unique `(conversation_id, sequence)` index serves ordered message history; `(sender_id, client_send_id)` serves retry lookup. `docs/supabase-staging-indexes.sql` additionally defines `messaging_push_jobs_recipient_id_idx` for staging/fresh recipes; that extra index was **not present in the live main-project metadata** at verification.

## Local messaging data

These stores support offline history, drafts, and retry. They are device/browser data, not additional Supabase tables. Native SQLite database: **`photosync-messaging.db`**, schema version **1**. Browser IndexedDB: **`photosync-messaging`**, version **1**. Local content is scoped by account and is not encrypted by this messaging storage implementation; native auth-session encryption is a separate feature.

### Native SQLite fields

All columns below are `NOT NULL`; fields without an explicit default are supplied by the app. Local tables have no declared foreign keys.

| Table | Fields (SQLite type) | Key / purpose |
| --- | --- | --- |
| `messaging_accounts` | `account_id TEXT`, `generation INTEGER DEFAULT 0` | PK `account_id`; generation changes on cleanup, rejecting writes from obsolete handles. |
| `messaging_messages` | `account_id TEXT`, `id TEXT`, `conversation_id TEXT`, `sequence INTEGER`, `created_at TEXT`, `payload TEXT` | PK `(account_id,id)`; UQ `(account_id,conversation_id,sequence)`. `payload` is JSON-serialized `MessagingMessage`. |
| `messaging_pending` | `account_id TEXT`, `send_id TEXT`, `queue_order INTEGER`, `created_at TEXT`, `payload TEXT` | PK `(account_id,send_id)`; ordered local outbox. `send_id` is `clientSendId`; payload is JSON-serialized `MessagingPendingMessage`. |
| `messaging_drafts` | `account_id TEXT`, `conversation_id TEXT`, `body TEXT` | PK `(account_id,conversation_id)`; unsent composer text. |
| `messaging_cursors` | `account_id TEXT`, `conversation_id TEXT`, `sequence INTEGER`, `contiguous INTEGER` | PK `(account_id,conversation_id)`; history watermark and 0/1 continuity flag. |

Local message indexes: `messaging_history (account_id,conversation_id,sequence DESC)` and `messaging_eviction (account_id,created_at DESC,id DESC)`.

### Browser IndexedDB equivalents

| Object store | Key path | Stored data / indexes |
| --- | --- | --- |
| `accounts` | `accountId` | `accountId`, `generation`; unique account index. |
| `messages` | `[accountId,id]` | `MessagingMessage` plus `accountId`; account, unique history `[accountId,conversationId,sequence]`, and eviction `[accountId,createdAt,id]` indexes. |
| `pending` | `[accountId,clientSendId]` | `MessagingPendingMessage` plus `queueOrder`; account and `[accountId,createdAt,clientSendId]` order indexes. Reads use `queueOrder` for send order. |
| `drafts` | `[accountId,conversationId]` | `accountId`, `conversationId`, `body`; account index. |
| `cursors` | `[accountId,conversationId]` | `accountId`, `conversationId`, `sequence`, boolean `contiguous`; account index. |

### Local outbox payload: `MessagingPendingMessage`

| Field | App type | Meaning |
| --- | --- | --- |
| `accountId` | string | Account owning this queued work. |
| `conversationId` | string | Target conversation. |
| `clientSendId` | string (UUID) | Stable send/retry identifier. |
| `body` | string | Original text, validated before persistence/send. |
| `bookingId` | string or null | Optional booking context; fixed for the send ID. |
| `createdAt` | string | Local queue creation timestamp. |
| `attempts` | number | Nonnegative integer counting local retry attempts; separate from push-job attempts. |
| `status` | string union | `queued`, `sending`, or `failed`. |
| `error` | optional string | Local failure text for this pending item. |

An accepted/displayed message uses `MessagingMessage` (the camelCase equivalents of the eight server message fields). `MessagingDisplayMessage` additionally has `delivery` (`sent`, `queued`, `sending`, `failed`) and optional `error`. These display fields are not columns on the server message table. **Sent** means accepted/persisted by the server.

Local limits: 30 messages per history page, 100 outbox entries per account, and 5,000 cached accepted messages per account. Evicting cached history marks affected cursors noncontiguous so it cannot conceal a gap. Queued messages are not pruned as accepted-history cache entries. Logout clears that account's local messages, drafts, cursors and outbox while retaining/incrementing its generation record; accepted server history remains.

Small account-scoped markers are stored separately in native AsyncStorage/browser localStorage: `@photosync/messaging/data/v1/<encoded accountId>` and `@photosync/messaging/pending/v1/<encoded accountId>`. Value `'1'` indicates possible stored data/pending recovery; markers contain no message body and are recovery hints, not authoritative counts.

## Sources

- [Server schema, constraints, routines and policies](/C:/Users/kirlg/PhotoSync/docs/supabase-messaging.sql)
- [App data types](/C:/Users/kirlg/PhotoSync/src/types/messaging.ts)
- [Native local storage](/C:/Users/kirlg/PhotoSync/src/services/messaging/storage.ts), [browser local storage](/C:/Users/kirlg/PhotoSync/src/services/messaging/storage.web.ts), and [shared storage limits](/C:/Users/kirlg/PhotoSync/src/services/messaging/storage-shared.ts)
- [Push worker implementation](/C:/Users/kirlg/PhotoSync/supabase/functions/send-message-push/index.ts)
- [Main rollout record](/C:/Users/kirlg/PhotoSync/docs/messaging-main-rollout-2026-10-11.md)
- Live main-project PostgreSQL catalog metadata and feature flags, verified October 12, 2026. Live values may change after this snapshot; the dictionary contains no customer message content or credentials.
