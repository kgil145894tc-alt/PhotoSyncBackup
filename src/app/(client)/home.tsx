import { Image } from 'expo-image';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { ClientMessagesLauncher, ClientPageHeader } from '@/components/client-page-chrome';
import { HomeHighlights } from '@/components/home-highlights';
import { useBottomNavHeight } from '@/hooks/use-bottom-nav-height';
import { useClientHomeHighlights } from '@/hooks/use-client-home-highlights';
import { useClientNavScroll } from '@/hooks/use-client-nav-scroll';
import { useNotificationUnreadCount } from '@/hooks/use-notification-unread-count';
import { usesClientPageHeader } from '@/navigation/tab-navigation';
import { homeStyles as styles } from '@/styles/home.styles';

export default function HomePageScreen() {
  const navHeight = useBottomNavHeight();
  const navScroll = useClientNavScroll();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const desktop = usesClientPageHeader(Platform.OS, width, fontScale);
  const { unreadCount: unreadNotificationCount, error: notificationError, isRefreshing: isCountRefreshing,
    refresh: refreshNotificationCount } = useNotificationUnreadCount();
  const { highlights, error: highlightsError, isLoading: isLoadingHighlights,
    isRefreshing: isRefreshingHighlights, refresh: refreshHighlights, getHighlight } = useClientHomeHighlights();

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <ScrollView {...navScroll} style={styles.scroll} contentContainerStyle={{
        paddingBottom: desktop ? 24 : navHeight + insets.bottom + 24,
      }}>
        <View style={[styles.hero, desktop && styles.heroWide]}>
          <Image contentFit="cover" contentPosition={desktop ? { top: '49%', left: '50%' } : 'center'}
            source={require('@/assets/images/Home.png')} style={styles.backdrop} />
          <Svg width="100%" height="100%" style={styles.backdrop} accessible={false}>
            <Defs>
              <LinearGradient id="home-hero-shade" x1="0%" y1="0%" x2="100%" y2="0%">
                <Stop offset="0%" stopColor="#071B30" stopOpacity={0.9} />
                <Stop offset="50%" stopColor="#071B30" stopOpacity={desktop ? 0.2 : 0.56} />
                <Stop offset="100%" stopColor="#071B30" stopOpacity={desktop ? 0.22 : 0.3} />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height="100%" fill="url(#home-hero-shade)" />
          </Svg>
          <ClientPageHeader active="/home" desktop={desktop} unreadNotificationCount={unreadNotificationCount} />
          <View style={[styles.heroContent, desktop && styles.heroContentWide,
            desktop && { minHeight: Math.min(484, Math.max(370, width * 0.252)) }]}>
            {notificationError ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Retry notification count"
                disabled={isCountRefreshing} onPress={() => { void refreshNotificationCount(); }}
                style={styles.retryNotice}>
                <Text accessibilityRole="alert" style={styles.noticeText}>
                  {unreadNotificationCount === null
                    ? 'Couldn’t load the notification count. Tap to try again.'
                    : 'Couldn’t update the notification count. Showing the last known count. Tap to try again.'}
                </Text>
              </Pressable>
            ) : null}
            <View style={styles.heroEyebrow}>
              <View style={styles.heroRule} />
              <Text style={styles.heroKicker}>PHOTOSYNC STUDIO</Text>
              <View style={styles.heroRule} />
            </View>
            <Text accessibilityRole="header" style={[styles.headline, desktop && styles.headlineWide]}>
              {'Capture your\n'}<Text style={[styles.script, desktop && styles.scriptWide]}>Timeless</Text>{' Moments.'}
            </Text>
            <Text style={[styles.subtitle, desktop && styles.subtitleWide]}>
              Professional photography{'\n'}for life&apos;s meaningful stories.
            </Text>
            <Pressable accessibilityRole="button" onPress={() => router.push('/services')}
              style={({ pressed }) => [styles.bookButton, desktop && styles.bookButtonWide, pressed && styles.pressed]}>
              <Text style={[styles.bookText, desktop && styles.bookTextWide]}>Book a session</Text>
            </Pressable>
          </View>
        </View>
        <View style={[styles.highlights, desktop && styles.highlightsWide]}>
          <Svg width="100%" height={156} viewBox="0 0 1920 156" preserveAspectRatio="none"
            style={styles.galleryBackdrop} accessible={false} pointerEvents="none">
            <Path fill="#FCF8F5" d="M0 0h1920v12c-200-18-320-10-404 44-102 64-119 99-340 96 126-27 173-124 272-151H162C96 24 71 72 0 89Z" />
          </Svg>
          <HomeHighlights wide={desktop} items={highlights} isLoading={isLoadingHighlights} error={highlightsError}
            isRefreshing={isRefreshingHighlights} onRetry={() => { void refreshHighlights(); }}
            onSelect={(item) => {
              const current = getHighlight(item.id);
              if (current) router.push({ pathname: '/services/[slug]', params: { slug: current.slug } });
            }} />
        </View>
      </ScrollView>
      <ClientMessagesLauncher desktop={desktop} navHeight={navHeight} />
    </View>
  );
}
