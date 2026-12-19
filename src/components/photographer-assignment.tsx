import { useFocusEffect } from 'expo-router';
import { type ReactNode, useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { useMountedRef } from '@/hooks/use-mounted-ref';
import {
  addPhotographer, assignPhotographer, getPhotographerErrorCode, getPhotographerOptions, type PhotographerOption,
} from '@/services/photographer-assignment';
import { adminColors as colors } from '@/styles/admin-theme';

export function PhotographerAssignment({ bookingId, detailed = false, renderLayout }: {
  bookingId: string;
  detailed?: boolean;
  renderLayout?: (assignmentCard: ReactNode, photographerLabel: string) => ReactNode;
}) {
  const mounted = useMountedRef();
  const request = useRef(0);
  const writing = useRef(false);
  const [options, setOptions] = useState<PhotographerOption[]>();
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const assigned = options?.find((option) => option.assigned);
  const selected = options?.find((option) => option.id === selectedId && option.available);

  const refresh = useCallback(async () => {
    const version = ++request.current;
    try {
      const next = await getPhotographerOptions(bookingId);
      if (version === request.current) setOptions(next);
    } catch {
      if (version === request.current) setError('Could not load photographer availability. Please try again.');
    }
  }, [bookingId]);

  useFocusEffect(useCallback(() => {
    void refresh();
    return () => { request.current += 1; };
  }, [refresh]));

  async function save() {
    if (!selected || writing.current) return;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      await assignPhotographer(bookingId, selected.id);
      if (!mounted.current) return;
      setOptions((previous) => previous?.map((option) => ({ ...option, assigned: option.id === selected.id })));
      setEditing(false);
      setAdding(false);
    } catch (err) {
      if (!mounted.current) return;
      const code = getPhotographerErrorCode(err);
      setError(code === '23P01' || code === '22023'
        ? 'This photographer or booking is no longer available for assignment. Please check the updated options.'
        : 'Could not save the photographer assignment. Please try again.');
    } finally {
      if (mounted.current) {
        await refresh();
        if (mounted.current) setBusy(false);
      }
      writing.current = false;
    }
  }

  async function addToRoster() {
    if (!name.trim() || writing.current) return;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      await addPhotographer(name);
      if (!mounted.current) return;
      setName('');
      setAdding(false);
      await refresh();
    } catch (err) {
      if (mounted.current) setError(getPhotographerErrorCode(err) === '23505'
        ? 'That photographer is already on the roster.' : 'Could not add this photographer. Please try again.');
    } finally {
      writing.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const editAction = options ? (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: editing }}
      disabled={busy} style={styles.button} onPress={() => {
        setError(''); setEditing(!editing); setSelectedId(assigned?.id); setAdding(false);
        if (!editing) void refresh();
      }}>
      <Text style={styles.buttonText}>{editing ? 'Close photographer options' : assigned ? 'Edit Assignment' : 'Assign Photographer'}</Text>
    </Pressable>
  ) : null;

  const photographerLabel = assigned?.display_name ?? (options ? 'Not Yet Assigned.'
    : error ? 'Assignment unavailable' : 'Loading assignment…');
  const assignmentCard = (
    <View style={[styles.card, detailed && styles.detailCard]}>
      <Text accessibilityRole="header" style={[styles.heading, detailed && styles.detailHeading]}>Photographer Assignment</Text>
      {detailed && assigned ? (
        <View style={styles.assignedRow}>
          <View style={styles.avatar} accessible={false}>
            <Text style={styles.initials}>{assigned.display_name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase()}</Text>
          </View>
          <View style={styles.assignedCopy}>
            <Text style={styles.assignedName}>{assigned.display_name}</Text>
            <Text style={styles.body}>Photographer</Text>
            {editAction}
          </View>
        </View>
      ) : (
        <>
          <Text style={styles.body}>{assigned ? `${assigned.display_name} · Photographer` : photographerLabel}</Text>
          {editAction}
        </>
      )}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {!options && error ? <Pressable accessibilityRole="button" style={styles.button} onPress={() => { setError(''); void refresh(); }}>
        <Text style={styles.buttonText}>Try again</Text>
      </Pressable> : null}
      {editing ? <View style={styles.options}>
        {options?.length ? options.map((option) => <Pressable key={option.id} accessibilityRole="radio"
          accessibilityState={{ checked: selectedId === option.id, disabled: busy || !option.available }}
          disabled={busy || !option.available} onPress={() => { setSelectedId(option.id); setError(''); }}
          style={[styles.option, detailed && styles.optionRow, selectedId === option.id && styles.selected]}>
          {detailed ? <View accessible={false} style={[styles.radio, selectedId === option.id && styles.radioSelected]}>
            {selectedId === option.id ? <View style={styles.radioDot} /> : null}
          </View> : null}
          <View style={detailed && styles.assignedCopy}>
            <Text style={[styles.body, detailed && styles.optionName]}>{option.display_name}</Text>
            <Text style={styles.hint}>{option.available ? option.assigned ? 'Available · Currently assigned' : 'Available' : 'Unavailable'}</Text>
          </View>
        </Pressable>) : <Text style={styles.hint}>Set eligible photographers in Services.</Text>}
        {options?.length && !options.some((option) => option.available)
          ? <Text accessibilityRole="alert" style={styles.hint}>No photographers are available for this booking time.</Text> : null}
        {options?.length ? <Pressable accessibilityRole="button" disabled={busy || !selected || selected.assigned}
          onPress={save} style={[styles.button, (busy || !selected || selected.assigned) && styles.disabled]}>
          <Text style={styles.buttonText}>Save Assignment</Text>
        </Pressable> : null}
        {adding ? <>
          <Text style={styles.hint}>Designate the photographer’s position in Staff.</Text>
          <TextInput accessibilityLabel="Photographer name" editable={!busy} value={name} onChangeText={setName}
            maxLength={100} placeholder="Photographer name" placeholderTextColor={colors.muted} style={styles.option} />
          <Pressable accessibilityRole="button" disabled={busy || !name.trim()} onPress={addToRoster}
            style={[styles.button, (busy || !name.trim()) && styles.disabled]}>
            <Text style={styles.buttonText}>Add to Roster</Text>
          </Pressable>
        </> : <Pressable accessibilityRole="button" disabled={busy} style={styles.secondary} onPress={() => { setError(''); setAdding(true); }}>
          <Text style={styles.link}>{detailed ? 'Add Photographer' : 'Add photographer to roster'}</Text>
        </Pressable>}
      </View> : null}
    </View>
  );
  return renderLayout ? renderLayout(assignmentCard, photographerLabel) : assignmentCard;
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 10, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  detailCard: { borderRadius: 14, padding: 18, gap: 16 },
  detailHeading: { color: '#0E1B33', fontFamily: 'InterBold', fontSize: 22, lineHeight: 28 },
  assignedRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 16 },
  avatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: '#D7E6FA', alignItems: 'center', justifyContent: 'center' },
  initials: { color: colors.ink, fontFamily: 'InterBold', fontSize: 21 },
  assignedCopy: { flex: 1, minWidth: 0, gap: 5 },
  assignedName: { color: '#0E1B33', fontFamily: 'InterBold', fontSize: 18, lineHeight: 25 },
  optionRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  optionName: { fontFamily: 'InterBold' },
  radio: { width: 20, height: 20, borderWidth: 2, borderRadius: 10, borderColor: colors.muted, alignItems: 'center', justifyContent: 'center' },
  radioSelected: { borderColor: colors.blue },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.blue },
  heading: { color: colors.ink, fontFamily: 'InterSemiBold', fontSize: 17 },
  body: { color: colors.ink, fontFamily: 'InterMedium', fontSize: 15 },
  hint: { color: colors.muted, fontFamily: 'Inter', fontSize: 13 },
  error: { color: colors.red, fontFamily: 'Inter', fontSize: 14 },
  options: { gap: 8 },
  option: { minHeight: 44, padding: 10, gap: 4, color: colors.ink, borderRadius: 10, borderWidth: 1, borderColor: colors.border },
  selected: { borderColor: colors.blue, backgroundColor: colors.blueSoft },
  button: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 8,
    borderRadius: 10, backgroundColor: colors.blue },
  buttonText: { color: colors.surface, fontFamily: 'InterSemiBold' },
  disabled: { opacity: 0.5 },
  secondary: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  link: { color: colors.blue, fontFamily: 'InterSemiBold' },
});
