import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { useMountedRef } from '@/hooks/use-mounted-ref';
import { addPhotographer, getPhotographerRoster, updatePhotographer, regularPhotographerPositions, setRegularPhotographerPosition,
  type PhotographerRosterEntry, type RegularPhotographerPosition } from '@/services/photographer-assignment';
import { type AdminStaffStyles } from '@/styles/admin-staff.styles';

export function PhotographerRoster({ ui }: { ui: AdminStaffStyles }) {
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

  const canAdd = !busy && Boolean(name.trim());

  return (
    <View style={ui.card}>
      <View style={ui.heading}>
        <View style={ui.iconBadge}><RosterIcon name="camera" /></View>
        <Text accessibilityRole="header" style={ui.headingText}>Studio Photographers</Text>
      </View>
      {error ? <Text accessibilityRole="alert" style={ui.positionText}>{error}</Text> : null}
      {!rows ? (
        <Pressable accessibilityRole="button" disabled={!error} style={ui.positionButton}
          onPress={() => setReload((value) => value + 1)}>
          <Text style={ui.positionText}>{error ? 'Retry roster' : 'Loading photographers…'}</Text>
        </Pressable>
      ) : <>
        {rows.map((row) => <PhotographerEntry key={row.id + row.display_name} row={row} busy={busy} save={save} ui={ui} />)}
        <View style={ui.row}>
          <View style={ui.controls}>
            <TextInput accessibilityLabel="New photographer name" placeholder="New Photographer Name"
              placeholderTextColor="#546174" maxLength={100} value={name} onChangeText={setName} editable={!busy} style={[ui.input, ui.addInput]} />
            <Pressable accessibilityRole="button" disabled={!canAdd}
              style={({ pressed }) => [ui.add, busy && ui.muted, pressed && ui.pressed]}
              onPress={() => void save(() => addPhotographer(name), () => setName(''))}>
              <Text style={[ui.label, ui.white]}>+ Add Photographer</Text>
            </Pressable>
          </View>
        </View>
      </>}
    </View>
  );
}

function PhotographerEntry({ row, busy, save, ui }: {
  row: PhotographerRosterEntry;
  busy: boolean;
  save: (action: () => Promise<void>) => Promise<void>;
  ui: AdminStaffStyles;
}) {
  const [name, setName] = useState(row.display_name);
  const canSave = !busy && Boolean(name.trim()) && name.trim() !== row.display_name;
  return (
    <View style={ui.row}>
      <View style={ui.controls}>
        <View style={ui.nameTools}>
          <TextInput accessibilityLabel={'Photographer name: ' + row.display_name} value={name} maxLength={100}
            onChangeText={setName} editable={!busy} style={[ui.input, ui.nameInput]} />
          <Pressable accessibilityRole="button" accessibilityLabel={'Save name for ' + row.display_name}
            disabled={!canSave} style={({ pressed }) => [ui.save, busy && ui.muted, pressed && ui.pressed]}
            onPress={() => void save(() => updatePhotographer(row.id, { display_name: name }))}>
            <RosterIcon name="save" />
            <Text style={[ui.label, ui.accent]}>Save Name</Text>
          </Pressable>
        </View>
        <View style={ui.divider} />
        <View style={ui.statusTools}>
          <View style={[ui.status, !row.is_active && ui.inactive]}>
            <View style={[ui.dot, !row.is_active && ui.inactiveDot]} />
            <Text style={[ui.label, row.is_active && ui.activeText]}>{row.is_active ? 'Active' : 'Inactive'}</Text>
          </View>
          <Pressable accessibilityRole="switch" accessibilityLabel={row.display_name + ' active'}
            accessibilityState={{ checked: row.is_active, disabled: busy }} disabled={busy}
            style={({ pressed }) => [ui.toggle, busy && ui.muted, pressed && ui.pressed]}
            onPress={() => void save(() => updatePhotographer(row.id, { is_active: !row.is_active }))}>
            <Text style={ui.label}>{row.is_active ? 'Deactivate' : 'Activate'}</Text>
          </Pressable>
        </View>
      </View>
      {row.regular_position === undefined ? null : row.regular_position ? (
        <Pressable accessibilityRole="button" disabled={busy} style={ui.positionButton}
          onPress={() => void save(() => setRegularPhotographerPosition(row.id, null))}>
          <Text style={ui.positionText}>{regularPhotographerPositions[row.regular_position]} · Clear position</Text>
        </Pressable>
      ) : (
        <View style={ui.positions}>
          {(Object.keys(regularPhotographerPositions) as RegularPhotographerPosition[]).map((position) => (
            <Pressable key={position} accessibilityRole="button" disabled={busy} style={ui.positionButton}
              onPress={() => void save(() => setRegularPhotographerPosition(row.id, position))}>
              <Text style={ui.positionText}>Designate as {regularPhotographerPositions[position]}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

function RosterIcon({ name }: { name: 'camera' | 'save' }) {
  const camera = name === 'camera';
  return (
    <Svg width={camera ? 23 : 17} height={camera ? 23 : 17} viewBox="0 0 24 24" fill="none" accessible={false}>
      {camera ? <>
        <Path d="M3 7h4l2-3h6l2 3h4v13H3z" stroke="#0862CB" strokeWidth={1.7} strokeLinejoin="round" />
        <Circle cx={12} cy={13} r={3.2} stroke="#0862CB" strokeWidth={1.7} />
      </> : (
        <Path d="M5 3h11l5 5v13H3V5a2 2 0 0 1 2-2zm2 0v7h9V3M7 21v-7h10v7"
          stroke="#0862CB" strokeWidth={1.7} strokeLinejoin="round" />
      )}
    </Svg>
  );
}
