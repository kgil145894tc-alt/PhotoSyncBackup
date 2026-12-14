import { useBottomNavHeight } from '@/hooks/use-bottom-nav-height';
import { useClientNavScroll as useNavScroll } from '@/hooks/use-client-nav-scroll';
import { router } from 'expo-router';
import { Image } from 'expo-image';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';

import { DashboardNavigation } from '@/components/admin-dashboard-navigation';
import { useNotificationUnreadCount } from '@/hooks/use-notification-unread-count';
import { createDashboardStyles, hasDashboardSidebar } from '@/styles/admin-dashboard.styles';
import { createRequestStyles, type RequestStyles } from '@/styles/admin-requests.styles';
import { usePagedAdminBookings } from '@/hooks/use-paged-admin-bookings';
import { formatShortBookingDate, formatBookingTimeRange } from '@/services/admin-bookings';
import { photographerStyles as styles } from '@/styles/photographer.styles';
import { type AdminBookingRequest, type BookingStatus } from '@/types/admin-bookings';

const filterOptions: ('all' | BookingStatus)[] = ['all', 'pending', 'confirmed', 'completed', 'rejected'];
const dateFilterOptions: DateFilter[] = ['all', 'today', 'tomorrow', 'thisWeek', 'upcoming'];
const requestThumbs = [
  require('@/assets/images/admin-request-thumb-1.png'),
  require('@/assets/images/admin-request-thumb-2.png'),
  require('@/assets/images/admin-request-thumb-3.png'),
  require('@/assets/images/admin-request-thumb-4.png'),
  require('@/assets/images/admin-request-thumb-5.png'),
];

type DateFilter = 'all' | 'today' | 'tomorrow' | 'thisWeek' | 'upcoming';

