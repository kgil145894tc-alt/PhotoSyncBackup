import { StyleSheet } from 'react-native';

const navy = '#142C4C';
const paper = '#F5EFEB';
const catalogWidth = { width: '86%', maxWidth: 1656, alignSelf: 'center' } as const;
const cardSurface = { backgroundColor: '#FFFFFF', borderColor: '#E4DAD5', borderWidth: 1, borderRadius: 21 };

export const clientServicesStyles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: paper },
  scroll: { flex: 1 },
  backdrop: { ...StyleSheet.absoluteFill },
  banner: { backgroundColor: navy, overflow: 'hidden' },
  bannerShade: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(8, 22, 38, 0.28)' },
  bannerContent: { minHeight: 225, paddingHorizontal: 24, paddingVertical: 24, justifyContent: 'center' },
  bannerContentWide: { paddingLeft: '21%', paddingRight: '12%', paddingVertical: 28 },
  bannerCopy: { gap: 9, maxWidth: 680 },
  bannerTitle: { color: '#FFFFFF', fontFamily: 'Jomolhari', fontSize: 32, lineHeight: 43 },
  bannerTitleWide: { fontSize: 56, lineHeight: 69 },
  script: { color: '#A6BFE4', fontFamily: 'Italianno', fontSize: 44 },
  scriptWide: { fontSize: 72 },
  titleRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14 },
  camera: { width: 28, height: 23 },
  cameraWide: { width: 58, height: 48 },
  bannerText: { color: '#FFFFFF', fontFamily: 'Inter', fontSize: 14, lineHeight: 21, maxWidth: 620 },
  bannerTextWide: { fontSize: 18, lineHeight: 24 },
  catalogStart: { height: 24 },
  catalogStartWide: { height: 76 },
  desktopRow: { ...catalogWidth, gap: '2.4%', alignItems: 'stretch' },
  cell: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 16, paddingBottom: 16 },
  cellWide: { width: '48.8%', alignSelf: 'stretch', paddingHorizontal: 0, paddingBottom: 25 },
  card: { ...cardSurface, flexDirection: 'row', alignItems: 'stretch', minHeight: 114, padding: 7, gap: 10 },
  cardWide: { flex: 1, minHeight: 150, padding: 9, gap: 23 },
  thumbnail: {
    width: '30%', minHeight: 97, borderRadius: 15, alignSelf: 'stretch', backgroundColor: '#F2EDE9',
  },
  thumbnailWide: { width: '37%', aspectRatio: 1.58, minHeight: 128 },
  cardBody: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6 },
  cardBodyWide: { gap: 14, paddingRight: 23, paddingVertical: 13 },
  copy: { flex: 1, minWidth: 0, gap: 4 },
  category: { color: '#26384B', fontFamily: 'InterMedium', fontSize: 11, lineHeight: 16 },
  cardTitle: { color: navy, fontFamily: 'Jomolhari', fontSize: 18, lineHeight: 25 },
  cardTitleWide: { fontSize: 27, lineHeight: 35 },
  cardDescription: { color: '#453F3A', fontFamily: 'Inter', fontSize: 13, lineHeight: 18 },
  cardDescriptionWide: { fontSize: 16, lineHeight: 22 },
  arrow: { width: 33, height: 33, borderRadius: 50, alignItems: 'center', justifyContent: 'center', backgroundColor: '#EFE8E6' },
  arrowWide: { width: 57, height: 57 },
  pressed: { opacity: 0.82 },
  notice: { width: '100%', maxWidth: 720, paddingHorizontal: 16, alignSelf: 'center', paddingBottom: 16 },
  noticeWide: { ...catalogWidth, paddingHorizontal: 0 },
  empty: { ...cardSurface, padding: 16, gap: 5 },
});
