const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const notificationId = '11111111-1111-4111-8111-111111111111';
// Synthetic credential: the mock recognizes it; its signature is not valid.
const legacyServiceJwt = [
  Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url'),
  Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url'),
  'invalid-test-signature',
].join('.');

function setup({ tokens = [], tokenFailure = false, secret = 'test-secret', trustedLegacyJwt = null, authFailure = false, authRows = [] } = {}) {
  let handler;
  const requests = [];
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../supabase/functions/send-push-notification/index.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText, { exports: {}, Response, JSON, AbortSignal, console: { log: () => {} }, Deno: {
    serve: (callback) => { handler = callback; },
    env: { get: (key) => ({ SUPABASE_URL: 'https://test.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'test-service-key', PUSH_WEBHOOK_SECRET: secret })[key] },
  }, fetch: async (url, options) => {
    requests.push({ url, options });
    if (url.includes('/rest/v1/notifications?')) return Response.json([{ id: 'n1', user_id: 'account-a', booking_id: 'b1', title: 'Booking confirmed', message: 'Your booking is confirmed.' }]);
    if (url.includes('/rpc/get_active_push_tokens_for_user')) {
      if (JSON.parse(options.body).p_user_id === '00000000-0000-0000-0000-000000000000') {
        if (authFailure) throw new Error('Authentication service unavailable');
        return trustedLegacyJwt && options.headers.apikey === trustedLegacyJwt && options.headers.Authorization === `Bearer ${trustedLegacyJwt}`
          ? Response.json(authRows) : new Response('Denied', { status: 403 });
      }
      return tokenFailure ? new Response('Offline', { status: 503 }) : Response.json(tokens);
    }
    if (url === 'https://exp.host/--/api/v2/push/send') return Response.json({ data: [{ status: 'ok' }] });
    throw new Error(`Unexpected request: ${url}`);
  } });
  return { requests, invoke: (secret = 'test-secret', authorization = '', id = notificationId) => handler(new Request('https://test/function', {
    method: 'POST', headers: { 'x-photosync-webhook-secret': secret, authorization }, body: JSON.stringify({ notification_id: id }),
  })) };
}

test('Push delivery reads only session-validated registrations and labels the recipient in its payload', async () => {
  const { invoke, requests } = setup({ tokens: [{ expo_push_token: 'ExpoPushToken[test]', session_id: 'session-a' }] });
  assert.equal((await invoke()).status, 200);
  assert.equal(requests.length, 3);
  assert.ok(requests[1].url.endsWith('/rpc/get_active_push_tokens_for_user'));
  assert.equal(requests[1].options.method, 'POST');
  assert.equal(requests[1].options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(requests[1].options.body), { p_user_id: 'account-a' });
  const message = JSON.parse(requests[2].options.body)[0];
  assert.equal(message.to, 'ExpoPushToken[test]');
  assert.equal(message.data.userId, 'account-a');
  assert.equal(message.data.sessionId, 'session-a');
  assert.equal(message.data.url, '/book');
});

test('Missing or failed active-session lookups never fall back to sending to stale tokens', async () => {
  for (const tokenFailure of [false, true]) {
    const { invoke, requests } = setup({ tokenFailure });
    const response = await invoke();
    assert.equal(response.status, tokenFailure ? 503 : 200);
    assert.equal(requests.length, 2);
    if (!tokenFailure) assert.equal((await response.json()).sent, 0);
  }
});

test('An unset webhook secret never allows unauthenticated, anon, or user-token requests', async () => {
  for (const authorization of ['', 'Bearer public-anon-key', 'Bearer user-jwt']) {
    const closed = setup({ secret: null });
    assert.equal((await closed.invoke('', authorization)).status, 401);
    assert.equal(closed.requests.length, 0);
  }
});

test('The existing service-role webhook works when no custom secret is configured', async () => {
  const { invoke, requests } = setup({ secret: null });
  assert.equal((await invoke('', 'Bearer test-service-key')).status, 200);
  assert.equal(requests.length, 2);
});

test('A configured custom secret cannot be bypassed with a bearer token', async () => {
  const { invoke, requests } = setup();
  assert.equal((await invoke('', 'Bearer test-service-key')).status, 401);
  assert.equal(requests.length, 0);
});

test('A valid legacy service-role webhook can differ from the runtime key', async () => {
  const { invoke, requests } = setup({ secret: null, trustedLegacyJwt: legacyServiceJwt });
  assert.equal((await invoke('', `Bearer ${legacyServiceJwt}`)).status, 200);
  assert.equal(requests.length, 3);
  assert.equal(requests[0].options.headers.apikey, legacyServiceJwt);
  assert.equal(requests[0].options.headers.Authorization, `Bearer ${legacyServiceJwt}`);
  assert.deepEqual(JSON.parse(requests[0].options.body), { p_user_id: '00000000-0000-0000-0000-000000000000' });
  assert.ok(requests[0].options.signal instanceof AbortSignal);
  assert.equal(requests[1].options.headers.apikey, 'test-service-key');
});

test('JWT-shaped anon, user, expired, and forged service-role credentials require server verification', async () => {
  for (const candidate of [
    'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.anon-signature',
    'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYXV0aGVudGljYXRlZCJ9.user-signature',
    'eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjB9.expired-signature',
    legacyServiceJwt,
  ]) {
    const { invoke, requests } = setup({ secret: null });
    assert.equal((await invoke('', `Bearer ${candidate}`)).status, 401);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].options.headers.apikey, candidate);
    assert.equal(requests[0].options.headers.Authorization, `Bearer ${candidate}`);
  }
});

test('Legacy webhook authentication fails closed on unavailable or unexpected verification results', async () => {
  for (const options of [{ authFailure: true }, { authRows: null }, { authRows: [{}] }, { authRows: {} }]) {
    const { invoke, requests } = setup({ secret: null, trustedLegacyJwt: legacyServiceJwt, ...options });
    assert.equal((await invoke('', `Bearer ${legacyServiceJwt}`)).status, 401);
    assert.equal(requests.length, 1);
  }
});

test('A configured custom secret blocks even a valid legacy service-role webhook', async () => {
  const { invoke, requests } = setup({ trustedLegacyJwt: legacyServiceJwt });
  assert.equal((await invoke('', `Bearer ${legacyServiceJwt}`)).status, 401);
  assert.equal(requests.length, 0);
});

test('Malformed and oversized bearer credentials are rejected without a verification request', async () => {
  for (const authorization of ['Bearer sb_secret_untrusted', 'Bearer a.b', `Bearer ${'a'.repeat(8193)}.b.c`]) {
    const { invoke, requests } = setup({ secret: null });
    assert.equal((await invoke('', authorization)).status, 401);
    assert.equal(requests.length, 0);
  }
});

test('Invalid identifiers and filter injection are rejected before a privileged lookup', async () => {
  for (const id of [null, 'n1', '*', '11111111-1111-4111-8111-111111111111&select=*']) {
    const { invoke, requests } = setup();
    assert.equal((await invoke('test-secret', '', id)).status, 400);
    assert.equal(requests.length, 0);
  }
});

test('The existing webhook secret remains required before reading or sending any push', async () => {
  const { invoke, requests } = setup();
  assert.equal((await invoke('incorrect')).status, 401);
  assert.equal(requests.length, 0);
});
