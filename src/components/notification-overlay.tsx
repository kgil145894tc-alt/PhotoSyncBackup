import { router } from 'expo-router';
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from 'react';
import { Modal, Platform, Pressable, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NotificationInboxView } from '@/components/notification-inbox-view';
import { useBottomNavHeight } from '@/hooks/use-bottom-nav-height';
import { useNotificationInbox } from '@/hooks/use-notification-inbox';
import { getClientMessagesLauncherPlacement, usesClientPageHeader } from '@/navigation/tab-navigation';
import { notificationInboxStyles as styles } from '@/styles/notification-inbox.styles';

const OpenNotificationsContext = createContext<(bellBottom?: number) => void>(() => {});
const gutter = 12;

export function useOpenNotifications() {
  return useContext(OpenNotificationsContext);
}

export function useNotificationBell() {
  const ref = useRef<View>(null);
  const open = useOpenNotifications();

  function openFromBell() {
    const button = ref.current;
    if (!button) {
      open();
      return;
    }
    button.measureInWindow((_x, y, _width, height) => {
      if (ref.current === button) open(height > 0 && Number.isFinite(y) ? y + height : undefined);
    });
  }

  return { ref, onPress: openFromBell };
}

export function NotificationOverlayProvider({ role, children }: { role: 'client' | 'admin'; children: ReactNode }) {
  const [position, setPosition] = useState<{ bellBottom?: number } | null>(null);
  const open = useCallback((bellBottom?: number) => setPosition({ bellBottom }), []);
  const close = useCallback(() => setPosition(null), []);

  return (
    <OpenNotificationsContext.Provider value={open}>
      {children}
      {position ? <Modal transparent visible animationType="none" onRequestClose={close}>
        <NotificationPanel role={role} bellBottom={position.bellBottom} onClose={close} />
      </Modal> : null}
    </OpenNotificationsContext.Provider>
  );
}

function NotificationPanel({ role, bellBottom, onClose }: {
  role: 'client' | 'admin';
  bellBottom?: number;
  onClose: () => void;
}) {
  const inbox = useNotificationInbox();
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const navHeight = useBottomNavHeight();
  const desktop = usesClientPageHeader(Platform.OS, width, fontScale);
  const launcher = getClientMessagesLauncherPlacement(desktop, navHeight);
  const bottom = insets.bottom + gutter + (role === 'client' ? launcher.bottom + launcher.size : 0);
  const top = Math.max(insets.top + gutter, Math.min((bellBottom ?? insets.top + 80) + gutter, height - bottom - 180));

  function openBooking(bookingId: string) {
    onClose();
    if (role === 'client') router.push({ pathname: '/book', params: { bookingId } });
    else router.push({ pathname: '/photographer/requests/[id]', params: { id: bookingId } });
  }

  return (
    <View style={[styles.overlay, {
      paddingTop: top, paddingBottom: bottom,
      paddingLeft: insets.left + gutter, paddingRight: insets.right + gutter,
    }]}>
      <Pressable accessible={false} focusable={false} onPress={onClose} style={styles.backdrop} />
      <View style={styles.panel}>
        <NotificationInboxView inbox={inbox} role={role} onClose={onClose} onOpenBooking={openBooking} embedded />
      </View>
    </View>
  );
}
