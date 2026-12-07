const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/check-signup-username/index.ts'), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;

function setup(lookup, env = { SUPABASE_URL: 'https://project.example', SUPABASE_SERVICE_ROLE_KEY: 'fixture-key' }) {
  let serve;
  const calls = [];
  vm.runInNewContext(code, {
    exports: {}, Response, AbortSignal,
    Deno: { env: { get: (name) => env[name] }, serve: (handler) => { serve = handler; } },
    fetch: async (...args) => { calls.push(args); return lookup(); },
  });
  return { calls, request: (method, body) => serve(new Request('https://edge.example', { method, body })) };
}

test('The Edge Function accepts one normalized username and returns only availability', async () => {
  for (const available of [true, false]) {
    const fn = setup(() => Response.json(available));
    const response = await fn.request('POST', JSON.stringify({ username: ' Alice_1 ' }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { available });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(fn.calls.length, 1);
    assert.equal(fn.calls[0][0], 'https://project.example/rest/v1/rpc/is_signup_username_available');
    assert.deepEqual(JSON.parse(fn.calls[0][1].body), { p_username: 'alice_1' });
    assert.equal(fn.calls[0][1].headers.Authorization, 'Bearer fixture-key');
  }
});

test('Browser preflight, unsupported methods, and invalid input make no database requests', async () => {
  const fn = setup(() => { throw new Error('Unexpected lookup'); });
  const preflight = await fn.request('OPTIONS');
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers'), /authorization/);
  assert.equal((await fn.request('GET')).status, 405);
  for (const body of ['{', '{}', '{"username":"email@example.com"}', '{"username":["alice","bob"]}']) {
    assert.equal((await fn.request('POST', body)).status, 400);
  }
  assert.equal(fn.calls.length, 0);
});

test('Database and configuration failures return a sanitized server error', async () => {
  const request = (fn) => fn.request('POST', '{"username":"alice"}');
  for (const fn of [
    setup(() => new Response('private DB error', { status: 500 })),
    setup(() => Response.json({ unexpected: 'private DB data' })),
    setup(() => { throw new Error('Private network details'); }),
    setup(() => { throw new Error('Unexpected lookup'); }, {}),
  ]) {
    const response = await request(fn);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'Username check is temporarily unavailable.' });
  }
});
