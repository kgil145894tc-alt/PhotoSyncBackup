import { useRef } from 'react';
import { Pressable, Text } from 'react-native';

import { type ClientImportPickerProps } from '@/components/client-import-picker';
import { adminColors } from '@/styles/admin-theme';
import { photographerStyles as styles } from '@/styles/photographer.styles';

export function ClientImportPicker({ disabled, label, onFile }: ClientImportPickerProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" accept=".csv,.xls,.xlsx" hidden disabled={disabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void onFile(file);
        }} />
      <Pressable accessibilityRole="button" disabled={disabled}
        style={[styles.adminDashboardViewAllButton, { backgroundColor: adminColors.blueSoft, borderRadius: 18, paddingHorizontal: 13 }, disabled && { opacity: 0.6 }]} onPress={() => input.current?.click()}>
        <Text style={styles.adminDashboardViewAllText}>{label}</Text>
      </Pressable>
    </>
  );
}
