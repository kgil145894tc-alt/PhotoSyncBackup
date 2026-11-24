// Deno Edge Function; independent of booking alerts and notification rows.
// @ts-nocheck
type Delivery = {
  token: string;
  session_id: string;
  state: 'retry' | 'accepted' | 'complete' | 'failed';
  ticket_id?: string;
  error_code?: string;
};
type Job = { id: string; claim_id: string; phase: 'send' | 'receipt'; deliveries: Delivery[] };

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json' },
});
const transientErrors = new Set(['MessageRateExceeded', 'ExpoServerError', 'ProviderError']);

Deno.serve(async (request) => {
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  const secret = Deno.env.get('MESSAGE_PUSH_WORKER_SECRET');
  // Fail closed: a missing secret must never create a publicly callable worker.
  if (!secret || request.headers.get('x-photosync-message-worker-secret') !== secret) {
    return json({ error: 'Unauthorized.' }, 401);
  }
  const base = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!base || !key) return json({ error: 'Worker configuration is unavailable.' }, 503);
  const headers = { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' };
  async function rpc(name: string, args: Record<string, unknown> = {}) {
    const response = await fetch(`${base}/rest/v1/rpc/${name}`, {
      method: 'POST', headers, body: JSON.stringify(args), signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error('DatabaseRequestFailed');
    return response.json();
  }
  async function expo(endpoint: string, body: unknown) {
    const token = Deno.env.get('EXPO_ACCESS_TOKEN');
    const response = await fetch(`https://exp.host/--/api/v2/push/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(response.status === 429 || response.status >= 500 ? 'ProviderTemporaryFailure' : 'ProviderRejectedRequest');
    const result = await response.json();
    if (!result?.data || result.errors?.length) throw new Error('ProviderInvalidResponse');
    return result.data;
  }
  let claimed = 0;
  let completed = 0;
  try {
    // One job per invocation bounds work and provider traffic. A scheduled trusted
    // caller can run this frequently; concurrency is coordinated by SQL leases.
    const jobs: Job[] = await rpc('claim_messaging_push_jobs', { p_limit: 1 });
    for (const job of jobs) {
      claimed++;
      const claim = { p_job_id: job.id, p_claim_id: job.claim_id };
      const finish = (outcome: string, errorCode: string | null = null) => rpc('finish_messaging_push_job', {
        ...claim, p_outcome: outcome, p_error_code: errorCode,
      });
      const checkpoint = async (deliveries: Delivery[]) => {
        if (!await rpc('checkpoint_messaging_push_job', { ...claim, p_deliveries: deliveries })) throw new Error('LeaseLost');
      };
      try {
        const context = await rpc('get_messaging_push_context', claim);
        if (!context) continue; // Another worker now owns this lease.
        if (!context.enabled) { await finish('pause'); continue; }
        if (!context.allowed || !['client', 'admin'].includes(context.role)) { await finish('skip', 'RecipientUnavailable'); continue; }
        let deliveries = Array.isArray(job.deliveries) ? job.deliveries : [];
        if (job.phase === 'send') {
          const tokens: { expo_push_token: string; session_id: string }[] = await rpc('get_active_push_tokens_for_user', { p_user_id: context.user_id });
          const active = new Set(tokens.filter((row) => row.session_id).map((row) => `${row.expo_push_token}:${row.session_id}`));
          if (deliveries.length === 0) {
            if (tokens.length > 1000) throw new Error('DeviceLimitExceeded');
            deliveries = tokens.filter((row) => row.session_id).map((row) => ({ token: row.expo_push_token, session_id: row.session_id, state: 'retry' }));
          }
          deliveries = deliveries.map((delivery) => delivery.state === 'retry' && !active.has(`${delivery.token}:${delivery.session_id}`)
            ? { ...delivery, state: 'failed', error_code: 'SessionEnded' } : delivery);
          // Persist device intent before contacting Expo; retries use this snapshot.
          await checkpoint(deliveries);
          const pending = deliveries.filter((delivery) => delivery.state === 'retry');
          // At most 100 devices per invocation. Remaining devices are durable
          // retry work, and already accepted devices are never sent again.
          const batch = pending.slice(0, 100);
          if (batch.length) {
            // Recheck flags/recipient immediately before contacting the provider.
            const current = await rpc('get_messaging_push_context', claim);
            if (!current?.enabled) { await finish('pause'); continue; }
            if (!current.allowed) { await finish('skip', 'RecipientUnavailable'); continue; }
            const tickets = await expo('send', batch.map((delivery) => ({
              to: delivery.token, title: 'PhotoSync', body: 'You have a new message.', sound: 'default',
              data: {
                kind: 'message', conversationId: current.conversation_id, messageId: current.message_id,
                userId: current.user_id, sessionId: delivery.session_id,
                url: `${current.role === 'admin' ? '/photographer' : ''}/messages/${current.conversation_id}`,
              },
            })));
            if (!Array.isArray(tickets) || tickets.length !== batch.length) throw new Error('ProviderInvalidResponse');
            batch.forEach((delivery, index) => {
              const ticket = tickets[index];
              if (ticket.status === 'ok' && typeof ticket.id === 'string' && ticket.id) {
                delivery.state = 'accepted'; delivery.ticket_id = ticket.id; delete delivery.error_code;
              } else {
                const code = typeof ticket.details?.error === 'string' ? ticket.details.error : 'ProviderInvalidTicket';
                delivery.error_code = code;
                delivery.state = transientErrors.has(code) ? 'retry' : 'failed';
              }
            });
            await checkpoint(deliveries);
          }
          const pendingRetry = deliveries.some((delivery) => delivery.state === 'retry');
          const retryFailure = deliveries.some((delivery) => delivery.state === 'retry' && delivery.error_code);
          await finish(pendingRetry ? (retryFailure ? 'retry' : 'continue') : 'sent', retryFailure ? 'ProviderRetryRequired' : null);
        } else {
          const pending = deliveries.filter((delivery) => delivery.state === 'accepted' && delivery.ticket_id);
          if (!pending.length) { await finish('complete'); completed++; continue; }
          const receipts = await expo('getReceipts', { ids: pending.map((delivery) => delivery.ticket_id) });
          if (typeof receipts !== 'object' || Array.isArray(receipts)) throw new Error('ProviderInvalidResponse');
          for (const delivery of pending) {
            const receipt = receipts[delivery.ticket_id!];
            if (!receipt) continue;
            if (receipt.status === 'ok') delivery.state = 'complete';
            else if (receipt.status === 'error') {
              delivery.state = 'failed'; delivery.error_code = receipt.details?.error ?? 'ProviderReceiptError';
            }
          }
          await checkpoint(deliveries);
          const outstanding = deliveries.some((delivery) => delivery.state === 'accepted');
          await finish(outstanding ? 'retry' : 'complete', outstanding ? 'ReceiptPending' : null);
          if (!outstanding) completed++;
        }
      } catch (error) {
        // Codes only; never log bodies, tokens, service keys, or drafts.
        const code = error instanceof Error && /^[A-Za-z]+$/.test(error.message) ? error.message : 'WorkerTemporaryFailure';
        if (code !== 'LeaseLost') await finish(code === 'ProviderRejectedRequest' ? 'sent' : code === 'DeviceLimitExceeded' ? 'skip' : 'retry', code);
      }
    }
    return json({ claimed, completed });
  } catch {
    // If a database checkpoint/finish fails, the durable lease expires and a
    // future invocation resumes. Ambiguous provider timeouts can duplicate an
    // alert; the app deduplicates message IDs, never message persistence.
    return json({ error: 'Messaging worker temporarily unavailable.' }, 503);
  }
});
