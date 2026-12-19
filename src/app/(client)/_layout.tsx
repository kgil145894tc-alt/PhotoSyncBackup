import { Stack, usePathname } from 'expo-router';
import { Platform, View, useWindowDimensions } from 'react-native';

import { ClientMessagesProvider } from '@/features/messaging/client-messaging-modal';
import { ClientMessagesLauncher } from '@/components/client-page-chrome';
import { useBottomNavHeight } from '@/hooks/use-bottom-nav-height';
import { NotificationOverlayProvider } from '@/components/notification-overlay';
import { BottomNav } from '@/components/bottom-nav';
import { ClientNavScrollProvider } from '@/components/client-nav-scroll-provider';
import { PushNotificationBootstrap } from '@/components/push-notification-bootstrap';
import { CLIENT_TAB_ITEMS, isBottomNavVisible, usesClientPageHeader } from '@/navigation/tab-navigation';
import { bottomNavStyles } from '@/styles/navigation.styles';
import { TabScreenMotion } from '@/components/tab-screen-motion';
import { useReducedMotionPreference } from '@/hooks/use-reduced-motion-preference';
import { getScreenMotionOptions, isMainTabScreen } from '@/navigation/screen-motion';

export const unstable_settings = { initialRouteName: 'home' };

export default function ClientLayout() {
  const pathname = usePathname();
  const { width, fontScale } = useWindowDimensions();
  const mainPage = CLIENT_TAB_ITEMS.some(({ route }) => route === pathname);
  const desktopHeader = mainPage && usesClientPageHeader(Platform.OS, width, fontScale);
  const navHeight = useBottomNavHeight();
  const showBottomNav = !desktopHeader && isBottomNavVisible(pathname);
  const reduceMotion = useReducedMotionPreference();

  return (
    <ClientNavScrollProvider><ClientMessagesProvider><NotificationOverlayProvider role="client"><View style={bottomNavStyles.appShell}>
      <PushNotificationBootstrap />
      <Stack
        screenOptions={({ route }) => getScreenMotionOptions(route.name, 'client', reduceMotion, Platform.OS)}
        screenLayout={({ route, children }) => <TabScreenMotion
          enabled={!reduceMotion && isMainTabScreen(route.name, 'client')}>{children}</TabScreenMotion>}
      />
      {showBottomNav ? <BottomNav /> : null}
      {mainPage ? <ClientMessagesLauncher desktop={desktopHeader} navHeight={navHeight} /> : null}
    </View></NotificationOverlayProvider></ClientMessagesProvider></ClientNavScrollProvider>
  );
}
