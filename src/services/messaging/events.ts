const listeners = new Set<() => void>();
let navigation: { accountId: string; conversationId: string } | null = null;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const receivedIds = new Set<string>();
const tappedIds = new Set<string>();

export function emitMessagingChanged() { listeners.forEach((listener) => listener()); }
export function subscribeToMessagingChanged(listener: () => void) {
  listeners.add(listener); return () => { listeners.delete(listener); };
}
export function acceptMessageNotification(data: Record<string, unknown>, accountId: string | null, navigate: boolean): boolean {
  if (data.kind !== 'message') return false;
  if (typeof data.userId !== 'string' || !uuid.test(data.userId) || (accountId && data.userId !== accountId)
    || (!accountId && !navigate) || typeof data.conversationId !== 'string' || !uuid.test(data.conversationId)
    || typeof data.messageId !== 'string' || !uuid.test(data.messageId)) return true;
  const seen = navigate ? tappedIds : receivedIds;
  const key = `${data.userId}:${data.messageId}`;
  if (seen.has(key)) return true;
  seen.add(key);
  if (seen.size > 128) seen.delete(seen.values().next().value!);
  // A cold-start tap can arrive before auth restoration. The runtime keeps
  // this intent only if the restored identity matches and verifies server access.
  if (navigate) navigation = { accountId: data.userId, conversationId: data.conversationId };
  emitMessagingChanged(); return true;
}
export function getMessageNavigation() { return navigation; }
export function clearMessageNavigation() { navigation = null; }
