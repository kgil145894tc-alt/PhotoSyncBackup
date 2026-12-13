import { supabase } from '@/lib/supabase';
import { eventPositionRoles, eventRoles, type EventRole } from '@/types/services';

export type EventTeam = { id: string; name: string; is_active: boolean };
export type EventPerson = { id: string; display_name: string | null; is_active: boolean };
export type EventMember = { team_id: string; person_id: string; role: EventRole; is_required_position?: boolean };
export type EventAssignment = { name: string; members: string[] };
type EventAssignmentRow = {
  booking_id: string;
  team_name: string;
  booking_event_member_reservations: { display_name: string | null; role: EventRole }[];
};

export async function getEventRoster() {
  if (!supabase) throw new Error('Supabase is unavailable.');
  const [teams, people, members] = await Promise.all([
    supabase.from('event_teams').select('id, name, is_active').order('name'),
    supabase.from('event_personnel').select('id, display_name, is_active').order('display_name'),
    supabase.from('event_team_members').select(),
  ]);
  const error = teams.error ?? people.error ?? members.error;
  if (error) throw error;
  return {
    teams: ((teams.data ?? []) as EventTeam[]).map((team) => ({ ...team, name: eventTeamDisplayName(team.name) })),
    people: (people.data ?? []) as EventPerson[],
    members: (members.data ?? []) as EventMember[],
  };
}

export async function saveAdditionalEventTeamMember(
  teamId: string, personId: string | null, displayName: string | null, role: EventRole,
) {
  if (!supabase) throw new Error('Supabase is unavailable.');
  const { error } = await supabase.rpc('save_additional_event_team_member', {
    p_team_id: teamId, p_person_id: personId, p_display_name: displayName, p_role: role,
  });
  if (error?.code === '23505') throw new Error('A team member with that name already exists.');
  if (error?.code === '22023') throw new Error('Check the member’s name and role.');
  if (error?.code === 'PGRST202') throw new Error('Adding team members requires the event team database update.');
  if (error) throw error;
}

function eventTeamDisplayName(name: string) {
  return name === 'Event Team 1' ? 'Event Team' : name;
}

export async function saveEventPosition(id: string, displayName: string, active: boolean) {
  if (!supabase) throw new Error('Supabase is unavailable.');
  const { error } = await supabase.from('event_personnel')
    .update({ display_name: displayName.trim() || null, is_active: active }).eq('id', id).select('id').single();
  if (error) throw error;
}

export async function setEventTeamActive(id: string, active: boolean) {
  if (!supabase) throw new Error('Supabase is unavailable.');
  const { error } = await supabase.from('event_teams').update({ is_active: active }).eq('id', id).select('id').single();
  if (error) throw error;
}

export async function swapEventTeamRoles(teamId: string, personId: string, targetRole: EventRole) {
  if (!supabase) throw new Error('Supabase is unavailable.');
  const { error } = await supabase.rpc('swap_event_team_roles', {
    p_team_id: teamId, p_person_id: personId, p_target_role: targetRole,
  });
  if (error) throw error;
}

export async function assignEventTeam(bookingId: string, teamId: string) {
  if (!supabase) throw new Error('Supabase is unavailable.');
  const { error } = await supabase.rpc('assign_booking_event_team', { p_booking_id: bookingId, p_team_id: teamId });
  if (error) throw error;
}

export async function getBookingEventAssignments(bookingIds: string[], signal?: AbortSignal) {
  if (!supabase) throw new Error('Supabase is unavailable.');
  const events: Record<string, EventAssignment | null> = {};
  for (let start = 0; start < bookingIds.length; start += 50) {
    const ids = bookingIds.slice(start, start + 50);
    const bookingRead = supabase.from('bookings').select('id').in('id', ids).eq('service_category', 'large_event');
    const teamRead = supabase.from('booking_event_assignments')
      .select('booking_id, team_name, booking_event_member_reservations(display_name, role)').in('booking_id', ids);
    const [bookings, teams] = await Promise.all(signal
      ? [bookingRead.abortSignal(signal), teamRead.abortSignal(signal)]
      : [bookingRead, teamRead]);
    const error = bookings.error ?? teams.error;
    if (error) throw error;
    for (const booking of bookings.data ?? []) events[booking.id] = null;
    for (const team of (teams.data ?? []) as EventAssignmentRow[]) {
      const members = [...team.booking_event_member_reservations].sort((a, b) =>
        eventPositionRoles.indexOf(a.role) - eventPositionRoles.indexOf(b.role));
      events[team.booking_id] = {
        name: eventTeamDisplayName(team.team_name),
        members: members.map(({ display_name, role }) => {
          const name = display_name?.trim();
          return name ? `${name} · ${eventRoles[role]}` : eventRoles[role];
        }),
      };
    }
  }
  return events;
}
