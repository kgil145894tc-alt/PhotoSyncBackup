import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { EventTeamManagement } from '@/components/event-team-management';
import { PhotographerRoster } from '@/components/photographer-roster';
import { type AdminStaffStyles } from '@/styles/admin-staff.styles';

const tabs = ['Studio Photographers', 'Event Team'] as const;

export function PhotographerAssignmentSettings({ initialTab = 'Studio Photographers', ui }: { initialTab?: (typeof tabs)[number]; ui: AdminStaffStyles }) {
  const [tab, setTab] = useState(initialTab);

  return (
    <View>
      <View style={ui.tabs}>
        {tabs.map((label) => (
          <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected: tab === label }}
            onPress={() => setTab(label)} style={({ pressed }) => [ui.tab, tab === label && ui.selectedTab, pressed && ui.pressed]}>
            <Text style={[ui.label, tab === label && ui.accent]}>{label}</Text>
          </Pressable>
        ))}
      </View>
      {tab === 'Studio Photographers' ? <PhotographerRoster ui={ui} /> : null}
      {tab === 'Event Team' ? <EventTeamManagement ui={ui} /> : null}
    </View>
  );
}

