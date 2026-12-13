import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { useMountedRef } from '@/hooks/use-mounted-ref';
import { clientDirectoryPageSize, getClientRecords, updateClientRecord, type ClientRecord } from '@/services/client-directory';
import { adminColors } from '@/styles/admin-theme';
import { photographerStyles as styles } from '@/styles/photographer.styles';
import { serviceFormStyles as form } from '@/styles/service-form.styles';

const accountStatus = { registered: 'Registered', no_account: 'No account', unlinked: 'Account verification pending' };

export function ClientDirectory({ revision }: { revision: number }) {
  const [result, setResult] = useState<{ key: string; rows: ClientRecord[] }>();
  const [page, setPage] = useState({ index: 0, revision });
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const pageIndex = page.revision === revision ? page.index : 0;
  const requestKey = [pageIndex, refresh, revision].join(':');
  const rows = result?.key === requestKey ? result.rows : [];

  useFocusEffect(useCallback(() => {
    let current = true;
    setLoading(true);
    setEditing(null);
    setError('');
    void getClientRecords(pageIndex * clientDirectoryPageSize).then(
      (nextRows) => { if (current) setResult({ key: requestKey, rows: nextRows }); },
      () => { if (current) setError('Could not load client records.'); },
    ).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [pageIndex, requestKey]));

  return (
    <View style={[styles.placeholderPanel, { gap: 8, marginTop: 16 }]}>
      <Text accessibilityRole="header" style={styles.listTitle}>Client List</Text>
      {loading ? <Text accessibilityLiveRegion="polite" style={styles.listMeta}>Loading clients…</Text> : null}
      {error ? <>
        <Text accessibilityRole="alert" style={[styles.listMeta, { color: adminColors.red }]}>{error}</Text>
        <Pressable accessibilityRole="button" style={styles.adminDashboardViewAllButton} onPress={() => setRefresh((value) => value + 1)}>
          <Text style={styles.adminDashboardViewAllText}>Try again</Text>
        </Pressable>
      </> : null}
      {!loading && !error ? rows.slice(0, clientDirectoryPageSize).map((record) => (
        <View key={record.source + record.id} style={styles.listCard}>
          <Text style={styles.listTitle}>{record.full_name ?? record.email ?? 'Client'}</Text>
          <Text style={styles.listMeta}>{accountStatus[record.account_status]}</Text>
          {record.email ? <Text selectable style={styles.listMeta}>{record.email}</Text> : null}
          {record.phone ? <Text selectable style={styles.listMeta}>{record.phone}</Text> : null}
          {record.username ? <Text style={styles.listMeta}>@{record.username}</Text> : null}
          {editing === record.id ? (
            <ContactEditor record={record} onCancel={() => setEditing(null)}
              onSaved={() => setRefresh((value) => value + 1)} />
          ) : (
            <Pressable accessibilityRole="button" style={styles.adminDashboardViewAllButton}
              onPress={() => setEditing(record.id)}>
              <Text style={styles.adminDashboardViewAllText}>Edit contact</Text>
            </Pressable>
          )}
        </View>
      )) : null}
      {!loading && !error && !rows.length ? <Text style={styles.listMeta}>No client records on this page.</Text> : null}
      {!loading && !error && (pageIndex > 0 || rows.length > clientDirectoryPageSize) ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          {pageIndex > 0 ? (
            <Pressable accessibilityRole="button" style={styles.adminDashboardViewAllButton}
              onPress={() => setPage({ index: pageIndex - 1, revision })}>
              <Text style={styles.adminDashboardViewAllText}>Previous page</Text>
            </Pressable>
          ) : null}
          {rows.length > clientDirectoryPageSize ? (
            <Pressable accessibilityRole="button" style={styles.adminDashboardViewAllButton}
              onPress={() => setPage({ index: pageIndex + 1, revision })}>
              <Text style={styles.adminDashboardViewAllText}>Next page</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function ContactEditor({ record, onCancel, onSaved }: {
  record: ClientRecord; onCancel: () => void; onSaved: () => void;
}) {
  const mounted = useMountedRef();
  const [name, setName] = useState(record.full_name ?? '');
  const [phone, setPhone] = useState(record.phone ?? '');
  const [email, setEmail] = useState(record.email ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canEditEmail = record.source === 'contact' && record.account_status === 'no_account';

  async function save() {
    if (busy || !name.trim() || (canEditEmail && !email.trim())) return;
    setBusy(true);
    setError('');
    try {
      await updateClientRecord(record, name, phone, email);
      if (mounted.current) onSaved();
    } catch (problem) {
      if (mounted.current) setError(problem instanceof Error ? problem.message : 'Could not save the client record.');
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <Text style={form.label}>Full name</Text>
      <TextInput accessibilityLabel="Full name" style={form.selectInput} value={name} maxLength={150} editable={!busy} onChangeText={setName} />
      <Text style={form.label}>Phone</Text>
      <TextInput accessibilityLabel="Phone" style={form.selectInput} value={phone} maxLength={40} editable={!busy} onChangeText={setPhone} keyboardType="phone-pad" />
      {canEditEmail ? <>
        <Text style={form.label}>Email</Text>
        <TextInput accessibilityLabel="Email" style={form.selectInput} value={email} maxLength={254} editable={!busy}
          onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
      </> : null}
      {error ? <Text accessibilityRole="alert" style={[styles.listMeta, { color: adminColors.red }]}>{error}</Text> : null}
      <Pressable accessibilityRole="button" style={styles.actionButton} disabled={busy || !name.trim()} onPress={() => void save()}>
        <Text style={styles.actionText}>{busy ? 'Saving…' : 'Save contact'}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" style={styles.adminDashboardViewAllButton} disabled={busy} onPress={onCancel}>
        <Text style={styles.adminDashboardViewAllText}>Cancel</Text>
      </Pressable>
    </View>
  );
}
