import { StyleSheet } from 'react-native';

const ink = '#142C4C';
const blue = '#116AB2';
const semiBold = 'InterSemiBold';
const card = {
  backgroundColor: '#FFFFFF',
  borderColor: '#E1E4EA',
  borderWidth: 1,
  boxShadow: '0px 2px 4px rgba(0, 0, 0, 0.18)',
};

export function hasDashboardSidebar(width: number, fontScale: number) {
  return width / fontScale >= 1024;
}

// Frame 19 is 1920px wide. Shrink spacing with the viewport while retaining legible type.
export function createDashboardStyles(width: number, fontScale: number) {
  const desktop = hasDashboardSidebar(width, fontScale);
  const narrow = width / fontScale < 600;
  const scale = desktop ? Math.min(1, Math.max(0.73, width / 1920)) : 0.75;
  const px = (value: number) => Math.round(value * scale);
  const bodySize = Math.max(14, px(15));
  const radius = px(20);

  return StyleSheet.create({
    screen: { flex: 1, flexDirection: 'row', backgroundColor: '#F1F4FC' },
    main: { flex: 1, minWidth: 0 },
    sidebar: {
      width: px(330), backgroundColor: ink, paddingHorizontal: px(24),
    },
    sidebarContent: { flexGrow: 1 },
    brand: {
      flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: desktop ? px(16) : 7,
      minHeight: desktop ? px(123) : 54, borderBottomColor: '#324968', borderBottomWidth: desktop ? 1 : 0,
    },
    logo: { width: desktop ? px(78) : 45, height: desktop ? px(65) : 38 },
    wordmark: {
      color: desktop ? '#FFFFFF' : ink, fontFamily: 'Jomolhari',
      fontSize: desktop ? px(21) : 16, lineHeight: desktop ? px(30) : 23,
    },
    studio: {
      fontFamily: 'InterMedium', fontSize: desktop ? Math.max(10, px(11)) : 9,
      letterSpacing: 0.7, color: desktop ? '#FFFFFF' : ink,
    },
    links: { gap: px(7), paddingTop: px(34), paddingBottom: px(24) },
    link: {
      flexDirection: 'row', alignItems: 'center', minHeight: px(61), gap: px(19),
      paddingLeft: px(22), paddingRight: px(10), paddingVertical: 9, borderRadius: px(10),
    },
    selected: { backgroundColor: '#204975' },
    linkText: { flexShrink: 1, fontFamily: 'InterMedium', fontSize: Math.max(16, px(20)), color: '#FFFFFF' },
    linkCount: {
      marginLeft: 'auto', backgroundColor: '#A5BDDB', minWidth: 24, minHeight: 24, borderRadius: 18,
      alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5,
    },
    linkCountText: { color: ink, fontFamily: semiBold, fontSize: 14 },
    logoutArea: { borderTopWidth: 1, borderColor: '#324968', paddingTop: px(32), paddingBottom: px(44), marginTop: 'auto' },
    logout: {
      backgroundColor: '#204975', flexDirection: 'row', gap: 9, justifyContent: 'center',
      alignItems: 'center', minHeight: px(61), borderRadius: px(12),
    },
    toolbar: {
      minHeight: desktop ? px(84) : 66,
      flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end',
      backgroundColor: '#FFFFFF', zIndex: 1, boxShadow: '0px 2px 8px rgba(0, 0, 0, 0.10)',
      paddingHorizontal: desktop ? px(34) : 12, gap: desktop ? px(20) : 1,
    },
    mobileBrand: { marginRight: 'auto', flexShrink: 1 },
    toolbarAction: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    badge: {
      position: 'absolute', right: 0, top: 3, backgroundColor: '#E60012', borderRadius: 12,
      paddingHorizontal: 3, minWidth: 18, height: 18, alignItems: 'center', justifyContent: 'center',
    },
    badgeText: { color: '#FFFFFF', fontFamily: semiBold, fontSize: 10 },
    initials: {
      backgroundColor: ink, width: desktop ? Math.max(40, px(51)) : 36, aspectRatio: 1,
      borderRadius: 32, alignItems: 'center', justifyContent: 'center',
    },
    initialsText: { color: '#FFFFFF', fontFamily: 'InterMedium', fontSize: desktop ? px(20) : 15 },
    pressed: { opacity: 0.72 },
    content: {
      paddingTop: px(27), paddingLeft: desktop ? px(38) : 16, paddingRight: desktop ? px(34) : 16,
    },
    title: { color: ink, fontFamily: semiBold, fontSize: Math.max(26, px(32)), lineHeight: Math.max(33, px(39)) },
    subtitle: { color: '#454545', fontFamily: 'Inter', fontSize: bodySize, lineHeight: 20, marginTop: desktop ? px(19) : 6 },
    stats: { flexDirection: 'row', flexWrap: 'wrap', gap: px(12), marginTop: px(27) },
    stat: {
      ...card, borderRadius: radius, flexGrow: 1, flexBasis: narrow ? '45%' : 0,
      minWidth: 0, minHeight: px(161), paddingHorizontal: narrow ? 12 : px(25), paddingVertical: px(14),
    },
    statIcon: { width: px(34), height: px(34), borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
    statValue: { color: ink, fontFamily: semiBold, fontSize: px(40), lineHeight: px(48), marginTop: px(1) },
    statLabel: { color: '#757575', fontFamily: semiBold, fontSize: Math.max(13, px(16)), lineHeight: Math.max(17, px(19)), marginTop: px(7) },
    attention: { borderRadius: radius, backgroundColor: '#254F4B', marginTop: px(22), paddingHorizontal: px(26), paddingVertical: px(23) },
    attentionLabel: { fontFamily: 'InterMedium', color: '#E5F2F5', fontSize: Math.max(12, px(14)), lineHeight: 17 },
    attentionTitle: { fontFamily: semiBold, fontSize: Math.max(18, px(20)), color: '#FFFFFF', lineHeight: 25, marginTop: px(12) },
    attentionCopy: { fontFamily: 'Inter', fontSize: bodySize, color: '#F4FAFF', lineHeight: 20, marginTop: px(12) },
    section: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: px(28), marginBottom: px(23) },
    sectionTitle: { color: ink, fontFamily: semiBold, fontSize: narrow ? 18 : px(26), flexShrink: 1 },
    calendar: { minHeight: 44, justifyContent: 'center' },
    calendarLabel: { fontFamily: semiBold, fontSize: narrow ? 13 : Math.max(14, px(16)), color: blue, textDecorationLine: 'underline' },
    list: { gap: px(14) },
    appointment: {
      ...card, alignItems: 'center', flexDirection: 'row', borderRadius: radius,
      paddingLeft: px(17), paddingRight: narrow ? 12 : px(26), paddingVertical: px(11), gap: px(18),
    },
    photo: { borderRadius: px(10), height: narrow ? 74 : px(114), aspectRatio: 1 },
    appointmentCopy: { flex: 1, minWidth: 0, gap: 5 },
    date: { color: blue, fontFamily: 'InterMedium', fontSize: Math.max(12, px(14)) },
    time: { color: ink, fontFamily: semiBold, fontSize: Math.max(16, px(20)) },
    service: { color: ink, fontFamily: 'InterMedium', fontSize: bodySize },
    client: { color: '#686868', fontFamily: 'Inter', fontSize: bodySize },
    status: {
      alignSelf: 'flex-start', backgroundColor: '#DBF1EE', minWidth: narrow ? 76 : px(132),
      alignItems: 'center', paddingVertical: 6, paddingHorizontal: 9, borderRadius: px(10),
    },
    statusText: { color: blue, fontFamily: 'InterMedium', fontSize: Math.max(12, px(13)) },
  });
}

export type DashboardStyles = ReturnType<typeof createDashboardStyles>;
