import { type ReactNode } from 'react';
import { StatusBar } from 'expo-status-bar';
import { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';

import { DashboardNavigation } from '@/components/admin-dashboard-navigation';
import { type useMessagingInbox, useMessagingUnreadCount } from '@/hooks/use-messaging';
import { useNotificationUnreadCount } from '@/hooks/use-notification-unread-count';
import { createDashboardStyles, hasDashboardSidebar } from '@/styles/admin-dashboard.styles';
import { type MessagingConversation } from '@/types/messaging';

export function AdminMessagingInbox({ inbox, onOpen, onBack, conversation }: {
  inbox: ReturnType<typeof useMessagingInbox>;
  onOpen: (id: string) => void;
  onBack: () => void;
  conversation?: { id: string; content: ReactNode; onRefresh: () => void; refreshing: boolean };
}) {
  const { width, fontScale } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const desktop = hasDashboardSidebar(width, fontScale);
  const split = Boolean(conversation) && width / fontScale >= 1120;
  const dashboard = useMemo(() => createDashboardStyles(width, fontScale), [width, fontScale]);
  const ui = useMemo(() => createInboxStyles(width, desktop), [width, desktop]);
  const { unreadCount: notifications } = useNotificationUnreadCount();
  const unreadCount = useMessagingUnreadCount();
  const [search, setSearch] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const query = search.trim().toLowerCase();
  const items = useMemo(() => inbox.items.filter((item) => {
    if (unreadOnly && item.unreadCount === 0) return false;
    return !query || item.title.toLowerCase().includes(query)
      || Boolean(item.lastMessagePreview?.toLowerCase().includes(query));
  }), [inbox.items, query, unreadOnly]);

  const title = inbox.items.find(item => item.id === conversation?.id)?.title ?? 'Conversation';

  return (
    <DashboardNavigation desktop={desktop} active="messages" notifications={notifications} styles={dashboard}>
      <StatusBar style="dark" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} enabled={Platform.OS !== 'web'}
        style={[dashboard.content, ui.screen, { paddingBottom: ui.screen.paddingBottom + bottom }]}>
        {(!conversation || desktop) && <>
          <View style={ui.heading}>
            {!desktop && !conversation && <Pressable accessibilityRole="button" accessibilityLabel="Back"
              style={ui.back} onPress={onBack}>
              <Text style={ui.backText}>‹</Text>
            </Pressable>}
            <Text accessibilityRole="header" style={dashboard.title}>Messages</Text>
          </View>
          <Text style={dashboard.subtitle}>See messages, communicate with your clients and handle their inquiries.</Text>
        </>}
        <View style={[ui.workspace, split && ui.split, !desktop && conversation && ui.compactWorkspace]}>
          {(!conversation || split) && <View style={[ui.panel, split && ui.inboxPane]}>
            <FlatList
              style={ui.list}
              contentContainerStyle={ui.panelContent}
              data={items}
              keyExtractor={item => item.id}
              renderItem={({ item }) => <AdminConversationRow item={item} onOpen={onOpen} ui={ui} selected={item.id === conversation?.id} />}
              initialNumToRender={12}
              maxToRenderPerBatch={10}
              windowSize={7}
              keyboardShouldPersistTaps="handled"
              refreshing={!inbox.isLoading && inbox.isRefreshing}
              onRefresh={inbox.refresh}
              ListHeaderComponent={<View style={ui.controls}>
                <View style={[ui.search, split && ui.fullSearch]}>
                  <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" accessible={false}>
                    <Circle cx={10} cy={10} r={6} stroke="#4C5E76" strokeWidth={1.7} />
                    <Path d="m15 15 5 5" stroke="#4C5E76" strokeWidth={1.7} strokeLinecap="round" />
                  </Svg>
                  <TextInput accessibilityLabel="Search messages" placeholder="Search messages..."
                    placeholderTextColor="#4C5E76" style={ui.input} value={search} onChangeText={setSearch} />
                </View>
                <View style={ui.filters}>
                  {[false, true].map(value => (
                    <Pressable key={String(value)} accessibilityRole="button" accessibilityState={{ selected: unreadOnly === value }}
                      onPress={() => setUnreadOnly(value)}
                      style={({ pressed }) => [ui.filter, unreadOnly === value && ui.selected, pressed && ui.pressed]}>
                      <Text style={[ui.strong, unreadOnly === value && ui.accent]}>
                        {value ? (unreadCount === null ? 'Unread' : `Unread (${unreadCount})`) : 'All'}
                      </Text>
                    </Pressable>
                  ))}
                </View>
                {inbox.error ? <View style={ui.notice}>
                  <Text accessibilityRole="alert" style={ui.body}>{inbox.error}</Text>
                  <Pressable accessibilityRole="button" onPress={inbox.refresh} style={ui.retry}>
                    <Text style={[ui.strong, ui.accent]}>Try again</Text>
                  </Pressable>
                </View> : null}
              </View>}
              ListEmptyComponent={inbox.isLoading ? <ActivityIndicator accessibilityLabel="Loading messages" color={ink} />
                : inbox.error ? null : <Text style={[ui.body, ui.empty]}>
                  {query ? (inbox.hasMore ? 'No matches in loaded conversations.' : 'No matching conversations.')
                    : unreadOnly ? (inbox.hasMore ? 'No unread conversations loaded.' : 'No unread conversations.')
                      : 'No conversations yet. Client inquiries will appear here.'}
                </Text>}
              ListFooterComponent={inbox.hasMore ? <Pressable accessibilityRole="button"
                disabled={inbox.isRefreshing} onPress={inbox.loadMore} style={ui.retry}>
                <Text style={[ui.strong, ui.accent]}>Load more conversations</Text>
              </Pressable> : null}
            />
          </View>}
          {conversation && <View style={[ui.panel, split && ui.threadPane]}>
            <View style={ui.threadHeader}>
              <ConversationAvatar title={title} ui={ui} />
              <Text accessibilityRole="header" numberOfLines={2} style={[ui.strong, ui.copy]}>{title}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Refresh messages" disabled={conversation.refreshing}
                onPress={conversation.onRefresh} style={ui.threadButton}>
                <Text style={ui.threadIcon}>↻</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Close conversation" onPress={onBack} style={ui.threadButton}>
                <Text style={ui.threadIcon}>×</Text>
              </Pressable>
            </View>
            {conversation.content}
          </View>}
        </View>
      </KeyboardAvoidingView>
    </DashboardNavigation>
  );
}

