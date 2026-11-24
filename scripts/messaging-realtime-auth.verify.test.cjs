const assert = require('node:assert/strict');
const { test } = require('node:test');
const { verifyMessagingRealtime } = require('./messaging-realtime-auth.verify.cjs');

const ids = {
  clientA: '11111111-1111-4111-8111-111111111111', clientB: '22222222-2222-4222-8222-222222222222',
  adminA: '33333333-3333-4333-8333-333333333333', conversation: '44444444-4444-4444-8444-444444444444',
  foreignConversation: '55555555-5555-4555-8555-555555555555',
};
const origin = 'http://127.0.0.1:55431';

function fixture(options = {}) {
  const state = { realtime: false, allowed: new Set([ids.clientA, ids.clientB, ids.adminA]), channels: [],
    calls: [], messages: [], revokedCachedDelivery: false, removeAttempts: 0 };
  const result = (data) => ({ data, error: null });
  const denied = () => ({ data: null, error: { code: '42501', message: 'Private fixture access denied' } });
  const emit = (conversation, messageId, override) => {
    const payload = override || { conversation_id: conversation, message_id: messageId };
    if (Object.hasOwn(options, 'transportId')) payload.id = options.transportId;
    for (const channel of state.channels) {
      const topicMatches = channel.topic === `messaging:conversation:${conversation}`
        || (channel.topic === `messaging:user:${channel.client.id}` && state.allowed.has(channel.client.id)
          && channel.client.id !== ids.clientB);
      if (channel.joined && !channel.removed && topicMatches) {
        if (!state.allowed.has(channel.client.id)) state.revokedCachedDelivery = true;
        channel.receiver({ event: 'changed', payload });
      }
    }
  };
  function client(id) {
    const instance = {
      id, supabaseUrl: origin,
      getChannels: () => state.channels.filter((channel) => channel.client === instance && !channel.removed),
      realtime: {
        setAuth: async (token) => { state.calls.push(['auth', id, token]); },
        disconnect: async () => { state.calls.push(['disconnect', id]); },
      },
      removeChannel: async (channel) => {
        state.removeAttempts++;
        if (options.removeFailure && state.removeAttempts === 1) throw new Error('secret transport detail');
        channel.removed = true;
        channel.status?.('CLOSED');
        return 'ok';
      },
      channel: (topic, configuration) => {
        const channel = {
          client: instance, topic, configuration, joined: false, removed: false,
          on(type, _filter, receiver) { this[type === 'system' ? 'systemReceiver' : 'receiver'] = receiver; return this; },
          subscribe(status) {
            this.status = status;
            state.calls.push(['join', id, topic, configuration.config.private]);
            queueMicrotask(() => {
              const allowedConversation = id === ids.adminA || (id === ids.clientA && topic.endsWith(ids.conversation))
                || (id === ids.clientB && topic.endsWith(ids.foreignConversation));
              const ownSummary = topic === `messaging:user:${id}`;
              const authorized = id && state.allowed.has(id) && (allowedConversation || ownSummary);
              if (!configuration.config.private && !options.publicAllowed) status('CHANNEL_ERROR', new Error('PrivateOnly'));
              else if (configuration.config.private && !authorized && !options.foreignAllowed) {
                if (options.denialTimeout) status('TIMED_OUT');
                else if (options.denialTransportError) status('CHANNEL_ERROR', new Error('Transport failed: sb_secret_do_not_print'));
                else status('CHANNEL_ERROR', new Error('Unauthorized'));
              } else {
                this.joined = true; status('SUBSCRIBED');
                if (configuration.config.broadcast.replication_ready && !options.dropReadiness) this.systemReceiver({
                  extension: 'system', status: 'ok', message: options.unrelatedReadiness ? 'Other system success' : 'Replication connection established',
                });
              }
            });
            return this;
          },
          async send(args) {
            assert.equal(configuration.config.broadcast.ack, true, 'The verifier must request server acknowledgments');
            state.calls.push(['forgery', args.payload.message_id]);
            if (options.acceptForgery || options.deliverForgeryDespiteError) emit(ids.conversation, args.payload.message_id);
            return options.forgeryTimeout ? 'timed out' : options.acceptForgery ? 'ok' : 'error';
          },
        };
        state.channels.push(channel);
        return channel;
      },
      rpc(name, args) {
        return {
          abortSignal() { return this; },
          async then(resolve, reject) {
            try {
              state.calls.push(['rpc', id, name]);
              if (name === 'send_messaging_message') {
                const messageId = `aaaaaaaa-aaaa-4aaa-8aaa-${String(state.messages.length + 1).padStart(12, '0')}`;
                state.messages.push({ id: messageId, sender: id });
                if (!options.dropDelivery) queueMicrotask(() => emit(args.p_conversation_id, messageId,
                  options.leakBody ? { conversation_id: args.p_conversation_id, message_id: messageId, body: 'Private body' }
                    : options.leakOnRevocation && !state.allowed.has(ids.clientA)
                      ? { conversation_id: args.p_conversation_id, message_id: messageId, body: 'Revoked private body' } : null));
                resolve(result({ id: messageId }));
              } else if (name === 'get_my_messaging_capability') resolve(result({ enabled: state.allowed.has(id) }));
              else if (name === 'get_messaging_messages') resolve(options.revokedReadAllowed ? result({ items: state.messages }) : denied());
              else reject(new Error('Unexpected fixture RPC'));
            } catch (error) { reject(error); }
          },
        };
      },
      from(table) { return query(table, id); },
    };
    return instance;
  }
  function query(table, id) {
    const item = {
      kind: 'select', values: null,
      update(values) { this.kind = 'update'; this.values = values; return this; },
      upsert(values) { this.kind = 'upsert'; this.values = values; return this; },
      delete() { this.kind = 'delete'; return this; },
      select() { return this; }, eq(field, value) { this[field] = value; return this; }, abortSignal() { return this; },
      async then(resolve, reject) {
        try {
          state.calls.push([this.kind, table, this.values]);
          if (table === 'messaging_config') {
            if (this.values.realtime_enabled === false && options.disableFailure) return resolve({ data: null, error: { message: 'secret cleanup detail' } });
            state.realtime = this.values.realtime_enabled;
          } else if (table === 'messaging_allowlist') {
            if (this.kind === 'delete') state.allowed.delete(this.user_id);
            if (this.kind === 'upsert') state.allowed.add(this.values.user_id);
          } else if (table === 'messaging_messages') return resolve(result(options.revokedRowsAllowed ? [{ id: 'private-row' }] : []));
          else return reject(new Error(`Unexpected fixture table for ${id}`));
          resolve(result(null));
        } catch (error) { reject(error); }
      },
    };
    return item;
  }
  const service = client('service');
  const account = (name) => ({ id: ids[name], client: client(ids[name]), accessToken: `restricted-${name}` });
  const input = { fixtureOrigin: origin, service, clientA: account('clientA'), clientB: account('clientB'), adminA: account('adminA'),
    anonymous: client(null), conversation: ids.conversation, foreignConversation: ids.foreignConversation,
    timeoutMs: 80, quietMs: 1 };
  return { input, state };
}

