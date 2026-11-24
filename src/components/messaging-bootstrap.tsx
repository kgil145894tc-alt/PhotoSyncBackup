import { useEffect } from 'react';

export function MessagingBootstrap() {
  useEffect(() => {
    let mounted = true;
    const timer = setTimeout(() => {
      void import('@/services/messaging/runtime').then(({ startMessaging }) => {
        if (mounted) startMessaging();
      }).catch(() => { /* Optional messaging must not interfere with app startup. */ });
    }, 1200);
    return () => { mounted = false; clearTimeout(timer); };
  }, []);
  return null;
}
