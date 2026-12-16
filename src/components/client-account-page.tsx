import { Image } from 'expo-image';
import { StatusBar } from 'expo-status-bar';
import type { ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions, type ScrollViewProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import { ClientPageHeader } from '@/components/client-page-chrome';
import { KeyboardFormScrollView } from '@/components/keyboard-form-scroll-view';
import { useBottomNavHeight } from '@/hooks/use-bottom-nav-height';
import { useNotificationUnreadCount } from '@/hooks/use-notification-unread-count';
import { clientAccountContent, clientAccountContentWide } from '@/styles/responsive.styles';
import { usesClientPageHeader } from '@/navigation/tab-navigation';

export function useClientAccountLayout() {
  const { width, fontScale } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const navHeight = useBottomNavHeight();
  const desktop = usesClientPageHeader(Platform.OS, width, fontScale);

  return {
    desktop,
    wide: Platform.OS === 'web' && width / fontScale >= 760,
    // Leave room to scroll the last action above the fixed messaging launcher.
    bottomPadding: bottom + (desktop ? 120 : navHeight + 86),
  };
}

export function ClientAccountPage({ children }: { children: ReactNode }) {
  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <Image source={require('@/assets/images/about/about-bg-book.png')} style={styles.backdrop}
        contentFit="cover" accessible={false} />
      {children}
    </View>
  );
}

export function ClientAccountBanner({ active, desktop, title, onBack }: {
  active: '/book' | '/profile';
  desktop: boolean;
  title: string;
  onBack?: () => void;
}) {
  const { unreadCount } = useNotificationUnreadCount();
  const image = active === '/book'
    ? require('@/assets/services/services-hero.png')
    : require('@/assets/images/about/about-hero.png');

  return (
    <View style={styles.banner}>
      <Image source={image} style={styles.backdrop} contentFit="cover" accessible={false} />
      <View style={styles.shade} />
      <ClientPageHeader active={active} desktop={desktop} unreadNotificationCount={unreadCount} />
      <View style={[styles.bannerCopy, desktop && styles.bannerCopyWide]}>
        {onBack ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Back to my bookings"
            onPress={onBack} style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}>
            <Svg width={17} height={17} viewBox="0 0 24 24" fill="none" stroke="#FFFFFF"
              strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" accessible={false}>
              <Path d="M20 12H4m6-6-6 6 6 6" />
            </Svg>
            <Text style={styles.backText}>My Bookings</Text>
          </Pressable>
        ) : null}
        <Text accessibilityRole="header" style={[styles.title, desktop && styles.titleWide]}>{title}</Text>
        <View style={styles.accent} />
      </View>
    </View>
  );
}

export function ClientAccountScroll({ banner, bottomPadding, wide, children, ...scrollProps }: ScrollViewProps & {
  banner: ReactNode;
  wide: boolean;
  bottomPadding: number;
}) {
  return (
    <KeyboardFormScrollView alwaysBounceVertical={Boolean(scrollProps.refreshControl)} {...scrollProps} style={styles.scroll} keyboardShouldPersistTaps="handled">
      {banner}
      <View style={[clientAccountContent, wide && clientAccountContentWide, { paddingBottom: bottomPadding }]}>
        {children}
      </View>
    </KeyboardFormScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F5EFEB' },
  backdrop: { ...StyleSheet.absoluteFill },
  scroll: { flex: 1 },
  banner: { backgroundColor: '#142C4C', overflow: 'hidden' },
  shade: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(8, 22, 38, 0.64)' },
  bannerCopy: { minHeight: 166, justifyContent: 'center', gap: 12, paddingHorizontal: 24, paddingVertical: 22 },
  bannerCopyWide: {
    width: '80%', maxWidth: 1500, alignSelf: 'center',
    minHeight: 236, paddingHorizontal: 0, paddingVertical: 32,
  },
  title: { color: '#FFFFFF', fontFamily: 'Jomolhari', fontSize: 36, lineHeight: 48 },
  titleWide: { fontSize: 56, lineHeight: 69 },
  accent: { width: 50, height: 3, borderRadius: 2, backgroundColor: '#A6BFE4' },
  backButton: { alignSelf: 'flex-start', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  backText: { color: '#FFFFFF', fontFamily: 'InterSemiBold', fontSize: 14 },
  pressed: { opacity: 0.78 },
});
