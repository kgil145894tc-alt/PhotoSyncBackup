import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ClientDirectory } from '@/components/client-directory';
import { ClientImportPicker } from '@/components/client-import-picker';
import { useBottomNavHeight } from '@/hooks/use-bottom-nav-height';
import { useMountedRef } from '@/hooks/use-mounted-ref';
import { importClientProfiles, readClientImportFile, type ClientImportFile } from '@/services/client-import';
import {
  summarizeClientImport,
  type ClientImportResult,
  type PreparedClientImport,
} from '@/services/client-import-file';
import { adminColors } from '@/styles/admin-theme';
import { photographerStyles as styles } from '@/styles/photographer.styles';

export default function PhotographerClientsScreen() {
  const insets = useSafeAreaInsets();
  const navHeight = useBottomNavHeight('admin');
  const mounted = useMountedRef();
  const working = useRef(false);
  const [busy, setBusy] = useState<'reading' | 'importing' | null>(null);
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

  async function applyImport() {
    if (!file || !mounted.current || working.current || results) return;
    working.current = true;
    setBusy('importing');
    setError('');
    try {
      const outcome = await importClientProfiles(file.prepared);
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
      <ScrollView style={styles.scrollView}
        contentContainerStyle={[styles.scrollContent, { paddingTop: insets.top + 16, paddingBottom: navHeight + insets.bottom + 24 }]}>
        <View style={styles.header}>
          <Pressable accessibilityRole="button" style={styles.adminDashboardViewAllButton}
            onPress={() => router.canGoBack() ? router.back() : router.replace('/photographer')}>
            <Text style={styles.adminDashboardViewAllText}>Back to dashboard</Text>
          </Pressable>
          <Text style={styles.title}>Import Clients</Text>
          <Text style={styles.subtitle}>Add or update studio client records. A PhotoSync account is optional.</Text>
        </View>
        <View style={[styles.placeholderPanel, { gap: 12 }]}>
          <Text style={styles.listTitle}>CSV or Excel (.xlsx)</Text>
          <Text style={styles.listMeta}>Use one worksheet with these four headers: email, full_name, phone, username.</Text>
          <Text style={styles.listMeta}>
            Email and full name are required. Blank phone and username preserve existing values. Format Excel cells as text.
          </Text>
          <Text style={styles.listMeta}>Up to 200 rows and 512 KB per file.</Text>
          {Platform.OS === 'web' ? (
            <a href="/photosync-client-import.csv" download style={{ color: adminColors.blue }}>
              Download sample CSV
            </a>
          ) : (
            <Text selectable style={styles.listMeta}>
              {'email,full_name,phone,username\nclient@example.com,Sample Client,+639171234567,sample.client'}
            </Text>
          )}
          <ClientImportPicker disabled={Boolean(busy)} onFile={prepareFile}
            onError={() => { if (mounted.current) setError('Could not open the file picker. Please try again.'); }} />
          {busy === 'reading' ? <Text accessibilityLiveRegion="polite" style={styles.listMeta}>Reading file…</Text> : null}
          {file ? <Text style={styles.listTitle}>{file.name}</Text> : null}
          {file && !results ? (
            <>
              <Text style={styles.listMeta}>{file.prepared.rows.length} rows ready for database validation.</Text>
              {file.prepared.rejected.length ? <RowIssues results={file.prepared.rejected} /> : null}
              <Pressable accessibilityRole="button" disabled={Boolean(busy)}
                style={[styles.actionButton, busy && { opacity: 0.6 }]} onPress={() => void applyImport()}>
                <Text style={styles.actionText}>{busy === 'importing' ? 'Importing…' : 'Import Clients'}</Text>
              </Pressable>
            </>
          ) : null}
          {error ? <Text accessibilityRole="alert" style={[styles.listMeta, { color: adminColors.red }]}>{error}</Text> : null}
        </View>
        {summary && results ? (
          <View style={[styles.placeholderPanel, { gap: 10, marginTop: 16 }]} accessibilityLiveRegion="polite">
            <Text style={styles.listTitle}>Import summary</Text>
            <Text style={styles.listMeta}>Total rows processed: {summary.total}</Text>
            <Text style={styles.listMeta}>Successfully imported: {summary.imported}</Text>
            <Text style={styles.listMeta}>Updated: {summary.updated}</Text>
            <Text style={styles.listMeta}>Skipped: {summary.skipped}</Text>
            <Text style={styles.listMeta}>Failed: {summary.failed}</Text>
            <RowIssues results={results} />
          </View>
        ) : null}
        <ClientDirectory revision={directoryRevision} />
      </ScrollView>
    </View>
  );
}

function RowIssues({ results }: { results: ClientImportResult[] }) {
  return results.filter((result) => result.reason).map((result) => (
    <Text key={result.rowNumber} selectable
      style={[styles.listMeta, { color: result.status === 'failed' ? adminColors.red : adminColors.muted }]}>
      Row {result.rowNumber} · {result.status === 'failed' ? 'Failed' : 'Skipped'} · {result.reason}
    </Text>
  ));
}
