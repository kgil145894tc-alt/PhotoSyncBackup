import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { useMountedRef } from '@/hooks/use-mounted-ref';
import {
  addPhotographer, assignPhotographer, getPhotographerErrorCode, getPhotographerOptions, type PhotographerOption,
} from '@/services/photographer-assignment';
import { adminColors as colors } from '@/styles/admin-theme';

export function PhotographerAssignment({ bookingId }: { bookingId: string }) {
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

  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.heading}>Photographer Assignment</Text>
      <Text style={styles.body}>{assigned ? `${assigned.display_name} · Photographer` : options ? 'Not Yet Assigned.'
        : error ? 'Assignment unavailable' : 'Loading assignment…'}</Text>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {!options && error ? <Pressable accessibilityRole="button" style={styles.button} onPress={() => { setError(''); void refresh(); }}>
        <Text style={styles.buttonText}>Try again</Text>
      </Pressable> : null}
      {options ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: editing }}
        disabled={busy} style={styles.button} onPress={() => {
          setError(''); setEditing(!editing); setSelectedId(assigned?.id); setAdding(false);
          if (!editing) void refresh();
        }}>
        <Text style={styles.buttonText}>{editing ? 'Close photographer options' : assigned ? 'Edit Assignment' : 'Assign Photographer'}</Text>
      </Pressable> : null}
      {editing ? <View style={styles.options}>
        {options?.length ? options.map((option) => <Pressable key={option.id} accessibilityRole="radio"
          accessibilityState={{ checked: selectedId === option.id, disabled: busy || !option.available }}
          disabled={busy || !option.available} onPress={() => { setSelectedId(option.id); setError(''); }}
          style={[styles.option, selectedId === option.id && styles.selected]}>
          <Text style={styles.body}>{option.display_name}</Text>
          <Text style={styles.hint}>{option.available ? option.assigned ? 'Available · currently assigned' : 'Available' : 'Unavailable'}</Text>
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
          <Text style={styles.link}>Add photographer to roster</Text>
        </Pressable>}
      </View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 10, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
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
