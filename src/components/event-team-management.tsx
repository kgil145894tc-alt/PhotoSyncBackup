import { useEffect, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { getEventRoster, saveEventPosition, setEventTeamActive, swapEventTeamRoles, type EventPerson } from '@/services/event-assignment';
import { serviceFormStyles as styles } from '@/styles/service-form.styles';
import { eventPositionRoles, eventRoles, type EventRole } from '@/types/services';

export function EventTeamManagement() {
  const [roster, setRoster] = useState<Awaited<ReturnType<typeof getEventRoster>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    void getEventRoster().then((result) => { if (current) setRoster(result); },
      () => { if (current) setError('Could not load the event team.'); });
    return () => { current = false; };
  }, []);

  async function save(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
      setRoster(await getEventRoster());
    } catch {
      setError('Could not save the event team settings. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const team = roster?.teams[0];
  const positions = new Map(roster?.members.filter((member) => member.team_id === team?.id)
    .map((member) => [member.role, roster.people.find((person) => person.id === member.person_id)]));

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
                onSwap={(targetRole) => void save(() => swapEventTeamRoles(team.id, person.id, targetRole))} />
            ) : <Text key={role} style={styles.label}>{eventRoles[role]} · Position unavailable</Text>;
          })}
        </>
      ) : !error ? <Text style={styles.label}>{roster ? 'Event team unavailable.' : 'Loading event team…'}</Text> : null}
    </View>
  );
}

function EventPosition({ person, role, busy, save, onSwap }: {
  person: EventPerson;
  role: EventRole;
  busy: boolean;
  save: (action: () => Promise<void>) => Promise<void>;
  onSwap: (targetRole: EventRole) => void;
}) {
  const [name, setName] = useState(person.display_name ?? '');
  const label = eventRoles[role];
  const [changingRole, setChangingRole] = useState(false);

  return (
    <View style={styles.sectionCard}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={`${label} name (optional)`} placeholder="Name (optional)"
        style={styles.selectInput} editable={!busy} maxLength={100} value={name} onChangeText={setName} />
      <Pressable accessibilityRole="button" disabled={busy || name.trim() === (person.display_name ?? '')}
        onPress={() => void save(() => saveEventPosition(person.id, name, person.is_active))}>
        <Text style={styles.label}>Save Name</Text>
      </Pressable>
      <Pressable accessibilityRole="switch" accessibilityLabel={`${label} position active`}
        accessibilityState={{ checked: person.is_active, disabled: busy }} disabled={busy}
        onPress={() => void save(() => saveEventPosition(person.id, person.display_name ?? '', !person.is_active))}>
        <Text style={styles.label}>{person.is_active ? 'Active · Deactivate Position' : 'Inactive · Activate Position'}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: changingRole }} disabled={busy}
        onPress={() => setChangingRole((value) => !value)}>
        <Text style={styles.label}>{changingRole ? 'Cancel Role Change' : 'Change Role'}</Text>
      </Pressable>
      {changingRole ? eventPositionRoles.filter((target) => target !== role).map((target) => (
        <Pressable key={target} accessibilityRole="button" disabled={busy} onPress={() => onSwap(target)}>
          <Text style={styles.label}>Swap with {eventRoles[target]}</Text>
        </Pressable>
      )) : null}
    </View>
  );
}
