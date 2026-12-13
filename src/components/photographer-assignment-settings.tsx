import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { EventTeamManagement } from '@/components/event-team-management';
import { PhotographerRoster } from '@/components/photographer-roster';
import { serviceFormStyles as styles } from '@/styles/service-form.styles';

const tabs = ['Studio Photographers', 'Event Team'] as const;

export function PhotographerAssignmentSettings() {
  const [tab, setTab] = useState<(typeof tabs)[number]>('Studio Photographers');

  return (
    <View style={[styles.sectionCard, { gap: 12 }]}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {tabs.map((label) => (
          <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected: tab === label }}
            onPress={() => setTab(label)} style={[styles.categoryOption, tab === label && styles.activeCategoryOption]}>
            <Text style={[styles.categoryText, tab === label && styles.activeCategoryText]}>{label}</Text>
          </Pressable>
        ))}
      </View>
      {tab === 'Studio Photographers' ? <PhotographerRoster /> : null}
      {tab === 'Event Team' ? <EventTeamManagement /> : null}
    </View>
  );
}

