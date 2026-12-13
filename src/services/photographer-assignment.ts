import { supabase } from '@/lib/supabase';

export type PhotographerOption = {
  id: string;
  display_name: string;
  available: boolean;
  assigned: boolean;
};

export async function getPhotographerOptions(bookingId: string): Promise<PhotographerOption[]> {
  if (!supabase) throw new Error('Supabase is unavailable.');
  const { data, error } = await supabase.rpc('get_booking_photographer_options', { p_booking_id: bookingId });
  if (error) throw error;
  return data ?? [];
}

export async function assignPhotographer(bookingId: string, photographerId: string) {
  if (!supabase) throw new Error('Supabase is unavailable.');
  const { error } = await supabase.rpc('assign_booking_photographer', {
    p_booking_id: bookingId, p_photographer_id: photographerId,
  });
  if (error) throw error;
}

export type PhotographerRosterEntry = { id: string; display_name: string; is_active: boolean };

export async function getPhotographerRoster(): Promise<PhotographerRosterEntry[]> {
  if (!supabase) throw new Error('Supabase is unavailable.');
  const { data, error } = await supabase.from('photographers').select('id, display_name, is_active').order('display_name');
  if (error) throw error;
  return data ?? [];
}

export async function updatePhotographer(id: string, changes: { display_name: string } | { is_active: boolean }) {
  if (!supabase) throw new Error('Supabase is unavailable.');
  const fields = 'display_name' in changes ? { display_name: photographerName(changes.display_name) } : changes;
  const { error } = await supabase.from('photographers').update(fields).eq('id', id).select('id').single();
  if (error?.code === '23514') throw new Error('Secretaries cannot be activated on a photographer roster.');
  if (error) throw error;
}

function photographerName(name: string) {
  const value = name.trim();
  if (!value || value.length > 100) throw new Error('Enter a photographer name of 1 to 100 characters.');
  if (/\bsecretary\b/i.test(value)) throw new Error('The secretary is not part of the photographer roster.');
  return value;
}

export async function addPhotographer(name: string) {
  if (!supabase) throw new Error('Supabase is unavailable.');
  const { error } = await supabase.from('photographers').insert({ display_name: photographerName(name) });
  if (error) throw error;
}

export async function getBookingPhotographerNames(bookingIds: string[], signal: AbortSignal) {
  if (!supabase) throw new Error('Supabase is unavailable.');
  const names: Record<string, string> = {};

  for (let start = 0; start < bookingIds.length; start += 50) {
    const { data, error } = await supabase.from('booking_photographer_assignments')
      .select('booking_id, photographer_name').in('booking_id', bookingIds.slice(start, start + 50)).abortSignal(signal);
    if (error) throw error;
    for (const row of data ?? []) names[row.booking_id] = row.photographer_name;
  }

  return names;
}

export function getPhotographerErrorCode(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}
