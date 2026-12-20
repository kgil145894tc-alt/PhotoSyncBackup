import { StyleSheet } from 'react-native';

const ink = '#142C4C';
const blue = '#0F6FE4';
const border = '#CBD4E1';
const card = { backgroundColor: '#FFFFFF', borderColor: border, borderWidth: 1, borderRadius: 20 };
const button = {
  minHeight: 56, alignItems: 'center', justifyContent: 'center', padding: 12,
  borderRadius: 14, flexDirection: 'row', gap: 8,
} as const;
const title = { color: ink, fontFamily: 'InterSemiBold', fontSize: 20 };
const label = { color: ink, fontFamily: 'InterMedium', fontSize: 15 };

export const adminProfileStyles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F1F4FD' },
  content: { gap: 22 },
  identity: {
    ...card, flexDirection: 'row', alignItems: 'center', gap: 24, paddingHorizontal: 24, paddingVertical: 11,
  },
  avatar: {
    width: 99, height: 90, borderRadius: 18, backgroundColor: ink,
    justifyContent: 'center', alignItems: 'center',
  },
  compactAvatar: { width: 68, height: 68 },
  logo: { width: '82%', height: '82%' },
  profilePhoto: { width: '100%', height: '100%', borderRadius: 18 },
  cameraPressed: { opacity: 0.65 },
  camera: {
    position: 'absolute', right: -7, bottom: -5, width: 32, height: 32, borderRadius: 16,
    alignItems: 'center', justifyContent: 'center', backgroundColor: '#344F70',
  },
  identityCopy: { flex: 1, minWidth: 0, paddingLeft: 22, paddingVertical: 7, borderLeftWidth: 1, borderLeftColor: border, gap: 5 },
  name: { ...title, fontSize: 24 },
  role: { ...label, color: '#075CB6' },
  group: { gap: 18 },
  wideGroup: { flexDirection: 'row', gap: 34 },
  card: { ...card, padding: 20, gap: 14 },
  column: { flex: 1, minWidth: 0 },
  sectionHeading: title,
  description: { color: '#4C5E76', fontFamily: 'Inter', fontSize: 14, lineHeight: 20, marginTop: 4 },
  field: { gap: 6 },
  fieldLabel: label,
  input: {
    color: ink, fontFamily: 'Inter', fontSize: 15, borderWidth: 1, borderColor: border, borderRadius: 11,
    backgroundColor: '#E8EEF6', minHeight: 48, paddingHorizontal: 16, paddingVertical: 11, textAlignVertical: 'center',
  },
  inputFocused: { borderColor: blue },
  addressInput: { minHeight: 48 },
  hours: { minWidth: 0 },
  hoursSplit: { paddingLeft: 28, borderLeftWidth: 1, borderLeftColor: border },
  hoursRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  hoursStacked: { flexDirection: 'column', alignItems: 'stretch' },
  timeInput: { flex: 1, minWidth: 0 },
  timeSeparator: { ...label, fontSize: 13, textAlign: 'center' },
  save: { ...button, backgroundColor: blue },
  saveText: { color: '#FFFFFF', fontFamily: 'InterSemiBold', fontSize: 19 },
  pressed: { opacity: 0.75 },
});
