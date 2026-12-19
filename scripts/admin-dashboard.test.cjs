const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadModule(file, imports = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, {
    exports, require: (name) => {
      if (name.startsWith('@/assets/')) return name;
      if (!(name in imports)) throw new Error(`Unexpected import: ${name}`);
      return imports[name];
    },
    Date, Promise, Error, Set,
  });
  return exports;
}

const dashboardStyles = loadModule('src/styles/admin-dashboard.styles.ts', {
  'react-native': { StyleSheet: { create: styles => styles } },
});

function renderDashboard(snapshot, width = 375, routes = [], messagesEnabled = true, active) {
  const jsx = (type, props) => ({ type, props });
  const imports = {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: { useMemo: (callback) => callback(), useCallback: (callback) => callback,
      useState: (initial) => [initial, () => {}] },
    'expo-router': { router: { push: route => routes.push(route) }, useFocusEffect: () => {} },
    'expo-image': { Image: 'Image' }, 'expo-status-bar': { StatusBar: 'StatusBar' },
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView',
      RefreshControl: 'RefreshControl', useWindowDimensions: () => ({ width, fontScale: 1 }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    'react-native-svg': {},
    '@/styles/admin-dashboard.styles': dashboardStyles,
    '@/components/logout-confirmation-modal': { LogoutConfirmationModal: 'LogoutModal' },
    '@/components/app-alert': {}, '@/services/auth': {},
    '@/hooks/use-admin-pending-count': { useAdminPendingCount: () => snapshot.counts?.pending ?? null },
    '@/hooks/use-mounted-ref': { useMountedRef: () => ({ current: true }) },
    '@/components/notification-overlay': { useNotificationBell: () => ({ onPress: () => routes.push('notifications overlay') }),
      useOpenNotifications: () => () => routes.push('notifications overlay') },
    '@/hooks/use-messaging': {
      useMessagingCapability: () => ({ enabled: messagesEnabled, role: 'admin' }),
      useMessagingUnreadCount: () => 12,
    },
    '@/hooks/use-bottom-nav-height': { useBottomNavHeight: () => 70 },
    '@/hooks/use-client-nav-scroll': { useClientNavScroll: () => ({}) },
    '@/hooks/use-paged-admin-bookings': { usePagedAdminBookings: () => snapshot },
    '@/hooks/use-notification-unread-count': { useNotificationUnreadCount: () => ({ unreadCount: 0,
      error: null, isRefreshing: false, refresh: async () => {} }) },
    '@/services/admin-bookings': { formatBookingTimeRange: () => '10 AM - 11 AM', formatShortBookingDate: (date) => date },
    '@/services/booking-events': {}, '@/services/notifications': {},
    '@/styles/photographer.styles': { photographerStyles: {} },
  };
  const navigation = loadModule('src/components/admin-dashboard-navigation.tsx', imports);
  const { default: Dashboard } = loadModule('src/app/photographer/index.tsx', {
    ...imports, '@/components/admin-dashboard-navigation': navigation,
  });
  const nodes = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    nodes.push(node);
    if (typeof node.type === 'function') visit(node.type(node.props));
    else visit(node.props?.children);
  }
  const tree = Dashboard();
  visit(active ? { ...tree, props: { ...tree.props, active } } : tree);
  return nodes;
}

test('Attention panel uses exact pending totals, while unknown totals do not claim requests are cleared', () => {
  const state = { requests: [], error: null, isLoading: false, isRefreshing: false, refresh: async () => {} };
  const pending = renderDashboard({ ...state, counts: { pending: 4, today: 0, upcoming: 0 } });
  assert.ok(pending.some((node) => node.props?.children === '4 requests are waiting'));
  assert.ok(pending.some((node) => node.props?.accessibilityLabel === 'Review pending booking requests'));
  const cleared = renderDashboard({ ...state, counts: { pending: 0, today: 0, upcoming: 0 } });
  assert.ok(cleared.some((node) => node.props?.children === 'You’re all caught up'));
  const unknown = renderDashboard({ ...state, counts: null });
  assert.ok(!unknown.some((node) => node.props?.children === 'You’re all caught up'));
});

