import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { assignEventTeam, getBookingEventAssignments, getEventRoster, type EventAssignment, type EventTeam } from '@/services/event-assignment';
import { serviceFormStyles as styles } from '@/styles/service-form.styles';

export function EventTeamAssignment({ bookingId, readOnly = false }: { bookingId: string; readOnly?: boolean }) {
  const [assignment, setAssignment] = useState<EventAssignment | null>();
  const [teams, setTeams] = useState<EventTeam[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void getBookingEventAssignments([bookingId], controller.signal).then(
      (values) => { if (!controller.signal.aborted) setAssignment(values[bookingId] ?? null); },
      () => { if (!controller.signal.aborted) setError('Could not load the event assignment.'); },
    );
    return () => controller.abort();
  }, [bookingId]);

  async function openTeams() {
    setBusy(true);
    setError('');
    try {
      setTeams((await getEventRoster()).teams.filter((team) => team.is_active));
    } catch {
      setError('Could not load event teams.');
    } finally {
      setBusy(false);
    }
  }

  async function selectTeam(teamId: string) {
    setBusy(true);
    setError('');
    try {
      await assignEventTeam(bookingId, teamId);
      const values = await getBookingEventAssignments([bookingId]);
      setAssignment(values[bookingId] ?? null);
      setTeams(undefined);
    } catch {
      setError('The team is unavailable or a required position is inactive.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.sectionCard}>
      <Text accessibilityRole="header" style={styles.label}>Event Team Assignment</Text>
      <Text style={styles.inputText}>{assignment === undefined ? (error ? 'Assignment unavailable' : 'Checking assignment…')
        : assignment?.name ?? (readOnly ? 'No event team was assigned.' : 'Awaiting Event Team Assignment.')}</Text>
      {assignment?.members.map((member, index) => <Text key={`${member}-${index}`} style={styles.inputText}>{member}</Text>)}
      {error ? <Text accessibilityRole="alert" style={styles.label}>{error}</Text> : null}
      {!readOnly && !assignment ? (
        <Pressable accessibilityRole="button" disabled={busy} onPress={teams ? () => setTeams(undefined) : openTeams}>
          <Text style={styles.label}>{teams ? 'Close Team Options' : 'Assign Event Team'}</Text>
        </Pressable>
      ) : null}
      {teams?.length === 0 ? <Text style={styles.inputText}>Check the team’s active status in Staff → Event Team.</Text> : null}
      {teams?.map((team) => (
        <Pressable key={team.id} accessibilityRole="button" disabled={busy} onPress={() => void selectTeam(team.id)}>
          <Text style={styles.inputText}>{team.name}</Text>
        </Pressable>
      ))}
    </View>
  );
}
