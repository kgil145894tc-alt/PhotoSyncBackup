import { StatusBar } from 'expo-status-bar';
import { useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import { DashboardNavigation } from '@/components/admin-dashboard-navigation';
import { useNotificationUnreadCount } from '@/hooks/use-notification-unread-count';
import { adminClientStyles as ui } from '@/styles/admin-clients.styles';
import { createDashboardStyles, hasDashboardSidebar } from '@/styles/admin-dashboard.styles';
import { ClientDirectory } from '@/components/client-directory';
import { ClientImportPicker } from '@/components/client-import-picker';
import { useBottomNavHeight } from '@/hooks/use-bottom-nav-height';
import { useClientNavScroll } from '@/hooks/use-client-nav-scroll';
import { useMountedRef } from '@/hooks/use-mounted-ref';
import { importClientProfiles, readClientImportFile, type ClientImportFile } from '@/services/client-import';
import {
  summarizeClientImport,
  type ClientImportResult,
  type PreparedClientImport,
} from '@/services/client-import-file';
import { adminColors } from '@/styles/admin-theme';
import { photographerStyles as styles } from '@/styles/photographer.styles';

type ClientImportMode = 'registered' | 'contacts';

export default function PhotographerClientsScreen() {
  const insets = useSafeAreaInsets();
  const navHeight = useBottomNavHeight('admin');
  const mounted = useMountedRef();
  const navScroll = useClientNavScroll();
  const scrollView = useRef<ScrollView>(null);
  const { width, fontScale } = useWindowDimensions();
  const desktop = hasDashboardSidebar(width, fontScale);
  const wide = width / fontScale >= 900;
  const dashboard = useMemo(() => createDashboardStyles(width, fontScale), [width, fontScale]);
  const { unreadCount } = useNotificationUnreadCount();
  const [dismissed, setDismissed] = useState(false);
  const working = useRef(false);
  const [busy, setBusy] = useState<'reading' | ClientImportMode | null>(null);
  const [file, setFile] = useState<{ name: string; prepared: PreparedClientImport } | null>(null);
  const [results, setResults] = useState<ClientImportResult[] | null>(null);
  const [directoryRevision, setDirectoryRevision] = useState(0);
  const [error, setError] = useState('');
  const summary = results ? summarizeClientImport(results) : null;

  const successful = Boolean(summary && summary.failed === 0 && summary.imported + summary.updated > 0);

  async function prepareFile(selected: ClientImportFile) {
    if (!mounted.current || working.current) return;
    working.current = true;
    setBusy('reading');
    setDismissed(false);
    setError('');
    setFile(null);
    setResults(null);
    try {
      const prepared = await readClientImportFile(selected);
      if (!mounted.current) return;
      setFile({ name: selected.name, prepared });
      if (!prepared.rows.length) setResults(prepared.rejected);
    } catch (problem) {
      if (mounted.current) setError(problem instanceof Error ? problem.message : 'Could not read this file.');
    } finally {
      working.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  async function applyImport(mode: ClientImportMode) {
    if (!file || !mounted.current || working.current || results) return;
    working.current = true;
    setBusy(mode);
    setError('');
    try {
      const outcome = await importClientProfiles(file.prepared, mode === 'registered');
      if (mounted.current) {
        setResults(outcome);
        setDirectoryRevision((value) => value + 1);
      }
    } catch (problem) {
      if (mounted.current) setError(problem instanceof Error ? problem.message : 'Could not confirm the import.');
    } finally {
      working.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  return (
    <DashboardNavigation desktop={desktop} active="clients" notifications={unreadCount} styles={dashboard}>
      <StatusBar style="dark" />
      <ScrollView ref={scrollView} style={ui.screen} {...navScroll} keyboardShouldPersistTaps="handled"
        contentContainerStyle={[dashboard.content, ui.content, { paddingBottom: (desktop ? 0 : navHeight) + insets.bottom + 24 }]}>
        <View>
          <Text accessibilityRole="header" style={dashboard.title}>Client Management</Text>
          <Text style={dashboard.subtitle}>View, import, and manage your clients.</Text>
        </View>

        {summary && results && !dismissed ? (
          <View style={[ui.result, successful && ui.success]} accessibilityLiveRegion="polite">
            {successful && <View style={ui.successBadge} aria-hidden><Text style={ui.white}>✓</Text></View>}
            <View style={ui.resultBody}>
              <Text style={[ui.sectionTitle, successful && ui.successInk]}>{successful ? 'Import Completed!' : 'Import Summary'}</Text>
              <Text style={ui.muted}>
                {summary.total} total · {summary.imported} imported · {summary.updated} updated · {summary.skipped} skipped · {summary.failed} failed
              </Text>
              <RowIssues results={results} />
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Dismiss import summary" onPress={() => setDismissed(true)} style={ui.close}>
              <Text style={ui.sectionTitle}>×</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={ui.card}>
          <Text accessibilityRole="header" style={ui.sectionTitle}>Import Clients</Text>
          <View style={[ui.importColumns, wide && ui.importWide]}>
            <View style={ui.upload}>
              <ClientImportPicker label={file ? 'Replace File' : 'Browse Files'} disabled={Boolean(busy)} onFile={prepareFile}
                onError={(message) => { if (mounted.current) setError(message ?? 'Could not open the file picker. Please try again.'); }}
                footer={<Text style={[ui.muted, ui.centered]}>CSV, XLS, XLSX · Maximum 5 MB</Text>}>
                <Svg width={44} height={44} viewBox="0 0 24 24" fill="none" stroke="#0F6FE4"
                  strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <Path d="M7 17H6a4 4 0 1 1 1.1-7.85 5 5 0 0 1 9.6 1.2A3.5 3.5 0 1 1 18 17h-1m-5 3v-8m-3 3 3-3 3 3" />
                </Svg>
                <Text style={ui.uploadText}>{Platform.OS === 'web' ? 'Drag and drop your CSV or Excel file here' : 'Choose a CSV or Excel file'}</Text>
                {Platform.OS === 'web' ? <Text style={ui.muted}>or</Text> : null}
              </ClientImportPicker>
            </View>
            <View style={[ui.guide, wide && ui.guideWide]}>
              <Text accessibilityRole="header" style={ui.sectionTitle}>Import Guidelines</Text>
              {[
                'Use the headers email, full_name, phone, and username.',
                'Phone and username values may be blank.',
                'Format Excel cells as text.',
              ].map((line) => (
                <View key={line} style={ui.guideLine}>
                  <Text aria-hidden style={ui.check}>✓</Text>
                  <Text style={[ui.muted, ui.guideText]}>{line}</Text>
                </View>
              ))}
            </View>
          </View>
        {busy === 'reading' ? <Text accessibilityLiveRegion="polite" style={styles.listMeta}>Reading file…</Text> : null}
        {file ? (
          <View style={clientStyles.fileRow}>
            <Text selectable style={[styles.adminDashboardSectionTitle, clientStyles.fileName]}>{file.name}</Text>
            <Pressable accessibilityRole="button" disabled={Boolean(busy)} style={styles.adminDashboardViewAllButton}
              onPress={() => { setFile(null); setResults(null); setError(''); }}>
              <Text style={styles.adminDashboardViewAllText}>Remove</Text>
            </Pressable>
            {!results ? (
              <>
                <Pressable accessibilityRole="button" disabled={Boolean(busy)}
                  style={[styles.actionButton, clientStyles.submit, busy && clientStyles.disabled]}
                  onPress={() => void applyImport('registered')}>
                  <Text style={styles.actionText}>{busy === 'registered' ? 'Importing…' : 'Import Clients'}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" disabled={Boolean(busy)}
                  style={[styles.actionButton, styles.secondaryActionButton, clientStyles.submit, busy && clientStyles.disabled]}
                  onPress={() => void applyImport('contacts')}>
                  <Text style={styles.actionText}>{busy === 'contacts' ? 'Importing Contacts…' : 'Import as Studio Contacts'}</Text>
                </Pressable>
              </>
            ) : null}
          </View>
        ) : null}
        {file && !results && file.prepared.rejected.length > 0 ? <RowIssues results={file.prepared.rejected} /> : null}
        {error ? <Text accessibilityRole="alert" style={[styles.listMeta, clientStyles.error]}>{error}</Text> : null}
        </View>

        <ClientDirectory revision={directoryRevision} onImport={() => scrollView.current?.scrollTo({ y: 0, animated: true })} />
      </ScrollView>
    </DashboardNavigation>
  );
}

const clientStyles = StyleSheet.create({
  fileRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  fileName: { flexShrink: 1 },
  submit: { flex: 0, minHeight: 40, paddingHorizontal: 14 },
  disabled: { opacity: 0.6 },
  error: { color: adminColors.red },
});

function RowIssues({ results }: { results: ClientImportResult[] }) {
  return results.filter((result) => result.reason).map((result) => (
    <Text key={result.rowNumber} selectable
      style={[styles.listMeta, { color: result.status === 'failed' ? adminColors.red : adminColors.muted }]}>
      Row {result.rowNumber} · {result.status === 'failed' ? 'Failed' : 'Skipped'} · {result.reason}
    </Text>
  ));
}
