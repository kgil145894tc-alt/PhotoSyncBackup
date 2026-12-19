import { Image } from 'expo-image';
import { Link } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import { useNotificationBell } from '@/components/notification-overlay';
import { useOpenClientMessages } from '@/features/messaging/client-messaging-modal';
import { useMessagingCapability, useMessagingUnreadCount } from '@/hooks/use-messaging';
import { CLIENT_TAB_ITEMS, getClientMessagesLauncherPlacement, type ClientTabRoute } from '@/navigation/tab-navigation';
import { homeStyles as styles } from '@/styles/home.styles';

export function ClientPageHeader({ active, desktop, unreadNotificationCount }: {
  active: ClientTabRoute;
  desktop: boolean;
  unreadNotificationCount: number | null;
}) {
  const insets = useSafeAreaInsets();
  const notificationBell = useNotificationBell();
  const unreadNotificationCountText = formatNotificationBadgeCount(unreadNotificationCount);

  return (
    <View style={[styles.headerShell, { paddingTop: insets.top }]}>
      <View style={[styles.header, desktop && styles.headerWide]}>
        <View style={styles.brandRow}>
          <Image source={require('@/assets/images/photosync-logo.png')} contentFit="contain"
            style={[styles.logo, desktop && styles.logoWide]} accessible={false} />
          <View style={styles.brandDivider} />
          <Text style={[styles.brand, desktop && styles.brandWide]}>PhotoSync</Text>
        </View>
        {desktop ? (
          <View role="navigation" style={styles.navigation}>
            {CLIENT_TAB_ITEMS.map(({ route, accessibilityLabel }) => {
              const selected = route === active;
              const profile = route === '/profile';
              const label = route === '/home' ? 'Home' : route === '/about' ? 'About' : accessibilityLabel;
              return (
                <Link key={route} href={route} asChild>
                  <Pressable accessibilityLabel={accessibilityLabel} aria-current={selected ? 'page' : undefined}
                    style={StyleSheet.flatten([styles.navLink, profile && styles.profileLink])}>
                    {profile ? <Svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth={1.5} accessible={false}>
                      <Path d="M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2H4z" />
                    </Svg> : null}
                    <Text style={[styles.navText, selected && styles.navSelected]}>{label}</Text>
                  </Pressable>
                </Link>
              );
            })}
          </View>
        ) : null}
        <Pressable
          accessibilityLabel={unreadNotificationCount === null ? 'Open notifications'
            : `Open notifications, ${unreadNotificationCount} unread`}
          accessibilityRole="button" {...notificationBell} style={styles.iconButton}>
          <BellIcon color="#FFFFFF" size={desktop ? 32 : 27} />
          {unreadNotificationCountText ? <Text style={styles.badge}>{unreadNotificationCountText}</Text> : null}
        </Pressable>
      </View>
    </View>
  );
}

export function ClientMessagesLauncher({ desktop, navHeight }: { desktop: boolean; navHeight: number }) {
  const insets = useSafeAreaInsets();
  const messaging = useMessagingCapability();
  const openMessages = useOpenClientMessages();
  const unreadMessages = useMessagingUnreadCount();

  if (!messaging.enabled || messaging.role !== 'client') return null;

  const { bottom, right, size } = getClientMessagesLauncherPlacement(desktop, navHeight);

  return (
    <Pressable accessibilityRole="button" accessibilityLabel={unreadMessages ? `Open messages, ${unreadMessages} unread` : 'Open messages'}
      onPress={() => openMessages()}
      style={({ pressed }) => [styles.messagesButton, { zIndex: 5, bottom: insets.bottom + bottom,
        right: insets.right + right, width: size, height: size }, pressed && styles.pressed]}>
      <Svg width={30} height={30} viewBox="0 0 24 24" accessible={false}>
        <Path fill="#FFFFFF" d="M12 3C6.5 3 2 6.6 2 11c0 2.4 1.4 4.5 3.5 6l-.8 4 4.5-2.3c.9.2 1.8.3 2.8.3 5.5 0 10-3.6 10-8s-4.5-8-10-8Z" />
        <Path stroke="#355579" strokeWidth={2} strokeLinecap="round" d="M8 11h.1m3.9 0h.1m3.9 0h.1" />
      </Svg>
      {unreadMessages ? <Text style={styles.badge}>{formatNotificationBadgeCount(unreadMessages)}</Text> : null}
    </Pressable>
  );
}

function formatNotificationBadgeCount(count: number | null) {
  if (count === null || count <= 0) {
    return '';
  }

  return count > 99 ? '99+' : String(count);
}

function BellIcon({
  color = '#142C4C',
  size,
}: {
  color?: string;
  size: number;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M18 16V11C18 7.7 16 5.2 13 4.4V3.8C13 3.1 12.5 2.6 11.8 2.6C11.1 2.6 10.6 3.1 10.6 3.8V4.4C7.7 5.1 5.8 7.7 5.8 11V16L4.4 18H19.4L18 16Z"
        fill={color}
      />
      <Path
        d="M9.8 19.4C10.2 20.3 11 20.8 12 20.8C13 20.8 13.8 20.3 14.2 19.4"
        stroke={color}
        strokeLinecap="round"
        strokeWidth={1.8}
      />
    </Svg>
  );
}
