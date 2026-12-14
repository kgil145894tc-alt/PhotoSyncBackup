import { StyleSheet } from 'react-native';

const ink = '#142C4C';

export function createAdminServicesStyles(width: number, desktop: boolean) {
  const scale = desktop ? Math.min(1, Math.max(0.73, width / 1920)) : 1;
  const px = (value: number) => Math.round(value * scale);
  const action = {
    alignItems: 'center', justifyContent: 'center', width: Math.max(44, px(45)),
    height: Math.max(44, px(45)), borderRadius: px(10),
  } as const;
  const label = { color: ink, fontFamily: 'InterMedium', fontSize: Math.max(14, px(15)) };

  return StyleSheet.create({
    list: { flex: 1, backgroundColor: '#F1F4FD' },
    content: { paddingRight: desktop ? px(46) : 16 },
    intro: { alignItems: 'flex-start' },
    teamLink: { minHeight: desktop ? px(34) : 44, justifyContent: 'center' },
    label,
    addButton: {
      backgroundColor: '#0F6FE4', minWidth: desktop ? px(158) : 132, minHeight: Math.max(44, px(48)),
      paddingHorizontal: px(18), justifyContent: 'center', alignItems: 'center',
      borderRadius: px(12), marginTop: px(6),
    },
    addLabel: { ...label, color: '#FFFFFF' },
    headerSpace: { height: px(23) },
    rowSpace: { height: px(12) },
    card: {
      flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#FFFFFF',
      borderWidth: 1, borderColor: '#DFE3EC', borderRadius: px(10),
      padding: desktop ? px(11) : 8, paddingRight: desktop ? px(36) : 8,
      boxShadow: '0px 1px 2px rgba(20,44,76,0.06)',
    },
    open: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: desktop ? px(12) : 8 },
    thumbnail: { width: desktop ? px(82) : 52, aspectRatio: 1, borderRadius: px(8), backgroundColor: '#E8EDF6' },
    description: { flex: 1, minWidth: 0, gap: desktop ? px(5) : 3 },
    name: { ...label, fontFamily: 'InterSemiBold' },
    detail: { color: '#454545', fontFamily: 'Inter', fontSize: Math.max(12, px(14)) },
    count: { ...label, fontSize: Math.max(12, px(14)) },
    actions: { flexDirection: 'row', gap: desktop ? px(10) : 4 },
    edit: { ...action, backgroundColor: '#D8E0EB' },
    remove: { ...action, backgroundColor: '#EFE6E8' },
    pressed: { opacity: 0.72 },
  });
}

export type AdminServicesStyles = ReturnType<typeof createAdminServicesStyles>;
