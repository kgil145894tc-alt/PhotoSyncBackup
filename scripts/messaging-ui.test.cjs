const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { test } = require('node:test');

function load(file, imports) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, { exports, Date, Promise, Error, Math, Number, Array, require: (name) => {
    if (!(name in imports)) throw new Error(`Unexpected import: ${name}`);
    return imports[name];
  } });
  return exports;
}
const jsx = (type, props, key) => ({ type, props, key });
function nodes(tree) {
  const result = [];
  const visit = (item) => {
    if (Array.isArray(item)) return item.forEach(visit);
    if (!item || typeof item !== 'object') return;
    result.push(item); visit(item.props?.children);
  };
  visit(tree); return result;
}
const text = (tree) => nodes(tree).filter((node) => node.type === 'Text').map((node) => node.props.children).flat().join(' ');
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
const threadId = '11111111-1111-4111-8111-111111111111';
const bookingId = '22222222-2222-4222-8222-222222222222';
const message = (changes = {}) => ({ id: 'm1', conversationId: threadId, senderId: 'other', clientSendId: 'send-1', sequence: 1,
  body: 'Hello', createdAt: '2026-10-11T01:00:00Z', bookingId: null, delivery: 'sent', ...changes });

function harness(options = {}) {
  let cursor = 0;
  const slots = [], cleanups = [], focusCallbacks = [], navigation = [], reads = [];
  const capability = { enabled: true, loading: false, error: null, role: 'client', ...options.capability };
  const identity = { accountId: 'account-a', role: 'client' };
  const inbox = { items: [], isLoading: false, isRefreshing: false, error: null, hasMore: false,
    refresh: () => reads.push('refresh-inbox'), loadMore: () => reads.push('older-inbox'), openClientConversation: async () => threadId, ...options.inbox };
  const thread = { messages: [], isLoading: false, isRefreshing: false, isLoadingMore: false, error: null, hasMore: false,
    canSend: true, storageError: null, initialDraft: '', draftLoaded: true, saveDraft: () => {}, send: async () => true,
    retry: (id) => reads.push(['retry', id]), loadMore: () => reads.push('older-history'), refresh: () => reads.push('refresh-history'),
    acknowledgeVisible: (seq) => reads.push(['read', seq]), ...options.thread };
  const react = {
    memo: (component) => component,
    createContext: () => ({ Provider: 'MessagesProvider' }),
    useContext: () => (request) => navigation.push(request),
    useMemo: (callback) => callback(),
    useState: (initial) => { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }]; },
    useRef: (initial) => { const index = cursor++; return slots[index] ?? (slots[index] = { current: initial }); },
    useCallback: (callback) => { cursor++; return callback; },
    useEffect: (effect) => { const index = cursor++; if (!(index in slots)) { slots[index] = true; const cleanup = effect(); if (cleanup) cleanups.push(cleanup); } },
  };
  const hooks = { useMessagingCapability: () => capability, useMessagingIdentity: () => identity,
    refreshMessagingCapability: () => reads.push('refresh-capability'),
    useMessagingInbox: () => { reads.push('inbox-hook'); return inbox; },
    useMessagingConversation: (...args) => { reads.push(['history-hook', ...args]); return thread; },
    useMessagingUnreadCount: () => options.unread ?? 0, useMessagingPendingCount: () => options.pending ?? 0,
    useMessagingRecoveryHint: () => options.recoveryHint ?? false };
  const imports = {
    'react/jsx-runtime': { jsx, jsxs: jsx }, react,
    'expo-router': { router: { push: (route) => navigation.push(route), replace: (route) => navigation.push(route),
      canGoBack: () => false, back: () => navigation.push('back') },
      useFocusEffect: (callback) => { focusCallbacks.push(callback); }, useLocalSearchParams: () => options.params ?? {} },
    'expo-status-bar': { StatusBar: 'StatusBar' },
    'react-native': { ...Object.fromEntries(['ActivityIndicator', 'FlatList', 'Image', 'KeyboardAvoidingView', 'Modal', 'Pressable', 'Text', 'TextInput', 'View'].map((name) => [name, name])), Platform: { OS: options.platform ?? 'android' }, StyleSheet: { create: styles => styles },
      useWindowDimensions: () => ({ width: options.width ?? 1920, fontScale: 1 }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: 8 }) },
    '@/hooks/use-bottom-nav-height': { useBottomNavHeight: () => 80 },
    '@/navigation/tab-navigation': load('src/navigation/tab-navigation.ts', {}),
    '@/hooks/use-messaging': hooks, '@/types/messaging': { MESSAGE_MAX_LENGTH: 2000 },
    'react-native-svg': {},
    '@/assets/images/photosync-logo.png': 'studio-logo',
    '@/components/admin-dashboard-navigation': { DashboardNavigation: 'DashboardNavigation' },
    '@/hooks/use-notification-unread-count': { useNotificationUnreadCount: () => ({ unreadCount: 7 }) },
    '@/styles/admin-dashboard.styles': { hasDashboardSidebar: width => width >= 1024, createDashboardStyles: () => ({}) },
    './messaging.styles': { messagingStyles: {}, adminThreadStyles: {}, clientThreadStyles: {} },
  };
  const admin = load('src/features/messaging/admin-messaging-inbox.tsx', imports);
  const module = load('src/features/messaging/messaging-screen.tsx', { ...imports, './admin-messaging-inbox': admin });
  const modal = load('src/features/messaging/client-messaging-modal.tsx', { ...imports, './messaging-screen': module });
  const entry = load('src/features/messaging/messaging-entry.tsx', { ...imports, './client-messaging-modal': modal });
  const notice = load('src/features/messaging/messaging-pending-notice.tsx', imports);
  const render = (component, props = {}) => { cursor = 0; focusCallbacks.length = 0; return component(props); };
  const byLabel = (tree, label) => nodes(tree).find((node) => node.props?.accessibilityLabel === label);
  return { ...module, ...modal, ...admin, ...entry, ...notice, capability, identity, thread, inbox, reads, navigation, render, byLabel,
    focus: () => focusCallbacks.map((callback) => callback()).filter(Boolean),
    unmount: () => { cleanups.forEach((cleanup) => cleanup()); } };
}

