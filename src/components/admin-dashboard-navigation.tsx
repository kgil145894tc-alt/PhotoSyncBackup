import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { showAppAlert } from '@/components/app-alert';
import { useNotificationBell } from '@/components/notification-overlay';
import { LogoutConfirmationModal } from '@/components/logout-confirmation-modal';
import { useAdminPendingCount } from '@/hooks/use-admin-pending-count';
import { useMessagingCapability, useMessagingUnreadCount } from '@/hooks/use-messaging';
import { useMountedRef } from '@/hooks/use-mounted-ref';
import { signOutPhotoSync } from '@/services/auth';
import { type DashboardStyles } from '@/styles/admin-dashboard.styles';

const destinations = [
  { icon: 'home', label: 'Home', route: '/photographer' },
  { icon: 'clients', label: 'All Clients', route: '/photographer/clients' },
  { icon: 'requests', label: 'Requests', route: '/photographer/requests' },
  { icon: 'calendar', label: 'Calendar', route: '/photographer/calendar' },
  { icon: 'services', label: 'Services', route: '/photographer/services' },
  { icon: 'staff', label: 'Staff', route: '/photographer/staff' },
  { icon: 'messages', label: 'Messages', route: '/photographer/messages' },
  { icon: 'profile', label: 'Profile', route: '/photographer/profile' },
] as const;

type Icon = typeof destinations[number]['icon'] | 'notifications' | 'logout';

function NavigationIcon({ name, color = '#FFFFFF' }: { name: Icon; color?: string }) {
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke={color}
      strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      {name === 'home' && <Path d="M2 11 12 2l10 9M5 9v12h5v-8h4v8h5V9" />}
      {name === 'clients' && <>
        <Circle cx={8} cy={8} r={3} fill={color} /><Circle cx={17} cy={8} r={2.5} fill={color} />
        <Path d="M1 20a7 7 0 0 1 14 0Zm14-6a5.5 5.5 0 0 1 8 6h-6a9 9 0 0 0-2-6" fill={color} stroke="none" />
      </>}
      {name === 'requests' && <>
        <Rect x={3} y={3} width={18} height={18} rx={2} />
        <Path d="M7 7h.3M7 12h.3M7 17h.3M11 7h6M11 12h6M11 17h6" />
      </>}
      {name === 'calendar' && <Path d="M3 5h18v16H3zM7 3v4m10-4v4M3 10h18" />}
      {name === 'services' && <Path fill={color} stroke="none" d="M3 3h8v10H3zm10 0h8v6h-8zM3 15h8v6H3zm10-4h8v10h-8z" />}
      {name === 'staff' && <>
        <Circle cx={11} cy={6} r={4} fill={color} stroke="none" />
        <Path d="M2 21v-3a9 7 0 0 1 16-4h-7v7Z" fill={color} stroke="none" />
        <Rect x={12} y={14} width={10} height={7} rx={1} /><Path d="M15 17h4" />
      </>}
      {name === 'messages' && <Path d="M12 3C6 3 2 6.6 2 11c0 2.5 1.3 4.7 3.5 6.2L5 22l5.2-3.2L12 19c5.8 0 10-3.5 10-8S18 3 12 3ZM7 9h10M7 13h6" />}
      {name === 'profile' && <>
        <Circle cx={12} cy={8} r={4} fill={color} stroke="none" />
        <Path d="M4 21a8 7 0 0 1 16 0Z" fill={color} stroke="none" />
      </>}
      {name === 'logout' && <Path d="M12 3H4v18h8M10 12h12m-5-5 5 5-5 5" />}
      {name === 'notifications' && <Path d="M4 18h16c-2-3-2-4-2-8a6 6 0 0 0-12 0c0 4 0 5-2 8ZM10 21a3 3 0 0 0 4 0M12 2v2" />}
    </Svg>
  );
}

function Brand({ styles }: { styles: DashboardStyles }) {
  return (
    <View style={styles.brand}>
      <Image source={require('@/assets/images/photosync-logo.png')} style={styles.logo} contentFit="contain" accessible={false} />
      <View>
        <Text style={styles.wordmark}>PhotoSync</Text>
        <Text style={styles.studio}>STUDIO ADMIN</Text>
      </View>
    </View>
  );
}

