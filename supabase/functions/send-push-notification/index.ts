// @ts-nocheck

type PushTokenRow = {
  expo_push_token: string;
  session_id: string;
};

type NotificationRow = {
  booking_id: string | null;
  id: string;
  message: string;
  title: string;
  user_id: string;
};

const corsHeaders = {
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-photosync-webhook-secret',
  'Access-Control-Allow-Origin': '*',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const webhookSecret = Deno.env.get('PUSH_WEBHOOK_SECRET');

  if (!supabaseUrl || !serviceRoleKey) {
    return json({ error: 'Supabase environment is not configured.' }, 500);
  }

  // A valid legacy database-webhook key can differ from the runtime's managed
  // service key. Verify mismatches with a service-role-only RPC; decoding JWT
  // claims alone is not authentication. A configured custom secret is exclusive.
  const authorized = webhookSecret
    ? req.headers.get('x-photosync-webhook-secret') === webhookSecret
    : await isTrustedServiceWebhook(req, supabaseUrl, serviceRoleKey);
  if (!authorized) {
    return json({ error: 'Unauthorized' }, 401);
  }

  try {
  const body = await req.json().catch(() => null);
  const notificationId = body?.notification_id ?? body?.record?.id;

  if (typeof notificationId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(notificationId)) {
    return json({ error: 'A valid notification_id is required.' }, 400);
  }

  const notificationResponse = await fetch(
    `${supabaseUrl}/rest/v1/notifications?id=eq.${encodeURIComponent(notificationId)}&select=id,user_id,booking_id,title,message`,
    {
      headers: restHeaders(serviceRoleKey),
    },
  );

  if (!notificationResponse.ok) {
    return json({ error: 'Notification lookup failed.' }, 503);
  }

  const notifications = (await notificationResponse.json()) as NotificationRow[];
  const notification = notifications[0];

  if (!notification) {
    return json({ error: 'Notification not found.' }, 404);
  }

  const tokensResponse = await fetch(
    `${supabaseUrl}/rest/v1/rpc/get_active_push_tokens_for_user`,
    {
      headers: restHeaders(serviceRoleKey),
      method: 'POST',
      body: JSON.stringify({ p_user_id: notification.user_id }),
    },
  );

  if (!tokensResponse.ok) {
    return json({ error: 'Push registration lookup failed.' }, 503);
  }

  const tokenRows = (await tokensResponse.json()) as PushTokenRow[];

  const messages = tokenRows.map(({ expo_push_token, session_id }) => ({
    body: notification.message,
    data: {
      bookingId: notification.booking_id,
      notificationId: notification.id,
      userId: notification.user_id,
      sessionId: session_id,
      url: getNotificationUrl(notification),
    },
    sound: 'default',
    title: notification.title,
    to: expo_push_token,
  }));

  if (!messages.length) {
    return json({ sent: 0 });
  }

  const expoResponse = await fetch('https://exp.host/--/api/v2/push/send', {
    body: JSON.stringify(messages),
    headers: {
      Accept: 'application/json',
      'Accept-encoding': 'gzip, deflate',
      'Content-Type': 'application/json',
    },
    method: 'POST',
  });

  const expoResult = await expoResponse.json().catch(() => null);

  if (!expoResponse.ok) {
    return json({ error: 'Expo push request failed.' }, 502);
  }

  return json({ result: expoResult, sent: messages.length });
  } catch {
    return json({ error: 'Push delivery temporarily unavailable.' }, 503);
  }
});

function getNotificationUrl(notification: NotificationRow) {
  const title = notification.title.toLowerCase();

  if (!notification.booking_id) {
    return '/notifications';
  }

  if (title.includes('new booking') || title.includes('cancel') || title.includes('rescheduled')) {
    return `/photographer/requests/${notification.booking_id}`;
  }

  return '/book';
}

function restHeaders(serviceRoleKey: string) {
  return {
    Authorization: `Bearer ${serviceRoleKey}`,
    apikey: serviceRoleKey,
    'Content-Type': 'application/json',
  };
}

async function isTrustedServiceWebhook(req: Request, supabaseUrl: string, serviceRoleKey: string) {
  const authorization = req.headers.get('authorization');
  if (authorization === `Bearer ${serviceRoleKey}`) {
    return true;
  }

  const candidate = authorization?.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/)?.[1];
  if (!candidate || candidate.length > 8192) {
    return false;
  }

  try {
    // Use the caller's credential in BOTH headers. Combining an untrusted
    // bearer with the runtime's privileged apikey could promote its privileges
    // during gateway header translation. The zero UUID cannot identify a user.
    const response = await fetch(`${supabaseUrl}/rest/v1/rpc/get_active_push_tokens_for_user`, {
      headers: restHeaders(candidate),
      method: 'POST',
      body: JSON.stringify({ p_user_id: '00000000-0000-0000-0000-000000000000' }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      return false;
    }
    const rows = await response.json();
    return Array.isArray(rows) && rows.length === 0;
  } catch {
    return false;
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
    status,
  });
}
