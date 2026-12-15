import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';

import Svg, { Circle, Path } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { adminClientStyles as ui, clientProfileOverlayStyles as overlay, editClientOverlayStyles as edit } from '@/styles/admin-clients.styles';
import { useMountedRef } from '@/hooks/use-mounted-ref';
import { canEditStudioContact, clientDirectoryPageSize, getClientBookingHistory, getClientDirectoryPage, updateClientRecord, type ClientHistoryBooking, type ClientDirectoryPage, type ClientRecord } from '@/services/client-directory';
import { adminColors } from '@/styles/admin-theme';
import { photographerStyles as styles } from '@/styles/photographer.styles';
import { serviceFormStyles as form } from '@/styles/service-form.styles';

const accountStatus = { registered: 'Registered', no_account: 'No account', unlinked: 'Account verification pending' };
const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' });

export function ClientDirectory({ revision, onTotal, onImport }: {
  revision: number; onTotal?: (total: number) => void; onImport: () => void;
}) {
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState({ index: 0, revision });
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: ClientDirectoryPage; error?: string }>();
  const [editing, setEditing] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const { width, fontScale } = useWindowDimensions();
  const table = width / fontScale >= 1200;
  const index = selection.revision === revision ? selection.index : 0;
  const term = search.trim();
  const requestKey = JSON.stringify([index, refresh, revision, term]);
  const current = result?.key === requestKey ? result : undefined;
  const data = current?.data;
  const viewedClient = data?.rows.find((record) => record.source + record.id === viewing);

  useFocusEffect(useCallback(() => {
    let active = true;
    let loading = false;
    let loaded = false;
    setEditing(null);
    setViewing(null);

    async function refreshDirectory() {
      if (loading) return;
      loading = true;
      try {
        const page = await getClientDirectoryPage(index, term);
        if (!active) return;
        loaded = true;
        setResult({ key: requestKey, data: page });
        onTotal?.(page.total);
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
    <View style={{ gap: 16 }}>
      <View style={ui.searchCard}>
        <View style={ui.searchRow}>
          <View style={ui.searchBox}>
            <DirectoryIcon name="search" />
            <TextInput accessibilityLabel="Search clients" placeholder={table ? "Search clients by name, email, or username..." : "Search clients..."} maxLength={254}
              placeholderTextColor="#4C5E76" autoCapitalize="none" autoCorrect={false} value={search} style={ui.search}
              onChangeText={(value) => { setSearch(value); goTo(0); }} />
          </View>
          <Pressable accessibilityRole="button" style={[ui.pill, ui.view]} onPress={onImport}>
            <Text style={ui.actionText}>Import Clients</Text>
          </Pressable>
        </View>
      </View>
      <View style={ui.card}>
        <View style={ui.headingRow}>
          <DirectoryIcon name="people" />
          <Text accessibilityRole="header" style={ui.sectionTitle}>
            {data ? `Client List (Total: ${data.total.toLocaleString('en-PH')})` : 'Client List'}
          </Text>
        </View>
        {!current ? <Text accessibilityLiveRegion="polite" style={ui.muted}>Loading clients…</Text> : null}
        {current?.error ? <>
          <Text accessibilityRole="alert" style={[ui.muted, { color: adminColors.red }]}>{current.error}</Text>
          <PageButton label="Try again" onPress={() => setRefresh((value) => value + 1)} />
        </> : null}
        {data?.rows.length ? (
          <View>
            <View style={[ui.row, ui.tableHeader]}>
              {table && <Text style={[ui.cell, ui.number, ui.bold]}>#</Text>}
              <Text style={[ui.cell, ui.name, ui.bold]}>Name</Text>
              {table && <>
                <Text style={[ui.cell, ui.email, ui.bold]}>Email</Text>
                <Text style={[ui.cell, ui.bold]}>Phone</Text>
                <Text style={[ui.cell, ui.bold]}>Username</Text>
              </>}
              <Text style={[ui.cell, ui.bold]}>Status</Text>
              {table && <Text style={[ui.text, ui.actionColumn, ui.bold]}>Actions</Text>}
            </View>
            {data.rows.map((record, rowIndex) => {
              const key = record.source + record.id;
              const canEdit = canEditStudioContact(record);
              const name = record.full_name ?? record.email ?? 'Client';
              return (
                <View key={key} style={ui.record}>
                  <View style={[ui.row, !table && ui.narrowRow]}>
                    {table && <Text style={[ui.cell, ui.number]}>{first + rowIndex}</Text>}
                    <Text style={[ui.cell, ui.name]}>{name}</Text>
                    {table && <>
                      <Text selectable style={[ui.cell, ui.email]}>{record.email ?? '—'}</Text>
                      <Text selectable style={ui.cell}>{record.phone ?? '—'}</Text>
                      <Text selectable style={ui.cell}>{record.username ?? '—'}</Text>
                    </>}
                    <View style={ui.statusColumn}>
                      <Text style={[ui.status, record.account_status === 'registered' && ui.registered]}>{accountStatus[record.account_status]}</Text>
                    </View>
                    <View style={[ui.actions, table ? ui.actionColumn : ui.mobileActions]}>
                      <Pressable accessibilityRole="button" accessibilityState={{ expanded: viewing === key }}
                        accessibilityLabel={`View ${name}, ${accountStatus[record.account_status]}`} style={[ui.pill, ui.view, ui.iconAction]}
                        onPress={() => { setEditing(null); setViewing(key); }}>
                        <DirectoryIcon name="view" />
                        <Text style={ui.actionText}>View</Text>
                      </Pressable>
                      {canEdit && <Pressable accessibilityRole="button" accessibilityState={{ expanded: editing === key }}
                        accessibilityLabel={`Edit ${name}`} style={[ui.pill, ui.iconAction]}
                        onPress={() => { setViewing(null); setEditing(editing === key ? null : key); }}>
                        <DirectoryIcon name="edit" />
                        <Text style={ui.actionText}>Edit</Text>
                      </Pressable>}
                    </View>
                  </View>
                  {editing === key && canEdit ? (
                    <ContactEditor record={record} onCancel={() => setEditing(null)}
                      onSaved={() => setRefresh((value) => value + 1)} />
                  ) : null}
                </View>
              );
            })}
          </View>
        ) : null}
        {data && !data.rows.length ? <Text accessibilityLiveRegion="polite" style={ui.muted}>
          {term ? 'No clients match your search.' : 'No client records yet.'}
        </Text> : null}
        {data ? (
          <View style={directoryStyles.toolbar}>
            <Text accessibilityLiveRegion="polite" style={ui.muted}>
              {data.rows.length ? `Showing ${first}–${first + data.rows.length - 1} of ${data.filteredTotal} clients` : 'Showing 0 records'}
            </Text>
            {pageCount > 1 ? (
              <View style={directoryStyles.toolbar}>
                <PageButton label="Previous" disabled={pageIndex === 0} onPress={() => goTo(pageIndex - 1)} />
                {pageNumbers.map((page, position) => (
                  <View key={page} style={directoryStyles.pageGroup}>
                    {position > 0 && pageNumbers[position - 1] + 1 !== page ? <Text style={ui.muted}>…</Text> : null}
                    <PageButton label={String(page + 1)} selected={page === pageIndex} onPress={() => goTo(page)} />
                  </View>
                ))}
                <PageButton label="Next" disabled={pageIndex + 1 === pageCount} onPress={() => goTo(pageIndex + 1)} />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
      {viewedClient && <ClientProfileOverlay record={viewedClient} onClose={() => setViewing(null)} />}
    </View>
  );
}

function DirectoryIcon({ name }: { name: 'search' | 'people' | 'view' | 'edit' }) {
  if (name === 'view' || name === 'edit') return (
    <Svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="#075EBA" strokeWidth={1.8}
      strokeLinecap="round" strokeLinejoin="round" accessible={false}>
      {name === 'view' ? <>
        <Path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z" />
        <Circle cx={12} cy={12} r={2.5} />
      </> : <Path d="M4 16 16 4l4 4L8 20H4zm10-10 4 4" />}
    </Svg>
  );
  return <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" accessible={false}>
    {name === 'search' ? <>
      <Circle cx={10} cy={10} r={6} stroke="#4C5E76" strokeWidth={1.7} />
      <Path d="m15 15 5 5" stroke="#4C5E76" strokeWidth={1.7} strokeLinecap="round" />
    </> : <>
      <Circle cx={9} cy={8} r={4} fill="#0F6FE4" />
      <Circle cx={18} cy={9} r={3} fill="#0F6FE4" />
      <Path d="M1 21v-2a8 7 0 0 1 16 0v2zm18 0v-2a9 9 0 0 0-2-5c4 0 6 2 6 5v2z" fill="#0F6FE4" />
    </>}
  </Svg>;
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
  toolbar: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 },
  pageGroup: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  disabled: { opacity: 0.45 },
});

const profileIconPaths = {
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  username: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm0-4v6a2 2 0 0 0 4 0v-2a8 8 0 1 0-4 7',
  email: 'M3 5h18v14H3z M3 6l9 7 9-7',
  phone: 'M7 3H4a1 1 0 0 0-1 1 17 17 0 0 0 17 17 1 1 0 0 0 1-1v-3l-5-2-2 2a13 13 0 0 1-7-7l2-2Z',
  calendar: 'M4 5h16v16H4z M8 3v4m8-4v4M4 10h16',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  close: 'm6 6 12 12M18 6 6 18',
  edit: 'M3 21v-6L16 2l6 6L9 21H3Zm10-16 6 6',
  check: 'm4 12 5 5L20 6',
};

function ProfileIcon({ name, size = 18, color }: { name: keyof typeof profileIconPaths; size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke={color ?? (name === 'camera' ? '#075EBA' : adminColors.ink)} strokeWidth={1.7}
      strokeLinecap="round" strokeLinejoin="round" accessible={false}>
      <Path d={profileIconPaths[name]} />
    </Svg>
  );
}

function ClientProfileOverlay({ record, onClose }: { record: ClientRecord; onClose: () => void }) {
  const { width, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const wide = width / fontScale >= 900;
  const name = record.full_name ?? record.email ?? 'Client';
  const registeredOn = record.registered_at ? dateFormat.format(new Date(record.registered_at)) : null;
  const fields = [
    { label: 'Full Name', value: record.full_name, icon: 'user' },
    { label: 'Username', value: record.username, icon: 'username' },
    { label: 'Email', value: record.email, icon: 'email' },
    { label: 'Phone', value: record.phone, icon: 'phone' },
    { label: 'Registered On', value: registeredOn, icon: 'calendar' },
  ] as const;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={[overlay.backdrop, {
        paddingTop: Math.max(16, insets.top),
        paddingBottom: Math.max(16, insets.bottom),
        paddingLeft: Math.max(12, insets.left),
        paddingRight: Math.max(12, insets.right),
      }]}>
        <View accessibilityViewIsModal style={overlay.dialog}>
          <ScrollView style={overlay.scroll} keyboardShouldPersistTaps="handled">
            <View style={[overlay.header, wide && overlay.headerWide]}>
              <Text style={overlay.eyebrow}>Client Profile</Text>
              <View style={overlay.nameRow}>
                <Text accessibilityRole="header" style={[overlay.name, wide && overlay.nameWide]}>{name}</Text>
                <Text style={[overlay.badge, record.account_status === 'registered' && overlay.greenBadge]}>
                  {accountStatus[record.account_status]}
                </Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Close client profile"
                onPress={onClose} style={({ pressed }) => [overlay.closeButton, pressed && ui.disabled]}>
                <View style={overlay.closeCircle}><ProfileIcon name="close" size={17} /></View>
              </Pressable>
            </View>
            <View style={[overlay.content, wide && overlay.contentWide]}>
              <View style={[overlay.panel, wide && overlay.informationWide]}>
                <View style={overlay.infoHeading}>
                  <ProfileIcon name="user" size={24} />
                  <Text accessibilityRole="header" style={overlay.heading}>Client Information</Text>
                </View>
                {fields.map(({ label, value, icon }, index) => (
                  <View key={label} style={[overlay.field, index > 0 && overlay.fieldDivider]}>
                    <View style={overlay.fieldIcon}><ProfileIcon name={icon} /></View>
                    <Text style={overlay.fieldLabel}>{label}</Text>
                    <Text selectable style={overlay.fieldValue}>{value ?? '—'}</Text>
                  </View>
                ))}
              </View>
              <ClientBookingHistory key={record.booking_profile_id} profileId={record.booking_profile_id}
                wide={wide} onClose={onClose} />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function ClientBookingHistory({ profileId, wide, onClose }: {
  profileId: string | null; wide: boolean; onClose: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ key: string; rows?: ClientHistoryBooking[] }>();
  const key = [profileId, offset, refresh].join(':');
  const current = profileId ? (result?.key === key ? result : null) : { rows: [] };
  useEffect(() => {
    if (!profileId) return;
    let active = true;
    void getClientBookingHistory(profileId, offset).then(
      (rows) => { if (active) setResult({ key, rows }); },
      () => { if (active) setResult({ key }); },
    );
    return () => { active = false; };
  }, [key, offset, profileId]);
  const bookings = current?.rows?.slice(0, 9);
  const hasNext = (current?.rows?.length ?? 0) > 9;

  return (
    <View style={[overlay.panel, overlay.historyPanel, wide && overlay.historyWide]}>
      <View style={overlay.historyHeader}>
        <View style={overlay.headingRow}>
          <View style={overlay.historyHeadingIcon}><ProfileIcon name="calendar" size={25} /></View>
          <Text accessibilityRole="header" style={overlay.heading}>Booking History</Text>
        </View>
        {bookings && !hasNext && (offset === 0 || bookings.length > 0) ? (
          <Text style={[overlay.badge, overlay.countBadge]}>Total Bookings: {offset + bookings.length}</Text>
        ) : null}
      </View>
      {!current ? <Text accessibilityLiveRegion="polite" style={ui.muted}>Loading booking history…</Text> : null}
      {current && !bookings ? (
        <>
          <Text accessibilityRole="alert" style={ui.muted}>Could not load booking history.</Text>
          <PageButton label="Try again" onPress={() => setRefresh((value) => value + 1)} />
        </>
      ) : null}
      {bookings?.length === 0 ? <Text style={ui.muted}>No bookings found.</Text> : null}
      {bookings?.map((booking) => {
        const statusStyle = booking.status === 'confirmed' ? overlay.greenBadge
          : booking.status === 'rejected' || booking.status === 'cancelled' ? overlay.redBadge : overlay.grayBadge;
        return (
          <Pressable key={booking.id} accessibilityRole="link"
            style={({ pressed }) => [overlay.booking, pressed && overlay.bookingPressed]}
            onPress={() => {
              onClose();
              router.push({ pathname: '/photographer/requests/[id]', params: { id: booking.id } });
            }}>
            <View style={overlay.cameraIcon}><ProfileIcon name="camera" size={31} /></View>
            <View style={overlay.bookingCopy}>
              <Text style={overlay.bookingTitle}>{booking.services?.name ?? 'Booking'}</Text>
              <Text style={ui.muted}>{dateFormat.format(new Date(booking.booking_date + 'T00:00:00+08:00'))}
                {'  •  '}{booking.start_time.slice(0, 5)}</Text>
            </View>
            <Text style={[overlay.badge, overlay.bookingBadge, statusStyle]}>{booking.status.replace(/_/g, ' ')}</Text>
          </Pressable>
        );
      })}
      {bookings && (offset > 0 || hasNext) ? (
        <View style={directoryStyles.toolbar}>
          <PageButton label="Previous bookings" disabled={!offset} onPress={() => setOffset(offset - 9)} />
          <PageButton label="Next bookings" disabled={!hasNext} onPress={() => setOffset(offset + 9)} />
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

  const { width, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const wide = width / fontScale >= 820;
  const displayName = record.full_name ?? record.email ?? 'Client';
  const initials = displayName.trim().split(/\s+/).slice(0, 2)
    .map((word) => Array.from(word)[0]).join('').toUpperCase() || 'C';
  const canSave = !busy && Boolean(name.trim() && email.trim());
  const close = () => { if (!busy) onCancel(); };
  const fields = [
    { label: 'Full Name', icon: 'user', value: name, onChange: setName, maxLength: 150, keyboard: 'default' },
    { label: 'Phone', icon: 'phone', value: phone, onChange: setPhone, maxLength: 40, keyboard: 'phone-pad' },
    { label: 'Email', icon: 'email', value: email, onChange: setEmail, maxLength: 254, keyboard: 'email-address' },
  ] as const;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View style={[overlay.backdrop, {
        paddingTop: Math.max(16, insets.top),
        paddingBottom: Math.max(16, insets.bottom),
        paddingLeft: Math.max(12, insets.left),
        paddingRight: Math.max(12, insets.right),
      }]}>
        <View accessibilityViewIsModal style={[overlay.dialog, edit.dialog]}>
          <ScrollView style={overlay.scroll} keyboardShouldPersistTaps="handled">
            <View style={[edit.header, wide && edit.headerWide]}>
              <View style={[edit.editIcon, wide && edit.editIconWide]}>
                <ProfileIcon name="edit" size={wide ? 42 : 26} color="#FFFFFF" />
              </View>
              <View style={edit.headerCopy}>
                <Text accessibilityRole="header" style={[overlay.name, wide && overlay.nameWide]}>Edit Client</Text>
                <Text style={edit.subtitle}>Update the client’s information</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Close edit client"
                disabled={busy} onPress={close}
                style={[overlay.closeButton, wide && edit.closeWide, busy && ui.disabled]}>
                <View style={overlay.closeCircle}><ProfileIcon name="close" size={17} /></View>
              </Pressable>
            </View>
            <View style={[edit.content, wide && edit.contentWide]}>
              <View style={[edit.summary, wide && edit.summaryWide]}>
                <View aria-hidden style={[edit.avatar, wide && edit.avatarWide]}>
                  <Text style={[edit.initials, wide && edit.initialsWide]}>{initials}</Text>
                </View>
                <Text style={[edit.contactName, wide && edit.contactNameWide]}>{displayName}</Text>
                {record.username ? <Text style={edit.username}>@{record.username}</Text> : null}
                <Text style={[overlay.badge, edit.status]}>{accountStatus[record.account_status]}</Text>
              </View>
              <View style={[edit.form, wide && edit.formWide]}>
                {fields.map(({ label, icon, value, onChange, maxLength, keyboard }) => (
                  <View key={icon} style={[edit.field, wide && edit.fieldWide]}>
                    <View style={[edit.fieldHeading, wide && edit.fieldHeadingWide]}>
                      <View style={edit.fieldIcon}><ProfileIcon name={icon} size={28} /></View>
                      <Text style={edit.label}>{label}</Text>
                    </View>
                    <TextInput accessibilityLabel={label} value={value} maxLength={maxLength} editable={!busy}
                      style={[edit.input, wide && edit.inputWide]} onChangeText={onChange}
                      keyboardType={keyboard}
                      autoCapitalize={icon === 'email' ? 'none' : undefined} />
                  </View>
                ))}
                {error ? <Text accessibilityRole="alert" style={edit.error}>{error}</Text> : null}
              </View>
            </View>
            <View style={[edit.footer, wide && edit.footerWide]}>
              <Pressable accessibilityRole="button" disabled={busy} onPress={close}
                style={({ pressed }) => [edit.button, edit.cancel, (pressed || busy) && ui.disabled]}>
                <Text style={edit.cancelText}>Cancel</Text>
              </Pressable>
              <Pressable accessibilityRole="button" disabled={!canSave} onPress={() => void save()}
                style={({ pressed }) => [edit.button, edit.save, (pressed || !canSave) && ui.disabled]}>
                <ProfileIcon name="check" size={22} color="#FFFFFF" />
                <Text style={edit.saveText}>{busy ? 'Saving…' : 'Save Changes'}</Text>
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
