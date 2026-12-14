import { StyleSheet } from 'react-native';

const ink = '#142C4C';
const blue = '#0F6FE4';
const border = 'rgba(76,94,118,0.5)';
const white = '#FFFFFF';
const outline = { backgroundColor: white, borderColor: border, borderWidth: 1 };
const sides = { backgroundColor: white, borderColor: border, borderLeftWidth: 1, borderRightWidth: 1 };

export function createRequestStyles(width: number, fontScale: number, table: boolean) {
  const scale = Math.min(1, Math.max(0.73, width / 1920));
  const px = (value: number) => Math.round(value * scale);
  const field = { ...outline, minHeight: table ? Math.max(38, px(47)) : 44, borderRadius: px(12) };
  const button = { ...field, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 7 } as const;
  const medium = { fontFamily: 'InterMedium', fontSize: Math.max(13, px(15)), color: ink };
  const gap = table ? px(14) : 8;
  const radius = px(10);
  const inset = px(18);
  const actionGap = table ? px(12) : 7;
  const column = (flex: number) => table ? { flex, minWidth: 0, paddingRight: 8 } : {};
  const actionWidth = (size: number, min: number) => Math.max(px(size), min * fontScale);
  const view = actionWidth(81, 54);
  const confirm = actionWidth(124, 76);
  const reject = actionWidth(110, 66);

  return StyleSheet.create({
    list: { flex: 1, backgroundColor: '#F1F4FD' },
    content: { flexGrow: 1, paddingRight: table ? px(24) : 16 },
    filters: { gap, marginTop: px(22) },
    statusButton: { ...button, minWidth: table ? px(140) : 94, borderRadius: px(15) },
    label: medium,
    active: { backgroundColor: blue, borderColor: blue },
    inverse: { color: white },
    searchRow: { flexDirection: 'row', marginTop: px(26), gap, marginRight: table ? px(10) : 0 },
    search: { ...field, flex: 1, flexDirection: 'row', alignItems: 'center', gap: px(16), paddingHorizontal: table ? px(21) : 10 },
    input: { flex: 1, minWidth: 0, padding: 0, fontFamily: 'Inter', fontSize: medium.fontSize, color: ink, alignSelf: 'stretch' },
    filterIcon: { ...button, width: table ? px(67) : 46 },
    dateFilters: { gap, marginTop: px(20), marginBottom: px(18) },
    dateButton: { ...button, minWidth: table ? px(110) : 88 },
    allDates: { minWidth: table ? px(140) : 96 },
    selectedDate: { backgroundColor: '#E3EFFF', borderColor: blue },
    dateText: { color: blue, fontFamily: 'InterSemiBold' },
    heading: {
      ...sides, backgroundColor: '#EFEFEF', flexDirection: 'row', alignItems: 'center',
      minHeight: px(64), borderTopWidth: 1, borderTopLeftRadius: radius, borderTopRightRadius: radius,
      paddingHorizontal: inset,
    },
    firstLabel: { marginLeft: inset },
    entry: table ? sides : { ...outline, marginBottom: 12, borderRadius: 12 },
    row: table ? {
      flexDirection: 'row', alignItems: 'center', marginHorizontal: inset, paddingVertical: px(16),
      minHeight: px(114), borderBottomColor: '#DFDFDF', borderBottomWidth: 1,
    } : { padding: 14, gap: 12 },
    details: table ? { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' } : { gap: 9 },
    client: { ...column(322), flexDirection: 'row', alignItems: 'center', gap: px(12) },
    image: { width: table ? px(78) : 56, aspectRatio: 1, borderRadius: px(8) },
    copy: { flex: 1, minWidth: 0, gap: 4 },
    service: column(170),
    appointment: { ...column(264), flexDirection: 'row', alignItems: 'center', gap: px(17) },
    requested: { ...column(201), gap: 4, flexDirection: table ? 'column' : 'row', flexWrap: 'wrap' },
    status: column(165),
    pill: {
      alignSelf: 'flex-start', borderRadius: px(10), minWidth: Math.max(84, px(116)), minHeight: Math.max(27, px(32)),
      alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, paddingVertical: 4,
    },
    pillText: { fontFamily: 'InterMedium', fontSize: 12 },
    pending: { backgroundColor: '#FFE9D8' },
    pendingText: { color: '#B04F0C' },
    strong: { color: ink, fontFamily: 'InterSemiBold', fontSize: Math.max(13, px(15)), lineHeight: 20 },
    secondary: { color: '#545454', fontFamily: 'Inter', fontSize: Math.max(12, px(13)), lineHeight: 18 },
    actions: {
      width: table ? view + confirm + reject + 2 * actionGap + inset : undefined,
      flexDirection: 'row', flexWrap: 'wrap', gap: actionGap,
    },
    action: { ...button, borderColor: '#C8CCD1', flexGrow: table ? 0 : 1 },
    view: { minWidth: view },
    confirm: { minWidth: confirm, backgroundColor: blue, borderColor: blue },
    reject: { minWidth: reject, borderColor: '#D22429' },
    rejectText: { color: '#B51E25' },
    footer: table ? { ...sides, flexGrow: 1, borderBottomWidth: 1, borderBottomLeftRadius: radius, borderBottomRightRadius: radius } : {},
    message: { fontFamily: 'Inter', color: '#4C5E76', fontSize: 14, textAlign: 'center', padding: 20 },
    loadMore: { alignItems: 'center', padding: 18 },
  });
}

export type RequestStyles = ReturnType<typeof createRequestStyles>;
