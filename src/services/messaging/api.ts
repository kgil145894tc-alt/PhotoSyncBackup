import { supabase } from '@/lib/supabase';
import { MESSAGE_PAGE_SIZE, type MessagingCapability, type MessagingConversation, type MessagingMessage, type MessagingPage, type MessagingPendingMessage } from '@/types/messaging';

export type MessagingScope = { accountId: string; isCurrent: () => boolean; signal?: AbortSignal };
export type MessagingApi = {
  capability: (scope: MessagingScope) => Promise<MessagingCapability>;
  inbox: (scope: MessagingScope, cursor?: string | null) => Promise<MessagingPage<MessagingConversation>>;
  openConversation: (scope: MessagingScope, bookingId?: string) => Promise<string>;
  messages: (scope: MessagingScope, conversationId: string, before?: number, after?: number) => Promise<MessagingPage<MessagingMessage>>;
  send: (scope: MessagingScope, message: MessagingPendingMessage) => Promise<MessagingMessage>;
  markRead: (scope: MessagingScope, conversationId: string, sequence: number) => Promise<void>;
  unreadCount: (scope: MessagingScope) => Promise<number>;
  subscribe: (scope: MessagingScope, topic: string, changed: () => void) => () => void;
};

export class MessagingError extends Error {
  constructor(message: string, public readonly permanent = false, public readonly denied = false) { super(message); }
}

export function isMessagingDenied(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'denied' in error && error.denied === true;
}

export function isMessagingPermanent(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'permanent' in error && error.permanent === true;
}

type Row = Record<string, unknown>;
function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MessagingError('The server returned invalid messaging data.', true);
  return value as Row;
}
function string(value: unknown): string {
  if (typeof value !== 'string') throw new MessagingError('The server returned invalid messaging data.', true);
  return value;
}
function nullableString(value: unknown): string | null { return value == null ? null : string(value); }
function sequence(value: unknown): number {
  const number = Number(value);
  if ((typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) || !Number.isSafeInteger(number) || number < 0) throw new MessagingError('The server returned an invalid message position.', true);
  return number;
}
export function parseMessagingMessage(value: unknown): MessagingMessage {
  const item = row(value);
  if (sequence(item.sequence) < 1) throw new MessagingError('The server returned an invalid message position.', true);
  return { id: string(item.id), conversationId: string(item.conversation_id), senderId: string(item.sender_id),
    clientSendId: string(item.client_send_id), sequence: sequence(item.sequence), body: string(item.body),
    createdAt: string(item.created_at), bookingId: nullableString(item.booking_id) };
}
function parseConversation(value: unknown): MessagingConversation {
  const item = row(value);
  return { id: string(item.id), clientId: string(item.client_id), title: string(item.title),
    lastMessagePreview: nullableString(item.last_message_preview), lastMessageAt: nullableString(item.last_message_at),
    latestSequence: sequence(item.latest_sequence), unreadCount: sequence(item.unread_count) };
}
function parsePage<T>(value: unknown, parse: (item: unknown) => T): MessagingPage<T> {
  const page = row(value);
  if (!Array.isArray(page.items) || page.items.length > MESSAGE_PAGE_SIZE || typeof page.has_more !== 'boolean') {
    throw new MessagingError('The server returned an invalid message page.', true);
  }
  const nextCursor = nullableString(page.next_cursor);
  if (page.has_more && !nextCursor) throw new MessagingError('The message page did not advance.', true);
  return { items: page.items.map(parse), hasMore: page.has_more, nextCursor };
}

