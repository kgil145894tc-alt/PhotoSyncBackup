import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { useMountedRef } from '@/hooks/use-mounted-ref';
import { canEditStudioContact, clientDirectoryPageSize, getClientBookingHistory, getClientDirectoryPage, updateClientRecord, type ClientHistoryBooking, type ClientDirectoryPage, type ClientRecord } from '@/services/client-directory';
import { adminColors } from '@/styles/admin-theme';
import { photographerStyles as styles } from '@/styles/photographer.styles';
import { serviceFormStyles as form } from '@/styles/service-form.styles';

const accountStatus = { registered: 'Registered', no_account: 'No account', unlinked: 'Account verification pending' };
const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' });

export function ClientDirectory({ revision, onTotal, onImport }: {
  revision: number; onTotal: (total: number) => void; onImport: () => void;
}) {
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState({ index: 0, revision });
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: ClientDirectoryPage; error?: string }>();
  const [editing, setEditing] = useState<string | null>(null);
  const index = selection.revision === revision ? selection.index : 0;
  const term = search.trim();
  const requestKey = JSON.stringify([index, refresh, revision, term]);
  const current = result?.key === requestKey ? result : undefined;
  const data = current?.data;

  useFocusEffect(useCallback(() => {
    let active = true;
    let loading = false;
    let loaded = false;
    setEditing(null);

    async function refreshDirectory() {
      if (loading) return;
      loading = true;
      try {
        const page = await getClientDirectoryPage(index, term);
        if (!active) return;
        loaded = true;
        setResult({ key: requestKey, data: page });
        onTotal(page.total);
      } catch {
        if (active && !loaded) setResult({ key: requestKey, error: 'Could not load client records.' });
      } finally {
        loading = false;
      }
    }

    const timer = setTimeout(() => void refreshDirectory(), term ? 220 : 0);
    const interval = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) void refreshDirectory();
    }, 15_000);
    return () => { active = false; clearTimeout(timer); clearInterval(interval); };
  }, [index, onTotal, requestKey, term]));

  const goTo = (page: number) => setSelection({ index: page, revision });
  const pageCount = Math.ceil((data?.filteredTotal ?? 0) / clientDirectoryPageSize);
  const pageIndex = data?.page ?? 0;
  const pageNumbers = [...new Set([0, pageIndex - 1, pageIndex, pageIndex + 1, pageCount - 1])]
    .filter((page) => page >= 0 && page < pageCount).sort((a, b) => a - b);
  const first = pageIndex * clientDirectoryPageSize + 1;

  return (
    <View style={directoryStyles.section}>
      <Text accessibilityRole="header" style={styles.adminDashboardSectionTitle}>Client List</Text>
      <View style={directoryStyles.toolbar}>
        <TextInput accessibilityLabel="Search clients" placeholder="Search clients..." maxLength={254}
          autoCapitalize="none" autoCorrect={false} value={search} style={[form.selectInput, directoryStyles.search]}
          onChangeText={(value) => { setSearch(value); goTo(0); }} />
        <Pressable accessibilityRole="button" style={directoryStyles.importButton} onPress={onImport}>
          <Text style={styles.adminDashboardViewAllText}>Import Clients</Text>
        </Pressable>
      </View>
      {!current ? <Text accessibilityLiveRegion="polite" style={styles.listMeta}>Loading clients…</Text> : null}
      {current?.error ? <>
        <Text accessibilityRole="alert" style={[styles.listMeta, { color: adminColors.red }]}>{current.error}</Text>
        <Pressable accessibilityRole="button" style={styles.adminDashboardViewAllButton} onPress={() => setRefresh((value) => value + 1)}>
          <Text style={styles.adminDashboardViewAllText}>Try again</Text>
        </Pressable>
      </> : null}
      {data?.rows.length ? (
        <View style={[directoryStyles.row, directoryStyles.tableHeader]}>
          <Text style={[directoryStyles.columnHeader, directoryStyles.name]}>Name</Text>
          <Text style={[directoryStyles.columnHeader, directoryStyles.status]}>Status</Text>
          <View style={directoryStyles.chevron} />
        </View>
      ) : null}
      {data?.rows.map((record) => {
        const key = record.source + record.id;
        const expanded = editing === key;
        const canEdit = canEditStudioContact(record);
        const name = record.full_name ?? record.email ?? 'Client';
        return (
          <View key={key} style={directoryStyles.record}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
              accessibilityLabel={`${canEdit ? 'View or edit' : 'View'} ${name}, ${accountStatus[record.account_status]}`}
              style={({ pressed }) => [directoryStyles.row, pressed && directoryStyles.disabled]}
              onPress={() => setEditing(expanded ? null : key)}>
              <Text style={[directoryStyles.rowName, directoryStyles.name]}>{name}</Text>
              <Text style={[styles.listMeta, directoryStyles.status, directoryStyles.statusText]}>{accountStatus[record.account_status]}</Text>
              <Text aria-hidden style={[styles.adminDashboardViewAllText, directoryStyles.chevron]}>{expanded ? '⌄' : '›'}</Text>
            </Pressable>
            {expanded && canEdit ? (
              <ContactEditor record={record} onCancel={() => setEditing(null)}
                onSaved={() => setRefresh((value) => value + 1)} />
            ) : null}
            {expanded && !canEdit ? <RegisteredClientDetails record={record} /> : null}
          </View>
        );
      })}
      {data && !data.rows.length ? <Text accessibilityLiveRegion="polite" style={styles.listMeta}>
        {term ? 'No clients match your search.' : 'No client records yet.'}
      </Text> : null}
      {data ? (
        <View style={directoryStyles.toolbar}>
          <Text accessibilityLiveRegion="polite" style={styles.listMeta}>
            {data.rows.length ? `Showing ${first}–${first + data.rows.length - 1} of ${data.filteredTotal}` : 'Showing 0 records'}
          </Text>
          {pageCount > 1 ? (
            <View style={directoryStyles.toolbar}>
              <PageButton label="Previous" disabled={pageIndex === 0} onPress={() => goTo(pageIndex - 1)} />
              {pageNumbers.map((page, position) => (
                <View key={page} style={directoryStyles.pageGroup}>
                  {position > 0 && pageNumbers[position - 1] + 1 !== page ? <Text style={styles.listMeta}>…</Text> : null}
                  <PageButton label={String(page + 1)} selected={page === pageIndex} onPress={() => goTo(page)} />
                </View>
              ))}
              <PageButton label="Next" disabled={pageIndex + 1 === pageCount} onPress={() => goTo(pageIndex + 1)} />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function PageButton({ label, disabled, selected, onPress }: {
  label: string; disabled?: boolean; selected?: boolean; onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected }} disabled={disabled || selected}
      style={[styles.adminDashboardViewAllButton, selected && form.activeCategoryOption, disabled && directoryStyles.disabled]}
      onPress={onPress}>
      <Text style={styles.adminDashboardViewAllText}>{label}</Text>
    </Pressable>
  );
}

const directoryStyles = StyleSheet.create({
  section: { gap: 10 },
  toolbar: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 },
  search: { flex: 1, minWidth: 130 },
  importButton: { backgroundColor: adminColors.blueSoft, borderRadius: 16, paddingHorizontal: 11, minHeight: 40, justifyContent: 'center' },
  pageGroup: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingVertical: 9 },
  tableHeader: { borderBottomColor: adminColors.border, borderBottomWidth: 1 },
  record: { borderBottomWidth: 1, borderBottomColor: adminColors.border },
  columnHeader: { color: adminColors.ink, fontFamily: 'InterBold', fontSize: 13 },
  rowName: { color: adminColors.ink, fontFamily: 'InterSemiBold', fontSize: 13 },
  statusText: { marginTop: 0 },
  name: { flex: 2, minWidth: 0 },
  status: { flex: 1, minWidth: 0 },
  chevron: { width: 12, textAlign: 'center' },
  details: { backgroundColor: adminColors.canvas, borderRadius: 10, padding: 12, marginBottom: 8, gap: 8 },
  disabled: { opacity: 0.45 },
});

function ClientBookingHistory({ profileId }: { profileId: string }) {
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ key: string; rows?: ClientHistoryBooking[] }>();
  const key = [profileId, offset, refresh].join(':');
  const current = result?.key === key ? result : null;
  useEffect(() => {
    let active = true;
    void getClientBookingHistory(profileId, offset).then(
      (rows) => { if (active) setResult({ key, rows }); },
      () => { if (active) setResult({ key }); },
    );
    return () => { active = false; };
  }, [key, offset, profileId]);
  return (
    <View style={{ gap: 8 }}>
      {!current ? <Text style={styles.listMeta}>Loading booking history…</Text> : null}
      {current && !current.rows ? (
        <>
          <Text accessibilityRole="alert" style={styles.listMeta}>Could not load booking history.</Text>
          <PageButton label="Try again" onPress={() => setRefresh((value) => value + 1)} />
        </>
      ) : null}
      {current?.rows?.length === 0 ? <Text style={styles.listMeta}>No bookings found.</Text> : null}
      {current?.rows?.slice(0, 9).map((booking) => (
        <Pressable key={booking.id} accessibilityRole="link" style={styles.listCard}
          onPress={() => router.push({ pathname: '/photographer/requests/[id]', params: { id: booking.id } })}>
          <Text style={styles.listTitle}>{booking.services?.name ?? 'Booking'}</Text>
          <Text style={styles.listMeta}>{dateFormat.format(new Date(booking.booking_date + 'T00:00:00+08:00'))}
            {' · '}{booking.start_time.slice(0, 5)}{' · '}{booking.status}</Text>
        </Pressable>
      ))}
      {current?.rows && (offset > 0 || current.rows.length > 9) ? (
        <View style={directoryStyles.toolbar}>
          <PageButton label="Previous bookings" disabled={!offset} onPress={() => setOffset(offset - 9)} />
          <PageButton label="Next bookings" disabled={current.rows.length <= 9} onPress={() => setOffset(offset + 9)} />
        </View>
      ) : null}
    </View>
  );
}