test('Disabled, unavailable, and wrong-role routes cannot mount inbox or history controllers', () => {
  for (const capability of [{ enabled: false }, { loading: true, enabled: false }, { role: 'admin' }, { enabled: false, error: 'Migration unavailable' }]) {
    const h = harness({ capability, params: { id: threadId } });
    h.render(h.MessagingInboxScreen, { role: 'client' }); h.render(h.MessagingConversationScreen, { role: 'client' });
    assert.equal(h.reads.length, 0);
    assert.equal(h.render(h.MessagingEntry, { role: 'client' }), null);
  }
});

test('Invalid direct links remain contained and session changes remount conversation state', () => {
  const invalid = harness({ params: { id: 'bad', bookingId } });
  invalid.render(invalid.MessagingConversationScreen, { role: 'client' });
  assert.equal(invalid.reads.length, 0);
  const h = harness({ params: { id: [threadId], bookingId: [bookingId] } });
  const first = h.render(h.MessagingConversationScreen, { role: 'client' });
  assert.equal(first.props.conversationId, threadId); assert.equal(first.props.bookingId, bookingId);
  h.identity.accountId = 'account-b';
  assert.notEqual(h.render(h.MessagingConversationScreen, { role: 'client' }).key, first.key);
});

test('Messages entry passes booking context and displays a bounded unread badge without inbox reads', () => {
  const h = harness({ unread: 140 });
  const entry = h.render(h.MessagingEntry, { role: 'client', bookingId });
  assert.ok(text(entry).includes('99+')); entry.props.onPress();
  assert.equal(h.navigation[0].bookingId, bookingId);
  assert.equal(h.navigation[0].pathname, undefined);
  assert.equal(h.reads.length, 0);
});

