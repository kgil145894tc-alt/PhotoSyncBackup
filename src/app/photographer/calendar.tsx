import { useBottomNavHeight } from '@/hooks/use-bottom-nav-height';
import { useClientNavScroll as useNavScroll } from '@/hooks/use-client-nav-scroll';
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";

import { DashboardNavigation } from '@/components/admin-dashboard-navigation';
import { useNotificationUnreadCount } from '@/hooks/use-notification-unread-count';
import { createDashboardStyles, hasDashboardSidebar } from '@/styles/admin-dashboard.styles';
import { calendarColors, createAdminCalendarStyles, type AdminCalendarStyles } from '@/styles/admin-calendar.styles';
import { useAdminCalendarMonth } from "@/hooks/use-admin-calendar";
import {
  addMonthsToMonthPrefix,
  buildCalendarGridDays,
  getClampedDateInMonth,
  getMonthPrefix,
} from "@/services/calendar";
import { getStudioDateTime } from '@/services/calendar-date-guards';
import { type CalendarDaySummary } from "@/types/calendar";

const weekDays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export default function PhotographerCalendarScreen() {
  const navHeight = useBottomNavHeight('admin');
  const navScroll = useNavScroll();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const desktop = hasDashboardSidebar(width, fontScale);
  const dashboard = useMemo(() => createDashboardStyles(width, fontScale), [width, fontScale]);
  const styles = useMemo(() => createAdminCalendarStyles(width, fontScale, desktop), [width, fontScale, desktop]);
  const { unreadCount } = useNotificationUnreadCount();
  const [{ calendarMonth, selectedDate }, setSelection] = useState(() => {
    const date = getStudioDateTime().date;
    return { calendarMonth: getMonthPrefix(date), selectedDate: date };
  });
  const [openPicker, setOpenPicker] = useState<'month' | 'year' | null>(null);
  const { items: daySummaries, error, isLoading, isRefreshing, refresh } = useAdminCalendarMonth(calendarMonth);
  const bottomPadding = insets.bottom + (desktop ? 38 : navHeight + 24);
  const calendarDays = useMemo(
    () => buildCalendarGridDays(calendarMonth, true),
    [calendarMonth],
  );
  const summariesByDate = useMemo(() => {
    const map = new Map<string, CalendarDaySummary>();

    for (const summary of daySummaries) {
      map.set(summary.date, summary);
    }

    return map;
  }, [daySummaries]);

  function changeMonth(monthOffset: number) {
    setOpenPicker(null);
    setSelection((current) => {
      const nextMonth = addMonthsToMonthPrefix(current.calendarMonth, monthOffset);
      return {
        calendarMonth: nextMonth,
        selectedDate: getClampedDateInMonth(nextMonth, Number(current.selectedDate.slice(-2))),
      };
    });
  }

  function selectCalendarMonth(nextMonth: string) {
    setSelection((current) => ({
      calendarMonth: nextMonth,
      selectedDate: getClampedDateInMonth(nextMonth, Number(current.selectedDate.slice(-2))),
    }));
    setOpenPicker(null);
  }

  const pickerOptions = openPicker === 'month'
    ? months.map((label, index) => ({ label, value: `${getCalendarYear(calendarMonth)}-${String(index + 1).padStart(2, '0')}` }))
    : Array.from({ length: 21 }, (_, index) => {
      const year = Number(getCalendarYear(calendarMonth)) - 10 + index;
      return { label: String(year), value: `${year}-${calendarMonth.slice(5, 7)}` };
    });

  return (
    <DashboardNavigation active="calendar" desktop={desktop} notifications={unreadCount} styles={dashboard}>
      <StatusBar style="dark" />
      <ScrollView
        {...navScroll}
        style={styles.scroll}
        alwaysBounceVertical
        contentContainerStyle={[
          dashboard.content,
          styles.content,
          { paddingBottom: bottomPadding },
        ]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={() => { void refresh(); }} />}
      >
        <View style={styles.header}>
          <Text accessibilityRole="header" style={dashboard.title}>Calendar</Text>
          <Text style={dashboard.subtitle}>Manage your schedule.</Text>
        </View>

        {isLoading || error ? (
          <Text accessibilityLiveRegion="polite" style={dashboard.subtitle}>
            {error ?? 'Loading schedule...'}
          </Text>
        ) : null}

        <View style={styles.calendarMonthCard}>
          <View style={styles.calendarMonthHeader}>
            <Pressable
              accessibilityLabel="Previous month"
              accessibilityRole="button"
              hitSlop={10}
              onPress={() => changeMonth(-1)}
              style={styles.calendarArrowButton}
            >
              <ChevronLeft />
            </Pressable>
            <View style={styles.calendarPickerGroup}>
              <Pressable
                accessibilityLabel="Select month"
                accessibilityRole="button"
                accessibilityState={{ expanded: openPicker === 'month' }}
                hitSlop={5}
                onPress={() => setOpenPicker((current) => current === 'month' ? null : 'month')}
                style={styles.calendarPickerPill}
              >
                <Text style={styles.calendarMonthText}>
                  {months[Number(calendarMonth.slice(5, 7)) - 1]}
                </Text>
                <ChevronDown />
              </Pressable>
              <Pressable
                accessibilityLabel="Select year"
                accessibilityRole="button"
                accessibilityState={{ expanded: openPicker === 'year' }}
                hitSlop={5}
                onPress={() => setOpenPicker((current) => current === 'year' ? null : 'year')}
                style={styles.calendarPickerPill}
              >
                <Text style={styles.calendarMonthText}>
                  {getCalendarYear(calendarMonth)}
                </Text>
                <ChevronDown />
              </Pressable>
            </View>
            <Pressable
              accessibilityLabel="Next month"
              accessibilityRole="button"
              hitSlop={10}
              onPress={() => changeMonth(1)}
              style={styles.calendarArrowButton}
            >
              <ChevronRight />
            </Pressable>
          </View>

          {openPicker ? (
            <>
              <Pressable
                accessibilityLabel="Close calendar dropdown"
                accessibilityRole="button"
                onPress={() => setOpenPicker(null)}
                style={styles.dropdownBackdrop}
              />
              <View style={styles.dropdown}>
                <Text style={styles.dropdownTitle}>Select {openPicker}</Text>
                <ScrollView nestedScrollEnabled style={{ maxHeight: 220 }}>
                  {pickerOptions.map((option) => (
                    <Pressable
                      key={option.value}
                      accessibilityRole="button"
                      accessibilityState={{ selected: option.value === calendarMonth }}
                      onPress={() => selectCalendarMonth(option.value)}
                      style={({ pressed }) => ({
                        minHeight: 44,
                        justifyContent: 'center',
                        paddingHorizontal: 12,
                        borderRadius: 8,
                        backgroundColor: option.value === calendarMonth ? '#DCEAF8' : pressed ? '#F0F4F8' : '#FFFFFF',
                      })}
                    >
                      <Text style={styles.calendarMonthText}>{option.label}</Text>
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            </>
          ) : null}

          <View style={styles.calendarGrid}>
            <View style={styles.calendarWeekRow}>
              {weekDays.map((day) => (
                <Text key={day} style={styles.calendarWeekText}>
                  {day}
                </Text>
              ))}
            </View>
            {Array.from({ length: Math.ceil(calendarDays.length / 7) }, (_, weekIndex) => (
              <View key={weekIndex} style={styles.calendarWeekRow}>
                {calendarDays.slice(weekIndex * 7, weekIndex * 7 + 7).map((calendarDay, index) => {
                  const date = calendarDay.date;
                  const isSelected = date === selectedDate;
                  const daySummary = calendarDay.isCurrentMonth
                    ? summariesByDate.get(calendarDay.date)
                    : undefined;
                  const isUnavailable = Boolean(daySummary?.hasUnavailable);
                  const isAvailable = Boolean(daySummary?.hasAvailable);
                  const isBooked = Boolean(daySummary?.hasBooked);

                  return (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${calendarDay.date}${isAvailable ? ', available slots' : ''}${isBooked ? ', booked sessions' : ''}${isUnavailable ? ', unavailable' : ''}`}
                      accessibilityState={{ selected: isSelected, disabled: !calendarDay.isCurrentMonth }}
                      disabled={!calendarDay.isCurrentMonth}
                      key={`${calendarDay.date}-${index}`}
                      onPress={() => {
                        if (!calendarDay.isCurrentMonth) return;

                        setSelection((current) => ({ ...current, selectedDate: date }));
                      }}
                      style={[
                        styles.calendarDayCell,
                        isSelected && styles.selectedCalendarDay,
                      ]}
                    >
                      <Text
                        style={[
                          styles.calendarDayText,
                          !calendarDay.isCurrentMonth &&
                            styles.outsideCalendarDayText,
                          calendarDay.isCurrentMonth &&
                            isBooked &&
                            styles.bookedDayText,
                          isSelected && styles.selectedDayText,
                        ]}
                      >
                        {calendarDay.day}
                      </Text>
                      {calendarDay.isCurrentMonth &&
                      (isAvailable || isBooked || isUnavailable) ? (
                        <View style={styles.calendarDots}>
                          {isAvailable && (
                            <View
                              style={[styles.calendarDot, { backgroundColor: calendarColors.available }]}
                            />
                          )}
                          {isBooked && (
                            <View style={[styles.calendarDot, { backgroundColor: calendarColors.booked }]} />
                          )}
                          {isUnavailable && (
                            <View
                              style={[styles.calendarDot, { backgroundColor: calendarColors.unavailable }]}
                            />
                          )}
                        </View>
                      ) : (
                        <View style={styles.calendarDots} />
                      )}
                    </Pressable>
                  );
                })}
              </View>
            ))}
          </View>
        </View>

        <View style={styles.calendarLegendRow}>
          <LegendItem
            styles={styles}
            color={calendarColors.available}
            label="Available"
            sublabel="Open for booking"
          />
          <LegendItem
            styles={styles}
            color={calendarColors.booked}
            label="Booked"
            sublabel="With appointment"
          />
          <LegendItem
            styles={styles}
            color={calendarColors.unavailable}
            label="Unavailable"
            sublabel="Not available"
          />
        </View>

        <Pressable
          accessibilityLabel="View time slots"
          accessibilityRole="button"
          onPress={() =>
            router.push(
              `/photographer/calendar-slots?date=${selectedDate}` as never,
            )
          }
          style={({ pressed }) => [
            styles.viewTimeSlotsButton,
            pressed && { opacity: 0.86 },
          ]}
        >
          <Text style={styles.viewTimeSlotsText}>View Time Slots</Text>
        </Pressable>
      </ScrollView>
    </DashboardNavigation>
  );
}

function getCalendarYear(monthPrefix: string) {
  return monthPrefix.slice(0, 4);
}

function LegendItem({
  styles,
  color,
  label,
  sublabel,
}: {
  styles: AdminCalendarStyles;
  color: string;
  label: string;
  sublabel: string;
}) {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.legendDot, { backgroundColor: color }]} />
      <View style={styles.legendCopy}>
        <Text style={styles.legendText}>{label}</Text>
        <Text style={styles.legendSubtext}>{sublabel}</Text>
      </View>
    </View>
  );
}

function ChevronLeft() {
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
      <Path
        d="M15 5L8 12L15 19"
        stroke="#142C4C"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2.6}
      />
    </Svg>
  );
}

function ChevronRight() {
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
      <Path
        d="M9 5L16 12L9 19"
        stroke="#142C4C"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2.6}
      />
    </Svg>
  );
}

function ChevronDown() {
  return (
    <Svg width={16} height={16} viewBox="0 0 16 16" fill="none">
      <Path
        d="M4 6L8 10L12 6"
        stroke="#142C4C"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.9}
      />
    </Svg>
  );
}