export default function PhotographerRequestsScreen() {
  const navHeight = useBottomNavHeight('admin');
  const navScroll = useNavScroll();
  const insets = useSafeAreaInsets();
  const [activeFilter, setActiveFilter] = useState<'all' | BookingStatus>('pending');
  const [activeDateFilter, setActiveDateFilter] = useState<DateFilter>('all');
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchText.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchText]);
  const { requests, counts, error, isLoading, isRefreshing, isLoadingMore, hasMore, refresh, loadMore } =
    usePagedAdminBookings({ status: activeFilter, dateFilter: activeDateFilter, search });
  const { width, fontScale } = useWindowDimensions();
  const desktop = hasDashboardSidebar(width, fontScale);
  const table = width / fontScale >= 1180;
  const dashboard = useMemo(() => createDashboardStyles(width, fontScale), [width, fontScale]);
  const ui = useMemo(() => createRequestStyles(width, fontScale, table), [width, fontScale, table]);
  const { unreadCount } = useNotificationUnreadCount();
  const paddingBottom = insets.bottom + (desktop ? Math.round(Math.min(46, width * 46 / 1920)) : navHeight + 24);

  return (
    <DashboardNavigation active="requests" desktop={desktop} notifications={unreadCount} styles={dashboard}>
      <StatusBar style="dark" />
      <FlatList
        {...navScroll}
        style={ui.list}
        data={requests}
        keyExtractor={(request) => request.id}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={7}
        keyboardShouldPersistTaps="handled"
        refreshing={!isLoading && isRefreshing}
        onRefresh={refresh}
        contentContainerStyle={[dashboard.content, ui.content, { paddingBottom }]}
        ListHeaderComponent={<View>
          <Text accessibilityRole="header" style={dashboard.title}>Booking Requests</Text>
          <Text style={dashboard.subtitle}>Review and manage client booking requests.</Text>
          {error ? <Text accessibilityRole="alert" style={ui.message}>{error}</Text> : null}

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={ui.filters}>
            {filterOptions.map((filter) => {
              const selected = activeFilter === filter;
              return (
                <Pressable key={filter} accessibilityRole="button" accessibilityState={{ selected }}
                  onPress={() => setActiveFilter(filter)}
                  style={({ pressed }) => [ui.statusButton, selected && ui.active, pressed && dashboard.pressed]}>
                  <Text style={[ui.label, selected && ui.inverse]}>
                    {formatFilterLabel(filter)} ({counts?.[filter] ?? '—'})
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <View style={ui.searchRow}>
            <View style={ui.search}>
              <SearchIcon />
              <TextInput
                accessibilityLabel="Search booking requests"
                onChangeText={setSearchText}
                placeholder={width / fontScale < 450 ? 'Search bookings...' : 'Search bookings, clients, or services...'}
                placeholderTextColor="#545454"
                style={ui.input}
                value={searchText}
              />
            </View>
            <Pressable
              accessibilityLabel={`Filter by date: ${formatDateFilterLabel(activeDateFilter)}`}
              accessibilityRole="button"
              onPress={() => setActiveDateFilter(getNextDateFilter(activeDateFilter))}
              style={({ pressed }) => [ui.filterIcon, activeDateFilter !== 'all' && ui.active, pressed && dashboard.pressed]}>
              <FilterIcon active={activeDateFilter !== 'all'} />
            </Pressable>
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={ui.dateFilters}>
            {dateFilterOptions.map((filter) => {
              const selected = activeDateFilter === filter;
              return (
                <Pressable key={filter} accessibilityRole="button" accessibilityState={{ selected }}
                  onPress={() => setActiveDateFilter(filter)}
                  style={({ pressed }) => [ui.dateButton, filter === 'all' && ui.allDates,
                    selected && ui.selectedDate, pressed && dashboard.pressed]}>
                  <Text style={[ui.label, selected && ui.dateText]}>{formatDateFilterLabel(filter)}</Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {table && <View style={ui.heading}>
            <View style={ui.details}>
              <View style={ui.client}><Text style={[ui.label, ui.firstLabel]}>Client</Text></View>
              <Text style={[ui.label, ui.service]}>Service</Text>
              <Text style={[ui.label, ui.appointment]}>Requested Date &amp; Time</Text>
              <Text style={[ui.label, ui.requested]}>Date Requested</Text>
              <Text style={[ui.label, ui.status]}>Status</Text>
            </View>
            <Text style={[ui.label, ui.actions]}>Actions</Text>
          </View>}
        </View>}
        ListEmptyComponent={<Text style={[table && ui.entry, ui.message]}>{isLoading
          ? 'Loading booking requests...' : error ? '' : 'No booking requests found.'}</Text>}
        ListFooterComponentStyle={ui.footer}
        ListFooterComponent={hasMore ? <Pressable accessibilityRole="button"
          disabled={isLoadingMore || isRefreshing} onPress={() => { void loadMore(); }}
          style={ui.loadMore}>
          <Text style={[ui.label, ui.dateText]}>{isLoadingMore ? 'Loading more…' : 'Load more'}</Text>
        </Pressable> : <View />}
        renderItem={({ item, index }) => <RequestRow request={item} index={index} ui={ui} table={table} />}
      />
    </DashboardNavigation>
  );
}

const dateRequested = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const timeRequested = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

function RequestRow({ request, index, ui, table }: {
  request: AdminBookingRequest; index: number; ui: RequestStyles; table: boolean;
}) {
  const created = request.createdAt ? new Date(request.createdAt) : null;
  const pending = request.status === 'pending';
  const path = `/photographer/requests/${request.id}`;
  const view = () => router.push(path as never);
  const actions = pending ? (['view', 'confirm', 'reject'] as const) : (['view'] as const);

  return (
    <View style={ui.entry}>
      <View style={ui.row}>
        <Pressable accessibilityRole="button" accessibilityLabel={`View booking for ${request.clientName}`}
          onPress={view} style={({ pressed }) => [ui.details, pressed && { opacity: 0.82 }]}>
          <View style={ui.client}>
            <Image contentFit="cover" style={ui.image}
              source={request.packageImageUrl ? { uri: request.packageImageUrl } : requestThumbs[index % requestThumbs.length]} />
            <View style={ui.copy}>
              <Text style={ui.strong}>{request.clientName}</Text>
              <Text style={ui.secondary} numberOfLines={2}>{request.clientEmail}</Text>
            </View>
          </View>
          <View style={ui.service}>
            <Text style={ui.strong}>{request.serviceName}</Text>
            {request.packageName !== request.serviceName && <Text style={ui.secondary}>{request.packageName}</Text>}
          </View>
          <View style={ui.appointment}>
            <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
              <Path d="M2 5h20v16H2zM7 2v6m10-6v6M2 10h20" stroke="#142C4C" strokeWidth={1.6} />
            </Svg>
            <View style={ui.copy}>
              <Text style={ui.strong}>{formatShortBookingDate(request.bookingDate)}</Text>
              <Text style={ui.secondary}>{formatBookingTimeRange(request.startTime, request.endTime)}</Text>
            </View>
          </View>
          <View style={ui.requested}>
            {!table && <Text style={ui.secondary}>Date Requested</Text>}
            {created && Number.isFinite(created.getTime()) ? <>
              <Text style={ui.secondary}>{dateRequested.format(created)}</Text>
              <Text style={ui.secondary}>{timeRequested.format(created)}</Text>
            </> : <Text style={ui.secondary}>—</Text>}
          </View>
          <View style={ui.status}>
            <View style={[ui.pill, pending ? ui.pending : getStatusPillStyle(request.status)]}>
              <Text style={[ui.pillText, pending ? ui.pendingText : getStatusTextStyle(request.status)]}>
                {formatFilterLabel(request.status)}
              </Text>
            </View>
          </View>
        </Pressable>
        <View style={ui.actions}>
          {actions.map((action) => (
            <Pressable key={action} accessibilityRole="button"
              onPress={action === 'view' ? view : () => router.push(`${path}?review=${action}` as never)}
              style={({ pressed }) => [ui.action, ui[action], pressed && { opacity: 0.82 }]}>
              <Text style={[ui.label, action === 'confirm' && ui.inverse, action === 'reject' && ui.rejectText]}>
                {action === 'view' ? 'View' : action === 'confirm' ? 'Confirm' : 'Reject'}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
    </View>
  );
}

function getStatusPillStyle(status: BookingStatus) {
  switch (status) {
    case 'confirmed':
    case 'completed':
      return styles.confirmedRequestStatusPill;
    case 'rejected':
    case 'cancelled':
    case 'expired':
      return styles.rejectedRequestStatusPill;
    default:
      return styles.pendingRequestStatusPill;
  }
}

function getStatusTextStyle(status: BookingStatus) {
  switch (status) {
    case 'confirmed':
    case 'completed':
      return styles.confirmedRequestStatusText;
    case 'rejected':
    case 'cancelled':
    case 'expired':
      return styles.rejectedRequestStatusText;
    default:
      return styles.pendingRequestStatusText;
  }
}

function formatFilterLabel(status: 'all' | BookingStatus) {
  if (status === 'all') return 'All';

  return status.charAt(0).toUpperCase() + status.slice(1);
}

function formatDateFilterLabel(filter: DateFilter) {
  switch (filter) {
    case 'today':
      return 'Today';
    case 'tomorrow':
      return 'Tomorrow';
    case 'thisWeek':
      return 'This Week';
    case 'upcoming':
      return 'Upcoming';
    default:
      return 'All Dates';
  }
}

function getNextDateFilter(currentFilter: DateFilter) {
  const currentIndex = dateFilterOptions.indexOf(currentFilter);
  return dateFilterOptions[(currentIndex + 1) % dateFilterOptions.length];
}

function SearchIcon() {
  return (
    <Svg width={22} height={22} viewBox="0 0 22 22" fill="none">
      <Circle cx={9.8} cy={9.8} r={6.3} stroke="#545454" strokeWidth={1.6} />
      <Path d="M14.5 14.5L19 19" stroke="#545454" strokeLinecap="round" strokeWidth={1.6} />
    </Svg>
  );
}

function FilterIcon({ active = false }: { active?: boolean }) {
  return (
    <Svg width={25} height={25} viewBox="0 0 25 25" fill="none">
      <Path
        d="M1 7H24M5 12.5H20M9 18H16"
        stroke={active ? '#ffffff' : '#69717A'}
        strokeLinecap="round"
        strokeWidth={1.25}
      />
    </Svg>
  );
}
