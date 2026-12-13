import { useRef } from 'react';
import { Pressable, Text } from 'react-native';

import { type ClientImportPickerProps } from '@/components/client-import-picker';
import { photographerStyles as styles } from '@/styles/photographer.styles';

export function ClientImportPicker({ disabled, onFile }: ClientImportPickerProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" accept=".csv,.xlsx" hidden disabled={disabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void onFile(file);
        }} />
      <Pressable accessibilityRole="button" disabled={disabled}
        style={[styles.actionButton, styles.secondaryActionButton, disabled && { opacity: 0.6 }]} onPress={() => input.current?.click()}>
        <Text style={styles.actionText}>Choose CSV or Excel file</Text>
      </Pressable>
    </>
  );
}
