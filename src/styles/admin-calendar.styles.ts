import { StyleSheet } from 'react-native';

const ink = '#142C4C';
const blue = '#0F6FE4';
const outline = { backgroundColor: '#FFFFFF', borderColor: 'rgba(76, 94, 118, 0.4)', borderWidth: 1 };

export const calendarColors = {
  available: '#098637',
  booked: blue,
  unavailable: '#DA2027',
};

export function createAdminCalendarStyles(width: number, fontScale: number, desktop: boolean) {
  const scale = desktop ? Math.min(1, Math.max(0.73, width / 1920)) : 1;
  const px = (value: number) => Math.round(value * scale);
  const compact = width / fontScale < 600;
  const stackPickers = width / fontScale < 300;
  const controlHeight = desktop ? Math.max(44, px(55)) : 44;
  const card = { ...outline, borderRadius: desktop ? px(20) : 15 };
  const text = { color: ink, fontFamily: 'InterMedium', fontSize: desktop ? Math.max(15, px(20)) : 14 };

  return StyleSheet.create({
    scroll: { flex: 1, backgroundColor: '#F1F4FD' },
    content: { paddingRight: desktop ? px(46) : 16 },
    header: { marginBottom: desktop ? px(28) : 20 },
    calendarMonthCard: {
      ...card, paddingHorizontal: desktop ? px(30) : 8, paddingTop: desktop ? px(24) : 12,
      paddingBottom: desktop ? px(20) : 10,
    },
    calendarMonthHeader: {
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 4,
      marginBottom: desktop ? px(9) : 6,
    },
    calendarArrowButton: {
      width: controlHeight, height: controlHeight, backgroundColor: '#D2DAE5', borderRadius: px(14),
      alignItems: 'center', justifyContent: 'center',
    },
    calendarPickerGroup: { flexDirection: stackPickers ? 'column' : 'row', alignItems: 'center', gap: desktop ? px(12) : 5 },
    calendarPickerPill: {
      ...outline, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
      minHeight: desktop ? px(47) : 44, borderRadius: px(14), gap: desktop ? px(12) : 4,
      paddingHorizontal: desktop ? px(20) : 7,
    },
    calendarMonthText: { ...text, fontSize: compact ? 13 : text.fontSize },
    dropdownBackdrop: {
      position: 'absolute', top: stackPickers ? 105 : controlHeight + 14, bottom: 0, left: 0, right: 0, zIndex: 1,
    },
    dropdown: {
      ...outline, position: 'absolute', alignSelf: 'center', top: stackPickers ? 105 : controlHeight + (desktop ? px(26) : 14),
      width: 200, maxWidth: '85%', padding: 8, borderRadius: 12, zIndex: 2, elevation: 8,
      boxShadow: '0px 4px 12px rgba(20, 44, 76, 0.18)',
    },
    dropdownTitle: { ...text, paddingHorizontal: 12, paddingVertical: 6 },
    calendarGrid: { paddingHorizontal: desktop ? px(42) : 0 },
    calendarWeekRow: { flexDirection: 'row' },
    calendarWeekText: {
      ...text, flex: 1, textAlign: 'center', textAlignVertical: 'center',
      paddingVertical: desktop ? px(22) : 10, fontSize: compact ? 12 : text.fontSize,
    },
    calendarDayCell: {
      flex: 1, minWidth: 0, minHeight: desktop ? px(70) : 44, justifyContent: 'center', alignItems: 'center',
      borderRadius: 10, paddingVertical: 4, gap: 3,
    },
    selectedCalendarDay: { backgroundColor: '#EDF4FF', borderColor: '#ACCCF5', borderWidth: 1 },
    calendarDayText: text,
    outsideCalendarDayText: { color: '#69768A' },
    bookedDayText: { color: blue },
    selectedDayText: { fontFamily: 'InterSemiBold' },
    calendarDots: { flexDirection: 'row', gap: 3, minHeight: 6 },
    calendarDot: { width: desktop ? px(6) : 5, aspectRatio: 1, borderRadius: 4 },
    calendarLegendRow: {
      ...card, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: compact ? 12 : 18,
      marginTop: desktop ? px(37) : 16, paddingVertical: desktop ? px(22) : 14, paddingHorizontal: desktop ? px(40) : 12,
    },
    legendItem: { flexDirection: 'row', alignItems: 'flex-start', gap: compact ? 6 : px(12) },
    legendDot: { width: compact ? 8 : px(16), aspectRatio: 1, borderRadius: 10, marginTop: 4 },
    legendCopy: { gap: desktop ? px(6) : 2, flexShrink: 1 },
    legendText: { ...text, fontSize: compact ? 13 : text.fontSize },
    legendSubtext: { color: '#545454', fontFamily: 'Inter', fontSize: compact ? 11 : Math.max(13, px(18)) },
    viewTimeSlotsButton: {
      backgroundColor: blue, borderRadius: px(18), minHeight: desktop ? px(76) : 50,
      marginTop: desktop ? px(35) : 16, alignItems: 'center', justifyContent: 'center', padding: 12,
    },
    viewTimeSlotsText: { ...text, color: '#FFFFFF', fontFamily: 'InterSemiBold' },
  });
}

export type AdminCalendarStyles = ReturnType<typeof createAdminCalendarStyles>;
