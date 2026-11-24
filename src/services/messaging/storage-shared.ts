import { MESSAGE_MAX_LENGTH, type MessagingMessage, type MessagingPendingMessage } from '@/types/messaging';
import { validateId } from './marker-keys';

export { dataMarkerKey, recoveryMarkerKey, validateId } from './marker-keys';

export const MESSAGE_CACHE_LIMIT = 5000;
export const MESSAGING_DATABASE_VERSION = 1;

export function validateMessage(message: MessagingMessage) {
  validateId(message.id);
  validateId(message.conversationId);
  validateId(message.senderId);
  validateId(message.clientSendId);
  if (!Number.isSafeInteger(message.sequence) || message.sequence < 1) throw new Error('Invalid message sequence.');
  validateBody(message.body);
}

export function validateBody(body: string) {
  if (typeof body !== 'string' || !body.trim() || body.length > MESSAGE_MAX_LENGTH) {
    throw new Error(`Messages must contain between 1 and ${MESSAGE_MAX_LENGTH} characters.`);
  }
}

export function validatePending(message: MessagingPendingMessage) {
  validateId(message.accountId);
  validateId(message.conversationId);
  validateId(message.clientSendId);
  validateBody(message.body);
  if (!['queued', 'sending', 'failed'].includes(message.status) || !Number.isSafeInteger(message.attempts) || message.attempts < 0) {
    throw new Error('Invalid pending message state.');
  }
}

export function assertPendingIdentity(previous: MessagingPendingMessage | undefined, next: MessagingPendingMessage) {
  if (previous && (previous.body !== next.body || previous.conversationId !== next.conversationId || previous.bookingId !== next.bookingId)) {
    throw new Error('An existing send identifier cannot be reused for different content.');
  }
}

export function assertAcknowledgment(accountId: string, sendId: string, message: MessagingMessage, pending?: MessagingPendingMessage) {
  validateMessage(message);
  if (message.senderId !== accountId || message.clientSendId !== sendId ||
    (pending && (pending.body !== message.body || pending.conversationId !== message.conversationId || pending.bookingId !== message.bookingId))) {
    throw new Error('The message acknowledgment does not match the queued message.');
  }
}

// All handles in this JS runtime share ordering. Failed writes never poison later cleanup.
export function createSerialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.then(work);
    tail = result.catch(() => undefined);
    return result;
  };
}

const revisions = new Map<string, number>();

export class StorageFence {
  private closed = false;
  private revoked = new Set<string>();
  private revisions = new Map<string, number>();

  capture(accountId: string) {
    validateId(accountId);
    const revision = revisions.get(accountId) ?? 0;
    if (!this.revisions.has(accountId)) this.revisions.set(accountId, revision);
    this.check(accountId, revision);
    return revision;
  }

  check(accountId: string, revision: number) {
    if (this.closed || this.revoked.has(accountId) || revision !== (revisions.get(accountId) ?? 0) || revision !== this.revisions.get(accountId)) {
      throw new Error('This messaging storage session has ended.');
    }
  }

  revoke(accountId: string) {
    validateId(accountId);
    this.revoked.add(accountId);
    revisions.set(accountId, (revisions.get(accountId) ?? 0) + 1);
  }

  close() { this.closed = true; }
}
