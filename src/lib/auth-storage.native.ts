import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AESEncryptionKey, AESKeySize, AESSealedData, aesDecryptAsync, aesEncryptAsync,
  CryptoDigestAlgorithm, digestStringAsync,
} from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

const PREFIX = 'photosync-encrypted-auth-v1:';
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const pending = new Map<string, Promise<void>>();
// Non-sensitive startup diagnostics for device UI tests when system logs are
// disabled. Never retain keys, session contents, or native exception messages.
let readStage = 'idle';
export function getAuthStorageDiagnosticCode() { return `auth-${readStage}`; }

// Supabase can overlap refresh/read/sign-out work. Serialize each storage key
// so a migration cannot restore a value that sign-out has just removed.
function serialize<T>(key: string, action: () => Promise<T>): Promise<T> {
  const result = (pending.get(key) ?? Promise.resolve()).then(action);
  const tail = result.then(() => undefined, () => undefined);
  pending.set(key, tail);
  void tail.then(() => { if (pending.get(key) === tail) pending.delete(key); });
  return result;
}

async function secureKeyName(key: string) {
  return `photosync-auth-${await digestStringAsync(CryptoDigestAlgorithm.SHA256, key)}`;
}

function sealedBytes(encoded: string): Uint8Array {
  // SDK 57's Android fromCombined bridge requires a Uint8Array, even though
  // the public JS signature also accepts base64 strings. Keep the persisted
  // format unchanged and decode before crossing the native boundary.
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function writeEncrypted(key: string, value: string) {
  const name = await secureKeyName(key);
  const saved = await SecureStore.getItemAsync(name, options);
  const encryptionKey = saved
    ? await AESEncryptionKey.import(saved, 'hex')
    : await AESEncryptionKey.generate(AESKeySize.AES256);
  // Only a small 256-bit key goes into Keychain/Keystore. Long Google sessions
  // do not encounter SecureStore's platform payload size limits.
  if (!saved) await SecureStore.setItemAsync(name, await encryptionKey.encoded('hex'), options);
  const sealed = await aesEncryptAsync(encoder.encode(value), encryptionKey, { additionalData: encoder.encode(key) });
  await AsyncStorage.setItem(key, PREFIX + await sealed.combined('base64'));
}

export const authStorage = {
  getItem: (key: string): Promise<string | null> => serialize(key, async () => {
    readStage = 'local-read';
    try {
      const stored = await AsyncStorage.getItem(key);
      if (stored === null) { readStage = 'ready'; return null; }
      if (!stored.startsWith(PREFIX)) {
        // One-time upgrade: replace the old plaintext record before returning it.
        // Errors propagate; never silently fall back to plaintext persistence.
        readStage = 'legacy-migration';
        await writeEncrypted(key, stored);
        readStage = 'ready';
        return stored;
      }
      readStage = 'key-read';
      const saved = await SecureStore.getItemAsync(await secureKeyName(key), options);
      if (!saved) {
        // A restored Android backup cannot supply the device-bound key.
        readStage = 'backup-reset';
        await AsyncStorage.removeItem(key);
        readStage = 'ready';
        return null;
      }
      readStage = 'key-import';
      const encryptionKey = await AESEncryptionKey.import(saved, 'hex');
      readStage = 'sealed-data';
      const sealed = AESSealedData.fromCombined(sealedBytes(stored.slice(PREFIX.length)));
      readStage = 'decrypt';
      const bytes = await aesDecryptAsync(sealed, encryptionKey,
        { additionalData: encoder.encode(key) });
      readStage = 'decode';
      const decoded = decoder.decode(bytes);
      readStage = 'ready';
      return decoded;
    } catch (error) {
      readStage = `failed-${readStage}`;
      throw error;
    }
  }),
  setItem: (key: string, value: string): Promise<void> => serialize(key, () => writeEncrypted(key, value)),
  removeItem: (key: string): Promise<void> => serialize(key, async () => {
    await AsyncStorage.removeItem(key);
    await SecureStore.deleteItemAsync(await secureKeyName(key), options);
  }),
};