function AdminConversationRow({ item, onOpen, ui, selected }: {
  item: MessagingConversation;
  selected: boolean;
  onOpen: (id: string) => void;
  ui: ReturnType<typeof createInboxStyles>;
}) {
  return (
    <Pressable accessibilityRole="button"
      accessibilityLabel={item.title + (item.unreadCount > 0 ? `, ${item.unreadCount} unread` : '')}
      accessibilityState={{ selected }} onPress={() => onOpen(item.id)}
      style={({ pressed }) => [ui.row, selected && ui.selectedRow, pressed && ui.pressed]}>
      <ConversationAvatar title={item.title} ui={ui} />
      <View style={ui.copy}>
        <Text style={ui.strong} numberOfLines={2}>{item.title}</Text>
        <Text style={ui.body} numberOfLines={2}>{item.lastMessagePreview || 'Start a conversation'}</Text>
      </View>
      <View style={ui.meta}>
        {item.lastMessageAt && <Text style={ui.time}>{formatInboxTime(item.lastMessageAt)}</Text>}
        {item.unreadCount > 0 && <View style={ui.badge}>
          <Text style={ui.badgeText}>{item.unreadCount > 99 ? '99+' : item.unreadCount}</Text>
        </View>}
      </View>
    </Pressable>
  );
}

function ConversationAvatar({ title, ui }: { title: string; ui: ReturnType<typeof createInboxStyles> }) {
  const initials = title.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0] ?? '').join('').toUpperCase();
  return <View style={ui.avatar} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <Text style={ui.badgeText}>{initials || 'PS'}</Text>
  </View>;
}

function formatInboxTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const ink = '#142C4C';
const blue = '#0F6FE4';
const border = '#D3DAE5';

