import { StatusBar } from 'expo-status-bar';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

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
  const [total, setTotal] = useState<number>();
  const working = useRef(false);
  const [busy, setBusy] = useState<'reading' | ClientImportMode | null>(null);
  const [file, setFile] = useState<{ name: string; prepared: PreparedClientImport } | null>(null);
  const [results, setResults] = useState<ClientImportResult[] | null>(null);
  const [directoryRevision, setDirectoryRevision] = useState(0);
  const [error, setError] = useState('');
  const summary = results ? summarizeClientImport(results) : null;

  async function prepareFile(selected: ClientImportFile) {
    if (!mounted.current || working.current) return;
    working.current = true;
    setBusy('reading');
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
    <View style={styles.container}>
      <StatusBar style="dark" />
      <ScrollView ref={scrollView} style={styles.scrollView} {...navScroll}
        contentContainerStyle={[styles.scrollContent, { paddingTop: insets.top + 16, paddingBottom: navHeight + insets.bottom + 24, gap: 16, width: '100%', maxWidth: 1160, alignSelf: 'center' }]}>
        <View style={clientStyles.panel}>
          <View style={clientStyles.header}>
            <Text accessibilityRole="header" style={[styles.adminDashboardSectionTitle, clientStyles.title]}>Client Management</Text>
            <Text style={styles.listMeta}>
              ALL CLIENTS{total === undefined ? '' : ` · ${total.toLocaleString('en-PH')}`}
            </Text>
          </View>

          <View style={clientStyles.importSection}>
            <Text accessibilityRole="header" style={styles.adminDashboardSectionTitle}>Import Clients</Text>
            <Text style={styles.listMeta}>Upload a CSV or Excel file to import registered clients or studio contacts.</Text>
            <View style={clientStyles.uploadArea}>
              <Svg width={28} height={28} viewBox="0 0 24 24" fill="none" stroke={adminColors.blue}
                strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <Path d="M7 17H6a4 4 0 1 1 1.1-7.85 5 5 0 0 1 9.6 1.2A3.5 3.5 0 1 1 18 17h-1m-5 3v-8m-3 3 3-3 3 3" />
              </Svg>
              <Text style={styles.adminDashboardSectionTitle}>Choose a file to upload</Text>
              <Text style={styles.listMeta}>CSV, XLS, XLSX · Maximum 5 MB</Text>
              <ClientImportPicker label={file ? 'Replace File' : 'Browse Files'} disabled={Boolean(busy)} onFile={prepareFile}
                onError={() => { if (mounted.current) setError('Could not open the file picker. Please try again.'); }} />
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
            {summary && results ? (
              <View style={clientStyles.summary} accessibilityLiveRegion="polite">
                <Text style={styles.adminDashboardSectionTitle}>Import Summary</Text>
                <Text style={styles.listMeta}>
                  {summary.total} total · {summary.imported} imported · {summary.updated} updated · {summary.skipped} skipped · {summary.failed} failed
                </Text>
                <RowIssues results={results} />
              </View>
            ) : null}
          </View>

          <ClientDirectory revision={directoryRevision} onTotal={setTotal}
            onImport={() => scrollView.current?.scrollTo({ y: 0, animated: true })} />
        </View>
      </ScrollView>
    </View>
  );
}

const clientStyles = StyleSheet.create({
  panel: { backgroundColor: adminColors.surface, borderWidth: 1, borderColor: adminColors.border, borderRadius: 18, padding: 18, gap: 26 },
  header: { gap: 8 },
  title: { fontSize: 19, lineHeight: 26 },
  importSection: { gap: 10 },
  uploadArea: {
    alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 148, padding: 14,
    backgroundColor: adminColors.canvas, borderWidth: 1, borderColor: adminColors.blue, borderStyle: 'dashed', borderRadius: 12,
  },
  fileRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  fileName: { flexShrink: 1 },
  summary: { borderTopWidth: 1, borderTopColor: adminColors.border, paddingTop: 10, gap: 6 },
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
