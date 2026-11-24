# Messaging performance evidence — 2026-10-11

The local query and coordinator resource checks passed. They establish bounded query windows and cleanup behavior under test doubles. Release startup, frame timing, memory growth, disk/WAL cost, server load and physical-device performance remain unmeasured.

## Reproduce

From the repository root, run:

```powershell
node scripts/messaging-performance.verify.cjs
node --test scripts/messaging-coordinator.test.cjs
```

The optional SQL runner uses an isolated `@electric-sql/pglite` runtime at `node_modules/.cache/messaging-sql-runtime/package/dist/index.cjs`. If it is elsewhere, set `MESSAGING_PGLITE_PATH` to its absolute `dist/index.cjs` path. It is not an app dependency. The recorded runtime was PGlite 0.5.8, Node v24.15.0, Windows x64, Intel i3-1115G4. The runner creates and closes an in-memory database; it reads no app credentials, opens no network connections and writes no live project data.

To also reproduce the prior inbox query inside that disposable database and compare full pagination:

```powershell
$env:MESSAGING_PERF_COMPARE_INBOX = '1'
node scripts/messaging-performance.verify.cjs
Remove-Item Env:MESSAGING_PERF_COMPARE_INBOX
```

The opt-in comparison changes only its own in-memory function. It does not modify the migration file. The [raw measurements](messaging-performance-2026-10-11.json) include the migration SHA-256, all 30 measured durations per case, before/after deep query plans, scan counts and limitations. The final source run was recorded at 2026-10-11 10:51 UTC after other validation jobs had finished; workstation background activity was not controlled.

## PostgreSQL fixture

The runner installs the actual push prerequisites and messaging migration into PostgreSQL/WASM, with local Auth/Realtime test doubles. It creates 3,000 synthetic client conversations, a studio inbox containing all 3,000 conversations and 109,980 synthetic messages, including 50,000 in the measured history thread. The studio and one client are explicitly allowlisted; broad access and push remain off. Fixture inserts bypass sending/rate limits and do not measure write throughput.

RPC timings include local query submission, authorization helpers and JSON result processing, under the `authenticated` database role. They use 10 warmups followed by 30 measured reads per case. These are sequential warm local reads, with other workstation activity uncontrolled. They are neither HTTP latency nor Supabase or device benchmarks. `EXPLAIN ANALYZE` cannot show statements inside a PL/pgSQL function directly, so the runner extracts the actual page SELECT from `pg_proc` for its inner query plan, using owner privileges to match the SECURITY DEFINER function. This plan extraction is reported separately from full RPC timing.

| Actual source RPC | Median ms | p95 ms | Rows returned | Indexed source rows read |
| --- | ---: | ---: | ---: | ---: |
| Latest history, thread with 50,000 rows | 2.45 | 6.28 | 30 | 31 |
| Deep history before sequence 251 | 2.49 | 4.46 | 30 | 31 |
| Catch-up after sequence 25,000 | 1.62 | 4.25 | 30 | 31 |
| First studio inbox page | 10.61 | 14.20 | 30 | 31 |
| Studio inbox after item 1,500 | 10.69 | 14.28 | 30 | 31 |

The extra source row establishes whether another page exists. All three history windows use `messaging_messages_conversation_id_sequence_key`; both inbox windows use `messaging_participants_inbox_idx`, with zero skipped/filter rows on the measured page source. History JSON responses are approximately 9.7–9.9 KB and inbox responses approximately 8.8 KB for this short synthetic content; longer real messages increase the payload.

The runner fails if history loses its custom-plan configuration, the split inbox acquires unnecessary custom planning, the expected index is absent, a measured source window reads more than 31 rows or skips/filter rows, a page exceeds 30 rows, or the participant identity check does not execute once through an InitPlan. It additionally forces generic first/deep inbox plans and requires exactly one active branch with 31 indexed rows and zero skipped/filter rows. The restricted participant SELECT returns 30 rows and evaluates the identity InitPlan once.

## Inbox finding and tradeoff

The original inbox cursor compared `(m.sort_at,c.id)` across joined tables. Its deep page scanned 1,531 participant rows before returning 31. Using the participant's own conversation ID permits the same tuple range to become an index condition. The existing join equates the two IDs, so this preserves result semantics. Simply correcting that ID comparison still leaves an optional-cursor OR: a generic plan filters 1,501 earlier rows in this fixture. Forcing a custom plan bounds the range but increases planning overhead.

The final source uses a `candidates NOT MATERIALIZED` CTE containing the original joins and authorization filters, followed by mutually exclusive cursor/no-cursor `UNION ALL` branches. Each branch orders and limits its authorized rows; only one runs. The selected page and JSON response contract remain unchanged. Its generic deep plan contains `ROW(sort_at,conversation_id) < ROW($1,$2)` in the composite index condition, reads 31 rows and skips zero. The inbox does not require forced custom planning.

The isolated comparison introduces 100 tied timestamps and verifies identical actual-source first/deep JSON pages and identical ordered IDs across all 100 authenticated RPC pages, with all 3,000 conversations present exactly once. The deep source reads 31 rows rather than 1,532 in that tied fixture. Its timing comparison used the same fixture, 10 warmups and 30 measured reads per case:

| Isolated variant | First-page median ms | Deep-page median ms | Deep participant rows read |
| --- | ---: | ---: | ---: |
| Former joined-ID cursor | 4.36 | 8.89 | 1,532 |
| Participant-ID cursor with forced custom plan | 26.83 | 25.91 | 31 |
| Final split branches, ordinary plan caching | 6.58 | 8.17 | 31 |

The split retains bounded range access while avoiding the custom-planning penalty. The first-page timing was higher than the former query in this run; there is no universal speedup or zero-overhead claim. Workstation timings varied materially across runs, and the comparison variants were measured sequentially rather than as a randomized benchmark. Measure realistic server latency before rollout.

## Coordinator resources

`node --test scripts/messaging-coordinator.test.cjs` passed all 33 tests. Existing tests exercise the actual TypeScript coordinator with instrumented API/storage/channel/timer test doubles and establish:

- Across 50 focus/background/foreground/blur cycles, at most two channels exist: account summary and focused conversation. Background owns zero, blur leaves one summary, and disposal leaves zero channels and zero tracked timers.
- Disabled messaging performs zero history/inbox reads, message-storage opens, channel subscriptions, sends or unread reads. A capability check and cheap recovery-marker read remain intentional overhead.
- An enabled account that never opens messaging has zero history reads, message-storage opens, channels or sends in the tested initialization path.
- Background pauses retries; late account-scoped responses cannot repopulate a different account; long offline catch-up remains bounded and does not claim complete cache continuity.

These assertions do not measure JavaScript/native heap trends, real WebSocket cleanup, native SQLite, UI frame timing or startup regression. The plan's memory-growth requirement after 50 real lifecycle cycles is still open.

## Release gates still open

The plan's startup/navigation budget requires at least 30 comparable release-build runs against the same-device baseline, with median regression no greater than the larger of 5% or 50 ms. No suitable before/after release-device baseline was captured here. Android/iOS behavior, low-end Android performance, scrolling/typing frames, background/cold-start delivery, native storage overhead, browser/device memory trends and realistic server concurrency also remain open. Passing this local runner is not a release-performance approval.

Query-plan inspection follows the [Supabase query optimization guidance](https://supabase.com/docs/guides/database/query-optimization).
