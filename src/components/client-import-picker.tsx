import { getDocumentAsync } from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

import { type ClientImportFile } from '@/services/client-import';
import { adminClientStyles as styles } from '@/styles/admin-clients.styles';

export type ClientImportPickerProps = {
  disabled: boolean;
  label: string;
  onFile: (file: ClientImportFile) => Promise<void>;
  onError: (message?: string) => void;
  children?: ReactNode;
  footer?: ReactNode;
};

export function ClientImportPicker({ disabled, label, onFile, onError, children, footer }: ClientImportPickerProps) {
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
    <View style={styles.uploadContent}>
      {children}
      <Pressable accessibilityRole="button" disabled={disabled} style={[styles.browse, disabled && styles.disabled]}
        onPress={() => void chooseFile()}>
        <Text style={styles.white}>{label}</Text>
      </Pressable>
      {footer}
    </View>
  );
}
