import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { memo, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, Pressable, Text, TextInput, View, type ViewToken,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  refreshMessagingCapability, useMessagingCapability, useMessagingConversation, useMessagingIdentity, useMessagingInbox,
} from '@/hooks/use-messaging';
import { type UserRole } from '@/types/auth';
import { MESSAGE_MAX_LENGTH, type MessagingConversation, type MessagingDisplayMessage } from '@/types/messaging';
import { AdminMessagingInbox } from './admin-messaging-inbox';
import { adminThreadStyles as adminStyles, messagingStyles as styles } from './messaging.styles';

const validId = (value: string | undefined) => Boolean(value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value));
const firstParam = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;
const messageViewabilityConfig = { itemVisiblePercentThreshold: 60, minimumViewTime: 300 };

function closeMessages(role: UserRole) {
  if (router.canGoBack()) router.back();
  else router.replace(role === 'admin' ? '/photographer/profile' : '/profile');
}

function MessagingFrame({ role, title, subtitle, children }: { role: UserRole; title: string; subtitle?: string; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} enabled={Platform.OS !== 'web'}>
    <StatusBar style="light" />
    <View style={[styles.header, { paddingTop: insets.top }]}><View style={styles.headerInner}>
      <View style={styles.headerRow}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => closeMessages(role)} style={({ pressed }) => [styles.back, pressed && styles.pressed]}>
          <Text accessible={false} style={styles.backText}>‹</Text>
        </Pressable>
        <Text accessibilityRole="header" style={styles.headerTitle}>{title}</Text>
      </View>
      {subtitle ? <Text style={styles.headerSubtitle}>{subtitle}</Text> : null}
    </View></View>
    <View style={[styles.surface, { paddingBottom: insets.bottom }]}>{children}</View>
  </KeyboardAvoidingView>;
}

function Unavailable({ role, loading, error }: { role: UserRole; loading?: boolean; error?: string | null }) {
  return <MessagingFrame role={role} title="Messages"><View style={styles.empty}>
    {loading ? <ActivityIndicator accessibilityLabel="Checking messaging availability" color="#142C4C" /> : <>
      <Text style={styles.title}>Messaging is unavailable</Text>
      <Text accessibilityRole={error ? 'alert' : undefined} style={[styles.body, styles.emptyText]}>{error || 'Messaging is not enabled for this account yet.'}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Check messaging availability" onPress={refreshMessagingCapability} style={styles.secondary}>
        <Text style={styles.secondaryText}>Try again</Text>
      </Pressable>
    </>}
  </View></MessagingFrame>;
}

export function MessagingInboxScreen({ role }: { role: UserRole }) {
  const capability = useMessagingCapability();
  const identity = useMessagingIdentity();
  const params = useLocalSearchParams<{ bookingId?: string | string[] }>();
  if (!capability.enabled || capability.role !== role || !identity.accountId) {
    return <Unavailable role={role} loading={capability.loading} error={capability.error} />;
  }
  const bookingId = firstParam(params.bookingId);
  if (bookingId && !validId(bookingId)) return <Unavailable role={role} error="This booking link is invalid." />;
  return <InboxContent key={identity.accountId} role={role} bookingId={bookingId} />;
}

