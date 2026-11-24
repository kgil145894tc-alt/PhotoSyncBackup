// Called by the exclusive local real-JWT fixture runner after its preflight.
// This module never reads credentials/environment variables or creates clients.
// Authorization is cached on an existing Realtime subscription. IDs-only hints
// may still arrive after revocation; authoritative RPC/RLS reads must deny it.
// https://supabase.com/docs/guides/realtime/authorization
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const accessDenied = /unauthorized|forbidden|not authorized|permissions?|access denied|not permitted/i;
const privateOnly = /private.?only|public.*(?:disabled|not allowed)/i;
class VerificationError extends Error {}

function bounded(operation, label, timeoutMs, expired = () => {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { expired(); reject(new VerificationError(`${label}: timed out; no security result established`)); }, timeoutMs);
    Promise.resolve(operation).then(resolve, (error) => reject(error instanceof VerificationError || error instanceof assert.AssertionError
      ? error : new VerificationError(`${label}: operation failed`)))
      .finally(() => clearTimeout(timer));
  });
}

function assertLocalClients(origin, clients) {
  let target;
  try { target = new URL(origin); } catch { throw new Error('Realtime verification requires an explicit local fixture origin'); }
  assert.ok(target.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)
    && target.origin === origin && target.pathname === '/' && !target.username && !target.password && !target.search && !target.hash,
  'Realtime fixtures must use an exact loopback HTTP origin');
  for (const client of clients) {
    let clientOrigin;
    try { clientOrigin = new URL(client.supabaseUrl).origin; } catch { /* Reject clients without an inspectable target. */ }
    assert.ok(clientOrigin === origin, 'Every supplied client must belong to the same local fixture');
    assert.ok(client.getChannels().length === 0, 'Realtime fixtures require clients without pre-existing channels');
  }
}

function assertHint(payload, conversation) {
  assert.ok(payload && typeof payload === 'object' && !Array.isArray(payload), 'Broadcast must contain an identifier hint');
  // Supabase's realtime.send adds its own broadcast-row UUID when the app
  // payload has no id. This transport identifier contains no message content.
  assert.ok(Object.keys(payload).every((key) => ['conversation_id', 'message_id', 'id'].includes(key)),
    'Broadcast leaked fields beyond identifiers');
  assert.ok(payload.conversation_id === conversation && uuid.test(payload.conversation_id), 'Broadcast has a foreign or invalid conversation identifier');
  assert.ok(payload.message_id == null || uuid.test(payload.message_id), 'Broadcast has an invalid message identifier');
  assert.ok(!Object.hasOwn(payload, 'id') || (typeof payload.id === 'string' && uuid.test(payload.id)),
    'Broadcast has invalid transport identifier metadata');
}

