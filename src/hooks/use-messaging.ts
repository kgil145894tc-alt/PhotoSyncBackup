import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useSyncExternalStore } from 'react';

import { EMPTY_MESSAGING_THREAD } from '@/services/messaging/coordinator';
import { messagingCoordinator as store, startMessaging } from '@/services/messaging/runtime';

export function openClientMessagingConversation(bookingId?: string) { return store.openClientConversation(bookingId); }

export function refreshMessagingCapability() { void store.refreshCapability(); }

export function useMessagingCapability() {
  useEffect(() => { startMessaging(); }, []);
  return useSyncExternalStore(store.subscribe, store.getCapability, store.getCapability);
}
export function useMessagingIdentity() { return useSyncExternalStore(store.subscribe, store.getIdentity, store.getIdentity); }
export function useMessagingUnreadCount() { return useSyncExternalStore(store.subscribe, store.getUnreadCount, store.getUnreadCount); }
export function useMessagingPendingCount() { return useSyncExternalStore(store.subscribe, store.getPendingCount, store.getPendingCount); }
export function useMessagingRecoveryHint() { return useSyncExternalStore(store.subscribe, store.getRecoveryHint, store.getRecoveryHint); }

export function useMessagingInbox() {
  const capability = useMessagingCapability();
  const snapshot = useSyncExternalStore(store.subscribe, store.getInbox, store.getInbox);
  useFocusEffect(useCallback(() => {
    if (!capability.enabled || capability.loading) return;
    return store.focusInbox();
  }, [capability.enabled, capability.loading]));
  return { ...snapshot, refresh: useCallback(() => { void store.refreshCapability().then(() => store.refreshInbox()); }, []),
    loadMore: useCallback(() => { void store.refreshInbox(true); }, []),
    openClientConversation: store.openClientConversation };
}

export function useMessagingConversation(conversationId: string, bookingId?: string) {
  const capability = useMessagingCapability();
  const snapshot = useSyncExternalStore(store.subscribe,
    useCallback(() => store.getThread(conversationId), [conversationId]), () => EMPTY_MESSAGING_THREAD);
  useFocusEffect(useCallback(() => {
    if (!capability.enabled || capability.loading || !conversationId) return;
    return store.focusConversation(conversationId);
  }, [capability.enabled, capability.loading, conversationId]));
  return { ...snapshot, canSend: capability.enabled && !capability.loading && snapshot.draftLoaded && !snapshot.storageError,
    saveDraft: useCallback((text: string) => store.saveDraft(conversationId, text), [conversationId]),
    send: useCallback((body: string) => store.send(conversationId, body, bookingId), [conversationId, bookingId]),
    retry: useCallback((id: string) => { void store.retry(id); }, []),
    acknowledgeVisible: useCallback((sequence: number) => store.acknowledgeVisible(conversationId, sequence), [conversationId]),
    loadMore: useCallback(() => { void store.refreshThread(conversationId, true); }, [conversationId]),
    refresh: useCallback(() => { void store.refreshCapability().then(() => store.refreshThread(conversationId)); }, [conversationId]),
  };
}
