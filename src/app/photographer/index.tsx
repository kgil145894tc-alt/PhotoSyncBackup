import { useBottomNavHeight } from '@/hooks/use-bottom-nav-height';
import { useClientNavScroll as useNavScroll } from '@/hooks/use-client-nav-scroll';
import { router } from 'expo-router';
import { Image } from 'expo-image';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useMemo } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View, useWindowDimensions, type ImageSourcePropType } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path, Rect } from 'react-native-svg';

import { DashboardNavigation } from '@/components/admin-dashboard-navigation';
import { createDashboardStyles, hasDashboardSidebar, type DashboardStyles } from '@/styles/admin-dashboard.styles';
import { usePagedAdminBookings } from '@/hooks/use-paged-admin-bookings';
import { useOpenNotifications } from '@/components/notification-overlay';
import { useNotificationUnreadCount } from '@/hooks/use-notification-unread-count';
import { formatBookingTimeRange, formatShortBookingDate } from '@/services/admin-bookings';
import { photographerStyles as styles } from '@/styles/photographer.styles';
import { type AdminBookingRequest } from '@/types/admin-bookings';

type StatIconName = 'bell' | 'calendar' | 'request' | 'today';
type AppointmentItem = {
  bookingId: string;
  client: string;
  image: ImageSourcePropType;
  service: string;
  status: 'Ongoing' | 'Upcoming';
  time: string;
  date: string;
};

const APPOINTMENT_IMAGES = [
  require('@/assets/images/admin-appointment-1.png'),
  require('@/assets/images/admin-appointment-2.png'),
  require('@/assets/images/admin-appointment-3.png'),
];