function createInboxStyles(width: number, desktop: boolean) {
  const scale = desktop ? Math.min(1, Math.max(0.73, width / 1920)) : 1;
  const px = (value: number) => Math.round(value * scale);
  const text = { color: ink, fontSize: Math.max(13, px(15)), fontFamily: 'Inter' };
  return StyleSheet.create({
    screen: { flex: 1, minHeight: 0, paddingBottom: desktop ? px(43) : 14, backgroundColor: '#F1F4FD',
      paddingRight: desktop ? px(63) : 16 },
    heading: { flexDirection: 'row', gap: 6, alignItems: 'center' },
    back: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
    backText: { color: ink, fontSize: 30 },
    list: { flex: 1, minHeight: 0 },
    workspace: { flex: 1, minHeight: 0, marginTop: desktop ? px(29) : 16, gap: px(32) },
    compactWorkspace: { marginTop: 0 },
    split: { flexDirection: 'row' },
    panel: { flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden', borderWidth: 1, borderColor: border,
      backgroundColor: '#FFFFFF', borderRadius: px(19) },
    inboxPane: { flex: 5 },
    threadPane: { flex: 6 },
    threadHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: desktop ? px(26) : 10,
      paddingVertical: 10, borderBottomWidth: 1, borderColor: border },
    threadButton: { width: 38, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
    threadIcon: { color: '#46586E', fontSize: 23, fontFamily: 'InterSemiBold' },
    fullSearch: { width: '100%' },
    panelContent: { paddingTop: desktop ? px(28) : 12, paddingLeft: desktop ? px(48) : 10,
      paddingRight: desktop ? px(22) : 10, paddingBottom: 14 },
    controls: { gap: desktop ? px(20) : 10, paddingBottom: desktop ? px(13) : 8 },
    search: { flexDirection: 'row', alignItems: 'center', gap: px(14), backgroundColor: '#EBEFF5',
      borderRadius: 22, borderWidth: 1, borderColor: '#DFE5EF', minHeight: desktop ? px(41) : 44,
      width: desktop ? '75%' : '100%', paddingHorizontal: desktop ? px(21) : 12 },
    input: { ...text, flex: 1, alignSelf: 'stretch', minWidth: 0, paddingVertical: 4 },
    filters: { flexDirection: 'row', flexWrap: 'wrap', gap: desktop ? px(12) : 8 },
    filter: { alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: border,
      borderRadius: 24, paddingHorizontal: 12, paddingVertical: 6,
      minWidth: desktop ? px(140) : 90, minHeight: desktop ? px(42) : 44 },
    selected: { backgroundColor: '#E1ECFC', borderColor: '#ACBDD6' },
    strong: { ...text, fontFamily: 'InterSemiBold', fontSize: Math.max(13, px(16)) },
    body: text,
    accent: { color: '#0862CB' },
    pressed: { opacity: 0.73 },
    row: { flexDirection: 'row', alignItems: 'center', gap: desktop ? px(16) : 8,
      paddingHorizontal: desktop ? px(16) : 4, paddingVertical: 10,
      minHeight: desktop ? px(90) : 77, borderBottomWidth: 1, borderBottomColor: '#E1E5EC' },
    selectedRow: { backgroundColor: '#D8E7FF', borderRadius: 9, borderBottomColor: 'transparent' },
    avatar: { borderRadius: px(9), alignItems: 'center', justifyContent: 'center', backgroundColor: ink,
      width: desktop ? px(76) : 40, height: desktop ? px(61) : 40 },
    copy: { flex: 1, minWidth: 0, gap: 4 },
    meta: { alignSelf: 'stretch', alignItems: 'flex-end', justifyContent: 'flex-start', gap: 7 },
    time: { ...text, color: '#415773', fontSize: Math.max(11, px(14)) },
    badge: { minWidth: 24, minHeight: 24, borderRadius: 14, alignItems: 'center', justifyContent: 'center',
      paddingHorizontal: 5, backgroundColor: blue },
    badgeText: { color: '#FFFFFF', fontFamily: 'InterSemiBold', fontSize: Math.max(12, px(15)) },
    empty: { textAlign: 'center', padding: 18 },
    notice: { gap: 3 },
    retry: { minHeight: 44, alignItems: 'center', justifyContent: 'center', padding: 8 },
  });
}
