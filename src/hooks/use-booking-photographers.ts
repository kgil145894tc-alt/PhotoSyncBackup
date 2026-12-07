import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { getBookingPhotographerNames } from '@/services/photographer-assignment';
import { getBookingEventAssignments, type EventAssignment } from '@/services/event-assignment';
import { subscribeToBookingsChanged } from '@/services/booking-events';
import { subscribeToNotificationsChanged } from '@/services/notification-events';

const ASSIGNMENT_REFRESH_MS = 20_000;

export function useBookingPhotographers(bookingIds: string[], hasConfirmedBooking: boolean) {
  const key = bookingIds.join(',');
  const [result, setResult] = useState<{
    key: string;
    names?: Record<string, string>;
    events?: Record<string, EventAssignment | null>;
    namesError: boolean;
    eventsError: boolean;
  }>();
  const activeRefresh = useRef<(() => void) | null>(null);
  const refresh = useCallback(() => { activeRefresh.current?.(); }, []);

  useFocusEffect(useCallback(() => {
    if (!key) return;
    const controller = new AbortController();
    let fetching = false;
    const reload = async () => {
      if (fetching || AppState.currentState === 'background' || AppState.currentState === 'inactive') return;
      fetching = true;
      try {
        const ids = key.split(',');
        const [names, events] = await Promise.allSettled([
          getBookingPhotographerNames(ids, controller.signal),
          getBookingEventAssignments(ids, controller.signal),
        ]);
        if (controller.signal.aborted) return;
        setResult((previous) => ({
          key,
          names: names.status === 'fulfilled' ? names.value : previous?.key === key ? previous.names : undefined,
          events: events.status === 'fulfilled' ? events.value : previous?.key === key ? previous.events : undefined,
          namesError: names.status === 'rejected',
          eventsError: events.status === 'rejected',
        }));
      } finally {
        fetching = false;
      }
    };
    activeRefresh.current = () => { void reload(); };
    void reload();
    const unsubscribeBookings = subscribeToBookingsChanged(refresh);
    const unsubscribeNotifications = subscribeToNotificationsChanged(refresh);
    const timer = hasConfirmedBooking ? setInterval(() => { void reload(); }, ASSIGNMENT_REFRESH_MS) : undefined;
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void reload(); });
    return () => {
      activeRefresh.current = null;
      controller.abort();
      clearInterval(timer);
      subscription.remove();
      unsubscribeBookings();
      unsubscribeNotifications();
    };
  }, [hasConfirmedBooking, key, refresh]));

  return { ...(result?.key === key ? result : undefined), refresh };
}