function assertClean(state) {
  assert.equal(state.realtime, false);
  assert.equal(state.allowed.has(ids.clientA), true);
  assert.equal(state.channels.filter((channel) => !channel.removed).length, 0);
  assert.equal(state.calls.filter(([kind]) => kind === 'disconnect').length, 4);
}

test('Private delivery succeeds while stale revoked channels may receive IDs; current reads and fresh joins deny access', async () => {
  const { input, state } = fixture();
  const report = await verifyMessagingRealtime(input);
  assert.equal(report.authorizedPrivateDelivery, true);
  assert.equal(report.freshRevokedJoinsDenied, true);
  assert.equal(report.cachedChannelRevocationIsImmediate, false);
  assert.equal(state.revokedCachedDelivery, true, 'The test must exercise the documented cached-channel limitation');
  assert.deepEqual(state.messages.map((message) => message.sender), [ids.clientA, ids.adminA, ids.adminA]);
  assertClean(state);
});

test('A hosted or mismatched client target fails before authentication or mutation', async () => {
  for (const changed of [
    (input) => { input.fixtureOrigin = 'https://unhpqrgbpxjozsiitiiq.supabase.co'; },
    (input) => { input.clientA.client.supabaseUrl = 'https://ywjlbiivyhedsephkhih.supabase.co'; },
    (input) => { input.fixtureOrigin += '/rest/v1'; },
    (input) => { input.fixtureOrigin = origin.replace('127.0.0.1', 'user:password@127.0.0.1'); },
  ]) {
    const { input, state } = fixture(); changed(input);
    await assert.rejects(verifyMessagingRealtime(input));
    assert.equal(state.calls.length, 0);
  }
});

test('Public or foreign channel access is a failed security check and still cleans up', async () => {
  for (const options of [{ publicAllowed: true }, { foreignAllowed: true }]) {
    const { input, state } = fixture(options);
    await assert.rejects(verifyMessagingRealtime(input), /public channel joined|unauthorized private channel joined/);
    assertClean(state);
  }
});

