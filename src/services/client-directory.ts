import { supabase } from '@/lib/supabase';

export const clientDirectoryPageSize = 50;
export type ClientRecord = {
  id: string;
  source: 'contact' | 'profile';
  email: string | null;
  full_name: string | null;
  phone: string | null;
  username: string | null;
  account_status: 'registered' | 'no_account' | 'unlinked';
};

export async function getClientRecords(offset: number): Promise<ClientRecord[]> {
  if (!supabase) throw new Error('PhotoSync is not connected.');
  const { data, error } = await supabase.rpc('list_client_records', { p_offset: offset });
  if (error) throw error;
  return data ?? [];
}

export async function updateClientRecord(record: ClientRecord, name: string, phone: string, email: string) {
  if (!supabase) throw new Error('PhotoSync is not connected.');
  const { error } = await supabase.rpc('update_client_record', {
    p_id: record.id, p_source: record.source, p_full_name: name.trim(),
    p_phone: phone.trim(), p_email: email.trim(),
  });
  if (error?.code === '23505') throw new Error('Another client record already uses this email.');
  if (error?.code === '22023') throw new Error(error.message);
  if (error) throw new Error('Could not save the client record. Please try again.');
}
