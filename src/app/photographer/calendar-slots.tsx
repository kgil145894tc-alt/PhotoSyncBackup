import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';

import { DashboardNavigation } from '@/components/admin-dashboard-navigation';
import { formatScheduleDuration, getScheduleMinutes, getTimeMinutes, shiftScheduleDate } from '@/features/photographer/calendar-schedule';
import { useAdminStudioSettings } from '@/hooks/use-admin-studio-settings';
import { useNotificationUnreadCount } from '@/hooks/use-notification-unread-count';
import { createDashboardStyles, hasDashboardSidebar } from '@/styles/admin-dashboard.styles';

import { showAppAlert } from '@/components/app-alert';
import { useAdminCalendarDay } from '@/hooks/use-admin-calendar';
import { useStudioCalendarClock } from '@/hooks/use-studio-calendar-clock';
import { getCalendarDayValidationError, getCalendarSlotValidationError, getStudioDateTime, isValidCalendarDate } from '@/services/calendar-date-guards';
import {
  addMonthsToMonthPrefix,
  buildCalendarGridDays,
  deleteCalendarSlot,
  formatCalendarMonthLabel,
  markCalendarDayUnavailable,
  reopenCalendarDay,
  saveCalendarSlot,
} from '@/services/calendar';
import { adminCalendarSlotsStyles as styles } from '@/styles/admin-calendar-slots.styles';
import { adminColors } from '@/styles/admin-theme';
import { type CalendarTimeSlot } from '@/types/calendar';

type TimeSlotNotice = {
  message: string;
  title: string;
};