test('Client modal opens over the mounted page and closes without navigation', () => {
  const h = harness();
  const page = jsx('View', { testID: 'underlying-page' });
  const props = { children: page };
  let tree = h.render(h.ClientMessagesProvider, props);
  assert.equal(nodes(tree).some(node => node.type === 'Modal'), false);
  tree.props.value({ bookingId });
  tree.props.value({ bookingId });
  tree = h.render(h.ClientMessagesProvider, props);
  const dialog = nodes(tree).find(node => node.type === 'Modal');
  assert.equal(dialog.props.transparent, true);
  assert.equal(tree.props.children[0], page);
  const frame = dialog.props.children;
  const frameTree = frame.type(frame.props);
  const [backdrop, panel] = frameTree.props.children;
  assert.equal(backdrop.type, 'Pressable');
  assert.equal(backdrop.props.focusable, false);
  assert.equal(nodes(backdrop).includes(panel), false);
  assert.equal(panel.props.onPress, undefined);
  backdrop.props.onPress();

  const closed = h.render(h.ClientMessagesProvider, props);
  assert.equal(nodes(closed).some(node => node.type === 'Modal'), false);
  closed.props.value();
  const reopened = nodes(h.render(h.ClientMessagesProvider, props)).find(node => node.type === 'Modal');
  const reopenedFrame = reopened.props.children;
  h.byLabel(reopenedFrame.type(reopenedFrame.props), 'Close conversation').props.onPress();
  assert.equal(nodes(h.render(h.ClientMessagesProvider, props)).some(node => node.type === 'Modal'), false);
  assert.deepEqual(h.navigation, []);
});

test('The client panel clears the launcher on desktop, tablet, and mobile', () => {
  for (const [width, expectedBottom] of [[1440, 128], [820, 178], [390, 178]]) {
    const h = harness({ width, platform: 'web' });
    const provider = h.render(h.ClientMessagesProvider);
    provider.props.value();
    const modal = nodes(h.render(h.ClientMessagesProvider)).find(node => node.type === 'Modal');
    const frame = modal.props.children;
    const spacing = frame.type(frame.props).props.style[1];
    assert.equal(spacing.paddingBottom, expectedBottom);
    assert.equal(spacing.paddingRight, 28);
  }
});

test('Old message links open the referenced conversation and leave the landing route', () => {
  const h = harness({ params: { id: [threadId], bookingId } });
  h.render(h.ClientMessageLink);
  h.focus();
  assert.equal(h.navigation[0].conversationId, threadId);
  assert.equal(h.navigation[0].bookingId, bookingId);
  assert.equal(h.navigation[1], '/home');
});

test('Conversation virtualizes descending data, keeps cached messages on error, and waits for draft hydration', () => {
  const h = harness({ params: { id: threadId }, thread: { messages: [message()], error: 'Offline', draftLoaded: false, hasMore: true } });
  const wrapper = h.render(h.MessagingConversationScreen, { role: 'client' });
  const tree = h.render(wrapper.type, wrapper.props), list = nodes(tree).find((node) => node.type === 'FlatList');
  assert.equal(list.props.data.length, 1); assert.equal(list.props.inverted, true);
  assert.equal(list.props.keyExtractor(message()), 'send-1');
  assert.equal(nodes(tree).some((node) => node.type === h.MessageComposer), false);
  list.props.ListFooterComponent.props.onPress(); assert.ok(h.reads.includes('older-history'));
  h.thread.draftLoaded = true;
  assert.ok(nodes(h.render(wrapper.type, wrapper.props)).some((node) => node.type === h.MessageComposer));
});

test('Only visible acknowledged incoming messages advance private read position', () => {
  const h = harness({ params: { id: threadId } });
  const wrapper = h.render(h.MessagingConversationScreen, { role: 'client' });
  const list = nodes(h.render(wrapper.type, wrapper.props)).find((node) => node.type === 'FlatList');
  list.props.onViewableItemsChanged({ viewableItems: [
    { isViewable: true, item: message({ sequence: 5 }) },
    { isViewable: true, item: message({ sequence: 7, senderId: 'account-a' }) },
    { isViewable: true, item: message({ sequence: 9, delivery: 'queued' }) },
    { isViewable: false, item: message({ sequence: 12 }) },
  ] });
  assert.deepEqual(h.reads.at(-1), ['read', 5]);
});

