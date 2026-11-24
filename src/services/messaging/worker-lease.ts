import type { MessagingScope } from '@/services/messaging/api';

// The coordinator already owns one native worker per active account.
export async function withMessagingWorkerLease(scope: MessagingScope, work: () => Promise<void>): Promise<void> {
  if (scope.isCurrent() && !scope.signal?.aborted) await work();
}
