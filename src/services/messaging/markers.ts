import { dataMarkerKey, recoveryMarkerKey } from './marker-keys';

export async function getMessagingMarkerStorage() {
  return (await import('@react-native-async-storage/async-storage')).default;
}

export async function hasPendingRecovery(accountId: string): Promise<boolean> {
  return (await (await getMessagingMarkerStorage()).getItem(recoveryMarkerKey(accountId))) === '1';
}

export async function hasMessagingData(accountId: string): Promise<boolean> {
  return (await (await getMessagingMarkerStorage()).getItem(dataMarkerKey(accountId))) === '1';
}
