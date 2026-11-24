// Local synthetic PostgreSQL evidence only. No network or app credentials are
// read. Uses the real migration/RPCs in a fresh, disposable in-memory PGlite DB.
// Supply MESSAGING_PGLITE_PATH if the optional isolated runtime is elsewhere.
/* global __dirname:readonly */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { createHash } = require('node:crypto');

const runtimePath = process.env.MESSAGING_PGLITE_PATH || path.join(__dirname, '../node_modules/.cache/messaging-sql-runtime/package/dist/index.cjs');
const root = path.join(__dirname, '..');
const admin = '10000000-0000-4000-8000-000000000000';
const target = '30000000-0000-4000-8000-000000000001';
const client = '20000000-0000-4000-8000-000000000001';
const samples = 30;
const warmups = 10;
const conversations = 3000;
const targetHistory = 50000;
const cursorWindow = `and (boundary_at is null or (m.sort_at,m.conversation_id)<(boundary_at,boundary_id))
    order by m.sort_at desc,c.id desc limit lim+1
  ), selected as`;
const splitWindow = `), page as materialized (
    (select * from candidates where boundary_at is null
      order by sort_at desc,id desc limit lim+1)
    union all
    (select * from candidates where boundary_at is not null
      and (sort_at,id)<(boundary_at,boundary_id)
      order by sort_at desc,id desc limit lim+1)
  ), selected as`;

function distribution(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return { min_ms: sorted[0], median_ms: (sorted[14] + sorted[15]) / 2, p95_ms: sorted[Math.ceil(sorted.length * 0.95) - 1], max_ms: sorted.at(-1) };
}
function walk(plan) { return [plan, ...(plan.Plans ?? []).flatMap(walk)]; }

async function allInboxPages(db) {
  await db.exec('set role authenticated');
  try {
    let cursor = null;
    const ids = [];
    let pages = 0;
    for (; pages < conversations; pages++) {
      const result = (await db.query('select public.get_my_messaging_inbox(30,$1) result', [cursor])).rows[0].result;
      assert.ok(result.items.length <= 30, 'Inbox returned an oversized page.');
      ids.push(...result.items.map((item) => item.id));
      if (!result.has_more) break;
      assert.ok(result.next_cursor && result.next_cursor !== cursor, 'Inbox cursor did not advance.');
      cursor = result.next_cursor;
    }
    assert.equal(ids.length, conversations, 'Full inbox pagination lost rows.');
    assert.equal(new Set(ids).size, conversations, 'Full inbox pagination duplicated rows.');
    return { ids, pages: pages + 1 };
  } finally { await db.exec('reset role'); }
}

// EXPLAIN on a PL/pgSQL call hides its inner plans. Extract its actual SELECT
// from pg_proc instead of maintaining a second, potentially different query.
function innerSelect(source, replacements) {
  const candidatesStart = source.indexOf('with candidates as not materialized (');
  const start = candidatesStart >= 0 ? candidatesStart : source.indexOf('with page as materialized (');
  const tail = 'into result,more,next_value from selected;';
  const end = source.indexOf(tail, start);
  assert.ok(start >= 0 && end > start, 'RPC page shape changed; update benchmark extraction before trusting plans.');
  let sql = source.slice(start, end) + 'from selected;';
  for (const [name, value] of Object.entries(replacements)) sql = sql.replace(new RegExp(`\\b${name}\\b`, 'g'), value);
  return sql;
}
function inboxWindow(source, deep) {
  return innerSelect(source, { boundary_at: deep ? `'2026-10-10T23:35:00Z'::timestamptz` : 'null::timestamptz',
    boundary_id: deep ? `'30000000-0000-4000-8000-000000001500'::uuid` : 'null::uuid', lim: '30' });
}

