// These keys have no dependency on the history database or its native module.
export function validateId(value: string) {
  if (typeof value !== 'string' || !value || value.length > 200) throw new Error('Invalid messaging identifier.');
}

export function recoveryMarkerKey(accountId: string) {
  validateId(accountId);
  return `@photosync/messaging/pending/v1/${encodeURIComponent(accountId)}`;
}

export function dataMarkerKey(accountId: string) {
  validateId(accountId);
  return `@photosync/messaging/data/v1/${encodeURIComponent(accountId)}`;
}