function Sidebar({ active, styles, messages }: { active: DashboardNavigationProps['active']; styles: DashboardStyles; messages: number | null }) {
  const pending = useAdminPendingCount();
  const mounted = useMountedRef();
  const [confirming, setConfirming] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  async function logout() {
    if (signingOut) return;
    setSigningOut(true);
    setConfirming(false);
    try {
      await signOutPhotoSync();
    } catch {
      if (mounted.current) showAppAlert('Could not sign out', 'Please try again.');
    } finally {
      if (mounted.current) setSigningOut(false);
    }
  }

  return (
    <View style={styles.sidebar}>
      <Svg width="100%" height="100%" style={{ position: 'absolute', left: 0, top: 0 }} pointerEvents="none">
        <Defs>
          <LinearGradient id="sidebar" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor="#142C4C" /><Stop offset="100%" stopColor="#1D3657" />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#sidebar)" />
      </Svg>
      <ScrollView contentContainerStyle={styles.sidebarContent} showsVerticalScrollIndicator={false}>
        <Brand styles={styles} />
        <View style={styles.links}>
          {destinations.map(({ icon, label, route }) => {
            if (icon === 'messages' && messages === null) return null;
            const selected = icon === active;
            const count = icon === 'messages' ? messages : icon === 'requests' ? pending : null;
            return (
              <Pressable key={route} accessibilityRole="tab" accessibilityState={{ selected }}
                accessibilityLabel={count ? label + ', ' + count + (icon === 'requests' ? ' pending' : ' unread') : label}
                onPress={() => { if (!selected) router.push(route); }}
                style={({ pressed }) => [styles.link, selected && styles.selected, pressed && styles.pressed]}>
                <NavigationIcon name={icon} />
                <Text style={styles.linkText}>{label}</Text>
                {count ? <View style={styles.linkCount}>
                  <Text style={styles.linkCountText}>{count > 99 ? '99+' : count}</Text>
                </View> : null}
              </Pressable>
            );
          })}
        </View>
        <View style={styles.logoutArea}>
          <Pressable accessibilityRole="button" accessibilityLabel="Logout" disabled={signingOut}
            onPress={() => setConfirming(true)} style={({ pressed }) => [styles.logout, pressed && styles.pressed]}>
            <Text style={styles.linkText}>Logout</Text>
            <NavigationIcon name="logout" />
          </Pressable>
        </View>
      </ScrollView>
      <LogoutConfirmationModal visible={confirming} isLoading={signingOut}
        onCancel={() => setConfirming(false)} onConfirm={logout} />
    </View>
  );
}

type DashboardNavigationProps = {
  active?: typeof destinations[number]['icon'];
  children: ReactNode;
  desktop: boolean;
  notifications: number | null;
  styles: DashboardStyles;
};

export function DashboardNavigation({ active = 'home', children, desktop, notifications, styles }: DashboardNavigationProps) {
  const insets = useSafeAreaInsets();
  const notificationBell = useNotificationBell();
  const capability = useMessagingCapability();
  const unread = useMessagingUnreadCount();
  const messages = capability.enabled && !capability.loading && !capability.error && capability.role === 'admin'
    ? unread : null;

  function toolbarButton(icon: 'messages' | 'notifications', count: number | null) {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={'Open ' + icon + (count ? ', ' + count + ' unread' : '')}
        {...(icon === 'notifications' ? notificationBell : { onPress: () => router.push('/photographer/messages') })}
        style={({ pressed }) => [styles.toolbarAction, pressed && styles.pressed]}>
        <NavigationIcon name={icon} color="#142C4C" />
        {count ? <View style={styles.badge}>
          <Text style={styles.badgeText}>{count > 99 ? '99+' : count}</Text>
        </View> : null}
      </Pressable>
    );
  }

  return (
    <View style={[styles.screen, { paddingLeft: insets.left, paddingRight: insets.right }]}>
      {desktop && <Sidebar active={active} styles={styles} messages={messages} />}
      <View style={styles.main}>
        <View style={[styles.toolbar, { paddingTop: insets.top, minHeight: styles.toolbar.minHeight + insets.top }]}>
          {!desktop && <View style={styles.mobileBrand}><Brand styles={styles} /></View>}
          {messages !== null && toolbarButton('messages', messages)}
          {toolbarButton('notifications', notifications)}
          <Pressable accessibilityRole="button" accessibilityLabel="Open profile"
            onPress={() => router.push('/photographer/profile')}
            style={({ pressed }) => [styles.toolbarAction, pressed && styles.pressed]}>
            <View style={styles.initials}><Text style={styles.initialsText}>PS</Text></View>
          </Pressable>
        </View>
        {children}
      </View>
    </View>
  );
}
