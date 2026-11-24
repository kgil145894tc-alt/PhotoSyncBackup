import { dataMarkerKey, recoveryMarkerKey } from './marker-keys';

export function getMessagingMarkerStorage(): Storage {
  try {
    if (!globalThis.localStorage) throw new Error('No browser storage');
    return globalThis.localStorage;
  } catch { throw new Error('Durable messaging is unavailable because browser storage is blocked. Allow site storage to keep drafts and queued messages.'); }
}

export async function hasPendingRecovery(accountId: string): Promise<boolean> {
  return getMessagingMarkerStorage().getItem(recoveryMarkerKey(accountId)) === '1';
}

export async function hasMessagingData(accountId: string): Promise<boolean> {
  return getMessagingMarkerStorage().getItem(dataMarkerKey(accountId)) === '1';
}
