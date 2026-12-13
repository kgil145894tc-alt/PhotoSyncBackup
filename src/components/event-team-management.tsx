import { useEffect, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { getEventRoster, saveAdditionalEventTeamMember, saveEventPosition, setEventTeamActive, swapEventTeamRoles, type EventPerson } from '@/services/event-assignment';
import { serviceFormStyles as styles } from '@/styles/service-form.styles';
import { eventPositionRoles, eventRoles, type EventRole } from '@/types/services';

export function EventTeamManagement() {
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
    <View style={styles.sectionCard}>
      <Text accessibilityRole="header" style={styles.label}>{team?.name ?? 'Event Team'}</Text>
      {error ? <Text accessibilityRole="alert" style={styles.label}>{error}</Text> : null}
      {team ? (
        <>
          <Pressable accessibilityRole="switch" accessibilityLabel="Event team active"
            accessibilityState={{ checked: team.is_active, disabled: busy }} disabled={busy}
            onPress={() => void save(() => setEventTeamActive(team.id, !team.is_active))}>
            <Text style={styles.label}>{team.is_active ? 'Active · Deactivate Team' : 'Inactive · Activate Team'}</Text>
          </Pressable>
          {eventPositionRoles.map((role) => {
            const person = positions.get(role);
            return person ? (
              <EventPosition key={person.id + role} person={person} role={role} busy={busy} save={save}
                onRoleChange={(targetRole) => void save(() => swapEventTeamRoles(team.id, person.id, targetRole))} />
            ) : <Text key={role} style={styles.label}>{eventRoles[role]} · Position unavailable</Text>;
          })}
          {additionalMembers.length > 0 ? <Text accessibilityRole="header" style={styles.label}>Additional Members</Text> : null}
          {additionalMembers.map((member) => {
            const person = peopleById.get(member.person_id);
            return person ? (
              <EventPosition key={person.id} person={person} role={member.role} busy={busy} save={save} additional
                onRoleChange={(role) => void save(() => saveAdditionalEventTeamMember(team.id, person.id, null, role))} />
            ) : null;
          })}
          {adding ? (
            <View style={styles.sectionCard}>
              <TextInput accessibilityLabel="New team member name" placeholder="Member name" maxLength={100}
                style={styles.selectInput} editable={!busy} value={newName} onChangeText={setNewName} />
              <Text style={styles.label}>Role</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {eventPositionRoles.map((role) => (
                  <Pressable key={role} accessibilityRole="button" accessibilityState={{ selected: role === newRole }}
                    disabled={busy} onPress={() => setNewRole(role)}
                    style={[styles.categoryOption, role === newRole && styles.activeCategoryOption]}>
                    <Text style={[styles.categoryText, role === newRole && styles.activeCategoryText]}>{eventRoles[role]}</Text>
                  </Pressable>
                ))}
              </View>
              <Pressable accessibilityRole="button" disabled={busy || !newName.trim() || !newRole}
                onPress={() => {
                  if (!newRole) return;
                  void save(() => saveAdditionalEventTeamMember(team.id, null, newName.trim(), newRole), () => {
                    setAdding(false);
                    setNewName('');
                    setNewRole(undefined);
                  });
                }}>
                <Text style={styles.label}>Save Member</Text>
              </Pressable>
            </View>
          ) : null}
          <Pressable accessibilityRole="button" disabled={busy} accessibilityState={{ expanded: adding }}
            onPress={() => setAdding((value) => !value)}>
            <Text style={styles.label}>{adding ? 'Cancel' : 'Add Member'}</Text>
          </Pressable>
        </>
      ) : !error ? <Text style={styles.label}>{roster ? 'Event team unavailable.' : 'Loading event team…'}</Text> : null}
    </View>
  );
}

function EventPosition({ person, role, busy, save, onRoleChange, additional = false }: {
  person: EventPerson;
  role: EventRole;
  busy: boolean;
  save: (action: () => Promise<void>) => Promise<void>;
  onRoleChange: (targetRole: EventRole) => void;
  additional?: boolean;
}) {
  const [name, setName] = useState(person.display_name ?? '');
  const label = eventRoles[role];
  const activeLabel = additional ? 'Member' : 'Position';
  const inputLabel = additional && person.display_name ? person.display_name : label;
  const [changingRole, setChangingRole] = useState(false);

  return (
    <View style={styles.sectionCard}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={`${inputLabel} name (optional)`} placeholder="Name (optional)"
        style={styles.selectInput} editable={!busy} maxLength={100} value={name} onChangeText={setName} />
      <Pressable accessibilityRole="button" disabled={busy || name.trim() === (person.display_name ?? '')}
        onPress={() => void save(() => saveEventPosition(person.id, name, person.is_active))}>
        <Text style={styles.label}>Save Name</Text>
      </Pressable>
      <Pressable accessibilityRole="switch" accessibilityLabel={`${inputLabel} active`}
        accessibilityState={{ checked: person.is_active, disabled: busy }} disabled={busy}
        onPress={() => void save(() => saveEventPosition(person.id, person.display_name ?? '', !person.is_active))}>
        <Text style={styles.label}>{person.is_active ? `Active · Deactivate ${activeLabel}` : `Inactive · Activate ${activeLabel}`}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: changingRole }} disabled={busy}
        onPress={() => setChangingRole((value) => !value)}>
        <Text style={styles.label}>{changingRole ? 'Cancel Role Change' : 'Change Role'}</Text>
      </Pressable>
      {changingRole ? eventPositionRoles.filter((target) => target !== role).map((target) => (
        <Pressable key={target} accessibilityRole="button" disabled={busy} onPress={() => { setChangingRole(false); onRoleChange(target); }}>
          <Text style={styles.label}>{additional ? 'Set role to' : 'Swap with'} {eventRoles[target]}</Text>
        </Pressable>
      )) : null}
    </View>
  );
}