export default function PhotographerCalendarSlotsScreen() {
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const desktop = hasDashboardSidebar(width, fontScale);
  const wideTable = (desktop ? width - 290 : width) / fontScale >= 620;
  const dashboard = useMemo(() => createDashboardStyles(width, fontScale), [width, fontScale]);
  const { unreadCount } = useNotificationUnreadCount();
  const { settings, refresh: refreshSettings } = useAdminStudioSettings();
  const { date, mode } = useLocalSearchParams<{ date?: string; mode?: string }>();
  const managing = mode === 'manage';
  const selectedDate = normalizeDateParam(date);
  const now = useStudioCalendarClock();
  const dayError = getCalendarDayValidationError(selectedDate, now);
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [editingSlot, setEditingSlot] = useState<CalendarTimeSlot | null>(null);
  const [endTimeInput, setEndTimeInput] = useState('');
  const [draftStatus, setDraftStatus] = useState<{ date: string; status: 'available' | 'unavailable' }>();
  const [isSavingDay, setIsSavingDay] = useState(false);
  const [isSavingSlot, setIsSavingSlot] = useState(false);
  const savingDay = useRef(false);
  const savingSlot = useRef(false);
  const [isDeletingSlot, setIsDeletingSlot] = useState(false);
  const [isSlotModalVisible, setIsSlotModalVisible] = useState(false);
  const [pendingDeleteSlot, setPendingDeleteSlot] = useState<CalendarTimeSlot | null>(null);
  const { items: selectedSlots, error, isLoading, isRefreshing, refresh, reconcile: refreshSlots } = useAdminCalendarDay(selectedDate);
  const [startTimeInput, setStartTimeInput] = useState('');
  const [timeSlotNotice, setTimeSlotNotice] = useState<TimeSlotNotice | null>(null);
  const isSelectedDayClosed = selectedSlots.some(isFullDayUnavailableSlot);
  const visibleSlots = useMemo(
    () => selectedSlots.filter((slot) => !isFullDayUnavailableSlot(slot)),
    [selectedSlots],
  );

  const status = draftStatus?.date === selectedDate ? draftStatus.status : isSelectedDayClosed ? 'unavailable' : 'available';
  const scheduleMinutes = getScheduleMinutes(visibleSlots, isSelectedDayClosed);
  const operatingMinutes = settings ? Math.max(0, getTimeMinutes(settings.workingEndTime) - getTimeMinutes(settings.workingStartTime)) : null;
  const dayRoute = { pathname: '/photographer/calendar-slots', params: { date: selectedDate } } as const;
  const dialogOpen = isSlotModalVisible || Boolean(pendingDeleteSlot) || Boolean(timeSlotNotice);

  function backToSlots() {
    setDraftStatus(undefined);
    router.dismissTo(dayRoute);
  }

  function canManageDay() {
    const message = getCalendarDayValidationError(selectedDate);
    if (!message) return true;
    showAppAlert('Date is read-only', message);
    return false;
  }

  function chooseStatus(nextStatus: 'available' | 'unavailable') {
    if (canManageDay()) setDraftStatus({ date: selectedDate, status: nextStatus });
  }

  async function saveDateSettings() {
    if (savingDay.current || isLoading || error) return;
    if ((status === 'unavailable') === isSelectedDayClosed) {
      backToSlots();
      return;
    }
    if (!canManageDay()) return;

    savingDay.current = true;
    setIsSavingDay(true);
    try {
      const result = status === 'unavailable'
        ? await markCalendarDayUnavailable(selectedDate)
        : await reopenCalendarDay(selectedDate);
      if (!result.success) {
        showAppAlert(status === 'unavailable' ? 'Day not closed' : 'Day not reopened', result.message ?? 'Please try again.');
        return;
      }
      await refreshSlots();
      backToSlots();
    } catch {
      showAppAlert('Date settings not saved', 'Could not update the schedule. Please try again.');
    } finally {
      savingDay.current = false;
      setIsSavingDay(false);
    }
  }

  function openAddSlotModal() {
    if (!canManageDay()) return;
    setEditingSlot(null);
    setStartTimeInput('');
    setEndTimeInput('');
    setIsSlotModalVisible(true);
  }

  function openEditSlotModal(slot: CalendarTimeSlot) {
    if (!canManageDay()) return;
    if (slot.status === 'booked') {
      setTimeSlotNotice({
        message: 'Confirmed bookings cannot be edited here.',
        title: 'Booked slot',
      });
      return;
    }

    if (!slot.isCustom || !slot.isSaved) {
      setTimeSlotNotice({
        message: 'Default available times can only be marked available or unavailable.',
        title: 'Default available time',
      });
      return;
    }

    setEditingSlot(slot);
    setStartTimeInput(formatEditableTime(slot.startTime));
    setEndTimeInput(formatEditableTime(slot.endTime));
    setIsSlotModalVisible(true);
  }

  async function saveSlotFromModal() {
    if (savingSlot.current || !canManageDay()) return;
    const parsedStart = parseTimeInput(startTimeInput);
    const parsedEnd = parseTimeInput(endTimeInput);

    if (!parsedStart || !parsedEnd) {
      setTimeSlotNotice({
        message: 'Please enter times like 8:00 AM, 1:30 PM, or 18:00.',
        title: 'Check time format',
      });
      return;
    }

    if (parsedStart >= parsedEnd) {
      setTimeSlotNotice({
        message: 'End time must be later than start time.',
        title: 'Check time range',
      });
      return;
    }

    const validationError = getCalendarSlotValidationError(selectedDate, parsedStart, parsedEnd);
    if (validationError) {
      setTimeSlotNotice({ title: 'Slot not saved', message: validationError });
      return;
    }

    savingSlot.current = true;
    setIsSavingSlot(true);
    try {
      const result = await saveCalendarSlot({
        date: selectedDate,
        endTime: parsedEnd,
        slotId: editingSlot?.id,
        startTime: parsedStart,
        status: editingSlot?.status === 'unavailable' ? 'unavailable' : 'available',
      });

      if (!result.success) {
        setTimeSlotNotice({
          message: result.message ?? 'Please try again.',
          title: 'Slot not saved',
        });
        return;
      }

      setIsSlotModalVisible(false);
      setEditingSlot(null);
      setStartTimeInput('');
      setEndTimeInput('');
      await refreshSlots();
    } catch {
      setTimeSlotNotice({ title: 'Slot not saved', message: 'Could not update the schedule. Please try again.' });
    } finally {
      savingSlot.current = false;
      setIsSavingSlot(false);
    }
  }

  function openDeleteSlotModal(slot: CalendarTimeSlot) {
    if (!canManageDay()) return;
    if (slot.status === 'booked') {
      setTimeSlotNotice({
        message: 'Confirmed booking slots cannot be deleted.',
        title: 'Booked slot',
      });
      return;
    }

    if (!slot.isCustom || !slot.isSaved) {
      setTimeSlotNotice({
        message: 'Default available times cannot be deleted. Mark them unavailable instead.',
        title: 'Default available time',
      });
      return;
    }

    setPendingDeleteSlot(slot);
  }

  async function deletePendingSlot() {
    if (!pendingDeleteSlot || isDeletingSlot) {
      return;
    }
    if (!canManageDay()) return;

    setIsDeletingSlot(true);
    const result = await deleteCalendarSlot(pendingDeleteSlot.id, selectedDate);
    setIsDeletingSlot(false);

    if (!result.success) {
      showAppAlert('Slot not deleted', result.message ?? 'Please try again.');
      return;
    }

    setPendingDeleteSlot(null);
    await refreshSlots();
  }

  const tableSlots = managing ? visibleSlots : isSelectedDayClosed
    ? selectedSlots.filter((slot) => slot.status !== 'available')
    : visibleSlots;
  const scheduleLoading = isLoading && !tableSlots.length;
  const canEditDate = !dayError && !isLoading && !error;
  const statusLocked = !canEditDate || isSavingDay;

  return (
    <DashboardNavigation active="calendar" desktop={desktop} notifications={unreadCount} styles={dashboard}>
      <StatusBar style="dark" />
      <ScrollView
        style={styles.screen}
        contentContainerStyle={[styles.content, desktop && styles.contentDesktop, { paddingBottom: insets.bottom + 28 }]}
        refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={() => { void refresh(); void refreshSettings(); }} />}
        showsVerticalScrollIndicator={false}>
        <Pressable accessibilityRole="link" disabled={isSavingDay}
          onPress={managing ? backToSlots : () => router.dismissTo('/photographer/calendar')} style={styles.backLink}>
          <BackIcon color={adminColors.blue} />
          <Text style={styles.linkText}>{managing ? 'Back to Time Slots' : 'Back to Calendar'}</Text>
        </Pressable>
        <View style={styles.sectionHeading}>
          <View style={styles.headingCopy}>
            <Text accessibilityRole="header" style={styles.title}>{managing ? 'Manage Date' : 'Time Slots'}</Text>
            <Text style={styles.subtitle}>{managing ? 'Manage studio availability and scheduled time slots.' : 'Manage your daily schedule.'}</Text>
          </View>
          {!managing && (
            <Pressable accessibilityRole="button" accessibilityLabel="Edit Schedule" disabled={!canEditDate}
              style={({ pressed }) => [styles.primaryButton, !canEditDate && styles.disabled, pressed && styles.pressed]}
              onPress={() => {
                if (canManageDay() && !isLoading && !error) {
                  router.push({ ...dayRoute, params: { date: selectedDate, mode: 'manage' } });
                }
              }}>
              <PencilIcon />
              <Text style={styles.primaryText}>Edit Schedule</Text>
            </Pressable>
          )}
        </View>
        {dayError ? <Text style={styles.subtitle}>{dayError}</Text> : null}
        {error ? <View style={[styles.panel, styles.sectionHeading]}>
          <Text accessibilityRole="alert" style={[styles.subtitle, styles.headingCopy]}>{error}</Text>
          <Pressable accessibilityRole="button" onPress={() => { void refresh(); }} style={styles.secondaryButton}>
            <Text style={styles.linkText}>Retry schedule</Text>
          </Pressable>
        </View> : null}
        {managing ? (
          <View style={styles.panel}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>Date Settings</Text>
            <View style={[styles.settingsFields, wideTable && styles.settingsFieldsWide]}>
              <View style={[styles.settingsField, wideTable && styles.settingsFieldWide]}>
                <Text style={styles.fieldLabel}>Date</Text>
                <View style={styles.dateField}>
                  <Text style={styles.dateText}>{formatFigmaDate(selectedDate)}</Text>
                  <CalendarIcon />
                </View>
              </View>
              <View style={[styles.settingsField, wideTable && styles.settingsFieldWide]}>
                <Text style={styles.fieldLabel}>Status</Text>
                <View accessibilityRole="radiogroup" style={styles.statusOptions}>
                  <AvailabilityOption active={status === 'available'} disabled={statusLocked} label="Available"
                    onPress={() => chooseStatus('available')} tone="available" />
                  <AvailabilityOption active={status === 'unavailable'} disabled={statusLocked} label="Unavailable"
                    onPress={() => chooseStatus('unavailable')} tone="unavailable" />
                </View>
              </View>
            </View>
          </View>
        ) : (
          <View style={styles.summarySection}>
            <View style={[styles.panel, styles.dateNavigation]}>
              <Pressable accessibilityRole="button" accessibilityLabel="Previous date" style={styles.iconButton}
                onPress={() => router.setParams({ date: shiftScheduleDate(selectedDate, -1) })}>
                <BackIcon />
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Choose date"
                accessibilityHint={formatFigmaDate(selectedDate)} accessibilityState={{ expanded: isDatePickerOpen }}
                onPress={() => setIsDatePickerOpen(true)}
                style={({ pressed }) => [styles.selectedDate, styles.datePickerTrigger, pressed && styles.pressed]}>
                <CalendarIcon />
                <Text style={styles.dateText}>{formatFigmaDate(selectedDate)}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Next date" style={styles.iconButton}
                onPress={() => router.setParams({ date: shiftScheduleDate(selectedDate, 1) })}>
                <View style={styles.nextArrow}><BackIcon /></View>
              </Pressable>
            </View>
            <View style={styles.summaryCards}>
              <ScheduleMetric label="Operating Hours" minutes={operatingMinutes} color={adminColors.ink} />
              <ScheduleMetric label="Booked Hours" minutes={isLoading || error ? null : scheduleMinutes.booked} color={adminColors.blue} />
              <ScheduleMetric label="Studio Open Hours" minutes={isLoading || error ? null : scheduleMinutes.available} color={adminColors.green} caption="Excludes studio closures. Staff availability varies by service." />
            </View>
          </View>
        )}
        <View style={styles.tablePanel}>
          <View style={styles.tableTitleBar}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>{managing ? 'Time Slots' : 'Daily Schedule'}</Text>
            {managing && (
              <Pressable accessibilityRole="button" disabled={statusLocked || isSelectedDayClosed || status === 'unavailable'}
                style={({ pressed }) => [styles.primaryButton, (statusLocked || isSelectedDayClosed || status === 'unavailable') && styles.disabled, pressed && styles.pressed]}
                onPress={openAddSlotModal}>
                <Text style={styles.primaryText}>+ Add Time Slot</Text>
              </Pressable>
            )}
          </View>
          {wideTable && <View style={[styles.tableRow, styles.tableHeader]}>
            <Text style={[styles.columnTime, styles.columnLabel]}>Time Slot</Text>
            <Text style={[styles.columnDuration, styles.columnLabel]}>Duration</Text>
            {!managing && <Text style={[styles.columnDetails, styles.columnLabel]}>Session / Booking Details</Text>}
            <Text style={[styles.columnStatus, styles.columnLabel]}>Status</Text>
            {managing && <Text style={[styles.columnActions, styles.columnLabel]}>Actions</Text>}
          </View>}
          {tableSlots.map((slot) => {
            const isOpenWindow = !managing && slot.status === 'available';
            return (
              <View key={slot.id} style={[styles.tableRow, !wideTable && styles.tableRowCompact]}>
                <TableCell wide={wideTable} label="Time Slot" column={styles.columnTime}>
                  <Text style={styles.slotTime}>{isFullDayUnavailableSlot(slot) ? 'All day' : formatCompactSlotTimeRange(slot)}</Text>
                </TableCell>
                <TableCell wide={wideTable} label="Duration" column={styles.columnDuration}>
                  <Text style={styles.cellText}>{isFullDayUnavailableSlot(slot) ? '—' : formatScheduleDuration(Math.max(0, getTimeMinutes(slot.endTime) - getTimeMinutes(slot.startTime)))}</Text>
                </TableCell>
                {!managing && <TableCell wide={wideTable} label="Session / Booking Details" column={styles.columnDetails}>
                  {slot.bookingId ? <Pressable accessibilityRole="link"
                    onPress={() => router.push({ pathname: '/photographer/requests/[id]', params: { id: slot.bookingId! } })}>
                    <Text style={styles.linkText}>{slot.clientName || 'View booking'}</Text>
                    <Text style={styles.subtitle}>Confirmed booking</Text>
                  </Pressable> : <Text style={styles.cellText}>{slot.reason || '—'}</Text>}
                </TableCell>}
                <TableCell wide={wideTable} label="Status" column={styles.columnStatus}>
                  <View style={[styles.figmaStatusPill, isOpenWindow ? styles.openWindowPill : getSlotStatusPillStyle(slot.status)]}>
                    <View style={[styles.figmaStatusPillDot, isOpenWindow ? styles.openWindowDot : getSlotStatusDotStyle(slot.status)]} />
                    <Text style={[styles.figmaStatusPillText, isOpenWindow ? styles.openWindowText : getSlotStatusTextStyle(slot.status)]}>
                      {isOpenWindow ? 'Open window' : formatShortSlotStatus(slot)}
                    </Text>
                  </View>
                </TableCell>
                {managing && <TableCell wide={wideTable} label="Actions" column={styles.columnActions}>
                  <View style={styles.manageSlotActions}>
                    <Pressable accessibilityLabel="Edit time slot" accessibilityRole="button" disabled={statusLocked}
                      onPress={() => openEditSlotModal(slot)} style={[styles.iconButton, statusLocked && styles.disabled]}>
                      <SmallPencilIcon />
                    </Pressable>
                    <Pressable accessibilityLabel="Delete time slot" accessibilityRole="button" disabled={statusLocked}
                      onPress={() => openDeleteSlotModal(slot)} style={[styles.iconButton, styles.deleteButton, statusLocked && styles.disabled]}>
                      <DeleteIcon />
                    </Pressable>
                  </View>
                </TableCell>}
              </View>
            );
          })}
          {!tableSlots.length && !error && (
            <Text style={styles.empty}>{scheduleLoading ? 'Loading time slots…' : isSelectedDayClosed ? 'Unavailable all day.' : 'No time slots or bookings for this date.'}</Text>
          )}
        </View>
        {managing && <View style={styles.pageActions}>
          <Text style={[styles.subtitle, styles.headingCopy]}>Time slot edits are saved in their dialogs.</Text>
          <Pressable accessibilityRole="button" disabled={isSavingDay} onPress={backToSlots} style={styles.secondaryButton}>
            <Text style={styles.secondaryText}>Cancel</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={statusLocked} onPress={saveDateSettings}
            style={[styles.primaryButton, statusLocked && styles.disabled]}>
            <Text style={styles.primaryText}>{isSavingDay ? 'Saving…' : 'Save Changes'}</Text>
          </Pressable>
        </View>}
      </ScrollView>
      {!managing && isDatePickerOpen && <ScheduleDatePicker selectedDate={selectedDate} today={getStudioDateTime(now).date}
        onClose={() => setIsDatePickerOpen(false)} onSelect={(nextDate) => {
          setIsDatePickerOpen(false);
          if (nextDate !== selectedDate) router.setParams({ date: nextDate });
        }} />}
      {managing && <Modal animationType="fade" transparent visible={dialogOpen} onRequestClose={() => {
        if (isSavingSlot || isDeletingSlot) return;
        if (timeSlotNotice) setTimeSlotNotice(null);
        else if (pendingDeleteSlot) setPendingDeleteSlot(null);
        else setIsSlotModalVisible(false);
      }}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.dialogRoot}>
          {isSlotModalVisible ? (
            <View
              accessibilityElementsHidden={Boolean(pendingDeleteSlot) || Boolean(timeSlotNotice)}
              accessibilityViewIsModal={!pendingDeleteSlot && !timeSlotNotice}
              importantForAccessibility={pendingDeleteSlot || timeSlotNotice ? 'no-hide-descendants' : 'auto'}
              style={[styles.timeEntryOverlay, { paddingTop: insets.top + 18, paddingBottom: insets.bottom + 18 }]}>
              <View style={styles.timeEntryCard}><ScrollView keyboardShouldPersistTaps="handled" style={{ width: '100%', flexShrink: 1 }} contentContainerStyle={styles.timeEntryScrollContent}>
                <View style={styles.timeEntryHeader}>
                  <Text style={styles.timeEntryTitle}>{editingSlot ? 'Edit Time Slot' : 'Add Time Slot'}</Text>
                  <Pressable
                    accessibilityLabel="Close time slot form"
                    accessibilityRole="button"
                    hitSlop={10}
                    disabled={isSavingSlot} onPress={() => setIsSlotModalVisible(false)}
                    style={({ pressed }) => [styles.timeEntryCloseButton, pressed && { opacity: 0.72 }]}>
                    <CloseIcon />
                  </Pressable>
                </View>
                <Text style={styles.timeEntryDate}>{formatFigmaDate(selectedDate)}</Text>
                <View style={styles.timeEntryFields}>
                  <View style={styles.timeEntryField}>
                    <Text style={[styles.formLabel, styles.timeEntryLabel]}>Start Time</Text>
                    <TextInput
                      accessibilityLabel="Start time"
                      editable={!isSavingSlot}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      onChangeText={setStartTimeInput}
                      placeholder="8:00 AM"
                      placeholderTextColor="#65758B"
                      style={styles.calendarSlotInput}
                      value={startTimeInput}
                    />
                  </View>
                  <View style={styles.timeEntryField}>
                    <Text style={[styles.formLabel, styles.timeEntryLabel]}>End Time</Text>
                    <TextInput
                      accessibilityLabel="End time"
                      autoCapitalize="characters"
                      autoCorrect={false}
                      onChangeText={setEndTimeInput}
                      placeholder="10:00 AM"
                      placeholderTextColor="#65758B"
                      style={styles.calendarSlotInput}
                      value={endTimeInput}
                    />
                  </View>
                </View>
                <View style={styles.timeEntryActions}>
                  <Pressable accessibilityRole="button" disabled={isSavingSlot} onPress={() => setIsSlotModalVisible(false)} style={({ pressed }) => [styles.timeEntryCancelButton, pressed && { opacity: 0.72 }]}>
                    <Text style={styles.timeEntryCancelText}>Cancel</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" disabled={Boolean(dayError) || isSavingSlot} onPress={saveSlotFromModal} style={({ pressed }) => [styles.timeEntrySubmitButton, dayError && { opacity: 0.45 }, pressed && { opacity: 0.82 }]}>
                    <Text style={styles.timeEntrySubmitText}>{isSavingSlot ? 'Saving…' : editingSlot ? 'Update' : 'Add'}</Text>
                  </Pressable>
                </View>
              </ScrollView></View>
            </View>
          ) : null}

          {pendingDeleteSlot ? (
            <View accessibilityViewIsModal style={[styles.deleteTimeSlotOverlay, { paddingTop: insets.top + 18, paddingBottom: insets.bottom + 18 }]}>
              <View style={styles.deleteTimeSlotCard}><ScrollView keyboardShouldPersistTaps="handled" style={{ width: '100%', flexShrink: 1 }} contentContainerStyle={styles.noticeScrollContent}>
                <Pressable
                  accessibilityLabel="Close delete time slot confirmation"
                  accessibilityRole="button"
                  disabled={isDeletingSlot}
                  hitSlop={10}
                  onPress={() => setPendingDeleteSlot(null)}
                  style={({ pressed }) => [styles.deleteTimeSlotCloseButton, pressed && !isDeletingSlot && { opacity: 0.72 }]}>
                  <CloseIcon />
                </Pressable>
                <DeleteTimeSlotIcon />
                <Text style={styles.deleteTimeSlotTitle}>Delete this time slot?</Text>
                <Text style={styles.deleteTimeSlotMessage}>This action cannot be undone.</Text>
                <View style={styles.deleteTimeSlotActions}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={isDeletingSlot}
                    onPress={() => setPendingDeleteSlot(null)}
                    style={({ pressed }) => [styles.deleteTimeSlotCancelButton, pressed && !isDeletingSlot && { opacity: 0.82 }]}>
                    <Text style={styles.deleteTimeSlotCancelText}>Cancel</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={isDeletingSlot || Boolean(dayError)}
                    onPress={deletePendingSlot}
                    style={({ pressed }) => [styles.deleteTimeSlotDeleteButton, pressed && !isDeletingSlot && { opacity: 0.82 }]}>
                    <Text style={styles.deleteTimeSlotDeleteText}>{isDeletingSlot ? 'Deleting' : 'Delete'}</Text>
                  </Pressable>
                </View>
              </ScrollView></View>
            </View>
          ) : null}

          {timeSlotNotice ? (
            <View accessibilityViewIsModal style={[styles.deleteTimeSlotOverlay, { paddingTop: insets.top + 18, paddingBottom: insets.bottom + 18 }]}>
              <View style={styles.deleteTimeSlotCard}><ScrollView keyboardShouldPersistTaps="handled" style={{ width: '100%', flexShrink: 1 }} contentContainerStyle={styles.noticeScrollContent}>
                <Pressable
                  accessibilityLabel="Close time slot notice"
                  accessibilityRole="button"
                  hitSlop={10}
                  onPress={() => setTimeSlotNotice(null)}
                  style={({ pressed }) => [styles.deleteTimeSlotCloseButton, pressed && { opacity: 0.72 }]}>
                  <CloseIcon />
                </Pressable>
                <TimeSlotNoticeIcon />
                <Text style={styles.deleteTimeSlotTitle}>{timeSlotNotice.title}</Text>
                <Text style={styles.deleteTimeSlotMessage}>{timeSlotNotice.message}</Text>
                <View style={styles.deleteTimeSlotActions}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setTimeSlotNotice(null)}
                    style={({ pressed }) => [styles.timeSlotNoticeOkButton, pressed && { opacity: 0.82 }]}>
                    <Text style={styles.timeSlotNoticeOkText}>OK</Text>
                  </Pressable>
                </View>
              </ScrollView></View>
            </View>
          ) : null}
        </KeyboardAvoidingView>
      </Modal>}
    </DashboardNavigation>
  );
}

const datePickerWeekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function ScheduleDatePicker({ selectedDate, today, onClose, onSelect }: {
  selectedDate: string;
  today: string;
  onClose: () => void;
  onSelect: (date: string) => void;
}) {
  const [month, setMonth] = useState(selectedDate.slice(0, 7));
  const [isChoosingMonth, setIsChoosingMonth] = useState(false);
  const year = month.slice(0, 4);
  const interval = isChoosingMonth ? 'year' : 'month';

  function moveMonth(direction: -1 | 1) {
    setMonth((current) => addMonthsToMonthPrefix(current, direction * (isChoosingMonth ? 12 : 1)));
  }

  return (
    <Modal animationType="fade" transparent visible onRequestClose={onClose}>
      <View style={styles.datePickerBackdrop}>
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss date picker"
          onPress={onClose} style={styles.datePickerDismiss} />
        <View accessibilityViewIsModal style={styles.datePickerPanel}>
          <ScrollView style={styles.datePickerScroll} contentContainerStyle={styles.datePickerContent}>
            <View style={styles.datePickerTitleRow}>
              <Text accessibilityRole="header" style={styles.sectionTitle}>Choose a date</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close date picker" onPress={onClose} style={styles.iconButton}>
                <CloseIcon />
              </Pressable>
            </View>
            <View style={styles.datePickerTitleRow}>
              <Pressable accessibilityRole="button" accessibilityLabel={'Previous ' + interval} onPress={() => moveMonth(-1)} style={styles.iconButton}>
                <BackIcon />
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: isChoosingMonth }}
                accessibilityLabel={isChoosingMonth ? 'Show days in ' + formatCalendarMonthLabel(month) : 'Choose month, ' + formatCalendarMonthLabel(month)}
                onPress={() => setIsChoosingMonth((value) => !value)} style={styles.datePickerMonthHeading}>
                <Text style={styles.linkText}>{isChoosingMonth ? year : formatCalendarMonthLabel(month)}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={'Next ' + interval} onPress={() => moveMonth(1)} style={styles.iconButton}>
                <View style={styles.nextArrow}><BackIcon /></View>
              </Pressable>
            </View>
            {isChoosingMonth ? (
              <View style={styles.datePickerGrid}>
                {Array.from({ length: 12 }, (_, index) => {
                  const option = year + '-' + String(index + 1).padStart(2, '0');
                  const isSelected = month === option;
                  return (
                    <Pressable key={option} accessibilityRole="button" accessibilityLabel={formatCalendarMonthLabel(option)}
                      accessibilityState={{ selected: isSelected }} onPress={() => { setMonth(option); setIsChoosingMonth(false); }}
                      style={[styles.datePickerMonthCell, isSelected && styles.datePickerSelected]}>
                      <Text style={[styles.datePickerDayText, isSelected && styles.datePickerSelectedText]}>
                        {formatCalendarMonthLabel(option, 'short')}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : (
              <View style={styles.datePickerGrid}>
                {datePickerWeekdays.map((day) => (
                  <Text key={day} style={[styles.datePickerDayCell, styles.datePickerWeekday]}>{day}</Text>
                ))}
                {buildCalendarGridDays(month, false).map((day) => {
                  if (!day.isCurrentMonth) return <View key={day.date} style={styles.datePickerDayCell} />;
                  const isSelected = day.date === selectedDate;
                  const isToday = day.date === today;
                  return (
                    <Pressable key={day.date} accessibilityRole="button"
                      accessibilityLabel={formatFigmaDate(day.date) + (isToday ? ', today' : '')}
                      accessibilityState={{ selected: isSelected }} onPress={() => onSelect(day.date)}
                      style={[styles.datePickerDayCell, isToday && styles.datePickerToday, isSelected && styles.datePickerSelected]}>
                      <Text style={[styles.datePickerDayText, isSelected && styles.datePickerSelectedText]}>{day.day}</Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function ScheduleMetric({ label, minutes, color, caption }: { label: string; minutes: number | null; color: string; caption?: string }) {
  return (
    <View style={[styles.panel, styles.metric]}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <Text style={[styles.metricValue, { color }]}>{minutes === null ? '—' : formatScheduleDuration(minutes)}</Text>
      {caption ? <Text style={styles.subtitle}>{caption}</Text> : null}
    </View>
  );
}

function TableCell({ wide, label, column, children }: { wide: boolean; label: string; column: { flex: number }; children: ReactNode }) {
  return (
    <View style={[styles.cell, wide ? column : styles.cellCompact]}>
      {!wide && <Text style={styles.columnLabel}>{label}</Text>}
      {children}
    </View>
  );
}

function AvailabilityOption({
  active,
  disabled,
  label,
  onPress,
  tone,
}: {
  active: boolean;
  disabled: boolean;
  label: string;
  onPress: () => void;
  tone: 'available' | 'unavailable';
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: active, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.dayAvailabilityOption,
        disabled && { opacity: 0.45 },
        active && (tone === 'available' ? styles.activeAvailableOption : styles.activeUnavailableOption),
        pressed && { opacity: 0.84 },
      ]}>
      <View style={[styles.radioOuter, active && (tone === 'available' ? styles.availableRadioOuter : styles.unavailableRadioOuter)]}>
        {active ? <View style={[styles.radioInner, tone === 'available' ? styles.availableRadioInner : styles.unavailableRadioInner]} /> : null}
      </View>
      <Text style={[styles.dayAvailabilityOptionText, active && styles.activeDayAvailabilityOptionText]}>{label}</Text>
    </Pressable>
  );
}

function normalizeDateParam(value?: string | string[]) {
  const date = Array.isArray(value) ? value[0] : value;

  return date && isValidCalendarDate(date) ? date : getStudioDateTime().date;
}

function formatFigmaDate(date: string) {
  return new Intl.DateTimeFormat('en-US', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${date}T00:00:00`));
}

function formatShortSlotStatus(slot: CalendarTimeSlot) {
  if (slot.status === 'booked') return 'Booked';
  if (slot.status === 'unavailable') return 'Unavailable';

  return 'Available';
}

function formatCompactSlotTimeRange(slot: CalendarTimeSlot) {
  const start = getCompactTimeParts(slot.startTime);
  const end = getCompactTimeParts(slot.endTime);

  if (start.period === end.period) {
    return `${start.time} - ${end.time} ${end.period}`;
  }

  return `${start.time} ${start.period} - ${end.time} ${end.period}`;
}

function getCompactTimeParts(value: string) {
  const [hourText = '0', minuteText = '0'] = value.split(':');
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const period = hour >= 12 ? 'PM' : 'AM';
  const displayHour = hour % 12 || 12;

  return {
    period,
    time: `${displayHour}:${String(minute).padStart(2, '0')}`,
  };
}

function isFullDayUnavailableSlot(slot: Pick<CalendarTimeSlot, 'endTime' | 'startTime' | 'status'>) {
  return slot.status === 'unavailable' && slot.startTime === '00:00:00' && slot.endTime === '23:59:00';
}

function formatEditableTime(value: string) {
  const [hourText, minuteText] = value.split(':');
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const period = hour >= 12 ? 'PM' : 'AM';
  const displayHour = hour % 12 || 12;

  return `${displayHour}:${String(minute).padStart(2, '0')} ${period}`;
}

function parseTimeInput(value: string) {
  const trimmedValue = value.trim().toUpperCase();
  const match = trimmedValue.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/);

  if (!match) {
    return null;
  }

  let hour = Number(match[1]);
  const minute = Number(match[2] ?? '0');
  const period = match[3];

  if (minute > 59 || hour > 23 || hour < 0) {
    return null;
  }

  if (period) {
    if (hour < 1 || hour > 12) {
      return null;
    }

    if (period === 'PM' && hour !== 12) {
      hour += 12;
    }

    if (period === 'AM' && hour === 12) {
      hour = 0;
    }
  }

  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`;
}

function getSlotStatusPillStyle(status: CalendarTimeSlot['status']) {
  if (status === 'booked') return styles.bookedSlotPill;
  if (status === 'unavailable') return styles.unavailableSlotPill;

  return styles.availableSlotPill;
}

function getSlotStatusTextStyle(status: CalendarTimeSlot['status']) {
  if (status === 'booked') return styles.bookedSlotPillText;
  if (status === 'unavailable') return styles.unavailableSlotPillText;

  return styles.availableSlotPillText;
}

function getSlotStatusDotStyle(status: CalendarTimeSlot['status']) {
  if (status === 'booked') return styles.figmaBookedDot;
  if (status === 'unavailable') return styles.figmaUnavailableDot;

  return styles.figmaAvailableDot;
}

function BackIcon({ color = adminColors.ink }: { color?: string } = {}) {
  return (
    <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
      <Path d="M15 5L8 12L15 19" stroke={color} strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} />
    </Svg>
  );
}

function CalendarIcon() {
  return (
    <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
      <Path d="M7 3.5V6.5M17 3.5V6.5M4.5 9H19.5M6.5 5H17.5C18.6 5 19.5 5.9 19.5 7V18C19.5 19.1 18.6 20 17.5 20H6.5C5.4 20 4.5 19.1 4.5 18V7C4.5 5.9 5.4 5 6.5 5Z" stroke={adminColors.blue} strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} />
    </Svg>
  );
}

function PencilIcon() {
  return (
    <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
      <Path d="M14.5 5.5L18.5 9.5M4.5 19.5L5.5 15.5L16.5 4.5C17.6 3.4 19.4 3.4 20.5 4.5C21.6 5.6 21.6 7.4 20.5 8.5L9.5 19.5L4.5 20.5V19.5Z" stroke={adminColors.surface} strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} />
    </Svg>
  );
}

function SmallPencilIcon() {
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
      <Path d="M14.5 5.5L18.5 9.5M4.5 19.5L5.5 15.5L16.5 4.5C17.6 3.4 19.4 3.4 20.5 4.5C21.6 5.6 21.6 7.4 20.5 8.5L9.5 19.5L4.5 20.5V19.5Z" stroke={adminColors.blue} strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} />
    </Svg>
  );
}

function DeleteIcon() {
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
      <Path d="M4 7H20M9 7V4H15V7M6 7L7 20H17L18 7M10 10V17M14 10V17" stroke={adminColors.red} strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} />
    </Svg>
  );
}

function DeleteTimeSlotIcon() {
  return (
    <Svg width={72} height={72} viewBox="0 0 100 100" fill="none">
      <Circle cx={50} cy={50} r={50} fill={adminColors.redSoft} />
      <Path d="M36 41H64L61.8 72.5C61.6 74.4 60 76 58 76H42C40 76 38.4 74.4 38.2 72.5L36 41Z" fill="#C92228" />
      <Path d="M32 35H68" stroke="#C92228" strokeLinecap="round" strokeWidth={5} />
      <Path d="M44 35V30.5C44 28.5 45.6 27 47.6 27H52.4C54.4 27 56 28.5 56 30.5V35" stroke="#C92228" strokeLinecap="round" strokeWidth={5} />
      <Path d="M46 47V68M54 47V68" stroke="#ffffff" strokeLinecap="round" strokeWidth={3.8} />
    </Svg>
  );
}

function TimeSlotNoticeIcon() {
  return (
    <Svg width={72} height={72} viewBox="0 0 100 100" fill="none">
      <Circle cx={50} cy={50} r={50} fill={adminColors.blueSoft} />
      <Path d="M50 28V56" stroke={adminColors.blue} strokeLinecap="round" strokeWidth={7} />
      <Circle cx={50} cy={70} r={4.5} fill={adminColors.blue} />
    </Svg>
  );
}

function CloseIcon() {
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
      <Path d="M6 6L18 18M18 6L6 18" stroke={adminColors.ink} strokeLinecap="round" strokeWidth={2} />
    </Svg>
  );
}