function RegisteredClientDetails({ record }: { record: ClientRecord }) {
  const [showHistory, setShowHistory] = useState(false);
  const registeredOn = record.registered_at ? dateFormat.format(new Date(record.registered_at)) : null;

  return (
    <View style={directoryStyles.details}>
      <Text selectable style={styles.listMeta}>Email · {record.email ?? '—'}</Text>
      <Text selectable style={styles.listMeta}>Phone · {record.phone ?? '—'}</Text>
      {record.username ? <Text selectable style={styles.listMeta}>@{record.username}</Text> : null}
      {registeredOn ? <Text style={styles.listMeta}>Registered {registeredOn}</Text> : null}
      {record.booking_profile_id ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: showHistory }}
          style={styles.adminDashboardViewAllButton} onPress={() => setShowHistory((value) => !value)}>
          <Text style={styles.adminDashboardViewAllText}>{showHistory ? 'Hide booking history' : 'View booking history'}</Text>
        </Pressable>
      ) : null}
      {showHistory && record.booking_profile_id ? <ClientBookingHistory profileId={record.booking_profile_id} /> : null}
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

  async function save() {
    if (busy || !name.trim() || !email.trim()) return;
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
    <View style={directoryStyles.details}>
      {record.username ? <Text style={styles.listMeta}>@{record.username}</Text> : null}
      <Text style={form.label}>Full name</Text>
      <TextInput accessibilityLabel="Full name" style={form.selectInput} value={name} maxLength={150} editable={!busy} onChangeText={setName} />
      <Text style={form.label}>Phone</Text>
      <TextInput accessibilityLabel="Phone" style={form.selectInput} value={phone} maxLength={40} editable={!busy} onChangeText={setPhone} keyboardType="phone-pad" />
      <Text style={form.label}>Email</Text>
      <TextInput accessibilityLabel="Email" style={form.selectInput} value={email} maxLength={254} editable={!busy}
        onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
      {error ? <Text accessibilityRole="alert" style={[styles.listMeta, { color: adminColors.red }]}>{error}</Text> : null}
      <Pressable accessibilityRole="button" style={styles.actionButton} disabled={busy || !name.trim() || !email.trim()} onPress={() => void save()}>
        <Text style={styles.actionText}>{busy ? 'Saving…' : 'Save contact'}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" style={styles.adminDashboardViewAllButton} disabled={busy} onPress={onCancel}>
        <Text style={styles.adminDashboardViewAllText}>Cancel</Text>
      </Pressable>
    </View>
  );
}
