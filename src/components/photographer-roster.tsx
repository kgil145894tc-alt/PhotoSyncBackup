import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { useMountedRef } from '@/hooks/use-mounted-ref';
import { addPhotographer, getPhotographerRoster, updatePhotographer, regularPhotographerPositions, setRegularPhotographerPosition,
  type PhotographerRosterEntry, type RegularPhotographerPosition } from '@/services/photographer-assignment';
import { serviceFormStyles as styles } from '@/styles/service-form.styles';

export function PhotographerRoster() {
  const mounted = useMountedRef();
  const working = useRef(false);
  const [roster, setRoster] = useState<{ retry: number; rows: PhotographerRosterEntry[] }>();
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const rows = roster?.retry === reload ? roster.rows : null;
  const [error, setError] = useState('');
  const [name, setName] = useState('');

  useFocusEffect(useCallback(() => {
    let current = true;
    void getPhotographerRoster().then(
      (result) => { if (current) { setRoster({ retry: reload, rows: result }); setError(''); } },
      () => { if (current) setError('Could not load the photographer roster.'); },
    );
    return () => { current = false; };
  }, [reload]));

  async function save(action: () => Promise<void>, afterSave?: () => void) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
      const result = await getPhotographerRoster();
      if (mounted.current) {
        setRoster({ retry: reload, rows: result });
        afterSave?.();
      }
    } catch (problem) {
      if (mounted.current) setError(problem instanceof Error ? problem.message : 'Could not save the photographer roster.');
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <View style={[styles.sectionCard, { gap: 10 }]}>
      <Text accessibilityRole="header" style={styles.label}>Studio Photographers</Text>
      {error ? <Text accessibilityRole="alert" style={styles.label}>{error}</Text> : null}
      {!rows ? (
        <Pressable accessibilityRole="button" disabled={!error} onPress={() => setReload((value) => value + 1)}>
          <Text style={styles.label}>{error ? 'Retry roster' : 'Loading photographers…'}</Text>
        </Pressable>
      ) : <>
        {rows.map((row) => <PhotographerEntry key={row.id + row.display_name} row={row} busy={busy} save={save} />)}
        <TextInput accessibilityLabel="New photographer name" placeholder="New photographer name" maxLength={100}
          value={name} onChangeText={setName} editable={!busy} style={styles.selectInput} />
        <Pressable accessibilityRole="button" disabled={busy || !name.trim()}
          onPress={() => void save(() => addPhotographer(name), () => setName(''))}>
          <Text style={styles.label}>Add Photographer</Text>
        </Pressable>
      </>}
    </View>
  );
}

function PhotographerEntry({ row, busy, save }: {
  row: PhotographerRosterEntry; busy: boolean; save: (action: () => Promise<void>) => Promise<void>;
}) {
  const [name, setName] = useState(row.display_name);
  return (
    <View style={[styles.sectionCard, { gap: 8 }]}>
      <TextInput accessibilityLabel={'Photographer name: ' + row.display_name} value={name} maxLength={100}
        onChangeText={setName} editable={!busy} style={styles.selectInput} />
      <Pressable accessibilityRole="button" disabled={busy || !name.trim() || name.trim() === row.display_name}
        onPress={() => void save(() => updatePhotographer(row.id, { display_name: name }))}>
        <Text style={styles.label}>Save Name</Text>
      </Pressable>
      {row.regular_position === undefined ? null : row.regular_position ? (
        <Pressable accessibilityRole="button" disabled={busy}
          onPress={() => void save(() => setRegularPhotographerPosition(row.id, null))}>
          <Text style={styles.label}>{regularPhotographerPositions[row.regular_position]} · Clear position</Text>
        </Pressable>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {(Object.keys(regularPhotographerPositions) as RegularPhotographerPosition[]).map((position) => (
            <Pressable key={position} accessibilityRole="button" disabled={busy} style={styles.categoryOption}
              onPress={() => void save(() => setRegularPhotographerPosition(row.id, position))}>
              <Text style={styles.categoryText}>Designate as {regularPhotographerPositions[position]}</Text>
            </Pressable>
          ))}
        </View>
      )}
      <Pressable accessibilityRole="switch" accessibilityLabel={row.display_name + ' active'}
        accessibilityState={{ checked: row.is_active, disabled: busy }} disabled={busy}
        onPress={() => void save(() => updatePhotographer(row.id, { is_active: !row.is_active }))}>
        <Text style={styles.label}>{row.is_active ? 'Active · Deactivate' : 'Inactive · Activate'}</Text>
      </Pressable>
    </View>
  );
}
