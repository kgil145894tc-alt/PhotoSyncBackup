import { supabase } from '@/lib/supabase';

export const clientDirectoryPageSize = 50;
export type ClientRecord = {
  id: string;
  source: 'contact' | 'profile';
  email: string | null;
  full_name: string | null;
  phone: string | null;
  username: string | null;
  registered_at: string | null;
  booking_profile_id: string | null;
  account_status: 'registered' | 'no_account' | 'unlinked';
};

export type ClientDirectoryPage = { rows: ClientRecord[]; total: number; filteredTotal: number; page: number };

export async function getClientDirectoryPage(page: number, search: string): Promise<ClientDirectoryPage> {
  if (!supabase) throw new Error('PhotoSync is not connected.');
  const { data, error } = await supabase.rpc('get_client_directory_page', { p_page: page, p_search: search });
  if (error) throw error;
  if (!data || !Array.isArray(data.rows)) throw new Error('PhotoSync returned an invalid client directory page.');
  return data;
}

export type ClientHistoryBooking = {
  id: string; booking_date: string; start_time: string; status: string;
  services: { name: string } | null;
};

export async function getClientBookingHistory(profileId: string, offset: number): Promise<ClientHistoryBooking[]> {
  if (!supabase) throw new Error('PhotoSync is not connected.');
  const { data, error } = await supabase.from('bookings').select('id, booking_date, start_time, status, services(name)')
    .eq('client_id', profileId).order('booking_date', { ascending: false })
    .order('start_time', { ascending: false }).order('id').range(offset, offset + 9);
  if (error) throw error;
  return (data ?? []) as unknown as ClientHistoryBooking[];
}

export function canEditStudioContact(record: ClientRecord) {
  return record.source === 'contact' && record.account_status === 'no_account';
}

export async function updateClientRecord(record: ClientRecord, name: string, phone: string, email: string) {
  if (!supabase) throw new Error('PhotoSync is not connected.');
  if (!canEditStudioContact(record)) throw new Error('Registered clients edit their own profile.');
  const { error } = await supabase.rpc('update_client_record', {
    p_id: record.id, p_source: record.source, p_full_name: name.trim(),
    p_phone: phone.trim(), p_email: email.trim(),
  });
  if (error?.code === '23505') throw new Error('Another client record already uses this email.');
  if (error?.code === '22023') throw new Error(error.message);
  if (error) throw new Error('Could not save the client record. Please try again.');
}
