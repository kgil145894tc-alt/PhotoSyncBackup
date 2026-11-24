import { Image } from 'expo-image';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

export function AuthLoadingScreen({ error, onRetry, diagnosticCode }: { error?: string | null; onRetry?: () => void; diagnosticCode?: string }) {
  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <Image
        contentFit="cover"
        source={require('@/assets/images/splash-background.png')}
        style={StyleSheet.absoluteFill}
      />
      <Image
        contentFit="contain"
        source={require('@/assets/images/photosync-logo.png')}
        style={styles.logo}
      />
      {!error ? <ActivityIndicator color="#FFFFFF" size="large" /> : null}
      <Text testID={error ? `startup-error-${diagnosticCode ?? 'auth-session'}` : 'startup-restoring'} accessibilityRole={error ? 'alert' : undefined} accessibilityLiveRegion="polite" style={styles.message}>
        {error || 'Loading PhotoSync…'}
      </Text>
      {error && onRetry ? <Pressable accessibilityRole="button" accessibilityLabel="Retry opening PhotoSync"
        onPress={onRetry} style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}>
        <Text style={styles.retryText}>Retry</Text>
      </Pressable> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#021526',
    padding: 32,
    gap: 20,
  },
  logo: { width: 120, height: 100 },
  message: {
    color: '#FFFFFF',
    fontFamily: 'Inter',
    fontSize: 16,
    textAlign: 'center',
  },
  retryButton: { minHeight: 48, minWidth: 120, borderRadius: 12, backgroundColor: '#DAE6F6', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, paddingVertical: 12 },
  retryText: { color: '#142C4C', fontFamily: 'InterBold', fontSize: 16 },
  pressed: { opacity: 0.78 },
});