function InboxContent({ role, bookingId }: { role: UserRole; bookingId?: string }) {
  const inbox = useMessagingInbox();
  const opening = useRef(false);
  const alive = useRef(false);
  const focusVersion = useRef(0);
  const [isOpening, setIsOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  useFocusEffect(useCallback(() => {
    focusVersion.current++;
    alive.current = true;
    setIsOpening(opening.current);
    return () => { alive.current = false; focusVersion.current++; };
  }, []));
  // Session-scoped hooks suppress late results; the local flag also blocks repeat taps.
  const openConversation = useCallback((id: string) => {
    router.push({ pathname: role === 'admin' ? '/photographer/messages/[id]' : '/messages/[id]', params: { id, ...(bookingId ? { bookingId } : {}) } });
  }, [role, bookingId]);
  async function openStudio() {
    if (opening.current) return;
    opening.current = true;
    const capturedFocus = focusVersion.current;
    setIsOpening(true); setOpenError(null);
    try {
      const id = await inbox.openClientConversation(bookingId);
      if (alive.current && capturedFocus === focusVersion.current && id) openConversation(id);
      else if (alive.current && capturedFocus === focusVersion.current) setOpenError('Could not open the studio conversation. Please try again.');
    } catch {
      if (alive.current && capturedFocus === focusVersion.current) setOpenError('Could not open the studio conversation. Please try again.');
    } finally {
      opening.current = false;
      if (alive.current) setIsOpening(false);
    }
  }
  const renderConversation = useCallback(({ item }: { item: MessagingConversation }) => <ConversationRow item={item} onOpen={openConversation} />, [openConversation]);
  if (role === 'admin') return <AdminMessagingInbox inbox={inbox} onOpen={openConversation} onBack={() => closeMessages(role)} />;
  return <MessagingFrame role={role} title="Messages" subtitle="Your conversation with the studio.">
    <FlatList style={[styles.list, styles.bounded]} contentContainerStyle={styles.inboxContent} data={inbox.items}
      keyExtractor={conversationKey} renderItem={renderConversation} initialNumToRender={12} maxToRenderPerBatch={10} windowSize={7}
      refreshing={!inbox.isLoading && inbox.isRefreshing} onRefresh={inbox.refresh}
      ListHeaderComponent={<View style={{ gap: 10 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={bookingId ? 'Message studio about this booking' : 'Message studio'} disabled={isOpening}
          onPress={() => { void openStudio(); }} style={({ pressed }) => [styles.primary, isOpening && styles.disabled, pressed && styles.pressed]}>
          <Text style={styles.primaryText}>{isOpening ? 'Opening conversation…' : bookingId ? 'Message studio about this booking' : 'Message studio'}</Text>
        </Pressable>
        {inbox.error || openError ? <Notice text={openError || inbox.error!} onRetry={inbox.refresh} /> : null}
      </View>}
      ListEmptyComponent={<EmptyState loading={inbox.isLoading} error={inbox.error} title="No conversations yet" description="Tap Message studio to ask your first question." />}
      ListFooterComponent={inbox.hasMore ? <Pressable accessibilityRole="button" disabled={inbox.isRefreshing} onPress={inbox.loadMore} style={styles.secondary}>
        <Text style={styles.secondaryText}>Load more conversations</Text>
      </Pressable> : null}
    />
  </MessagingFrame>;
}

const conversationKey = (item: MessagingConversation) => item.id;
const ConversationRow = memo(function ConversationRow({ item, onOpen }: { item: MessagingConversation; onOpen: (id: string) => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={`${item.title}${item.unreadCount > 0 ? `, ${item.unreadCount} unread` : ''}`}
    onPress={() => onOpen(item.id)} style={({ pressed }) => [styles.card, item.unreadCount > 0 && styles.unreadCard, pressed && styles.pressed]}>
    <View style={styles.row}><Text numberOfLines={2} style={[styles.title, styles.copy]}>{item.title}</Text>
      {item.unreadCount > 0 ? <View style={styles.badge}><Text style={styles.badgeText}>{item.unreadCount > 99 ? '99+' : item.unreadCount}</Text></View> : null}
    </View>
    <Text numberOfLines={2} style={styles.body}>{item.lastMessagePreview || 'Start a conversation'}</Text>
    {item.lastMessageAt ? <Text style={styles.meta}>{messageDate(item.lastMessageAt)}</Text> : null}
  </Pressable>;
});

export function MessagingConversationScreen({ role }: { role: UserRole }) {
  const capability = useMessagingCapability();
  const identity = useMessagingIdentity();
  const params = useLocalSearchParams<{ id?: string | string[]; bookingId?: string | string[] }>();
  if (!capability.enabled || capability.role !== role || !identity.accountId) {
    return <Unavailable role={role} loading={capability.loading} error={capability.error} />;
  }
  const id = firstParam(params.id), bookingId = firstParam(params.bookingId);
  if (!validId(id) || (bookingId && !validId(bookingId))) return <Unavailable role={role} error="This conversation link is invalid." />;
  return <ConversationContent key={`${identity.accountId}:${id}`} accountId={identity.accountId} conversationId={id!} role={role} bookingId={bookingId} />;
}

function ConversationContent({ role, accountId, conversationId, bookingId }: { role: UserRole; accountId: string; conversationId: string; bookingId?: string }) {
  const thread = useMessagingConversation(conversationId, bookingId);
  const acknowledgeVisible = thread.acknowledgeVisible;
  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: ViewToken<MessagingDisplayMessage>[] }) => {
    let sequence = 0;
    for (const row of viewableItems) {
      if (row.isViewable && row.item.delivery === 'sent' && row.item.senderId !== accountId) sequence = Math.max(sequence, row.item.sequence);
    }
    if (sequence > 0) acknowledgeVisible(sequence);
  }, [accountId, acknowledgeVisible]);
  const admin = role === 'admin';
  const renderMessage = useCallback(({ item, index }: { item: MessagingDisplayMessage; index: number }) => {
    const bubble = <MessageRow message={item} own={item.senderId === accountId} onRetry={thread.retry} admin={admin} />;
    if (!admin) return bubble;
    const day = new Date(item.createdAt).toDateString();
    const previous = thread.messages[index + 1];
    if (day === 'Invalid Date' || (previous && new Date(previous.createdAt).toDateString() === day)) return bubble;
    return <View>
      <View style={adminStyles.day}>
        <View style={adminStyles.rule} />
        <Text style={adminStyles.dayLabel}>{day === new Date().toDateString() ? 'Today' : day}</Text>
        <View style={adminStyles.rule} />
      </View>
      {bubble}
    </View>;
  }, [accountId, admin, thread.messages, thread.retry]);
  const content = <View style={admin ? adminStyles.body : [styles.surface, styles.bounded]}>
      {thread.error || thread.storageError ? <View style={styles.toolbar}>
        {thread.error ? <Notice text={thread.error} onRetry={thread.refresh} /> : null}
        {thread.storageError ? <Notice text={thread.storageError} /> : null}
      </View> : null}
      {!admin && <View style={styles.row}><View style={styles.copy} />
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh messages" disabled={thread.isRefreshing || thread.isLoading} onPress={thread.refresh} style={styles.secondary}>
          <Text style={styles.secondaryText}>{thread.isRefreshing ? 'Refreshing…' : 'Refresh'}</Text>
        </Pressable>
      </View>}
      <FlatList style={admin ? adminStyles.list : styles.list} contentContainerStyle={admin ? adminStyles.history : styles.messageContent} data={thread.messages} inverted
        keyExtractor={messageKey} renderItem={renderMessage} initialNumToRender={20} maxToRenderPerBatch={10} windowSize={7}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        onViewableItemsChanged={onViewableItemsChanged} viewabilityConfig={messageViewabilityConfig}
        ListEmptyComponent={<View><EmptyState loading={thread.isLoading} error={thread.error} title="Start the conversation" description="Send a message to ask a question or share a session update." /></View>}
        ListFooterComponent={thread.hasMore ? <Pressable accessibilityRole="button" disabled={thread.isLoadingMore || thread.isRefreshing} onPress={thread.loadMore} style={styles.secondary}>
          <Text style={styles.secondaryText}>{thread.isLoadingMore ? 'Loading…' : 'Load older messages'}</Text>
        </Pressable> : null}
      />
      {thread.draftLoaded ? <MessageComposer key={conversationId} initialDraft={thread.initialDraft} canSend={thread.canSend} admin={admin}
        onSaveDraft={thread.saveDraft} onSend={thread.send} /> : <View style={styles.composer}><ActivityIndicator accessibilityLabel="Loading message draft" color="#142C4C" /></View>}
    </View>;
  if (admin) return <AdminThreadLayout conversationId={conversationId} content={content}
    onRefresh={thread.refresh} refreshing={thread.isLoading || thread.isRefreshing} />;
  return <MessagingFrame role={role} title="PhotoSync Studio"
    subtitle={bookingId ? 'Messages about your booking. Sent messages are saved by the studio.' : 'Sent messages are saved by the studio.'}>
    {content}
  </MessagingFrame>;
}

function AdminThreadLayout({ conversationId, content, onRefresh, refreshing }: {
  conversationId: string; content: ReactNode; onRefresh: () => void; refreshing: boolean;
}) {
  const inbox = useMessagingInbox();
  return <AdminMessagingInbox inbox={inbox}
    onOpen={(id) => {
      if (id !== conversationId) router.replace({ pathname: '/photographer/messages/[id]', params: { id } });
    }}
    onBack={() => router.replace('/photographer/messages')}
    conversation={{ id: conversationId, content, onRefresh, refreshing }} />;
}

const messageKey = (message: MessagingDisplayMessage) => message.clientSendId;
const MessageRow = memo(function MessageRow({ message, own, onRetry, admin = false }: { message: MessagingDisplayMessage; own: boolean; admin?: boolean; onRetry: (sendId: string) => void }) {
  const status = message.delivery === 'sent' ? 'Sent' : message.delivery === 'sending' ? 'Sending…' : message.delivery === 'queued' ? 'Queued' : 'Failed';
  return <View style={[styles.messageRow, own && styles.ownMessageRow]}>
    <View style={[styles.bubble, own && styles.ownBubble, admin && adminStyles.bubble, admin && (own ? adminStyles.outgoing : adminStyles.incoming)]}>
      {message.bookingId ? <Text style={[styles.meta, own && styles.ownMeta]}>About a booking</Text> : null}
      <Text selectable style={[styles.messageBody, own && styles.ownMessageBody]}>{message.body}</Text>
      <View style={styles.messageMeta}>
        <Text style={[styles.meta, own && styles.ownMeta]}>{messageDate(message.createdAt)}</Text>
        {own ? <Text style={[styles.meta, styles.ownMeta]}>{status}</Text> : null}
      </View>
    </View>
    {own && message.delivery === 'failed' ? <>
      <Text accessibilityRole="alert" style={styles.failed}>{message.error || 'Message could not be sent.'}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Retry sending message" onPress={() => onRetry(message.clientSendId)} style={styles.retry}>
        <Text style={styles.secondaryText}>Retry</Text>
      </Pressable>
    </> : null}
  </View>;
});

export const MessageComposer = memo(function MessageComposer({ initialDraft, canSend, onSaveDraft, onSend, admin = false }: {
  admin?: boolean; initialDraft: string; canSend: boolean; onSaveDraft: (body: string) => void; onSend: (body: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(() => truncateMessage(initialDraft));
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const revision = useRef(0), pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  function updateDraft(value: string) {
    const bounded = truncateMessage(value);
    revision.current++; setDraft(bounded); onSaveDraft(bounded); setSendError(null);
  }
  async function submit() {
    const body = draft.trim();
    if (!canSend || pending.current || !body) return;
    pending.current = true; setIsSending(true); setSendError(null);
    const submittedRevision = revision.current;
    try {
      const accepted = await onSend(body);
      if (!mounted.current) return;
      if (accepted && submittedRevision === revision.current) { setDraft(''); onSaveDraft(''); }
      else if (!accepted) setSendError('Message was not queued. Your draft is still here.');
    } catch { if (mounted.current) setSendError('Message was not queued. Your draft is still here.'); }
    finally { pending.current = false; if (mounted.current) setIsSending(false); }
  }
  const length = Array.from(draft).length;
  return <View style={[styles.composer, admin && adminStyles.composer]}>
    {sendError ? <Text accessibilityRole="alert" style={styles.failed}>{sendError}</Text> : null}
    {!canSend ? <Text style={styles.noticeText}>Sending is unavailable. Your draft is kept here.</Text> : null}
    <View style={styles.composerRow}>
      <TextInput accessibilityLabel="Message" placeholder={admin ? 'Type a message…' : 'Write a message…'} placeholderTextColor="#65758B" multiline
        value={draft} onChangeText={updateDraft} style={[styles.input, admin && adminStyles.input]} />
      <Pressable accessibilityRole="button" accessibilityLabel="Send message" disabled={!canSend || isSending || !draft.trim()}
        onPress={() => { void submit(); }} style={({ pressed }) => [styles.send, admin && adminStyles.send, (!canSend || isSending || !draft.trim()) && styles.disabled, pressed && styles.pressed]}>
        {admin && !isSending ? <Svg width={22} height={22} viewBox="0 0 24 24" fill="none" accessible={false}>
          <Path d="M22 2 8.5 15.5M22 2l-6 20-7.5-6.5L2 8z" stroke="#FFFFFF" strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
        </Svg> : <Text style={styles.primaryText}>{isSending ? '…' : 'Send'}</Text>}
      </Pressable>
    </View>
    {length >= MESSAGE_MAX_LENGTH - 200 ? <Text style={styles.meta}>{length}/{MESSAGE_MAX_LENGTH} characters</Text> : null}
  </View>;
});

export function truncateMessage(value: string) { return Array.from(value).slice(0, MESSAGE_MAX_LENGTH).join(''); }
function messageDate(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
function Notice({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return <View style={styles.notice}><Text accessibilityRole="alert" style={styles.noticeText}>{text}</Text>
    {onRetry ? <Pressable accessibilityRole="button" onPress={onRetry} style={styles.secondary}><Text style={styles.secondaryText}>Try again</Text></Pressable> : null}
  </View>;
}
function EmptyState({ loading, error, title, description }: { loading: boolean; error: string | null; title: string; description: string }) {
  return <View style={styles.empty}>{loading ? <ActivityIndicator accessibilityLabel="Loading messages" color="#142C4C" /> : <>
    <Text style={styles.title}>{error ? 'Messages could not load' : title}</Text>
    <Text style={[styles.body, styles.emptyText]}>{error ? 'Try again when your connection is available.' : description}</Text>
  </>}</View>;
}
