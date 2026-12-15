import { useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { type ClientImportPickerProps } from '@/components/client-import-picker';
import { adminClientStyles as styles } from '@/styles/admin-clients.styles';

export function ClientImportPicker({ disabled, label, onFile, onError, children, footer }: ClientImportPickerProps) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        if (!disabled && event.dataTransfer.types.includes('Files')) {
          event.dataTransfer.dropEffect = 'copy';
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        if (disabled) return;
        const files = event.dataTransfer.files;
        if (files.length === 1) void onFile(files[0]);
        else if (files.length > 1) onError('Choose one import file at a time.');
      }}>
      <input ref={input} type="file" accept=".csv,.xls,.xlsx" hidden disabled={disabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void onFile(file);
        }} />
      <View style={[styles.uploadContent, dragging && styles.dropActive]}>
        {children}
        <Pressable accessibilityRole="button" disabled={disabled}
          style={[styles.browse, disabled && styles.disabled]} onPress={() => input.current?.click()}>
          <Text style={styles.white}>{label}</Text>
        </Pressable>
        {footer}
      </View>
    </div>
  );
}
