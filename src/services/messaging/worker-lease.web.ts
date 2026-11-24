import type { MessagingScope } from '@/services/messaging/api';

export async function withMessagingWorkerLease(scope: MessagingScope, work: () => Promise<void>): Promise<void> {
  const current = () => scope.isCurrent() && !scope.signal?.aborted;
  if (!current()) return;
  // Browser globals are only consulted when work is requested, never in static rendering.
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) {
    // Older browsers may run competing workers. Stable send IDs provide server
    // idempotency; durable storage generations still fence shared logout.
    if (current()) await work();
    return;
  }
  await locks.request(`photosync-messaging-worker-v1:${encodeURIComponent(scope.accountId)}`, { ifAvailable: true }, async (lock) => {
    // ifAvailable declines immediately: retry scheduling belongs to the coordinator.
    // A signal option cannot be combined with ifAvailable, so recheck the scope.
    if (lock && current()) await work();
  });
}
