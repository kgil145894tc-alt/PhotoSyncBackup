import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';

import { useMessagingCapability, useMessagingUnreadCount } from '@/hooks/use-messaging';
import { type UserRole } from '@/types/auth';
import { useOpenClientMessages } from './client-messaging-modal';
import { messagingStyles as styles } from './messaging.styles';

/** Capability only: mounting this on an existing page must not open message storage. */
export function MessagingEntry({ role, bookingId }: { role: UserRole; bookingId?: string }) {
  const capability = useMessagingCapability();
  const openMessages = useOpenClientMessages();
  const unreadCount = useMessagingUnreadCount();
  if (capability.loading || !capability.enabled || capability.error || capability.role !== role) return null;

  return <Pressable accessibilityRole="button" accessibilityLabel={bookingId ? 'Message studio about this booking' : `Messages${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`}
    onPress={() => role === 'admin' ? router.push('/photographer/messages') : openMessages({ bookingId })}
    style={({ pressed }) => [styles.entry, pressed && styles.pressed]}>
    <View style={styles.row}>
      <View style={styles.copy}>
        <Text style={styles.title}>{bookingId ? 'Message studio' : 'Messages'}</Text>
        <Text style={styles.body}>{role === 'admin' ? 'Conversations with your clients' : bookingId ? 'Ask a question about this session' : 'Questions and updates from your studio'}</Text>
      </View>
      {unreadCount > 0 ? <View style={styles.badge}><Text style={styles.badgeText}>{unreadCount > 99 ? '99+' : unreadCount}</Text></View> : null}
      <Text accessible={false} style={styles.title}>›</Text>
    </View>
  </Pressable>;
}
