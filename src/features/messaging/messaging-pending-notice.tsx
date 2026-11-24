import { Text } from 'react-native';

import { useMessagingPendingCount, useMessagingRecoveryHint } from '@/hooks/use-messaging';
import { messagingStyles as styles } from './messaging.styles';

export function MessagingPendingNotice() {
  const count = useMessagingPendingCount();
  const recoveryHint = useMessagingRecoveryHint();
  if (count === 0 && !recoveryHint) return null;
  return <Text accessibilityRole="alert" style={[styles.noticeText, { marginTop: 12, textAlign: 'center' }]}>
    {count === 0 ? 'Unsent messages on this device will be removed when you log out.'
      : `${count === 1 ? 'You have 1 unsent message.' : `You have ${count} unsent messages.`} Logging out removes unsent messages and drafts from this device.`}
  </Text>;
}
