import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Platform, View } from 'react-native';

import { openClientMessagingConversation, useMessagingCapability, useMessagingIdentity } from '@/hooks/use-messaging';
import { ClientThreadFrame, ConversationContent, firstParam, Notice, validId } from './messaging-screen';
import { messagingStyles as styles } from './messaging.styles';

type ConversationRequest = { conversationId?: string; bookingId?: string };
const ClientMessagesContext = createContext<(request?: ConversationRequest) => void>(() => {});

export function useOpenClientMessages() {
  return useContext(ClientMessagesContext);
}

export function ClientMessagesProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<ConversationRequest | null>(null);
  const open = useCallback((next: ConversationRequest = {}) => setRequest((current) => current ?? next), []);
  const close = useCallback(() => setRequest(null), []);

  useEffect(() => {
    if (!request || Platform.OS !== 'web' || typeof document === 'undefined') return;
    const body = document.body;
    const overflow = body.style.overflow;
    body.style.overflow = 'hidden';
    return () => { body.style.overflow = overflow; };
  }, [request]);

  return (
    <ClientMessagesContext.Provider value={open}>
      {children}
      {request ? (
        <Modal transparent visible animationType="none" onRequestClose={close}>
          <ClientThreadFrame onClose={close}>
            <ClientConversationRequest request={request} />
          </ClientThreadFrame>
        </Modal>
      ) : null}
    </ClientMessagesContext.Provider>
  );
}

function ClientConversationRequest({ request }: { request: ConversationRequest }) {
  const capability = useMessagingCapability();
  const identity = useMessagingIdentity();
  if (capability.loading) return <ConversationLoading />;
  if (!capability.enabled || capability.role !== 'client' || !identity.accountId) {
    return <View style={styles.toolbar}><Notice text={capability.error || 'Messaging is unavailable for this account.'} /></View>;
  }
  if ((request.conversationId && !validId(request.conversationId)) || (request.bookingId && !validId(request.bookingId))) {
    return <View style={styles.toolbar}><Notice text="This conversation link is invalid." /></View>;
  }
  return <ResolvedClientConversation key={identity.accountId} request={request} accountId={identity.accountId} />;
}

function ResolvedClientConversation({ request, accountId }: { request: ConversationRequest; accountId: string }) {
  const { bookingId } = request;
  const [conversationId, setConversationId] = useState(request.conversationId);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (request.conversationId) return;
    let current = true;
    void openClientMessagingConversation(bookingId).then((id) => {
      if (!current) return;
      if (id) setConversationId(id);
      else setFailed(true);
    }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [request.conversationId, bookingId, attempt]);

  if (conversationId) {
    return <ConversationContent role="client" accountId={accountId} conversationId={conversationId} bookingId={bookingId} />;
  }
  if (failed) {
    return <View style={styles.toolbar}>
      <Notice text="Could not open the studio conversation. Please try again." onRetry={() => {
        setFailed(false);
        setAttempt((value) => value + 1);
      }} />
    </View>;
  }
  return <ConversationLoading />;
}

function ConversationLoading() {
  return <View style={styles.empty}><ActivityIndicator accessibilityLabel="Opening conversation" color="#142C4C" /></View>;
}

export function ClientMessageLink() {
  const { id, bookingId } = useLocalSearchParams<{ id?: string | string[]; bookingId?: string | string[] }>();
  const open = useOpenClientMessages();
  const handled = useRef(false);
  useFocusEffect(useCallback(() => {
    if (handled.current) return;
    handled.current = true;
    open({ conversationId: firstParam(id), bookingId: firstParam(bookingId) });
    if (router.canGoBack()) router.back();
    else router.replace('/home');
  }, [open, id, bookingId]));
  return null;
}