test('Subscription timeouts or transport errors cannot masquerade as authorization denials or expose credentials', async () => {
  for (const options of [{ denialTimeout: true }, { denialTransportError: true }]) {
    const { input, state } = fixture(options);
    await assert.rejects(verifyMessagingRealtime(input), (error) => {
      assert.match(error.message, /without a security result|without a confirmed authorization denial/);
      assert.doesNotMatch(error.message, /sb_secret|Transport failed/);
      return true;
    });
    assertClean(state);
  }
});

test('Missing database delivery is inconclusive and bounded, then leaves no live channels', async () => {
  const { input, state } = fixture({ dropDelivery: true });
  await assert.rejects(verifyMessagingRealtime(input), /Database broadcast delivery: timed out/);
  assertClean(state);
});

test('Joining alone does not authorize a delivery test before logical replication is ready', async () => {
  const { input, state } = fixture({ dropReadiness: true });
  await assert.rejects(verifyMessagingRealtime(input), /Realtime replication readiness: timed out/);
  assert.equal(state.messages.length, 0, 'No message is sent before replication readiness');
  assertClean(state);
});

test('An unrelated successful system event cannot substitute for replication readiness', async () => {
  const { input, state } = fixture({ unrelatedReadiness: true });
  await assert.rejects(verifyMessagingRealtime(input), /Realtime replication readiness: timed out/);
  assert.equal(state.messages.length, 0);
  assertClean(state);
});

test('A leaked body fails the payload boundary both before and after client revocation', async () => {
  for (const options of [{ leakBody: true }, { leakOnRevocation: true }]) {
    const { input, state } = fixture(options);
    await assert.rejects(verifyMessagingRealtime(input), /IDs-only payload boundary/);
    assertClean(state);
  }
});

test('Supabase generated broadcast UUID metadata is accepted without exposing content', async () => {
  const { input, state } = fixture({ transportId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
  assert.equal((await verifyMessagingRealtime(input)).authorizedPrivateDelivery, true);
  assertClean(state);
});

test('Transport metadata must be a UUID and cannot carry arbitrary data', async () => {
  for (const transportId of ['Private text', { body: 'Private body' }, null]) {
    const { input, state } = fixture({ transportId });
    await assert.rejects(verifyMessagingRealtime(input), /IDs-only payload boundary/);
    assertClean(state);
  }
});

test('Accepted, silently delivered, or timed out forgeries cannot produce a passing report', async () => {
  for (const options of [{ acceptForgery: true }, { deliverForgeryDespiteError: true }, { forgeryTimeout: true }]) {
    const { input, state } = fixture(options);
    await assert.rejects(verifyMessagingRealtime(input), /Restricted Broadcast was accepted|forged Broadcast reached/);
    assertClean(state);
  }
});

test('Revocation must deny both authoritative RPC history and direct RLS reads with the same existing token', async () => {
  for (const options of [{ revokedReadAllowed: true }, { revokedRowsAllowed: true }]) {
    const { input, state } = fixture(options);
    await assert.rejects(verifyMessagingRealtime(input), /revoked token could retrieve/);
    assertClean(state);
  }
});

test('A removal failure still attempts all channels, disconnects all clients, restores access, and reports cleanup failure', async () => {
  const { input, state } = fixture({ removeFailure: true });
  await assert.rejects(verifyMessagingRealtime(input), /Channel removal: operation failed/);
  assertClean(state);
});

test('A failed final disable is reported and does not prevent channel, socket, or allowlist cleanup', async () => {
  const { input, state } = fixture({ disableFailure: true });
  await assert.rejects(verifyMessagingRealtime(input), (error) => {
    assert.match(error.message, /Realtime cleanup failed: Disable local Realtime/);
    assert.doesNotMatch(error.message, /secret cleanup detail/);
    return true;
  });
  assert.equal(state.allowed.has(ids.clientA), true);
  assert.equal(state.channels.filter((channel) => !channel.removed).length, 0);
  assert.equal(state.calls.filter(([kind]) => kind === 'disconnect').length, 4);
});

test('Caller channels are rejected before any operation rather than being removed by this helper', async () => {
  const { input, state } = fixture();
  input.clientA.client.channel('existing-caller-channel', { config: { private: true } });
  await assert.rejects(verifyMessagingRealtime(input), /pre-existing channels/);
  assert.equal(state.calls.length, 0);
  assert.equal(state.channels[0].removed, false);
});