async function rpc(name: string, args: Row, scope: MessagingScope): Promise<unknown> {
  if (!supabase || !scope.isCurrent() || scope.signal?.aborted) throw new MessagingError('Please sign in again to use messages.', true, true);
  const { data, error } = await supabase.auth.getSession();
  if (!scope.isCurrent() || scope.signal?.aborted || error || data.session?.user.id !== scope.accountId) {
    throw new MessagingError('Your account changed. Please reopen messages.', true, true);
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (scope.signal?.aborted) abort();
  scope.signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const result = await supabase.rpc(name, args).setHeader('Authorization', `Bearer ${data.session.access_token}`).abortSignal(controller.signal);
    if (!scope.isCurrent() || controller.signal.aborted) throw new MessagingError('Your account changed or the request timed out. Please retry.', !scope.isCurrent(), !scope.isCurrent());
    if (result.error) {
      const code = result.error.code;
      const denied = ['42501', 'PGRST301', 'PGRST302'].includes(code) || /messaging (?:is )?disabled|access denied|not authorized/i.test(result.error.message);
      const permanent = denied || ['22023', '23503', '23514'].includes(code);
      throw new MessagingError(denied ? 'Messaging is unavailable for this account.'
        : permanent ? result.error.message : 'Messages could not sync. Check your connection and try again.', permanent, denied);
    }
    return result.data;
  } finally { clearTimeout(timeout); scope.signal?.removeEventListener('abort', abort); }
}

export const messagingApi: MessagingApi = {
  async capability(scope) {
    const item = row(await rpc('get_my_messaging_capability', {}, scope));
    const role = item.role;
    if ((role !== 'client' && role !== 'admin') || item.user_id !== scope.accountId || item.schema_version !== 1) {
      throw new MessagingError('Messaging is not available in this version.', true, true);
    }
    return { userId: scope.accountId, role, schemaVersion: 1, enabled: item.enabled === true,
      realtimeEnabled: item.enabled === true && item.realtime_enabled === true,
      pushEnabled: item.enabled === true && item.push_enabled === true };
  },
  async inbox(scope, cursor) {
    return parsePage(await rpc('get_my_messaging_inbox', { p_limit: MESSAGE_PAGE_SIZE, p_cursor: cursor ?? null }, scope), parseConversation);
  },
  async openConversation(scope, bookingId) {
    return string(await rpc('get_or_create_my_conversation', { p_booking_id: bookingId ?? null }, scope));
  },
  async messages(scope, conversationId, before, after) {
    const page = parsePage(await rpc('get_messaging_messages', { p_conversation_id: conversationId, p_limit: MESSAGE_PAGE_SIZE,
      p_before_sequence: before ?? null, p_after_sequence: after ?? null }, scope), parseMessagingMessage);
    if (page.items.some((item) => item.conversationId !== conversationId)) throw new MessagingError('Invalid conversation response.', true, true);
    return page;
  },
  async send(scope, pending) {
    if (pending.accountId !== scope.accountId) throw new MessagingError('The message belongs to a different account.', true, true);
    const message = parseMessagingMessage(await rpc('send_messaging_message', { p_conversation_id: pending.conversationId,
      p_client_send_id: pending.clientSendId, p_body: pending.body, p_booking_id: pending.bookingId }, scope));
    if (message.senderId !== scope.accountId || message.conversationId !== pending.conversationId || message.clientSendId !== pending.clientSendId
      || message.body !== pending.body || message.bookingId !== pending.bookingId) {
      throw new MessagingError('The server could not confirm this message.', true, true);
    }
    return message;
  },
  async markRead(scope, conversationId, position) {
    await rpc('mark_messaging_read', { p_conversation_id: conversationId, p_sequence: position }, scope);
  },
  async unreadCount(scope) { return sequence(await rpc('get_my_messaging_unread_count', {}, scope)); },
  subscribe(scope, topic, changed) {
    const client = supabase;
    if (!client || !scope.isCurrent()) return () => {};
    let active = true;
    const channel = client.channel(topic, { config: { private: true } })
      .on('broadcast', { event: 'changed' }, () => { if (active && scope.isCurrent()) changed(); })
      .subscribe((status) => { if (status === 'SUBSCRIBED' && active && scope.isCurrent()) changed(); });
    return () => { active = false; void client.removeChannel(channel); };
  },
};
