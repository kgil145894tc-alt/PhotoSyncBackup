import { useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useMemo } from 'react';
import { ScrollView, Text, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DashboardNavigation } from '@/components/admin-dashboard-navigation';
import { PhotographerAssignmentSettings } from '@/components/photographer-assignment-settings';
import { useBottomNavHeight } from '@/hooks/use-bottom-nav-height';
import { useClientNavScroll } from '@/hooks/use-client-nav-scroll';
import { useNotificationUnreadCount } from '@/hooks/use-notification-unread-count';
import { createDashboardStyles, hasDashboardSidebar } from '@/styles/admin-dashboard.styles';
import { createAdminStaffStyles } from '@/styles/admin-staff.styles';

export default function PhotographerStaffScreen() {
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const initialTab = tab === 'event-team' ? 'Event Team' : 'Studio Photographers';
  const navHeight = useBottomNavHeight('admin');
  const navScroll = useClientNavScroll();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const desktop = hasDashboardSidebar(width, fontScale);
  const dashboard = useMemo(() => createDashboardStyles(width, fontScale), [width, fontScale]);
  const ui = useMemo(() => createAdminStaffStyles(width, fontScale, desktop), [width, fontScale, desktop]);
  const { unreadCount } = useNotificationUnreadCount();

  return (
    <DashboardNavigation active="staff" desktop={desktop} notifications={unreadCount} styles={dashboard}>
      <StatusBar style="dark" />
      <ScrollView {...navScroll} style={ui.screen} keyboardShouldPersistTaps="handled"
        contentContainerStyle={[dashboard.content, { paddingBottom: (desktop ? 0 : navHeight) + insets.bottom + 24 }]}>
        <Text accessibilityRole="header" style={dashboard.title}>Staff</Text>
        <Text style={dashboard.subtitle}>Manage studio photographers and event teams.</Text>
        <PhotographerAssignmentSettings key={initialTab} initialTab={initialTab} ui={ui} />
      </ScrollView>
    </DashboardNavigation>
  );
}
