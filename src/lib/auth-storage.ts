import AsyncStorage from '@react-native-async-storage/async-storage';

export function getAuthStorageDiagnosticCode() { return 'auth-session'; }

// Web keeps the existing browser persistence. Static rendering has no session.
export const authStorage = typeof window === 'undefined' ? {
  getItem: async () => null,
  removeItem: async () => undefined,
  setItem: async () => undefined,
} : AsyncStorage;