export default function PhotographerDashboardScreen() {
  const openNotifications = useOpenNotifications();
  const navHeight = useBottomNavHeight('admin');
  const navScroll = useNavScroll();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const desktop = hasDashboardSidebar(width, fontScale);
  const compact = width / fontScale < 600;
  const ui = useMemo(() => createDashboardStyles(width, fontScale), [width, fontScale]);
  const { requests: bookings, counts, error, isLoading: isDashboardLoading, isRefreshing, refresh } = usePagedAdminBookings({ dashboard: true });
  const { unreadCount: unreadNotificationCount, error: notificationError, isRefreshing: isNotificationRefreshing,
    refresh: refreshNotificationCount } = useNotificationUnreadCount();
  const bottomPadding = (desktop ? 0 : navHeight) + insets.bottom + 24;
  const dashboardAppointmentBookings = bookings;
  const appointmentCards: AppointmentItem[] = dashboardAppointmentBookings.slice(0, 3).map((booking, index) => ({
    bookingId: booking.id,
    client: booking.clientName,
    image: booking.packageImageUrl ? { uri: booking.packageImageUrl } : APPOINTMENT_IMAGES[index % APPOINTMENT_IMAGES.length],
    service: booking.packageName,
    status: isOngoingAppointment(booking) ? 'Ongoing' : 'Upcoming',
    time: formatBookingTimeRange(booking.startTime, booking.endTime),
    date: formatShortBookingDate(booking.bookingDate),
  }));
  const appointmentSectionTitle = (counts?.today ?? 0) > 0 ? "Today's Appointments" : 'Upcoming Appointments';
  const displayAppointments = isDashboardLoading ? [] : appointmentCards;
  const stats: { icon: StatIconName; label: string; labelLines: string[]; tone: 'blue' | 'orange' | 'red'; value: string }[] = [
    { icon: 'request', label: 'Pending Requests', labelLines: ['Pending', 'Requests'], tone: 'orange', value: counts ? String(counts.pending) : '—' },
    { icon: 'today', label: "Today's Appointments", labelLines: ["Today's", 'Appointments'], tone: 'blue', value: counts ? String(counts.today) : '—' },
    { icon: 'calendar', label: 'Upcoming Appointments', labelLines: ['Upcoming', 'Appointments'], tone: 'blue', value: counts ? String(counts.upcoming) : '—' },
    { icon: 'bell', label: 'New Notifications', labelLines: ['New', 'Notifications'], tone: 'red', value: unreadNotificationCount === null ? '—' : String(unreadNotificationCount) },
  ];
  const refreshDashboard = useCallback(() => {
    void refresh();
    void refreshNotificationCount();
  }, [refreshNotificationCount, refresh]);

  return (
    <DashboardNavigation desktop={desktop} notifications={unreadNotificationCount} styles={ui}>
      <StatusBar style="dark" />
      <ScrollView
        {...navScroll}
        refreshControl={<RefreshControl refreshing={isRefreshing || isNotificationRefreshing} onRefresh={refreshDashboard} />}
        contentContainerStyle={[ui.content, { paddingBottom: bottomPadding }]}
        showsVerticalScrollIndicator={false}
        style={styles.scrollView}>
        <Text accessibilityRole="header" style={ui.title}>Dashboard</Text>
        <Text style={ui.subtitle}>A clear view of your bookings and what’s next.</Text>

        <View style={ui.stats}>
          {stats.map((stat) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${stat.label}: ${stat.value}`}
              key={stat.label}
              onPress={() => {
                if (stat.icon === 'bell') openNotifications();
                else router.push(stat.icon === 'request' ? '/photographer/requests' : '/photographer/calendar');
              }}
              style={({ pressed }) => [ui.stat, pressed && ui.pressed]}>
              <View style={[ui.statIcon, { backgroundColor: stat.tone === 'orange' ? '#FFEACC'
                : stat.tone === 'red' ? '#F6EBEE' : '#DDF5FF' }]}>
                <StatIcon name={stat.icon} size={desktop ? 22 : 19} />
              </View>
              <Text style={ui.statValue}>{stat.value}</Text>
              <Text style={ui.statLabel}>{stat.labelLines.join('\n')}</Text>
            </Pressable>
          ))}
        </View>

        {notificationError ? <Text accessibilityRole="alert" style={styles.adminRequestsEmptyText}>{notificationError}</Text> : null}

        {counts ? (
          <View style={[ui.attention, counts.pending > 0 && { backgroundColor: '#172F50' }]}>
            <Text style={ui.attentionLabel}>NEEDS ATTENTION</Text>
            <Text style={ui.attentionTitle}>{counts.pending > 0
              ? `${counts.pending} ${counts.pending === 1 ? 'request is' : 'requests are'} waiting`
              : 'You’re all caught up'}</Text>
            <Text style={ui.attentionCopy}>{counts.pending > 0
              ? 'Review new requests to help clients plan their session.'
              : 'No pending requests. Your next sessions are listed below.'}</Text>
            {counts.pending > 0 ? <Pressable accessibilityRole="button"
              accessibilityLabel="Review pending booking requests"
              onPress={() => router.push('/photographer/requests')}
              style={({ pressed }) => [styles.adminAttentionButton, pressed && { opacity: 0.8 }]}>
              <Text style={styles.adminAttentionButtonText}>Review requests →</Text>
            </Pressable> : null}
          </View>
        ) : null}

        <View style={ui.section}>
          <Text accessibilityRole="header" style={ui.sectionTitle}>{appointmentSectionTitle}</Text>
          <Pressable accessibilityRole="button" onPress={() => router.push('/photographer/calendar')}
            style={({ pressed }) => [ui.calendar, pressed && ui.pressed]}>
            <Text style={ui.calendarLabel}>View Calendar</Text>
          </Pressable>
        </View>

        <View style={ui.list}>
          {error ? <DashboardAppointmentStateCard text={error} /> : null}
          {isDashboardLoading ? (
            <DashboardAppointmentStateCard text="Loading appointments..." />
          ) : displayAppointments.length > 0 ? (
            displayAppointments.map((item) => (
              <AppointmentCard
                item={item}
                ui={ui}
                compact={compact}
                key={item.bookingId}
                onPress={() => router.push(`/photographer/requests/${item.bookingId}` as never)}
              />
            ))
          ) : !error ? (
            <DashboardAppointmentStateCard text="No upcoming appointments." />
          ) : null}
        </View>
      </ScrollView>
    </DashboardNavigation>
  );
}

function DashboardAppointmentStateCard({ text }: { text: string }) {
  return (
    <View style={styles.adminDashboardAppointmentStateCard}>
      <Text style={styles.adminDashboardAppointmentStateText}>{text}</Text>
    </View>
  );
}

function AppointmentCard({ item, onPress, ui, compact }: {
  item: AppointmentItem;
  onPress: () => void;
  ui: DashboardStyles;
  compact: boolean;
}) {
  const ongoing = item.status === 'Ongoing';
  const badge = (
    <View style={[ui.status, ongoing && styles.ongoingBadge]}>
      <Text style={[ui.statusText, ongoing && styles.ongoingText]}>{item.status}</Text>
    </View>
  );

  return (
    <Pressable accessibilityHint="Opens the appointment booking details." accessibilityRole="button"
      onPress={onPress} style={({ pressed }) => [ui.appointment, pressed && ui.pressed]}>
      <Image contentFit="cover" source={item.image} style={ui.photo} />
      <View style={ui.appointmentCopy}>
        <Text style={ui.date}>{item.date}</Text>
        <Text style={ui.time}>{item.time}</Text>
        <Text style={ui.service}>{item.service}</Text>
        <Text style={ui.client}>{item.client}</Text>
        {compact && badge}
      </View>
      {!compact && badge}
    </Pressable>
  );
}

function StatIcon({ name, size = 24 }: { name: StatIconName; size?: number }) {
  if (name === 'bell') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Path d="M18 16V11C18 7.7 16 5.2 13 4.4V3.8C13 3.1 12.5 2.6 11.8 2.6C11.1 2.6 10.6 3.1 10.6 3.8V4.4C7.7 5.1 5.8 7.7 5.8 11V16L4.4 18H19.4L18 16Z" fill="#324E70" />
        <Path d="M9.8 19.4C10.2 20.3 11 20.8 12 20.8C13 20.8 13.8 20.3 14.2 19.4" stroke="#324E70" strokeLinecap="round" strokeWidth={1.8} />
      </Svg>
    );
  }

  if (name === 'request') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Rect x={5} y={4} width={14} height={16} rx={2} stroke="#FF9E44" strokeWidth={2} />
        <Path d="M9 3H15V6H9ZM8 10H15M8 14H10M15 13a4 4 0 1 0 .1 0M15 15v2l1.5 1" stroke="#FF9E44" strokeLinecap="round" strokeWidth={2} />
      </Svg>
    );
  }

  if (name === 'today') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Rect x={4} y={5} width={16} height={15} rx={2} stroke="#1677B3" strokeWidth={2} />
        <Path d="M8 3.5V7M16 3.5V7M4 10H20" stroke="#1677B3" strokeLinecap="round" strokeWidth={2} />
        <Path d="M9 15L11 17L15.5 12.5" stroke="#1677B3" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} />
      </Svg>
    );
  }

  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x={4} y={5} width={16} height={15} rx={2} stroke="#1677B3" strokeWidth={2} />
      <Path d="M8 3.5V7M16 3.5V7M4 10H20M8 14H10M12 14H14M16 14H18M8 17H10M12 17H14" stroke="#1677B3" strokeLinecap="round" strokeWidth={2} />
    </Svg>
  );
}

function getTodayDate() {
  const today = new Date();

  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
}

function isOngoingAppointment(booking: AdminBookingRequest) {
  if (booking.bookingDate !== getTodayDate()) {
    return false;
  }

  const now = new Date();
  const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:00`;

  return booking.startTime <= currentTime && booking.endTime >= currentTime;
}
