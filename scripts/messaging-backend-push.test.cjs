const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const copy = (value) => JSON.parse(JSON.stringify(value));
function setup(options = {}) {
  const state = { requests: [], jobs: options.jobs ?? [{ id: 'job-a', claim_id: 'claim-a', phase: 'send', deliveries: [] }],
    context: { user_id: 'user-a', message_id: 'message-a', conversation_id: 'conversation-a', role: 'client', enabled: true, allowed: true, ...options.context },
    tokens: options.tokens ?? [{ expo_push_token: 'ExpoPushToken[a]', session_id: 'session-a' }],
    finishes: [], checkpoints: [], expoSends: [], receipts: options.receipts ?? {}, claimAllowed: options.claimAllowed ?? true };
  let handler;
  let contextReads = 0;
  const exported = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../supabase/functions/send-message-push/index.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports: exported, Response, Request, AbortSignal, JSON, Error, console,
    Deno: { serve: (fn) => { handler = fn; }, env: { get: (key) => ({
      MESSAGE_PUSH_WORKER_SECRET: options.missingSecret ? undefined : 'test-secret',
      SUPABASE_URL: 'https://test.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'server-only',
    })[key] } }, fetch: async (url, request) => {
      const args = JSON.parse(request.body);
      state.requests.push({ url, args });
      if (url.includes('/rpc/claim_messaging_push_jobs')) return Response.json(state.claimAllowed ? state.jobs : []);
      if (url.includes('/rpc/get_messaging_push_context')) {
        contextReads++;
        return Response.json(options.disableBeforeSend && contextReads > 1 ? { ...state.context, enabled: false } : state.context);
      }
      if (url.includes('/rpc/get_active_push_tokens_for_user')) {
        if (options.tokenFailure) return new Response('Failure', { status: 503 });
        return Response.json(state.tokens);
      }
      if (url.includes('/rpc/checkpoint_messaging_push_job')) {
        state.checkpoints.push(copy(args));
        if (options.leaseLost) return Response.json(false);
        state.jobs[0].deliveries = copy(args.p_deliveries);
        return Response.json(true);
      }
      if (url.includes('/rpc/finish_messaging_push_job')) {
        state.finishes.push(copy(args));
        return Response.json(true);
      }
      if (url.endsWith('/push/send')) {
        state.expoSends.push(copy(args));
        if (options.providerFailure) return new Response('Unavailable', { status: options.providerFailure });
        return Response.json({ data: options.tickets ?? args.map((_, index) => ({ status: 'ok', id: `ticket-${index}` })) });
      }
      if (url.endsWith('/push/getReceipts')) return Response.json({ data: state.receipts });
      throw new Error(`Unexpected request: ${url}`);
    },
  });
  return { state, invoke: (secret = 'test-secret', method = 'POST') => handler(new Request('https://test/function', {
    method, headers: { 'x-photosync-message-worker-secret': secret },
  })) };
}

test('Message worker requires a configured trusted secret before accessing the database', async () => {
  for (const options of [{}, { missingSecret: true }]) {
    const { state, invoke } = setup(options);
    assert.equal((await invoke(options.missingSecret ? 'test-secret' : 'wrong')).status, 401);
    assert.equal(state.requests.length, 0);
  }
  const { invoke, state } = setup();
  assert.equal((await invoke('test-secret', 'GET')).status, 405);
  assert.equal(state.requests.length, 0);
});

test('Message push uses generic text, current device sessions, role route and typed message identity', async () => {
  const { state, invoke } = setup({ context: { role: 'admin' } });
  assert.equal((await invoke()).status, 200);
  const payload = state.expoSends[0][0];
  assert.equal(payload.body, 'You have a new message.');
  assert.deepEqual(payload.data, { kind: 'message', conversationId: 'conversation-a', messageId: 'message-a',
    userId: 'user-a', sessionId: 'session-a', url: '/photographer/messages/conversation-a' });
  assert.equal(state.checkpoints.length, 2, 'Device intent and provider tickets must both be durable');
  assert.equal(state.checkpoints[0].p_deliveries[0].state, 'retry');
  assert.equal(state.checkpoints[1].p_deliveries[0].ticket_id, 'ticket-0');
  assert.equal(state.finishes[0].p_outcome, 'sent');
  assert.ok(state.requests.every((request) => !request.url.includes('notifications?')), 'Booking alerts are not read or written');
});

