import { randomUUID } from 'expo-crypto';
import { router } from 'expo-router';
import { AppState } from 'react-native';

import { supabase } from '@/lib/supabase';
import { isMessagingPermanent, messagingApi } from '@/services/messaging/api';
import { createMessagingCoordinator } from '@/services/messaging/coordinator';
import { clearMessageNavigation, getMessageNavigation, subscribeToMessagingChanged } from '@/services/messaging/events';
import { withMessagingWorkerLease } from '@/services/messaging/worker-lease';

export const messagingCoordinator = createMessagingCoordinator({
  api: messagingApi,
  openStorage: async () => (await import('@/services/messaging/storage')).openMessagingStorage(),
  hasRecovery: async (accountId) => (await import('@/services/messaging/markers')).hasPendingRecovery(accountId),
  hasData: async (accountId) => (await import('@/services/messaging/markers')).hasMessagingData(accountId),
  withWorkerLease: withMessagingWorkerLease,
  createId: randomUUID,
});

let started = false;
let navigating = false;
let activeAccount: string | null = null;
let navigationRetryAfter = 0;

async function applyNavigation() {
  const target = getMessageNavigation();
  const capability = messagingCoordinator.getCapability();
  const identity = messagingCoordinator.getIdentity();
  if (!target || navigating || Date.now() < navigationRetryAfter || !capability.enabled || capability.loading || identity.accountId !== target.accountId) return;
  navigating = true;
  try {
    const accountId = target.accountId;
    const isCurrent = () => messagingCoordinator.getIdentity() === identity && messagingCoordinator.getCapability().enabled
      && messagingCoordinator.getCapability().role === capability.role;
    await messagingApi.messages({ accountId, isCurrent }, target.conversationId);
    if (getMessageNavigation() !== target || !isCurrent()) return;
    clearMessageNavigation();
    const prefix = capability.role === 'admin' ? '/photographer/messages' : '/messages';
    router.push(`${prefix}/${target.conversationId}` as never);
  } catch (error) {
    if (getMessageNavigation() === target && isMessagingPermanent(error)) clearMessageNavigation();
    else navigationRetryAfter = Date.now() + 15_000;
  } finally {
    navigating = false;
    if (getMessageNavigation() && getMessageNavigation() !== target) {
      navigationRetryAfter = 0;
      void applyNavigation();
    }
  }
}

export function startMessaging() {
  if (started) return;
  started = true;
  if (!supabase) { messagingCoordinator.setAccount(null); return; }
  messagingCoordinator.setActive(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  supabase.auth.onAuthStateChange((event, session) => {
    const next = session?.user.id ?? null;
    const changed = activeAccount !== next;
    if (changed || event === 'SIGNED_OUT') {
      activeAccount = next;
      if (event === 'SIGNED_OUT' || (getMessageNavigation() && getMessageNavigation()?.accountId !== next)) clearMessageNavigation();
      messagingCoordinator.setAccount(next);
      if (next) setTimeout(() => { if (activeAccount === next) void messagingCoordinator.refreshCapability(); }, 0);
    }
  });
  AppState.addEventListener('change', (state) => messagingCoordinator.setActive(state === 'active'));
  // Events can originate inside Supabase's auth callback. Never read its session
  // synchronously there, and coalesce renders into one navigation attempt.
  let navigationTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleNavigation = () => {
    if (!navigationTimer) navigationTimer = setTimeout(() => { navigationTimer = undefined; void applyNavigation(); }, 0);
  };
  subscribeToMessagingChanged(() => { messagingCoordinator.invalidate(); scheduleNavigation(); });
  messagingCoordinator.subscribe(scheduleNavigation);
}
