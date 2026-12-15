import { Image } from 'expo-image';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { FlatList, Platform, Pressable, RefreshControl, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import { ClientCatalogNotice } from '@/components/client-catalog-notice';
import { ClientMessagesLauncher, ClientPageHeader } from '@/components/client-page-chrome';
import { useBottomNavHeight } from '@/hooks/use-bottom-nav-height';
import { useClientNavScroll } from '@/hooks/use-client-nav-scroll';
import { useClientServiceCatalog } from '@/hooks/use-client-service-catalog';
import { useNotificationUnreadCount } from '@/hooks/use-notification-unread-count';
import { usesClientPageHeader } from '@/navigation/tab-navigation';
import { clientServicesStyles as styles } from '@/styles/client-services.styles';

export default function ServicesScreen() {
  const navHeight = useBottomNavHeight();
  const navScroll = useClientNavScroll();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const desktop = usesClientPageHeader(Platform.OS, width, fontScale);
  const { unreadCount } = useNotificationUnreadCount();
  const state = useClientServiceCatalog();
  const { services, isLoading } = state;
  const columns = desktop ? 2 : 1;

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <Image source={require('@/assets/images/book-background.png')} style={styles.backdrop}
        contentFit="cover" accessible={false} />
      <FlatList
        key={columns}
        {...navScroll}
        numColumns={columns}
        columnWrapperStyle={desktop ? styles.desktopRow : undefined}
        refreshControl={
          <RefreshControl
            refreshing={!isLoading && state.isRefreshing}
            enabled={Boolean(state.accountId)}
            onRefresh={() => { void state.refresh(); }}
          />
        }
        style={styles.scroll}
        contentContainerStyle={{ paddingBottom: desktop ? 68 : navHeight + insets.bottom + 24 }}
        data={services}
        extraData={state}
        keyExtractor={(item) => item.id}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={7}
        ListHeaderComponent={
          <>
            <View style={styles.banner}>
              <Image contentFit="cover" source={require('@/assets/services/services-hero.png')}
                style={styles.backdrop} accessible={false} />
              <View style={styles.bannerShade} />
              <ClientPageHeader active="/services" desktop={desktop} unreadNotificationCount={unreadCount} />
              <View style={[styles.bannerContent, desktop && styles.bannerContentWide,
                desktop && { minHeight: Math.min(320, Math.max(240, width / 6)) }]}>
                <View style={styles.bannerCopy}>
                  <View accessibilityRole="header" accessibilityLabel="Different Stories. Beautifully Captured">
                    <Text style={[styles.bannerTitle, desktop && styles.bannerTitleWide]}>Different Stories.</Text>
                    <View style={styles.titleRow}>
                      <Text style={[styles.bannerTitle, desktop && styles.bannerTitleWide]}>
                        <Text style={[styles.script, desktop && styles.scriptWide]}>Beautifully</Text>{' Captured'}
                      </Text>
                      <Image source={require('@/assets/icons/home-camera-white.png')} contentFit="contain"
                        style={[styles.camera, desktop && styles.cameraWide]} accessible={false} />
                    </View>
                  </View>
                  <Text style={[styles.bannerText, desktop && styles.bannerTextWide]}>
                    From milestones to once-in-a-lifetime moments, we&apos;re here to capture what matters the most.
                  </Text>
                </View>
              </View>
            </View>
            <View style={[styles.catalogStart, desktop && styles.catalogStartWide]} />
            {state.error ? (
              <View style={[styles.notice, desktop && styles.noticeWide]}>
                <ClientCatalogNotice error={state.error} isRefreshing={state.isRefreshing}
                  onRetry={() => { void state.refresh(); }} />
              </View>
            ) : null}
          </>
        }
        renderItem={({ item: service }) => (
          <View style={[styles.cell, desktop && styles.cellWide]}>
            <Pressable
              accessibilityRole="button" accessibilityLabel={service.cardTitle}
              onPress={() => {
                if (state.isCurrentSession()) router.push({ pathname: '/services/[slug]', params: { slug: service.slug } });
              }}
              style={({ pressed }) => [styles.card, desktop && styles.cardWide, pressed && styles.pressed]}
            >
              <Image contentFit="cover" source={service.image}
                style={[styles.thumbnail, desktop && styles.thumbnailWide]} accessible={false} />
              <View style={[styles.cardBody, desktop && styles.cardBodyWide]}>
                <View style={styles.copy}>
                  {service.category && service.category.toLowerCase() !== service.cardTitle.toLowerCase() ? (
                    <Text style={styles.category}>{service.category}</Text>
                  ) : null}
                  <Text style={[styles.cardTitle, desktop && styles.cardTitleWide]}>{service.cardTitle}</Text>
                  {service.cardDescription ? (
                    <Text style={[styles.cardDescription, desktop && styles.cardDescriptionWide]}>{service.cardDescription}</Text>
                  ) : null}
                </View>
                <View style={[styles.arrow, desktop && styles.arrowWide]}>
                  <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="#142C4C"
                    strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" accessible={false}>
                    <Path d="M4 12h15m-6-6 6 6-6 6" />
                  </Svg>
                </View>
              </View>
            </Pressable>
          </View>
        )}
        ListEmptyComponent={
          <View style={[styles.notice, desktop && styles.noticeWide]}>
            {isLoading ? (
              <Text accessibilityRole="progressbar" style={styles.cardDescription}>Loading services...</Text>
            ) : null}
            {state.hasLoaded ? (
              <View style={styles.empty}>
                <Text style={styles.cardTitle}>No services available</Text>
                <Text style={styles.cardDescription}>The studio has no available services at the moment.</Text>
              </View>
            ) : null}
          </View>
        }
      />
      <ClientMessagesLauncher desktop={desktop} navHeight={navHeight} />
    </View>
  );
}
