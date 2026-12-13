import { getDocumentAsync } from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { Pressable, Text } from 'react-native';

import { type ClientImportFile } from '@/services/client-import';
import { adminColors } from '@/styles/admin-theme';
import { photographerStyles as styles } from '@/styles/photographer.styles';

export type ClientImportPickerProps = {
  disabled: boolean;
  label: string;
  onFile: (file: ClientImportFile) => Promise<void>;
  onError: () => void;
};

export function ClientImportPicker({ disabled, label, onFile, onError }: ClientImportPickerProps) {
  async function chooseFile() {
    try {
      const result = await getDocumentAsync({
        copyToCacheDirectory: true,
        type: ['text/csv', 'text/plain', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      const file = new File(asset.uri);
      try {
        await onFile({
          name: asset.name,
          size: asset.size ?? file.size,
          text: () => file.text(),
          arrayBuffer: () => file.arrayBuffer(),
        });
      } finally {
        const pickerCache = new Directory(Paths.cache, 'DocumentPicker');
        if (file.parentDirectory.uri === pickerCache.uri) {
          try { file.delete(); } catch { /* The OS also manages the picker cache. */ }
        }
      }
    } catch {
      onError();
    }
  }

  return (
    <Pressable accessibilityRole="button" disabled={disabled}
      style={[styles.adminDashboardViewAllButton, { backgroundColor: adminColors.blueSoft, borderRadius: 18, paddingHorizontal: 13 }, disabled && { opacity: 0.6 }]} onPress={() => void chooseFile()}>
      <Text style={styles.adminDashboardViewAllText}>{label}</Text>
    </Pressable>
  );
}