async function main() {
  assert.ok(fs.existsSync(runtimePath), 'Supply MESSAGING_PGLITE_PATH pointing to an isolated @electric-sql/pglite runtime.');
  const { PGlite } = require(runtimePath);
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema realtime;
      grant usage on schema auth,realtime,public to authenticated,anon,service_role;
      create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);
      create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id) on delete cascade,not_after timestamptz);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid; $$;
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb); $$;
      create table public.profiles(id uuid primary key references auth.users(id) on delete cascade,role text not null default 'client',full_name text,username text);
      create table public.bookings(id uuid primary key,client_id uuid references public.profiles(id));
      create table realtime.messages(extension text,topic text,payload jsonb,event text);
      alter table realtime.messages enable row level security;
      grant select on realtime.messages to authenticated;
      create function realtime.topic() returns text language sql stable as $$ select current_setting('realtime.topic',true); $$;
      create function realtime.send(payload jsonb,event text,topic text,private boolean) returns void language sql as $$ insert into realtime.messages values('broadcast',topic,payload,event); $$;
    `);
    await db.exec(fs.readFileSync(path.join(root, 'docs/supabase-push-notifications.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(root, 'docs/supabase-messaging.sql'), 'utf8'));
    // Deterministic synthetic accounts/content. Direct fixture inserts omit send
    // rate limits and Realtime/push work; this does not benchmark write throughput.
    await db.exec(`
      insert into auth.users(id) values('${admin}');
      insert into public.profiles(id,role,username) values('${admin}','admin','synthetic-studio');
      insert into auth.users(id) select ('20000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid from generate_series(1,${conversations}) n;
      insert into public.profiles(id,role,username) select id,'client','synthetic-client-'||id::text from auth.users where id<>'${admin}';
      insert into public.messaging_conversations(id,client_id,latest_sequence,last_message_preview,last_message_at)
        select ('30000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
          ('20000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
          case when n=1 then ${targetHistory} else 20 end,'Synthetic fixture',timestamptz '2026-10-11T00:00:00Z'-n*interval '1 second'
        from generate_series(1,${conversations}) n;
      insert into public.messaging_admins(user_id) values('${admin}');
      insert into public.messaging_allowlist(user_id) values('${admin}'),('${client}');
      insert into public.messaging_participants(conversation_id,user_id,sort_at)
        select id,'${admin}',last_message_at from public.messaging_conversations;
      insert into public.messaging_participants(conversation_id,user_id,sort_at)
        select id,client_id,last_message_at from public.messaging_conversations;
      insert into public.messaging_messages(conversation_id,sender_id,client_send_id,sequence,body,created_at)
        select c.id,c.client_id,gen_random_uuid(),s,'Synthetic fixture message '||s,
          c.last_message_at-(c.latest_sequence-s)*interval '1 second'
        from public.messaging_conversations c cross join lateral generate_series(1,c.latest_sequence) s;
      update public.messaging_config set enabled=true,allow_all=false,realtime_enabled=false,push_enabled=false;
      analyze public.messaging_conversations; analyze public.messaging_participants;
      analyze public.messaging_messages; analyze public.profiles;
    `);
    const sources = (await db.query(`select proname,prosrc,proconfig from pg_proc where pronamespace='public'::regnamespace and proname in ('get_messaging_messages','get_my_messaging_inbox')`)).rows;
    const source = Object.fromEntries(sources.map((row) => [row.proname, row.prosrc]));
    for (const row of sources) {
      if (row.proname === 'get_messaging_messages' || !row.prosrc.includes('with candidates as not materialized (')) {
        assert.ok(row.proconfig?.includes('plan_cache_mode=force_custom_plan'), `${row.proname} must retain bounded cursor plans after generic-plan warmup.`);
      } else assert.equal(row.proconfig?.includes('plan_cache_mode=force_custom_plan') ?? false, false, 'Split inbox must avoid repeated custom planning.');
    }
    const cursor = JSON.stringify({ at: '2026-10-10T23:35:00Z', id: '30000000-0000-4000-8000-000000001500' });
    const cases = [
      { name: 'history_latest_30', sql: `select public.get_messaging_messages('${target}',30,null,null) result`,
        plan: innerSelect(source.get_messaging_messages, { p_conversation_id: `'${target}'::uuid`, p_before_sequence: 'null::bigint', p_after_sequence: 'null::bigint', lim: '30' }) },
      { name: 'history_deep_before_251', sql: `select public.get_messaging_messages('${target}',30,251,null) result`,
        plan: innerSelect(source.get_messaging_messages, { p_conversation_id: `'${target}'::uuid`, p_before_sequence: '251::bigint', p_after_sequence: 'null::bigint', lim: '30' }) },
      { name: 'history_catchup_after_25000', sql: `select public.get_messaging_messages('${target}',30,null,25000) result`,
        plan: innerSelect(source.get_messaging_messages, { p_conversation_id: `'${target}'::uuid`, p_before_sequence: 'null::bigint', p_after_sequence: '25000::bigint', lim: '30' }) },
      { name: 'inbox_first_30', sql: 'select public.get_my_messaging_inbox(30,null) result',
        plan: innerSelect(source.get_my_messaging_inbox, { boundary_at: 'null::timestamptz', boundary_id: 'null::uuid', lim: '30' }) },
      { name: 'inbox_deep_after_1500', sql: `select public.get_my_messaging_inbox(30,'${cursor}') result`,
        plan: innerSelect(source.get_my_messaging_inbox, { boundary_at: `'2026-10-10T23:35:00Z'::timestamptz`, boundary_id: `'30000000-0000-4000-8000-000000001500'::uuid`, lim: '30' }) },
    ];
    await db.query(`select set_config('request.jwt.claim.sub',$1,false)`, [admin]);
    // RPC timings use the authenticated role and current identity helper, not a
    // JWT or HTTP request. Inner plans use owner privileges to match the real
    // SECURITY DEFINER RPC execution while retaining the same actor setting.
    const measurements = [];
    for (const entry of cases) {
      const explain = (await db.query(`explain (analyze,buffers,format json) ${entry.plan}`)).rows[0]['QUERY PLAN'][0];
      const nodes = walk(explain.Plan);
      await db.exec('set role authenticated');
      let latest;
      const durations = [];
      for (let index = 0; index < warmups + samples; index++) {
        const start = performance.now();
        latest = (await db.query(entry.sql)).rows[0].result;
        const elapsed = performance.now() - start;
        assert.equal(latest.items.length, 30, `${entry.name} page length`);
        assert.equal(latest.has_more, true, `${entry.name} lookahead`);
        if (index >= warmups) durations.push(elapsed);
      }
      await db.exec('reset role');
      if (entry.name === 'history_latest_30') assert.deepEqual(latest.items.map((row) => row.sequence), Array.from({ length: 30 }, (_, i) => targetHistory - 29 + i));
      if (entry.name === 'history_deep_before_251') assert.deepEqual(latest.items.map((row) => row.sequence), Array.from({ length: 30 }, (_, i) => 221 + i));
      if (entry.name === 'history_catchup_after_25000') assert.deepEqual(latest.items.map((row) => row.sequence), Array.from({ length: 30 }, (_, i) => 25001 + i));
      const indexes = [...new Set(nodes.map((node) => node['Index Name']).filter(Boolean))];
      const scans = nodes.filter((node) => /Scan/.test(node['Node Type'])).map((node) => ({ type: node['Node Type'], relation: node['Relation Name'] ?? null,
        index: node['Index Name'] ?? null, actual_rows: node['Actual Rows'], actual_loops: node['Actual Loops'], rows_removed_by_filter: node['Rows Removed by Filter'] ?? 0 }));
      measurements.push({ name: entry.name, rows: latest.items.length, response_json_bytes: Buffer.byteLength(JSON.stringify(latest)),
        ...distribution(durations), samples_ms: durations, inner_query_execution_ms: explain['Execution Time'], indexes, scans,
        ...(entry.name === 'inbox_deep_after_1500' ? { inner_query_plan: explain.Plan } : {}) });
      // Require bounded indexed history access and the declared inbox order
      // index. A missing index must fail this evidence instead of being hidden.
      const expected = entry.name.startsWith('history') ? 'messaging_messages_conversation_id_sequence_key' : 'messaging_participants_inbox_idx';
      assert.ok(indexes.includes(expected), `${entry.name}: expected ${expected}; found ${indexes.join(', ')}`);
      assert.equal(scans.some((scan) => scan.relation === 'messaging_messages' && scan.type === 'Seq Scan'), false, `${entry.name} full message scan`);
      const pageRelation = entry.name.startsWith('history') ? 'messaging_messages' : 'messaging_participants';
      const pageScan = scans.find((scan) => scan.relation === pageRelation);
      assert.ok(pageScan && pageScan.actual_rows <= 31 && pageScan.rows_removed_by_filter === 0,
        `${entry.name}: expected a 31-row range without skipping earlier pages, got ${JSON.stringify(pageScan)}`);
    }
    await db.exec('set role authenticated');
    const participantExplain = (await db.query('explain (analyze,buffers,format json) select conversation_id from public.messaging_participants order by sort_at desc,conversation_id desc limit 30')).rows[0]['QUERY PLAN'][0];
    await db.exec('reset role');
    const participantNodes = walk(participantExplain.Plan);
    const identityInitPlans = participantNodes.filter((node) => (node['Subplan Name'] ?? '').startsWith('InitPlan'));
    assert.ok(identityInitPlans.length > 0, 'Participant RLS must evaluate auth.uid() in an InitPlan.');
    const participantRls = { role: 'authenticated', rows: participantExplain.Plan['Actual Rows'],
      identity_init_plan_count: identityInitPlans.length,
      identity_init_plan_loops: identityInitPlans.map((node) => node['Actual Loops']),
      indexes: [...new Set(participantNodes.map((node) => node['Index Name']).filter(Boolean))] };
    assert.equal(participantRls.rows, 30);
    assert.ok(participantRls.identity_init_plan_loops.every((count) => count === 1));
    const inboxGenericPlans = [];
    if (source.get_my_messaging_inbox.includes('with candidates as not materialized (')) {
      const parameterized = innerSelect(source.get_my_messaging_inbox, { boundary_at: '$1::timestamptz', boundary_id: '$2::uuid', lim: '$3' });
      await db.exec(`prepare benchmark_actual_inbox(timestamptz,uuid,integer) as ${parameterized}; set plan_cache_mode=force_generic_plan;`);
      for (const [name, argumentsSql] of [['first', 'null,null,30'], ['deep', "'2026-10-10T23:35:00Z','30000000-0000-4000-8000-000000001500',30"]]) {
        const explain = (await db.query(`explain (analyze,format json) execute benchmark_actual_inbox(${argumentsSql})`)).rows[0]['QUERY PLAN'][0];
        const scans = walk(explain.Plan).filter((node) => node['Relation Name'] === 'messaging_participants' && node['Actual Loops'] > 0);
        assert.equal(scans.length, 1, `${name}: generic inbox must execute only one cursor branch.`);
        assert.equal(scans[0]['Actual Rows'], 31, `${name}: generic inbox must retain the bounded page range.`);
        assert.equal(scans[0]['Rows Removed by Filter'] ?? 0, 0, `${name}: generic inbox skipped earlier pages.`);
        inboxGenericPlans.push({ name, actual_rows: scans[0]['Actual Rows'], rows_removed_by_filter: scans[0]['Rows Removed by Filter'] ?? 0,
          index: scans[0]['Index Name'], index_condition: scans[0]['Index Cond'] });
      }
      await db.exec('reset plan_cache_mode');
    }
    let inboxComparison;
    if (process.env.MESSAGING_PERF_COMPARE_INBOX === '1') {
      // This opt-in experiment changes only this disposable database. Preserve
      // baseline results and test tied timestamps before replacing the function.
      await db.exec(`update public.messaging_participants set sort_at='2026-10-10T23:35:00Z'
        where conversation_id between '30000000-0000-4000-8000-000000001451' and '30000000-0000-4000-8000-000000001550';
        analyze public.messaging_participants;`);
      const definition = (await db.query("select pg_get_functiondef('public.get_my_messaging_inbox(integer,text)'::regprocedure) definition")).rows[0].definition;
      const actualFirst = (await db.query(cases[3].sql)).rows[0].result;
      const actualTied = (await db.query(`select public.get_my_messaging_inbox(30,'${cursor}') result`)).rows[0].result;
      const actualSourcePages = await allInboxPages(db);
      let baselineDefinition = definition;
      if (baselineDefinition.includes('with candidates as not materialized (')) {
        baselineDefinition = baselineDefinition.replace('with candidates as not materialized (', 'with page as materialized (')
          .replace('select m.conversation_id as id,c.client_id,', 'select c.id,c.client_id,')
          .replace(/\)\s*,\s*page as materialized \([\s\S]*?\), selected as/, cursorWindow);
      }
      baselineDefinition = baselineDefinition.replace('(m.sort_at,m.conversation_id)', '(m.sort_at,c.id)');
      const candidateDefinition = baselineDefinition.replace('(m.sort_at,c.id)', '(m.sort_at,m.conversation_id)');
      assert.notEqual(candidateDefinition, baselineDefinition, 'Expected inbox boundary shape for isolated experiment.');
      await db.exec(baselineDefinition);
      await db.exec('alter function public.get_my_messaging_inbox(integer,text) reset plan_cache_mode');
      const baselineSource = (await db.query("select prosrc from pg_proc where oid='public.get_my_messaging_inbox(integer,text)'::regprocedure")).rows[0].prosrc;
      const tiedSql = `select public.get_my_messaging_inbox(30,'${cursor}') result`;
      const tiedBaseline = (await db.query(tiedSql)).rows[0].result;
      const firstBaseline = (await db.query(cases[3].sql)).rows[0].result;
      assert.deepEqual(actualFirst, firstBaseline, 'Actual source changed first page JSON.');
      assert.deepEqual(actualTied, tiedBaseline, 'Actual source changed tied page JSON.');
      const baselinePages = await allInboxPages(db);
      assert.deepEqual(actualSourcePages.ids, baselinePages.ids, 'Actual source changed full inbox pagination order.');
      const baselineTimings = [];
      for (const [index, entry] of cases.slice(3).entries()) {
        const durations = [];
        await db.exec('set role authenticated');
        for (let index = 0; index < warmups + samples; index++) {
          const start = performance.now();
          await db.query(entry.sql);
          if (index >= warmups) durations.push(performance.now() - start);
        }
        await db.exec('reset role');
        const query = inboxWindow(baselineSource, index);
        const explain = (await db.query(`explain (analyze,format json) ${query}`)).rows[0]['QUERY PLAN'][0];
        const participantScan = walk(explain.Plan).find((node) => node['Relation Name'] === 'messaging_participants');
        baselineTimings.push({ name: entry.name, ...distribution(durations), samples_ms: durations,
          participant_scan_rows: participantScan['Actual Rows'], ...(index ? { inner_query_plan: explain.Plan } : {}) });
      }
      await db.exec(candidateDefinition);
      await db.exec('alter function public.get_my_messaging_inbox(integer,text) set plan_cache_mode=force_custom_plan');
      const tiedCandidate = (await db.query(tiedSql)).rows[0].result;
      const firstCandidate = (await db.query(cases[3].sql)).rows[0].result;
      assert.deepEqual(tiedCandidate, tiedBaseline, 'Boundary candidate changed tied timestamp page semantics.');
      assert.deepEqual(firstCandidate, firstBaseline, 'Boundary candidate changed first page semantics.');
      const candidatePages = await allInboxPages(db);
      assert.deepEqual(candidatePages.ids, baselinePages.ids, 'Boundary candidate changed full inbox pagination order.');
      const candidateSource = (await db.query("select prosrc from pg_proc where oid='public.get_my_messaging_inbox(integer,text)'::regprocedure")).rows[0].prosrc;
      inboxComparison = { scope: 'opt-in isolated experiment; does not change migration files or live projects',
        change: 'Use participant conversation_id in the tuple boundary and force_custom_plan on the inbox RPC.', tied_timestamp_results_identical: true,
        first_page_results_identical: true, all_pages_identical: true, actual_source_all_pages_identical: true,
        total_pages: candidatePages.pages, total_unique_rows: candidatePages.ids.length,
        baseline_cases: baselineTimings, cases: [] };
      for (const [index, entry] of cases.slice(3).entries()) {
        const query = inboxWindow(candidateSource, index);
        const explain = (await db.query(`explain (analyze,buffers,format json) ${query}`)).rows[0]['QUERY PLAN'][0];
        const participantScan = walk(explain.Plan).find((node) => node['Relation Name'] === 'messaging_participants');
        const durations = [];
        await db.exec('set role authenticated');
        for (let index = 0; index < warmups + samples; index++) {
          const start = performance.now();
          const result = (await db.query(entry.sql)).rows[0].result;
          const elapsed = performance.now() - start;
          assert.equal(result.items.length, 30);
          if (index >= warmups) durations.push(elapsed);
        }
        await db.exec('reset role');
        inboxComparison.cases.push({ name: entry.name, ...distribution(durations), samples_ms: durations, participant_scan_rows: participantScan['Actual Rows'],
          participant_scan_index: participantScan['Index Name'], index_condition: participantScan['Index Cond'] });
      }
      // A prepared, optional-cursor query can choose a generic plan after warmup.
      // Prove the recommendation preserves the range under explicit custom plan.
      const parameterized = innerSelect(candidateSource, { boundary_at: '$1::timestamptz', boundary_id: '$2::uuid', lim: '$3' });
      await db.exec(`prepare benchmark_inbox(timestamptz,uuid,integer) as ${parameterized}`);
      for (const mode of ['force_generic_plan', 'force_custom_plan']) {
        await db.exec(`set plan_cache_mode=${mode}`);
        const explain = (await db.query(`explain (analyze,format json) execute benchmark_inbox('2026-10-10T23:35:00Z','30000000-0000-4000-8000-000000001500',30)`)).rows[0]['QUERY PLAN'][0];
        const participantScan = walk(explain.Plan).find((node) => node['Relation Name'] === 'messaging_participants');
        inboxComparison[mode] = { participant_scan_rows: participantScan['Actual Rows'],
          rows_removed_by_filter: participantScan['Rows Removed by Filter'] ?? 0, index_condition: participantScan['Index Cond'] };
      }
      await db.exec('reset plan_cache_mode');
      const splitDefinition = candidateDefinition
        .replace('with page as materialized (', 'with candidates as not materialized (')
        .replace('select c.id,c.client_id,', 'select m.conversation_id as id,c.client_id,')
        .replace(cursorWindow, splitWindow);
      assert.ok(splitDefinition.includes('union all'), 'Expected inbox shape for cursor branch experiment.');
      await db.exec(splitDefinition);
      await db.exec('alter function public.get_my_messaging_inbox(integer,text) reset plan_cache_mode');
      assert.deepEqual((await db.query(tiedSql)).rows[0].result, tiedBaseline, 'Split query changed tied page semantics.');
      assert.deepEqual((await db.query(cases[3].sql)).rows[0].result, firstBaseline, 'Split query changed first page semantics.');
      const splitPages = await allInboxPages(db);
      assert.deepEqual(splitPages.ids, baselinePages.ids, 'Split query changed full inbox order.');
      inboxComparison.split_branch = { tied_timestamp_results_identical: true, first_page_results_identical: true,
        all_pages_identical: true, total_pages: splitPages.pages, total_unique_rows: splitPages.ids.length, cases: [] };
      const splitSource = (await db.query("select prosrc from pg_proc where oid='public.get_my_messaging_inbox(integer,text)'::regprocedure")).rows[0].prosrc;
      for (const [index, entry] of cases.slice(3).entries()) {
        const durations = [];
        await db.exec('set role authenticated');
        for (let run = 0; run < warmups + samples; run++) {
          const start = performance.now();
          const result = (await db.query(entry.sql)).rows[0].result;
          assert.equal(result.items.length, 30);
          if (run >= warmups) durations.push(performance.now() - start);
        }
        await db.exec('reset role');
        const query = innerSelect(splitSource, { boundary_at: index ? `'2026-10-10T23:35:00Z'::timestamptz` : 'null::timestamptz',
          boundary_id: index ? `'30000000-0000-4000-8000-000000001500'::uuid` : 'null::uuid', lim: '30' });
        const explain = (await db.query(`explain (analyze,format json) ${query}`)).rows[0]['QUERY PLAN'][0];
        const scan = walk(explain.Plan).find((node) => node['Relation Name'] === 'messaging_participants' && node['Actual Loops'] > 0);
        inboxComparison.split_branch.cases.push({ name: entry.name, ...distribution(durations), samples_ms: durations, participant_scan_rows: scan['Actual Rows'],
          participant_scan_index: scan['Index Name'], index_condition: scan['Index Cond'] });
      }
      const splitParameterized = innerSelect(splitSource, { boundary_at: '$1::timestamptz', boundary_id: '$2::uuid', lim: '$3' });
      await db.exec(`prepare benchmark_inbox_split(timestamptz,uuid,integer) as ${splitParameterized}; set plan_cache_mode=force_generic_plan;`);
      const splitPlan = (await db.query(`explain (analyze,format json) execute benchmark_inbox_split('2026-10-10T23:35:00Z','30000000-0000-4000-8000-000000001500',30)`)).rows[0]['QUERY PLAN'][0];
      const splitScans = walk(splitPlan.Plan).filter((node) => node['Relation Name'] === 'messaging_participants' && node['Actual Loops'] > 0);
      inboxComparison.split_branch.generic_plan = splitScans.map((node) => ({ actual_rows: node['Actual Rows'], rows_removed_by_filter: node['Rows Removed by Filter'] ?? 0,
        index: node['Index Name'], index_condition: node['Index Cond'] }));
      assert.equal(splitScans.length, 1, 'Exactly one cursor branch must execute.');
      assert.equal(splitScans[0]['Actual Rows'], 31);
      assert.equal(splitScans[0]['Rows Removed by Filter'] ?? 0, 0);
      await db.exec('reset plan_cache_mode');
    }
    console.log(JSON.stringify({ kind: 'local-synthetic-postgresql-evidence', measured_at: new Date().toISOString(), node: process.version,
      source_migration_sha256: createHash('sha256').update(fs.readFileSync(path.join(root, 'docs/supabase-messaging.sql'))).digest('hex'),
      platform: `${process.platform}/${process.arch}`, cpu: os.cpus()[0]?.model ?? null,
      fixture: { conversations, studio_inbox_rows: conversations, target_history_rows: targetHistory, total_messages: targetHistory + (conversations - 1) * 20,
        samples_per_case: samples, warmups_per_case: warmups }, measurements, participant_rls: participantRls,
      ...(inboxGenericPlans.length ? { inbox_generic_plans: inboxGenericPlans } : {}),
      ...(inboxComparison ? { inbox_comparison: inboxComparison } : {}),
      limitations: ['PGlite in-memory PostgreSQL/WASM on this workstation; timings are not Supabase or phone latency.',
        'Auth/Realtime are local test doubles. No HTTP, actual JWT, network, concurrent clients, rendering, startup, native storage, disk/WAL, or push measurement.',
        'Fixture writes bypass send RPC/rate limits; results do not establish write throughput or race behavior.',
        'Warm sequential reads with fixed synthetic distributions; measure release-device memory/frames and realistic server load before rollout.'] }, null, 2));
  } finally { await db.close(); }
}
main().catch((error) => { console.error(error.message); if (error.where) console.error(error.where); process.exitCode = 1; });