test('Disabled or revoked recipients never contact Expo and late flag changes pause delivery', async () => {
  for (const options of [{ claimAllowed: false }, { context: { enabled: false } }, { context: { allowed: false } }, { disableBeforeSend: true }]) {
    const { state, invoke } = setup(options);
    assert.equal((await invoke()).status, 200);
    assert.equal(state.expoSends.length, 0);
    if (!options.claimAllowed && options.claimAllowed !== undefined) assert.equal(state.finishes.length, 0);
    else assert.equal(state.finishes[0].p_outcome, options.context?.allowed === false ? 'skip' : 'pause');
  }
});

test('Partial failures retain accepted tickets and retry only eligible failed devices', async () => {
  const tokens = ['a', 'b', 'c'].map((token) => ({ expo_push_token: `ExpoPushToken[${token}]`, session_id: `session-${token}` }));
  const first = setup({ tokens, tickets: [{ status: 'ok', id: 'accepted-a' },
    { status: 'error', details: { error: 'MessageRateExceeded' } }, { status: 'error', details: { error: 'DeviceNotRegistered' } }] });
  await first.invoke();
  const durable = first.state.checkpoints.at(-1).p_deliveries;
  assert.deepEqual(durable.map((delivery) => delivery.state), ['accepted', 'retry', 'failed']);
  assert.equal(durable[2].error_code, 'DeviceNotRegistered', 'SQL checkpoint uses this code to remove only the original user/session token');
  assert.equal(first.state.finishes[0].p_outcome, 'retry');
  const second = setup({ tokens, jobs: [{ id: 'job-a', claim_id: 'claim-b', phase: 'send', deliveries: durable }] });
  await second.invoke();
  assert.deepEqual(second.state.expoSends[0].map((payload) => payload.to), ['ExpoPushToken[b]']);
  assert.equal(second.state.jobs[0].deliveries[0].ticket_id, 'accepted-a');
});

test('Failed session lookups and fenced leases never fall back to unsafe delivery', async () => {
  for (const options of [{ tokenFailure: true }, { leaseLost: true }]) {
    const { state, invoke } = setup(options);
    await invoke();
    assert.equal(state.expoSends.length, 0);
    assert.equal(state.finishes.length, options.leaseLost ? 0 : 1);
  }
  const { state, invoke } = setup({ tokens: [], jobs: [{ id: 'job', claim_id: 'claim', phase: 'send',
    deliveries: [{ token: 'ended-token', session_id: 'ended-session', state: 'retry' }] }] });
  await invoke();
  assert.equal(state.expoSends.length, 0);
  assert.equal(state.checkpoints.at(-1).p_deliveries[0].error_code, 'SessionEnded');
});

test('Provider failures use durable backoff and accepted tickets are polled without resending', async () => {
  const failure = setup({ providerFailure: 503 });
  await failure.invoke();
  assert.equal(failure.state.finishes[0].p_outcome, 'retry');
  const job = { id: 'job', claim_id: 'claim', phase: 'receipt', deliveries: [
    { token: 'token-a', session_id: 'session-a', state: 'accepted', ticket_id: 'ticket-a' },
    { token: 'token-b', session_id: 'session-b', state: 'accepted', ticket_id: 'ticket-b' },
  ] };
  const first = setup({ jobs: [copy(job)], receipts: { 'ticket-a': { status: 'ok' } } });
  await first.invoke();
  assert.equal(first.state.expoSends.length, 0);
  assert.equal(first.state.finishes[0].p_outcome, 'retry');
  assert.deepEqual(first.state.jobs[0].deliveries.map((delivery) => delivery.state), ['complete', 'accepted']);
  const second = setup({ jobs: first.state.jobs, receipts: { 'ticket-b': { status: 'error', details: { error: 'DeviceNotRegistered' } } } });
  await second.invoke();
  assert.equal(second.state.finishes[0].p_outcome, 'complete');
  assert.equal(second.state.jobs[0].deliveries[1].error_code, 'DeviceNotRegistered');
});

test('Large device sets are split into bounded batches without consuming failure retries', async () => {
  const tokens = Array.from({ length: 105 }, (_, index) => ({ expo_push_token: `token-${index}`, session_id: `session-${index}` }));
  const first = setup({ tokens });
  await first.invoke();
  assert.equal(first.state.expoSends[0].length, 100);
  assert.equal(first.state.finishes[0].p_outcome, 'continue');
  const second = setup({ tokens, jobs: first.state.jobs });
  await second.invoke();
  assert.equal(second.state.expoSends[0].length, 5);
  assert.equal(second.state.finishes[0].p_outcome, 'sent');
});
