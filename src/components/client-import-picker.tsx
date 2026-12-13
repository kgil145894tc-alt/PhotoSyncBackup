import { getDocumentAsync } from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { Pressable, Text } from 'react-native';

import { type ClientImportFile } from '@/services/client-import';
import { photographerStyles as styles } from '@/styles/photographer.styles';

export type ClientImportPickerProps = {
  disabled: boolean;
  onFile: (file: ClientImportFile) => Promise<void>;
  onError: () => void;
};

export function ClientImportPicker({ disabled, onFile, onError }: ClientImportPickerProps) {
  async function chooseFile() {
    try {
      const result = await getDocumentAsync({
        copyToCacheDirectory: true,
        type: ['text/csv', 'text/plain', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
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
      style={[styles.actionButton, styles.secondaryActionButton, disabled && { opacity: 0.6 }]} onPress={() => void chooseFile()}>
      <Text style={styles.actionText}>Choose CSV or Excel file</Text>
    </Pressable>
  );
}
