import { Stack, usePathname } from 'expo-router';
import { Platform, View, useWindowDimensions } from 'react-native';

import { NotificationOverlayProvider } from '@/components/notification-overlay';
import { BottomNav } from '@/components/bottom-nav';
import { ClientNavScrollProvider as NavScrollProvider } from '@/components/client-nav-scroll-provider';
import { PushNotificationBootstrap } from '@/components/push-notification-bootstrap';
import { useAdminPendingCount } from '@/hooks/use-admin-pending-count';
import { isBottomNavVisible } from '@/navigation/tab-navigation';
import { hasDashboardSidebar } from '@/styles/admin-dashboard.styles';
import { bottomNavStyles } from '@/styles/navigation.styles';
import { TabScreenMotion } from '@/components/tab-screen-motion';
import { useReducedMotionPreference } from '@/hooks/use-reduced-motion-preference';
import { getScreenMotionOptions, isMainTabScreen } from '@/navigation/screen-motion';

export default function PhotographerLayout() {
  const pathname = usePathname();
  const { width, fontScale } = useWindowDimensions();
  const dashboardSidebar = (pathname === '/photographer' || pathname === '/photographer/requests' || pathname === '/photographer/calendar'
    || pathname === '/photographer/services' || pathname === '/photographer/staff' || pathname === '/photographer/clients' || pathname === '/photographer/profile')
    && hasDashboardSidebar(width, fontScale);
  const showBottomNav = pathname !== '/photographer/calendar-slots' && isBottomNavVisible(pathname) && !dashboardSidebar;
  const reduceMotion = useReducedMotionPreference();

  return (
    <NavScrollProvider><NotificationOverlayProvider role="admin"><View style={bottomNavStyles.appShell}>
      <PushNotificationBootstrap />
      <Stack
        screenOptions={({ route }) => getScreenMotionOptions(route.name, 'photographer', reduceMotion, Platform.OS)}
        screenLayout={({ route, children }) => <TabScreenMotion
          enabled={!reduceMotion && isMainTabScreen(route.name, 'photographer')}>{children}</TabScreenMotion>}
      />
      {showBottomNav ? <AdminNavigation /> : null}
    </View></NotificationOverlayProvider></NavScrollProvider>
  );
}

function AdminNavigation() {
  const pendingCount = useAdminPendingCount();
  return <BottomNav pendingCount={pendingCount} />;
}