async function verifyMessagingRealtime({ fixtureOrigin, service, clientA, clientB, adminA, anonymous,
  conversation, foreignConversation, timeoutMs = 10000, quietMs = 500 }) {
  assert.ok(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 30000, 'Realtime waits must be bounded to at most 30 seconds');
  assert.ok(Number.isInteger(quietMs) && quietMs > 0 && quietMs <= 2000, 'The forged-delivery observation must be bounded');
  const accounts = [clientA, clientB, adminA];
  assertLocalClients(fixtureOrigin, [service, anonymous, ...accounts.map((account) => account.client)]);
  assert.ok(uuid.test(conversation) && uuid.test(foreignConversation) && conversation !== foreignConversation, 'Distinct fixture conversations are required');
  for (const account of accounts) assert.ok(uuid.test(account.id) && typeof account.accessToken === 'string' && account.accessToken,
    'Each restricted fixture requires an existing authenticated identity');
  const records = [];
  let revocationAttempted = false;
  let verificationError;
  let payloadFailure = false;
  const cleanupErrors = [];
  const request = async (label, build) => {
    const controller = new AbortController();
    const result = await bounded(build(controller.signal), label, timeoutMs, () => controller.abort());
    if (result.error) throw new VerificationError(`${label}: request failed`);
    return result.data;
  };
  const rawRequest = async (label, build) => {
    const controller = new AbortController();
    return bounded(build(controller.signal), label, timeoutMs, () => controller.abort());
  };
  const remove = async (record) => {
    if (record.removed) return;
    // Mark closed before removeChannel fires its normal CLOSED callback.
    record.closing = true;
    const result = await bounded(record.client.removeChannel(record.channel), 'Channel removal', timeoutMs);
    assert.ok(result === 'ok', 'Channel removal did not complete');
    record.removed = true;
  };
  const waitUntil = (record, predicate, label) => {
    let check;
    const waiting = new Promise((resolve, reject) => {
      check = () => {
        if (record.failure) reject(record.failure);
        else if (predicate()) resolve();
      };
      record.listeners.add(check);
      check();
    });
    return bounded(waiting, label, timeoutMs).finally(() => record.listeners.delete(check));
  };
  const join = async (client, topic, expectedConversation, denial = null, isPrivate = true) => {
    const channel = client.channel(topic, { config: { private: isPrivate, broadcast: { ack: true, replication_ready: !denial } } });
    const record = { client, channel, closing: false, removed: false, replicationReady: false,
      messages: [], failure: null, listeners: new Set() };
    records.push(record);
    channel.on('broadcast', { event: '*' }, (event) => {
      if (record.removed || record.closing) return;
      try { assertHint(event.payload, expectedConversation); record.messages.push(event.payload); }
      catch {
        payloadFailure = true;
        const known = ['conversation_id', 'message_id', 'id', 'payload', 'type', 'event'];
        const keys = event.payload && typeof event.payload === 'object' ? Object.keys(event.payload) : [];
        const fields = known.filter((key) => keys.includes(key)).join(',');
        record.failure = new VerificationError(`Broadcast failed the IDs-only payload boundary (known fields: ${fields}; other field count: ${keys.filter((key) => !known.includes(key)).length}; conversation matches: ${event.payload?.conversation_id === expectedConversation}; message identifier valid: ${uuid.test(event.payload?.message_id)})`);
      }
      for (const changed of record.listeners) changed();
    });
    channel.on('system', {}, (event) => {
      if (denial || record.removed || record.closing) return;
      if (event.extension === 'system' && event.status === 'ok' && event.message === 'Replication connection established') {
        record.replicationReady = true;
      } else if (event.status !== 'ok') record.failure = new VerificationError('Realtime replication could not become ready');
      for (const changed of record.listeners) changed();
    });
    await bounded(new Promise((resolve, reject) => {
      let settled = false;
      const settle = (error) => { if (settled) return; settled = true; error ? reject(error) : resolve(); };
      channel.subscribe((status, error) => {
        if (record.removed || record.closing) return;
        if (status === 'SUBSCRIBED') {
          settle(denial ? new VerificationError(denial === 'public' ? 'A public channel joined; local Realtime must enforce private-only channels'
            : 'An unauthorized private channel joined') : null);
        } else if (status === 'CHANNEL_ERROR') {
          // Examine the reason for classification, but never include server
          // error text, tokens, payloads, or connection URLs in diagnostics.
          const reason = String(error?.message || '');
          const denied = denial === 'public' ? privateOnly.test(reason) : denial && accessDenied.test(reason);
          if (denied) settle();
          else {
            record.failure = new VerificationError('Realtime channel failed without a confirmed authorization denial');
            settle(record.failure);
            for (const changed of record.listeners) changed();
          }
        } else if (status === 'TIMED_OUT' || status === 'CLOSED') {
          record.failure = new VerificationError('Realtime subscription ended without a security result');
          settle(record.failure);
          for (const changed of record.listeners) changed();
        }
      }, timeoutMs);
    }), 'Realtime subscription', timeoutMs);
    if (denial) await remove(record);
    else await waitUntil(record, () => record.replicationReady, 'Realtime replication readiness');
    return record;
  };
  const waitForMessage = (record, messageId) => waitUntil(record,
    () => record.messages.some((payload) => payload.message_id === messageId), 'Database broadcast delivery');
  const send = async (account, body) => {
    const data = await request('Fixture message send', (signal) => account.client.rpc('send_messaging_message', {
      p_conversation_id: conversation, p_client_send_id: randomUUID(), p_body: body,
    }).abortSignal(signal));
    assert.ok(uuid.test(data?.id), 'Fixture message send returned no valid acknowledgment');
    return data.id;
  };
  try {
    await request('Enable local Realtime fixture', (signal) => service.from('messaging_config')
      .update({ realtime_enabled: true }).eq('id', true).abortSignal(signal));
    for (const account of accounts) await bounded(account.client.realtime.setAuth(account.accessToken), 'Restricted Realtime authentication', timeoutMs);
    await bounded(anonymous.realtime.setAuth(), 'Anonymous Realtime setup', timeoutMs);
    const conversationTopic = `messaging:conversation:${conversation}`;
    const own = await join(clientA.client, conversationTopic, conversation);
    const studio = await join(adminA.client, conversationTopic, conversation);
    const clientSummary = await join(clientA.client, `messaging:user:${clientA.id}`, conversation);
    const studioSummary = await join(adminA.client, `messaging:user:${adminA.id}`, conversation);
    await join(clientB.client, `messaging:conversation:${foreignConversation}`, foreignConversation);
    await join(clientB.client, conversationTopic, conversation, 'private');
    await join(clientB.client, `messaging:user:${clientA.id}`, conversation, 'private');
    await join(anonymous, conversationTopic, conversation, 'private');
    await join(anonymous, conversationTopic, conversation, 'public', false);

    const fromClient = await send(clientA, 'Local Realtime client fixture');
    await Promise.all([own, studio, clientSummary, studioSummary].map((record) => waitForMessage(record, fromClient)));
    const forgedId = randomUUID();
    const forged = await bounded(own.channel.send({ type: 'broadcast', event: 'changed',
      payload: { conversation_id: conversation, message_id: forgedId } }, { timeout: timeoutMs }), 'Restricted Broadcast attempt', timeoutMs);
    assert.ok(forged === 'error', 'Restricted Broadcast was accepted or failed inconclusively');
    const fromStudio = await send(adminA, 'Local Realtime studio fixture');
    await Promise.all([own, studio, clientSummary, studioSummary].map((record) => waitForMessage(record, fromStudio)));
    await new Promise((resolve) => setTimeout(resolve, quietMs));
    assert.ok(records.every((record) => !record.messages.some((hint) => hint.message_id === forgedId)), 'A forged Broadcast reached a subscriber');

    revocationAttempted = true;
    await request('Revoke local fixture access', (signal) => service.from('messaging_allowlist')
      .delete().eq('user_id', clientA.id).abortSignal(signal));
    const capability = await request('Revoked capability', (signal) => clientA.client.rpc('get_my_messaging_capability').abortSignal(signal));
    assert.ok(capability?.enabled === false, 'An existing token retained revoked messaging capability');
    const fromRevocation = await send(adminA, 'Local Realtime revoked-access fixture');
    await Promise.all([studio, studioSummary].map((record) => waitForMessage(record, fromRevocation)));
    const deniedRead = await rawRequest('Revoked authoritative history', (signal) => clientA.client.rpc('get_messaging_messages', {
      p_conversation_id: conversation,
    }).abortSignal(signal));
    assert.ok(deniedRead.error?.code === '42501', 'A revoked token could retrieve authoritative message history');
    const directRead = await request('Revoked direct message read', (signal) => clientA.client.from('messaging_messages')
      .select('id').eq('conversation_id', conversation).abortSignal(signal));
    assert.ok(Array.isArray(directRead) && directRead.length === 0, 'A revoked token could retrieve message rows');
    // Cached connections may retain IDs-only delivery; do not demand immediate
    // channel invalidation. A new join must calculate current authorization.
    await remove(own);
    await remove(clientSummary);
    await join(clientA.client, conversationTopic, conversation, 'private');
    await join(clientA.client, `messaging:user:${clientA.id}`, conversation, 'private');
    assert.ok(!payloadFailure, 'Broadcast failed the IDs-only payload boundary');
    assert.ok(records.every((record) => !record.failure || record.removed), 'A live observer failed during Realtime verification');
  } catch (error) {
    // Helper-generated failures contain no credentials. Unexpected errors may
    // originate in SDK transports, so suppress their potentially sensitive text.
    verificationError = error instanceof assert.AssertionError || error instanceof VerificationError ? error.message : 'Realtime verification failed';
  } finally {
    const cleanup = async (label, operation) => {
      try { await operation(); } catch { cleanupErrors.push(label); }
    };
    await cleanup('Disable local Realtime', () => request('Disable local Realtime fixture', (signal) => service.from('messaging_config')
      .update({ realtime_enabled: false }).eq('id', true).abortSignal(signal)));
    if (revocationAttempted) await cleanup('Restore fixture allowlist', () => request('Restore local fixture access', (signal) => service.from('messaging_allowlist')
      .upsert({ user_id: clientA.id }).abortSignal(signal)));
    await Promise.all(records.map((record) => cleanup('Remove fixture channel', () => remove(record))));
    for (const client of [anonymous, ...accounts.map((account) => account.client)]) {
      await cleanup('Disconnect fixture socket', () => bounded(client.realtime.disconnect(), 'Realtime socket cleanup', timeoutMs));
      if (client.getChannels().length) cleanupErrors.push('Fixture channels remain after cleanup');
    }
  }
  if (verificationError || cleanupErrors.length) throw new Error([verificationError,
    cleanupErrors.length && `Realtime cleanup failed: ${cleanupErrors.join('; ')}`].filter(Boolean).join('\n'));
  return { authorizedPrivateDelivery: true, databaseReplicationReady: true, foreignAndAnonymousDenied: true, publicChannelsDenied: true,
    restrictedBroadcastDenied: true, revokedAuthoritativeReadsDenied: true, freshRevokedJoinsDenied: true,
    cachedChannelRevocationIsImmediate: false, realtimeDisabledAfterCleanup: true };
}

module.exports = { verifyMessagingRealtime };
