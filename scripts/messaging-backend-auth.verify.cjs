// Explicit opt-in, exclusive fixture integration test with real restricted JWTs.
// Requires an already-migrated, empty project with all flags OFF. Production and
// the human staging pilot are hard-blocked. EXPECTED_ORIGIN must match the URL.
// Creates confirmed disposable users (no email), sends text fixtures (no push),
// and removes the users/data and restores flags in finally.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createClient } = require('@supabase/supabase-js');
const { readTarget, check, assertFixtureIdentities, assertEmptyTable,
  assertIsolatedProject, cleanupFixtures } = require('./messaging-auth-verifier-safety.cjs');
const { verifyMessagingRealtime } = require('./messaging-realtime-auth.verify.cjs');

async function main({ env = process.env, makeClient = createClient, log = console.log } = {}) {
  // Validate before constructing a client or making any network request.
  const { url, anonKey, serviceKey } = readTarget(env);
  const verifyRealtime = env.MESSAGING_VERIFY_REALTIME === 'yes';
  if (verifyRealtime) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname),
    'Realtime automation requires a local fixture with private-only channels configured');
  const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init = {}) => fetch(input, { ...init, redirect: 'error',
      signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) }) } };
  const service = makeClient(url, serviceKey, options);
  const accounts = [];
  // No finally mutations if this read-only preflight refuses a target.
  const originalConfig = await assertIsolatedProject(service);
  async function createAccount(role, label) {
    const nonce = randomUUID().replaceAll('-', '');
    const email = `messaging-verify-${nonce}@example.invalid`;
    const password = `${randomUUID()}Aa9!`;
    // If Auth creates a user but its response is lost, no returned UUID can be
    // safely owned for deletion. The final empty-state check will fail, and the
    // exclusive disposable project must be inspected/reset before another run.
    const created = check(await service.auth.admin.createUser({ email, password, email_confirm: true,
      user_metadata: { full_name: `Temporary messaging ${label}`, username: `msg${nonce}` } }), 'Disposable user creation');
    const account = { id: created.user.id, client: makeClient(url, anonKey, options) };
    accounts.push(account);
    const profile = check(await service.from('profiles').update({ role }).eq('id', account.id).select('id,role').single(), 'Disposable role setup');
    assert.equal(profile.role, role);
    const signedIn = check(await account.client.auth.signInWithPassword({ email, password }), 'Restricted sign-in');
    account.accessToken = signedIn.session.access_token;
    const claims = JSON.parse(Buffer.from(account.accessToken.split('.')[1], 'base64url'));
    assert.equal(claims.sub, account.id, 'The real JWT must belong to the disposable identity');
    assert.equal(claims.role, 'authenticated', 'Security checks require a restricted JWT');
    assert.equal(typeof claims.session_id, 'string', 'Security checks require a real Auth session');
    return account;
  }
  let verificationError;
  try {
    const clientA = await createAccount('client', 'A');
    const clientB = await createAccount('client', 'B');
    const adminA = await createAccount('admin', 'Admin A');
    const adminB = await createAccount('admin', 'Admin B');
    const newAdmin = await createAccount('admin', 'New Admin');
    // Enrollment grants an admin every existing conversation. Recheck identities
    // and zero conversations immediately before the first enrollment.
    await assertFixtureIdentities(service, accounts);
    await assertEmptyTable(service, 'messaging_conversations');
    check(await service.from('messaging_allowlist').insert(accounts.map((account) => ({ user_id: account.id }))), 'Fixture allowlist');
    assert.equal(check(await clientA.client.rpc('get_my_messaging_capability'), 'Disabled capability').enabled, false);
    const anonymous = makeClient(url, anonKey, options);
    assert.equal((await anonymous.rpc('get_my_messaging_capability')).error?.code, '42501', 'Anonymous callers cannot invoke messaging RPCs');
    assert.equal((await adminA.client.rpc('enroll_messaging_admin', { p_user_id: adminA.id })).error?.code, '42501',
      'An admin JWT cannot grant messaging enrollment');
    check(await service.rpc('enroll_messaging_admin', { p_user_id: adminA.id }), 'Admin A enrollment');
    check(await service.rpc('enroll_messaging_admin', { p_user_id: adminB.id }), 'Admin B enrollment');
    check(await service.from('messaging_config').update({ enabled: true }).eq('id', true), 'Enable fixtures only');
    const conversation = check(await clientA.client.rpc('get_or_create_my_conversation'), 'Conversation creation');
    const foreign = check(await clientB.client.rpc('get_or_create_my_conversation'), 'Other conversation creation');
    assert.notEqual(conversation, foreign);
    const sendId = randomUUID();
    const args = { p_conversation_id: conversation, p_client_send_id: sendId, p_body: 'Staging verification text' };
    const same = await Promise.all(Array.from({ length: 12 }, () => clientA.client.rpc('send_messaging_message', args)));
    const first = check(same[0], 'First acknowledgment');
    same.forEach((result) => assert.equal(check(result, 'Concurrent retry').id, first.id));
    assert.equal(first.sequence, 1);
    assert.equal((await clientA.client.rpc('send_messaging_message', { ...args, p_body: 'Changed payload' })).error?.code, '22023');
    assert.equal((await clientB.client.rpc('get_messaging_messages', { p_conversation_id: conversation })).error?.code, '42501');
    assert.equal((await clientB.client.rpc('send_messaging_message', { ...args, p_client_send_id: randomUUID() })).error?.code, '42501');
    assert.equal((await clientB.client.rpc('mark_messaging_read', { p_conversation_id: conversation, p_sequence: 1 })).error?.code, '42501');
    assert.deepEqual(check(await clientB.client.from('messaging_messages').select('id').eq('conversation_id', conversation), 'Restricted direct read'), []);
    assert.equal((await clientA.client.from('messaging_messages').insert({
      conversation_id: conversation, sender_id: clientB.id, client_send_id: randomUUID(), sequence: 2, body: 'Forged identity',
    })).error?.code, '42501');
    assert.equal((await clientA.client.rpc('claim_messaging_push_jobs')).error?.code, '42501');

    // Real concurrent HTTP transactions must never expose a late lower sequence.
    const sending = Promise.all(Array.from({ length: 20 }, (_, index) => clientA.client.rpc('send_messaging_message', {
      p_conversation_id: conversation, p_client_send_id: randomUUID(), p_body: `Concurrent fixture ${index}`,
    })));
    let cursor = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      const page = check(await adminA.client.rpc('get_messaging_messages', { p_conversation_id: conversation, p_after_sequence: cursor }), 'Concurrent catch-up');
      for (const message of page.items) { assert.equal(message.sequence, cursor + 1); cursor = message.sequence; }
    }
    const sent = (await sending).map((result) => check(result, 'Concurrent message send'));
    assert.deepEqual(sent.map((message) => message.sequence).sort((a, b) => a - b), Array.from({ length: 20 }, (_, index) => index + 2));
    const remaining = check(await adminA.client.rpc('get_messaging_messages', { p_conversation_id: conversation, p_after_sequence: cursor }), 'Final catch-up');
    for (const message of remaining.items) { assert.equal(message.sequence, cursor + 1); cursor = message.sequence; }
    assert.equal(cursor, 21);
    const raced = await Promise.all([
      adminA.client.rpc('mark_messaging_read', { p_conversation_id: conversation, p_sequence: 21 }),
      clientA.client.rpc('send_messaging_message', { p_conversation_id: conversation, p_client_send_id: randomUUID(), p_body: 'Read/send race' }),
    ]);
    raced.forEach((result) => check(result, 'Read/send race'));
    assert.equal(check(await adminA.client.rpc('get_my_messaging_unread_count'), 'Admin A unread'), 1);
    assert.equal(check(await adminB.client.rpc('get_my_messaging_unread_count'), 'Admin B independent unread'), 22);

    // A single sender's rate-limit lock already serializes its transactions.
    // Use two senders on another conversation to exercise the conversation lock
    // while leaving the main conversation's read/unread expectations intact.
    const mixedFixtures = Array.from({ length: 20 }, (_, index) => ({
      account: index % 2 === 0 ? clientB : adminB,
      sendId: randomUUID(), body: `Mixed-sender fixture ${index}`,
    }));
    const mixedExpected = new Map(mixedFixtures.map((fixture) => [fixture.sendId, fixture]));
    const assertMixedPayload = (message) => {
      const expected = mixedExpected.get(message.client_send_id);
      assert.ok(expected, 'Every mixed-sender message must belong to an expected send');
      assert.equal(message.conversation_id, foreign);
      assert.equal(message.sender_id, expected.account.id);
      assert.equal(message.body, expected.body);
    };
    const mixedSending = Promise.all(mixedFixtures.map((fixture) => fixture.account.client.rpc('send_messaging_message', {
      p_conversation_id: foreign, p_client_send_id: fixture.sendId, p_body: fixture.body,
    })));
    let mixedCursor = 0;
    const mixedObserved = [];
    const collectMixed = (page) => {
      for (const message of page.items) {
        assert.equal(message.sequence, mixedCursor + 1, 'Mixed senders must expose a contiguous committed history');
        assertMixedPayload(message);
        mixedCursor = message.sequence;
        mixedObserved.push(message);
      }
    };
    for (let attempt = 0; attempt < 4; attempt++) {
      collectMixed(check(await adminA.client.rpc('get_messaging_messages', {
        p_conversation_id: foreign, p_after_sequence: mixedCursor,
      }), 'Mixed-sender concurrent catch-up'));
    }
    const mixedSent = (await mixedSending).map((result) => check(result, 'Mixed-sender concurrent send'));
    mixedSent.forEach(assertMixedPayload);
    assert.equal(new Set(mixedSent.map((message) => message.id)).size, mixedFixtures.length,
      'Distinct mixed-sender sends must return distinct persisted IDs');
    assert.deepEqual(mixedSent.map((message) => message.sequence).sort((a, b) => a - b),
      Array.from({ length: mixedFixtures.length }, (_, index) => index + 1));
    collectMixed(check(await adminA.client.rpc('get_messaging_messages', {
      p_conversation_id: foreign, p_after_sequence: mixedCursor,
    }), 'Mixed-sender final catch-up'));
    assert.equal(mixedCursor, mixedFixtures.length);
    assert.equal(new Set(mixedObserved.map((message) => message.client_send_id)).size, mixedFixtures.length,
      'Catch-up must expose every mixed-sender send exactly once');
    assert.deepEqual(mixedObserved.map((message) => message.id).sort(), mixedSent.map((message) => message.id).sort(),
      'Persisted catch-up IDs must exactly match all mixed-sender acknowledgments');
    assert.equal(check(await newAdmin.client.rpc('get_my_messaging_capability'), 'New admin capability').enabled, false);
    assert.equal((await newAdmin.client.rpc('get_messaging_messages', { p_conversation_id: conversation })).error?.code, '42501',
      'An admin role alone must not expose history');
    check(await service.rpc('enroll_messaging_admin', { p_user_id: newAdmin.id }), 'New admin explicit enrollment');
    assert.equal(check(await newAdmin.client.rpc('get_my_messaging_unread_count'), 'New admin baseline'), 0);
    check(await service.from('profiles').update({ role: 'client' }).eq('id', adminA.id), 'Revoke admin role');
    assert.equal((await adminA.client.rpc('get_messaging_messages', { p_conversation_id: conversation })).error?.code, '42501');
    assert.deepEqual(check(await adminA.client.from('messaging_messages').select('id').eq('conversation_id', conversation), 'Revoked-role RLS'), []);
    check(await service.from('profiles').update({ role: 'admin' }).eq('id', adminA.id), 'Restore fixture role');
    assert.equal(check(await adminA.client.rpc('get_my_messaging_capability'), 'Re-promoted admin capability').enabled, false,
      'Restoring the admin role must not recreate messaging enrollment');
    assert.equal((await adminA.client.rpc('get_messaging_messages', { p_conversation_id: conversation })).error?.code, '42501');
    await assertFixtureIdentities(service, accounts);
    check(await service.rpc('enroll_messaging_admin', { p_user_id: adminA.id }), 'Re-enroll restored fixture admin');
    assert.equal(check(await adminA.client.rpc('get_my_messaging_capability'), 'Re-enrolled admin capability').enabled, true);

    // Existing signed-in JWTs must observe current per-account access, without a
    // sign-out/refresh. Studio access to the same conversation stays available.
    check(await service.from('messaging_allowlist').delete().eq('user_id', clientA.id), 'Revoke client allowlist');
    assert.equal(check(await clientA.client.rpc('get_my_messaging_capability'), 'Revoked client capability').enabled, false);
    assert.equal((await clientA.client.rpc('get_messaging_messages', { p_conversation_id: conversation })).error?.code, '42501');
    assert.equal((await clientA.client.rpc('send_messaging_message', args)).error?.code, '42501');
    assert.equal((await clientA.client.rpc('mark_messaging_read', { p_conversation_id: conversation, p_sequence: 22 })).error?.code, '42501');
    assert.deepEqual(check(await clientA.client.from('messaging_messages').select('id').eq('conversation_id', conversation), 'Revoked-client RLS'), []);
    assert.equal(check(await adminB.client.rpc('get_messaging_messages', { p_conversation_id: conversation }), 'Studio remains authorized').items.length, 22);
    check(await service.from('messaging_allowlist').insert({ user_id: clientA.id }), 'Restore client allowlist');

    // Reset only this fixture's window so earlier API latency cannot cross the
    // one-minute boundary and make the rate-limit assertion nondeterministic.
    check(await service.from('messaging_rate_limits').delete().eq('user_id', clientA.id), 'Reset fixture rate window');
    const rateStarted = performance.now();
    const beforeRate = await service.from('messaging_messages').select('id', { count: 'exact', head: true }).eq('conversation_id', conversation);
    check(beforeRate, 'Pre-rate persisted count');
    const rateSends = await Promise.all(Array.from({ length: 30 }, (_, index) => clientA.client.rpc('send_messaging_message', {
      p_conversation_id: conversation, p_client_send_id: randomUUID(), p_body: `Rate fixture ${index}`,
    })));
    rateSends.forEach((result) => check(result, 'Rate fixture'));
    const overLimitId = randomUUID();
    const limited = await clientA.client.rpc('send_messaging_message', {
      p_conversation_id: conversation, p_client_send_id: overLimitId, p_body: 'Over the limit',
    });
    assert.ok(performance.now() - rateStarted < 60000, 'Rate check is inconclusive: fixture requests crossed the one-minute window');
    assert.equal(limited.error?.code, 'P0001');
    assert.equal(limited.error?.message, 'Message rate limit reached. Please try again shortly.');
    const afterRate = await service.from('messaging_messages').select('id', { count: 'exact', head: true }).eq('conversation_id', conversation);
    check(afterRate, 'Post-rate persisted count');
    assert.equal(afterRate.count, beforeRate.count + 30, 'Only the 30 accepted rate messages may persist');
    assert.deepEqual(check(await service.from('messaging_messages').select('id').eq('client_send_id', overLimitId), 'Rejected rate send lookup'), []);
    assert.equal(check(await service.from('messaging_conversations').select('latest_sequence').eq('id', conversation).single(), 'Post-rate sequence').latest_sequence, 52,
      'A rejected send must not advance the conversation sequence');
    assert.equal(check(await clientA.client.rpc('send_messaging_message', args), 'Free accepted retry').id, first.id);
    if (verifyRealtime) {
      check(await service.from('messaging_rate_limits').delete().eq('user_id', clientA.id), 'Reset local Realtime fixture rate window');
      await verifyMessagingRealtime({ fixtureOrigin: url, service, clientA, clientB, adminA, anonymous,
        conversation, foreignConversation: foreign });
    }
    check(await service.from('messaging_config').update({ enabled: false }).eq('id', true), 'Server rollback switch');
    assert.equal((await clientA.client.rpc('send_messaging_message', args)).error?.code, '42501');
  } catch (error) {
    verificationError = error;
  }
  const failures = await cleanupFixtures(service, accounts, originalConfig);
  if (verificationError || failures.length) throw new Error([
    verificationError && `Verification failed: ${verificationError.message}`,
    failures.length && `Disposable cleanup failed: ${failures.join('; ')}`,
  ].filter(Boolean).join('\n'));
  log('PASS: real JWT isolation, concurrent idempotent retries, mixed-sender commit-ordered sequences, read/send races, role and allowlist revocation, admin enrollment, rate limits, server rollback. No push was sent.');
  if (verifyRealtime) log('PASS: authenticated private WebSocket delivery, IDs-only hints, foreign/anonymous/public join denial, Broadcast forgery denial, revoked reads and fresh joins. Existing channel authorization may remain cached.');
  log('Disposable identities removed, cascaded tables verified empty, and disabled flags restored.');
}
module.exports = { main };
if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
