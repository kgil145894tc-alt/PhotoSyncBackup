import { StyleSheet } from 'react-native';

const ink = '#142C4C';
const blue = '#0F6FE4';
const border = '#D7DFEA';

export function createAdminStaffStyles(width: number, fontScale: number, desktop: boolean) {
  const scale = desktop ? Math.min(1, Math.max(0.73, width / 1920)) : 1;
  const px = (value: number) => Math.round(value * scale);
  const wide = width / fontScale >= 1120;
  const phone = width / fontScale < 600;
  const control = {
    minHeight: Math.max(44, px(47)), borderRadius: px(10), borderWidth: 1,
    borderColor: border, paddingHorizontal: 12,
  };
  const button = {
    ...control, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8,
    backgroundColor: '#FFFFFF', paddingVertical: 6,
  } as const;
  const label = { color: ink, fontFamily: 'InterSemiBold', fontSize: Math.max(13, px(15)), textAlign: 'center' } as const;

  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: '#F1F4FD' },
    tabs: {
      flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center',
      paddingTop: px(16), paddingBottom: px(12), borderBottomWidth: 1, borderColor: border,
      marginBottom: desktop ? px(34) : 18,
    },
    tab: {
      minHeight: Math.max(44, px(46)), justifyContent: 'center', paddingHorizontal: desktop ? px(36) : 10,
      paddingVertical: 6, borderRadius: px(13),
    },
    selectedTab: { backgroundColor: '#E1ECFC' },
    label,
    accent: { color: '#0862CB' },
    card: {
      backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: border, borderRadius: px(20),
      paddingTop: desktop ? px(24) : 14, paddingHorizontal: desktop ? px(26) : 12,
      paddingBottom: desktop ? px(54) : 14, gap: desktop ? px(14) : 10,
    },
    heading: { flexDirection: 'row', gap: px(8), alignItems: 'center', marginBottom: px(7) },
    headingText: { flexShrink: 1, color: ink, fontFamily: 'InterSemiBold', fontSize: desktop ? Math.max(20, px(27)) : 19 },
    iconBadge: {
      width: desktop ? px(86) : 40, minHeight: Math.max(36, px(47)), borderRadius: px(13),
      alignItems: 'center', justifyContent: 'center', backgroundColor: '#E1ECFC',
    },
    row: {
      borderWidth: 1, borderColor: border, borderRadius: px(14), padding: desktop ? px(13) : 8,
      paddingHorizontal: desktop ? px(20) : 8, gap: 6, marginHorizontal: desktop ? px(10) : 0,
    },
    controls: { flexDirection: wide ? 'row' : 'column', gap: desktop ? px(28) : 8, alignItems: wide ? 'center' : 'stretch' },
    nameTools: { flex: wide ? 2 : undefined, minWidth: 0, flexDirection: phone ? 'column' : 'row', flexWrap: phone ? 'nowrap' : 'wrap',
      gap: desktop ? px(28) : 8 },
    input: {
      ...control, minWidth: 110, flex: 1, backgroundColor: '#E8EEF6', color: ink,
      fontFamily: 'InterMedium', fontSize: Math.max(14, px(16)), paddingVertical: 7,
    },
    nameInput: { flex: phone ? 0 : 1 },
    save: { ...button, flexGrow: phone || wide ? 0 : 1, minWidth: wide ? px(252) : 106, alignSelf: 'stretch' },
    divider: { width: 1, alignSelf: 'stretch', backgroundColor: '#B6BDCA', display: wide ? 'flex' : 'none' },
    statusTools: { flex: wide ? 1 : undefined, flexDirection: 'row', flexWrap: 'wrap', gap: desktop ? px(25) : 8, alignItems: 'center' },
    status: { ...button, flex: 1, minWidth: 84, backgroundColor: '#D0F5E1', borderColor: '#D0F5E1' },
    activeText: { color: '#08743D' },
    inactive: { backgroundColor: '#F0F2F6', borderColor: '#F0F2F6' },
    dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#0B9F54' },
    inactiveDot: { backgroundColor: '#66758A' },
    toggle: { ...button, flex: 1, minWidth: 94 },
    addInput: { flex: wide ? 1 : 0 },
    add: { ...button, backgroundColor: blue, borderColor: blue, minWidth: wide ? px(325) : undefined },
    white: { color: '#FFFFFF' },
    muted: { opacity: 0.65 },
    pressed: { opacity: 0.75 },
    teamCard: { paddingBottom: desktop ? px(30) : 14 },
    teamHeader: {
      flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    },
    teamHeading: { flexDirection: 'row', alignItems: 'center', gap: px(8), flexShrink: 1 },
    teamButton: {
      ...button, borderColor: 'transparent', backgroundColor: 'transparent',
      minWidth: 0, flexShrink: 1, paddingHorizontal: desktop ? px(14) : 8,
    },
    teamRow: {
      borderWidth: 1, borderColor: border, borderRadius: px(12),
      marginHorizontal: desktop ? px(10) : 0, overflow: 'hidden',
    },
    teamRowContent: { flexDirection: wide ? 'row' : 'column', alignItems: 'stretch' },
    roleCell: {
      backgroundColor: '#E8EEF6', justifyContent: 'center', paddingVertical: 10,
      width: wide ? px(250) : undefined, paddingHorizontal: desktop ? px(22) : 12,
      borderRightWidth: wide ? 1 : 0, borderBottomWidth: wide ? 0 : 1, borderColor: border,
    },
    roleText: { ...label, textAlign: 'left' },
    teamControls: {
      flex: wide ? 1 : undefined, minWidth: 0, flexDirection: wide ? 'row' : 'column',
      alignItems: wide ? 'center' : 'stretch', gap: wide ? 0 : 6, padding: wide ? px(9) : 8,
    },
    teamNameTools: {
      flex: wide ? 1 : undefined, minWidth: 0, flexDirection: phone ? 'column' : 'row',
      alignItems: 'stretch', gap: 4,
    },
    teamInput: {
      ...control, flex: phone ? 0 : 1, minWidth: 0, backgroundColor: '#FFFFFF',
      color: ink, fontFamily: 'Inter', fontSize: Math.max(13, px(15)), paddingVertical: 6,
    },
    teamActions: {
      flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-start',
    },
    actionDivider: { borderLeftWidth: wide ? 1 : 0, borderLeftColor: '#C7CFDA' },
    positionStatus: {
      justifyContent: 'center', paddingHorizontal: desktop ? px(20) : 8, minHeight: 44,
    },
    teamChoices: {
      flexDirection: 'row', flexWrap: 'wrap', gap: 6, padding: 8, borderTopWidth: 1, borderColor: border,
    },
    teamChoice: { ...button, backgroundColor: '#F4F7FC' },
    selectedChoice: { backgroundColor: '#E1ECFC', borderColor: blue },
    addMember: {
      ...button, marginHorizontal: desktop ? px(10) : 0, marginTop: px(8),
      backgroundColor: '#E8EEF6', justifyContent: 'flex-start', minHeight: Math.max(44, px(58)),
    },
    memberForm: {
      gap: 8, padding: 12, marginHorizontal: desktop ? px(10) : 0,
      borderRadius: px(12), borderWidth: 1, borderColor: border,
    },
    memberName: { flex: 0 },
    saveMember: { alignSelf: 'flex-start' },
    positions: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16 },
    positionButton: { minHeight: 36, justifyContent: 'center', paddingVertical: 4 },
    positionText: { color: '#415773', fontFamily: 'InterMedium', fontSize: 13 },
  });
}

export type AdminStaffStyles = ReturnType<typeof createAdminStaffStyles>;
