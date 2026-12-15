import { Image } from 'expo-image';
import { Pressable, Text, View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { homeStyles as styles } from '@/styles/home.styles';
import { type ServiceHighlight } from '@/types/services';

export function HomeHighlights({ items, isLoading, isRefreshing, error, wide = false, onRetry, onSelect }: {
  items: ServiceHighlight[];
  isLoading: boolean;
  isRefreshing: boolean;
  error: string | null;
  wide?: boolean;
  onRetry: () => void;
  onSelect: (service: ServiceHighlight) => void;
}) {
  const galleryStyle = [styles.gallery, wide && styles.galleryWide];

  return <>
    <View style={styles.galleryHeading}>
      <View style={styles.galleryEyebrow}>
        <View style={styles.galleryRule} />
        <Text style={styles.galleryKicker}>OUR HIGHLIGHTS</Text>
        <View style={styles.galleryRule} />
      </View>
      <Text accessibilityRole="header" style={[styles.galleryTitle, wide && styles.galleryTitleWide]}>
        A Glimpse of Our Work
      </Text>
    </View>
    {isLoading && !items.length ? (
      <View accessibilityLabel="Loading highlights" style={galleryStyle}>
        {Array.from({ length: wide ? 3 : 1 }, (_, index) => (
          <View key={index} style={[styles.card, wide && styles.cardWide]} />
        ))}
      </View>
    ) : items.length ? (
      <View style={galleryStyle}>
        {items.map((item, index) => (
          <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={item.name}
            accessibilityHint="Opens this service." onPress={() => onSelect(item)}
            style={({ pressed }) => [styles.card, wide && styles.cardWide, pressed && styles.pressed]}>
            <Image contentFit="cover" source={{ uri: item.imageUrl }} style={styles.backdrop} accessible={false} />
            <Svg width="100%" height="100%" style={styles.backdrop} accessible={false}>
              <Defs>
                <LinearGradient id={`highlight-shade-${index}`} x1="0%" y1="45%" x2="0%" y2="100%">
                  <Stop offset="0%" stopColor="#071B30" stopOpacity={0} />
                  <Stop offset="100%" stopColor="#071B30" stopOpacity={0.8} />
                </LinearGradient>
              </Defs>
              <Rect width="100%" height="100%" fill={`url(#highlight-shade-${index})`} />
            </Svg>
            <View style={styles.cardCaption}>
              <HighlightIcon name={item.slug} />
              <Text style={[styles.cardName, wide && styles.cardNameWide]}>{item.name}</Text>
            </View>
          </Pressable>
        ))}
        {wide ? Array.from({ length: Math.max(0, 3 - items.length) }, (_, index) => (
          <View key={index} style={styles.cardWide} />
        )) : null}
      </View>
    ) : !error ? <Text style={styles.message}>Studio highlights will appear here once service photos are available.</Text> : null}
    {error ? (
      <View style={styles.gallery}>
        <Text accessibilityRole="alert" style={styles.message}>{error}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Retry loading highlights"
          disabled={isLoading || isRefreshing} onPress={onRetry}
          style={({ pressed }) => [styles.retry, pressed && styles.pressed]}>
          <Text style={styles.retryText}>Try again</Text>
        </Pressable>
      </View>
    ) : null}
  </>;
}

function HighlightIcon({ name }: { name: string }) {
  const path = /wedding/.test(name)
    ? 'M20.8 5.4a5.4 5.4 0 0 0-7.6 0L12 6.6l-1.2-1.2a5.4 5.4 0 0 0-7.6 7.6L12 22l8.8-9a5.4 5.4 0 0 0 0-7.6Z'
    : /portrait/.test(name)
      ? 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2H4Z'
      : 'M4 5h16v16H4z M8 3v4m8-4v4M4 10h16';
  return (
    <Svg width={21} height={21} viewBox="0 0 24 24" stroke="#FFFFFF" fill="none"
      strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" accessible={false}>
      <Path d={path} />
    </Svg>
  );
}
