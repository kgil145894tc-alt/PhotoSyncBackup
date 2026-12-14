import { useEffect, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { getEventRoster, saveAdditionalEventTeamMember, saveEventPosition, setEventTeamActive, swapEventTeamRoles, type EventPerson } from '@/services/event-assignment';
import { type AdminStaffStyles } from '@/styles/admin-staff.styles';
import { eventPositionRoles, eventRoles, type EventRole } from '@/types/services';

export function EventTeamManagement({ ui }: { ui: AdminStaffStyles }) {
  const [roster, setRoster] = useState<Awaited<ReturnType<typeof getEventRoster>>>();
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<EventRole>();

  useEffect(() => {
    let current = true;
    void getEventRoster().then((result) => { if (current) setRoster(result); },
      () => { if (current) setError('Could not load the event team.'); });
    return () => { current = false; };
  }, []);

  async function save(action: () => Promise<void>, afterSave?: () => void) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
      afterSave?.();
      setRoster(await getEventRoster());
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not save the event team settings. Please try again.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const team = roster?.teams[0];
  const teamMembers = roster?.members.filter((member) => member.team_id === team?.id) ?? [];
  const peopleById = new Map(roster?.people.map((person) => [person.id, person]));
  const positions = new Map(teamMembers.filter((member) => member.is_required_position !== false)
    .map((member) => [member.role, peopleById.get(member.person_id)]));
  const additionalMembers = teamMembers.filter((member) => member.is_required_position === false);

  return (
    <View style={[ui.card, ui.teamCard]}>
      <View style={[ui.heading, ui.teamHeader]}>
        <View style={ui.teamHeading}>
          <View style={ui.iconBadge}><TeamIcon name="people" /></View>
          <Text accessibilityRole="header" style={ui.headingText}>{team?.name ?? 'Event Team'}</Text>
        </View>
        {team && (
          <Pressable accessibilityRole="switch" accessibilityLabel="Event team active"
            accessibilityState={{ checked: team.is_active, disabled: busy }} disabled={busy}
            style={({ pressed }) => [ui.teamButton, busy && ui.muted, pressed && ui.pressed]}
            onPress={() => void save(() => setEventTeamActive(team.id, !team.is_active))}>
            <Text style={ui.label}>{team.is_active ? 'Active · Deactivate Team' : 'Inactive · Activate Team'}</Text>
          </Pressable>
        )}
      </View>
      {error ? <Text accessibilityRole="alert" style={ui.positionText}>{error}</Text> : null}
      {team ? (
        <>
          {eventPositionRoles.map((role) => {
            const person = positions.get(role);
            return person ? (
              <EventPosition key={person.id + role} person={person} role={role} busy={busy} save={save} ui={ui}
                onRoleChange={(targetRole) => void save(() => swapEventTeamRoles(team.id, person.id, targetRole))} />
            ) : (
              <View key={role} style={ui.teamRow}>
                <View style={ui.teamRowContent}>
                  <View style={ui.roleCell}><Text style={ui.roleText}>{eventRoles[role]}</Text></View>
                  <View style={ui.positionStatus}><Text style={ui.positionText}>Position unavailable</Text></View>
                </View>
              </View>
            );
          })}
          {additionalMembers.length > 0 ? <Text accessibilityRole="header" style={ui.roleText}>Additional Members</Text> : null}
          {additionalMembers.map((member) => {
            const person = peopleById.get(member.person_id);
            return person ? (
              <EventPosition key={person.id} person={person} role={member.role} busy={busy} save={save} ui={ui} additional
                onRoleChange={(role) => void save(() => saveAdditionalEventTeamMember(team.id, person.id, null, role))} />
            ) : null;
          })}
          {adding ? (
            <View style={ui.memberForm}>
              <TextInput accessibilityLabel="New team member name" placeholder="Member name" placeholderTextColor="#546174" maxLength={100}
                style={[ui.teamInput, ui.memberName]} editable={!busy} value={newName} onChangeText={setNewName} />
              <Text style={ui.roleText}>Role</Text>
              <View style={ui.positions}>
                {eventPositionRoles.map((role) => (
                  <Pressable key={role} accessibilityRole="button" accessibilityState={{ selected: role === newRole }}
                    disabled={busy} onPress={() => setNewRole(role)}
                    style={[ui.teamChoice, role === newRole && ui.selectedChoice, { marginBottom: 6 }]}>
                    <Text style={[ui.label, role === newRole && ui.accent]}>{eventRoles[role]}</Text>
                  </Pressable>
                ))}
              </View>
              <Pressable accessibilityRole="button" disabled={busy || !newName.trim() || !newRole}
                style={[ui.add, ui.saveMember, (busy || !newName.trim() || !newRole) && ui.muted]}
                onPress={() => {
                  if (!newRole) return;
                  void save(() => saveAdditionalEventTeamMember(team.id, null, newName.trim(), newRole), () => {
                    setAdding(false);
                    setNewName('');
                    setNewRole(undefined);
                  });
                }}>
                <Text style={[ui.label, ui.white]}>Save Member</Text>
              </Pressable>
            </View>
          ) : null}
          <Pressable accessibilityRole="button" disabled={busy} accessibilityState={{ expanded: adding }}
            style={({ pressed }) => [ui.addMember, busy && ui.muted, pressed && ui.pressed]}
            onPress={() => setAdding((value) => !value)}>
            {!adding && <TeamIcon name="plus" />}
            <Text style={[ui.label, ui.accent]}>{adding ? 'Cancel' : 'Add Member'}</Text>
          </Pressable>
        </>
      ) : !error ? <Text style={ui.positionText}>{roster ? 'Event team unavailable.' : 'Loading event team…'}</Text> : null}
    </View>
  );
}

function EventPosition({ person, role, busy, save, onRoleChange, ui, additional = false }: {
  person: EventPerson;
  role: EventRole;
  busy: boolean;
  save: (action: () => Promise<void>) => Promise<void>;
  onRoleChange: (targetRole: EventRole) => void;
  ui: AdminStaffStyles;
  additional?: boolean;
}) {
  const [name, setName] = useState(person.display_name ?? '');
  const label = eventRoles[role];
  const activeLabel = additional ? 'Member' : 'Position';
  const inputLabel = additional && person.display_name ? person.display_name : label;
  const [changingRole, setChangingRole] = useState(false);
  const canSave = !busy && name.trim() !== (person.display_name ?? '');

  return (
    <View style={ui.teamRow}>
      <View style={ui.teamRowContent}>
        <View style={ui.roleCell}><Text style={ui.roleText}>{label}</Text></View>
        <View style={ui.teamControls}>
          <View style={ui.teamNameTools}>
            <TextInput accessibilityLabel={inputLabel + ' name (optional)'} placeholder="Name (Optional)"
              placeholderTextColor="#546174" style={ui.teamInput} editable={!busy} maxLength={100} value={name} onChangeText={setName} />
            <Pressable accessibilityRole="button" accessibilityLabel={'Save name for ' + inputLabel}
              disabled={!canSave} style={({ pressed }) => [ui.teamButton, busy && ui.muted, pressed && ui.pressed]}
              onPress={() => void save(() => saveEventPosition(person.id, name, person.is_active))}>
              <TeamIcon name="save" />
              <Text style={[ui.label, ui.accent]}>Save Name</Text>
            </Pressable>
          </View>
          <View style={ui.teamActions}>
            <View style={[ui.positionStatus, ui.actionDivider]}>
              <Text style={[ui.label, person.is_active && ui.accent]}>{person.is_active ? 'Active' : 'Inactive'}</Text>
            </View>
            <Pressable accessibilityRole="switch" accessibilityLabel={inputLabel + ' active'}
              accessibilityState={{ checked: person.is_active, disabled: busy }} disabled={busy}
              style={({ pressed }) => [ui.teamButton, ui.actionDivider, busy && ui.muted, pressed && ui.pressed]}
              onPress={() => void save(() => saveEventPosition(person.id, person.display_name ?? '', !person.is_active))}>
              <Text style={ui.label}>{(person.is_active ? 'Deactivate ' : 'Activate ') + activeLabel}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: changingRole }} disabled={busy}
              style={({ pressed }) => [ui.teamButton, ui.actionDivider, busy && ui.muted, pressed && ui.pressed]}
              onPress={() => setChangingRole((value) => !value)}>
              <TeamIcon name="swap" />
              <Text style={[ui.label, ui.accent]}>{changingRole ? 'Cancel Role Change' : 'Change Role'}</Text>
            </Pressable>
          </View>
        </View>
      </View>
      {changingRole ? <View style={ui.teamChoices}>
        {eventPositionRoles.filter((target) => target !== role).map((target) => (
          <Pressable key={target} accessibilityRole="button" disabled={busy} style={ui.teamChoice}
            onPress={() => { setChangingRole(false); onRoleChange(target); }}>
            <Text style={ui.label}>{additional ? 'Set role to' : 'Swap with'} {eventRoles[target]}</Text>
          </Pressable>
        ))}
      </View> : null}
    </View>
  );
}

function TeamIcon({ name }: { name: 'people' | 'save' | 'swap' | 'plus' }) {
  const color = '#0862CB';
  const size = name === 'people' ? 23 : 17;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      {name === 'people' && <>
        <Circle cx={9} cy={8} r={4} fill={color} />
        <Circle cx={17} cy={9} r={3} fill={color} />
        <Path d="M1 21v-2a8 7 0 0 1 16 0v2zm18 0v-2a9 9 0 0 0-2-5c4 0 6 2 6 5v2z" fill={color} />
      </>}
      {name === 'save' && <Path d="M5 3h11l5 5v13H3V5a2 2 0 0 1 2-2zm2 0v7h9V3M7 21v-7h10v7"
        stroke={color} strokeWidth={1.7} strokeLinejoin="round" />}
      {name === 'swap' && <Path d="M4 7h15m-4-4 4 4-4 4M20 17H5m4-4-4 4 4 4"
        stroke={color} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />}
      {name === 'plus' && <>
        <Circle cx={12} cy={12} r={9} stroke={color} strokeWidth={1.7} />
        <Path d="M12 8v8M8 12h8" stroke={color} strokeWidth={1.7} strokeLinecap="round" />
      </>}
    </Svg>
  );
}
