import { type UserRole } from '@/types/auth';

export const MESSAGE_PAGE_SIZE = 30;
export const MESSAGE_MAX_LENGTH = 2000;
export const MESSAGE_OUTBOX_LIMIT = 100;

export type MessagingCapability = {
  enabled: boolean;
  realtimeEnabled: boolean;
  pushEnabled: boolean;
  role: UserRole;
  userId: string;
  schemaVersion: number;
};

export type MessagingConversation = {
  id: string;
  clientId: string;
  title: string;
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  latestSequence: number;
  unreadCount: number;
};

export type MessagingMessage = {
  id: string;
  conversationId: string;
  senderId: string;
  clientSendId: string;
  sequence: number;
  body: string;
  createdAt: string;
  bookingId: string | null;
};

export type MessagingPendingMessage = {
  accountId: string;
  conversationId: string;
  clientSendId: string;
  body: string;
  bookingId: string | null;
  createdAt: string;
  attempts: number;
  status: 'queued' | 'sending' | 'failed';
  error?: string;
};

export type MessagingDisplayMessage = MessagingMessage & {
  delivery: 'sent' | 'queued' | 'sending' | 'failed';
  error?: string;
};

export type MessagingPage<T> = { items: T[]; hasMore: boolean; nextCursor: string | null };

export type MessagingStorage = {
  loadMessages: (accountId: string, conversationId: string, before?: number) => Promise<MessagingMessage[]>;
  mergeMessages: (accountId: string, messages: MessagingMessage[], cursor?: { conversationId: string; sequence: number; contiguous: boolean }) => Promise<void>;
  loadCursor: (accountId: string, conversationId: string) => Promise<{ sequence: number; contiguous: boolean } | null>;
  loadOutbox: (accountId: string) => Promise<MessagingPendingMessage[]>;
  putPending: (message: MessagingPendingMessage) => Promise<void>;
  acknowledge: (accountId: string, clientSendId: string, message: MessagingMessage) => Promise<void>;
  loadDraft: (accountId: string, conversationId: string) => Promise<string>;
  saveDraft: (accountId: string, conversationId: string, draft: string) => Promise<void>;
  clearAccount: (accountId: string) => Promise<void>;
  close: () => Promise<void>;
};
