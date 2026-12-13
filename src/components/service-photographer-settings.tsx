import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { useMountedRef } from '@/hooks/use-mounted-ref';
import {
  getPhotographerRoster, getPhotographerServiceSettings, savePhotographerServiceSettings,
  type PhotographerRosterEntry, type PhotographerServiceSettings,
} from '@/services/photographer-assignment';
import { serviceFormStyles as styles } from '@/styles/service-form.styles';

export function ServicePhotographerSettings({ serviceId }: { serviceId: string }) {
  const [result, setResult] = useState<{ retryKey: number; services: PhotographerServiceSettings[]; roster: PhotographerRosterEntry[] }>();
  const [error, setError] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const data = result?.retryKey === retryKey ? result : undefined;

  useFocusEffect(useCallback(() => {
    let current = true;
    void Promise.all([getPhotographerServiceSettings(), getPhotographerRoster()]).then(
      ([services, roster]) => {
        if (current) {
          setResult({ retryKey, services, roster });
          setError(false);
        }
      },
      () => { if (current) setError(true); },
    );
    return () => { current = false; };
  }, [retryKey]));

  if (error) return (
    <View>
      <Text accessibilityRole="alert" style={styles.label}>Could not load regular service settings.</Text>
      <Pressable accessibilityRole="button" onPress={() => setRetryKey((current) => current + 1)}>
        <Text style={styles.label}>Try again</Text>
      </Pressable>
    </View>
  );
  if (!data) return <Text style={styles.label}>Loading photographer eligibility…</Text>;
  const roster = data.roster.filter((person) => person.regular_position !== null);
  const service = data.services.find((row) => row.service_id === serviceId);
  if (!service) return <Text style={styles.label}>Photographer eligibility is unavailable for this service.</Text>;
  return <ServiceSettingsEditor key={serviceId} service={service} roster={roster} />;
}

function ServiceSettingsEditor({ service, roster }: { service: PhotographerServiceSettings; roster: PhotographerRosterEntry[] }) {
  const mounted = useMountedRef();
  const working = useRef(false);
  const rosterIds = roster.map((person) => person.id);
  const initialIds = (service.eligible_photographer_ids ?? rosterIds).filter((id) => rosterIds.includes(id));
  const [selection, setSelection] = useState<{ ids: string[]; defaultId: string | null }>();
  const settings = selection ?? {
    ids: initialIds,
    defaultId: service.default_photographer_id && initialIds.includes(service.default_photographer_id)
      ? service.default_photographer_id : null,
  };
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [failed, setFailed] = useState(false);

  async function save() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setFeedback('');
    try {
      await savePhotographerServiceSettings(service.service_id, settings.ids, settings.defaultId);
      if (mounted.current) { setFailed(false); setFeedback('Settings saved.'); }
    } catch {
      if (mounted.current) { setFailed(true); setFeedback('Could not save settings. Check the qualified roster and try again.'); }
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <View style={[styles.sectionCard, { gap: 8 }]}>
      <Text accessibilityRole="header" style={styles.label}>{service.service_name}</Text>
      {roster.map((person) => {
        const eligible = settings.ids.includes(person.id);
        return (
          <View key={person.id} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: eligible, disabled: busy }}
              disabled={busy} style={[styles.categoryOption, eligible && styles.activeCategoryOption]} onPress={() => {
                setFeedback('');
                setSelection({
                  ids: eligible ? settings.ids.filter((id) => id !== person.id) : [...settings.ids, person.id],
                  defaultId: eligible && settings.defaultId === person.id ? null : settings.defaultId,
                });
              }}>
              <Text style={[styles.categoryText, eligible && styles.activeCategoryText]}>
                {person.display_name}{person.is_active ? '' : ' (inactive)'}
              </Text>
            </Pressable>
            {eligible ? <Pressable accessibilityRole="radio" accessibilityLabel={'Default: ' + person.display_name}
              accessibilityState={{ checked: settings.defaultId === person.id, disabled: busy }} disabled={busy}
              onPress={() => { setFeedback(''); setSelection({ ...settings, defaultId: person.id }); }}
              style={[styles.categoryOption, settings.defaultId === person.id && styles.activeCategoryOption]}>
              <Text style={[styles.categoryText, settings.defaultId === person.id && styles.activeCategoryText]}>
                {settings.defaultId === person.id ? 'Default' : 'Set as default'}
              </Text>
            </Pressable> : null}
          </View>
        );
      })}
      {settings.defaultId ? <Pressable accessibilityRole="button" disabled={busy}
        onPress={() => { setFeedback(''); setSelection({ ...settings, defaultId: null }); }}>
        <Text style={styles.label}>Clear default</Text>
      </Pressable> : null}
      {!settings.ids.length ? <Text style={styles.label}>This service has no eligible photographers.</Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={'Save settings for ' + service.service_name}
        disabled={busy || (!selection && !roster.length)} onPress={() => void save()} style={styles.categoryOption}>
        <Text style={styles.categoryText}>{busy ? 'Saving…' : 'Save settings'}</Text>
      </Pressable>
      {feedback ? <Text accessibilityLiveRegion="polite" accessibilityRole={failed ? 'alert' : undefined}
        style={styles.label}>{feedback}</Text> : null}
    </View>
  );
}