test('Dashboard keeps cached appointment cards visible while refreshing independently of the notification badge', () => {
  const nodes = renderDashboard({ accountId: 'admin-a', error: null, isLoading: false, isRefreshing: true,
    refresh: async () => {}, requests: [{ id: 'confirmed-booking', status: 'confirmed', bookingDate: '2099-01-01',
      clientName: 'Client', packageName: 'Portrait', startTime: '10:00:00', endTime: '11:00:00' }] });
  assert.ok(nodes.some((node) => node.props?.item?.bookingId === 'confirmed-booking'));
  assert.ok(!nodes.some((node) => node.props?.text === 'Loading appointments...'));
});

test('Dashboard initial fetch failure shows an error rather than claiming there are no appointments', () => {
  const nodes = renderDashboard({ accountId: 'admin-a', error: 'Could not load bookings. Please try again.',
    isLoading: false, isRefreshing: false, refresh: async () => {}, requests: [] });
  assert.ok(nodes.some((node) => node.props?.text?.startsWith('Could not load')));
  assert.ok(!nodes.some((node) => node.props?.text === 'No upcoming appointments.'));
});

test('Frame 19 uses a desktop sidebar and preserves booking, calendar and account destinations', () => {
  const routes = [];
  const nodes = renderDashboard({
    counts: { pending: 2, today: 1, upcoming: 5 },
    requests: [{ id: 'active-id', clientName: 'Client', packageName: 'Portrait', bookingDate: '2099-12-15',
      startTime: '09:00:00', endTime: '09:30:00' }],
  }, 1920, routes);
  const tabs = nodes.filter(node => node.props?.accessibilityRole === 'tab');
  assert.deepEqual(tabs.map(tab => tab.props.accessibilityLabel),
    ['Home', 'All Clients', 'Requests, 2 pending', 'Calendar', 'Services', 'Staff', 'Messages, 12 unread', 'Profile']);
  for (const tab of tabs) tab.props.onPress();
  const press = label => nodes.find(node => node.props?.accessibilityLabel === label).props.onPress();
  press('Open notifications');
  press('Open messages, 12 unread');
  press('Open profile');
  press('Pending Requests: 2');
  press('Review pending booking requests');
  press('Upcoming Appointments: 5');
  press('New Notifications: 0');
  nodes.find(node => node.props?.accessibilityHint === 'Opens the appointment booking details.').props.onPress();
  assert.deepEqual(routes, ['clients', 'requests', 'calendar', 'services', 'staff', 'messages', 'profile',
    'notifications', 'messages', 'profile', 'requests', 'requests', 'calendar', 'notifications', 'requests/active-id']
    .map(suffix => suffix === 'notifications' ? 'notifications overlay' : '/photographer/' + suffix));
  assert.ok(nodes.some(node => node.props?.accessibilityLabel === 'Logout'));
  assert.ok(nodes.some(node => node.props?.children === 'Dashboard'));
});

test('Dashboard responds to viewport width and keeps unavailable messaging hidden', () => {
  const snapshot = { requests: [], counts: { pending: 0, today: 0, upcoming: 0 } };
  for (const width of [320, 390, 768, 1024, 1366, 1920]) {
    const nodes = renderDashboard(snapshot, width, [], false);
    assert.equal(nodes.some(node => node.props?.accessibilityRole === 'tab'), width >= 1024);
    assert.ok(!nodes.some(node => /messages/i.test(node.props?.accessibilityLabel)));
    const style = dashboardStyles.createDashboardStyles(width, 1);
    assert.equal(style.stat.flexBasis, width < 600 ? '45%' : 0);
  }
  const desktop = dashboardStyles.createDashboardStyles(1920, 1);
  assert.equal(desktop.sidebar.width, 330);
  assert.equal(desktop.toolbar.minHeight, 84);
  assert.equal(desktop.title.fontSize, 32);
  assert.equal(desktop.statValue.fontSize, 40);
  assert.equal(dashboardStyles.hasDashboardSidebar(1200, 1.5), false);
});

test('Requests highlights its own desktop tab and leaves Home available', () => {
  const routes = [];
  const nodes = renderDashboard({ requests: [], counts: { pending: 3 } }, 1920, routes, true, 'requests');
  const tabs = nodes.filter(node => node.props?.accessibilityRole === 'tab');
  const selected = tabs.filter(node => node.props.accessibilityState.selected);
  assert.deepEqual(selected.map(node => node.props.accessibilityLabel), ['Requests, 3 pending']);
  selected[0].props.onPress();
  tabs.find(node => node.props.accessibilityLabel === 'Home').props.onPress();
  assert.deepEqual(routes, ['/photographer']);
});