test('Failed outgoing rows expose a retry with the original send ID', () => {
  const h = harness({ params: { id: threadId } });
  const wrapper = h.render(h.MessagingConversationScreen, { role: 'client' });
  const list = nodes(h.render(wrapper.type, wrapper.props)).find((node) => node.type === 'FlatList');
  const renderRow = (item) => {
    const group = list.props.renderItem({ item, index: 0 });
    const row = group.props.children[1];
    return row.type(row.props);
  };
  const tree = renderRow(message({ delivery: 'failed', senderId: 'account-a' }));
  h.byLabel(tree, 'Retry sending message').props.onPress(); assert.deepEqual(h.reads.at(-1), ['retry', 'send-1']);
  const incoming = renderRow(message({ delivery: 'failed' }));
  assert.equal(h.byLabel(incoming, 'Retry sending message'), undefined);
});

test('Composer bounds Unicode text, persists edits locally, and rejects whitespace or unavailable sends', async () => {
  let sends = 0; const drafts = [];
  const h = harness(), props = { initialDraft: '', canSend: false, onSaveDraft: (draft) => drafts.push(draft), onSend: async () => { sends++; return true; } };
  let tree = h.render(h.MessageComposer, props);
  h.byLabel(tree, 'Message').props.onChangeText('😀'.repeat(2001));
  tree = h.render(h.MessageComposer, props);
  assert.equal(Array.from(h.byLabel(tree, 'Message').props.value).length, 2000);
  assert.equal(Array.from(drafts[0]).length, 2000);
  h.byLabel(tree, 'Send message').props.onPress(); assert.equal(sends, 0);
  h.byLabel(tree, 'Message').props.onChangeText('   ');
  tree = h.render(h.MessageComposer, { ...props, canSend: true });
  h.byLabel(tree, 'Send message').props.onPress(); assert.equal(sends, 0);
});

test('Composer retains drafts on failed enqueue and clears only an accepted unchanged draft', async () => {
  for (const accepted of [false, true]) {
    const drafts = [], h = harness(), props = { initialDraft: '  hello  ', canSend: true, onSaveDraft: (draft) => drafts.push(draft),
      onSend: async (body) => { assert.equal(body, 'hello'); return accepted; } };
    h.byLabel(h.render(h.MessageComposer, props), 'Send message').props.onPress();
    await new Promise((resolve) => setImmediate(resolve));
    const tree = h.render(h.MessageComposer, props);
    assert.equal(h.byLabel(tree, 'Message').props.value, accepted ? '' : '  hello  ');
    assert.equal(drafts.length, accepted ? 1 : 0);
    assert.equal(text(tree).includes('Your draft is still here.'), !accepted);
  }
});

test('Composer blocks duplicate submissions while enqueue is pending and preserves newer typing', async () => {
  const response = deferred(), drafts = []; let sends = 0;
  const h = harness(), props = { initialDraft: 'first', canSend: true, onSaveDraft: (draft) => drafts.push(draft), onSend: () => { sends++; return response.promise; } };
  let tree = h.render(h.MessageComposer, props), button = h.byLabel(tree, 'Send message');
  button.props.onPress(); button.props.onPress(); assert.equal(sends, 1);
  h.byLabel(tree, 'Message').props.onChangeText('second');
  response.resolve(true); await new Promise((resolve) => setImmediate(resolve));
  tree = h.render(h.MessageComposer, { ...props, initialDraft: 'stale server draft' });
  assert.equal(h.byLabel(tree, 'Message').props.value, 'second'); assert.deepEqual(drafts, ['second']);
});

test('Composer cannot clear persisted drafts after account-scoped unmount', async () => {
  const response = deferred(), drafts = [];
  const h = harness(), props = { initialDraft: 'first', canSend: true, onSaveDraft: (draft) => drafts.push(draft), onSend: () => response.promise };
  h.byLabel(h.render(h.MessageComposer, props), 'Send message').props.onPress(); h.unmount();
  response.resolve(true); await new Promise((resolve) => setImmediate(resolve)); assert.equal(drafts.length, 0);
});

test('Logout notice explains actual pending message loss and stays absent with no outbox', () => {
  const empty = harness(); assert.equal(empty.MessagingPendingNotice(), null);
  const pending = harness({ pending: 2 }), tree = pending.MessagingPendingNotice();
  assert.ok(text(tree).includes('2 unsent messages')); assert.ok(text(tree).includes('Logging out removes unsent messages and drafts'));
  const flagOff = harness({ recoveryHint: true });
  assert.equal(text(flagOff.MessagingPendingNotice()), 'Unsent messages on this device will be removed when you log out.');
  const knownCount = harness({ pending: 1, recoveryHint: true });
  assert.ok(text(knownCount.MessagingPendingNotice()).includes('You have 1 unsent message.'));
});

test('Admin inbox filters loaded conversations, keeps paging available, and opens the existing route', () => {
  const items = [
    { id: threadId, title: 'Maria Santos', unreadCount: 4, lastMessagePreview: 'Portrait session' },
    { id: 'other', title: 'John Reyes', unreadCount: 0, lastMessagePreview: 'Can I reschedule?' },
  ];
  const route = harness({ capability: { role: 'admin' } });
  const wrapper = route.render(route.MessagingInboxScreen, { role: 'admin' });
  const entry = route.render(wrapper.type, wrapper.props);
  for (const width of [375, 1920]) {
    const view = harness({ width, unread: 4, inbox: { items, hasMore: true } });
    const readList = () => {
      const tree = view.render(view.AdminMessagingInbox, { ...entry.props, inbox: view.inbox });
      assert.equal(tree.props.desktop, width === 1920);
      assert.equal(tree.props.active, 'messages');
      return nodes(tree).find(node => node.type === 'FlatList');
    };
    let list = readList();
    assert.equal(list.props.data.length, 2);
    const search = view.byLabel(list.props.ListHeaderComponent, 'Search messages');
    search.props.onChangeText(' RESCHEDULE ');
    assert.equal(readList().props.data[0].id, 'other');
    search.props.onChangeText('');
    nodes(readList().props.ListHeaderComponent).find(node => node.type === 'Pressable'
      && text(node) === 'Unread (4)').props.onPress();
    list = readList();
    assert.equal(list.props.data.length, 1);
    list.props.ListFooterComponent.props.onPress();
    assert.ok(view.reads.includes('older-inbox'));
    const row = list.props.renderItem({ item: list.props.data[0] });
    row.type(row.props).props.onPress();
    assert.equal(route.navigation.at(-1).pathname, '/photographer/messages/[id]');
    assert.equal(route.navigation.at(-1).params.id, threadId);
  }
});

test('Admin thread uses the selected conversation, keeps history and drafts, and collapses the inbox on phones', () => {
  const items = [{ id: threadId, title: 'Maria Santos', unreadCount: 0 }];
  const controller = harness({ capability: { role: 'admin' }, params: { id: threadId },
    inbox: { items }, thread: { messages: [message()], initialDraft: 'Saved draft' } });
  const route = controller.render(controller.MessagingConversationScreen, { role: 'admin' });
  const layout = controller.render(route.type, route.props);
  const workspace = controller.render(layout.type, layout.props);
  assert.equal(workspace.props.conversation.id, threadId);
  const content = workspace.props.conversation.content;
  assert.equal(nodes(content).find(node => node.type === 'FlatList').props.data.length, 1);
  assert.equal(nodes(content).find(node => node.type === controller.MessageComposer).props.initialDraft, 'Saved draft');
  for (const width of [375, 1920]) {
    const view = harness({ width });
    const tree = view.render(view.AdminMessagingInbox, workspace.props);
    assert.equal(text(tree).includes('Maria Santos'), true);
    const lists = nodes(tree).filter(node => node.type === 'FlatList');
    assert.equal(lists.length, width === 1920 ? 2 : 1);
    if (width === 1920) {
      const row = lists[0].props.renderItem({ item: items[0] });
      assert.equal(row.type(row.props).props.accessibilityState.selected, true);
    }
  }
  workspace.props.onOpen(threadId);
  assert.equal(controller.navigation.length, 0);
  workspace.props.onOpen('other-thread');
  assert.equal(controller.navigation.at(-1).params.id, 'other-thread');
  workspace.props.onBack();
  assert.equal(controller.navigation.at(-1), '/photographer/messages');
});
