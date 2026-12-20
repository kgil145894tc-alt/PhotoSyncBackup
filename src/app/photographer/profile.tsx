import { useBottomNavHeight } from '@/hooks/use-bottom-nav-height';
import { useClientNavScroll as useNavScroll } from '@/hooks/use-client-nav-scroll';
import { useClientProfile } from '@/hooks/use-client-profile';
import { useAdminStudioSettings } from '@/hooks/use-admin-studio-settings';
import { useMountedRef } from '@/hooks/use-mounted-ref';
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { StatusBar } from "expo-status-bar";
import { useMemo, useRef, useState } from "react";
import {
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Path } from "react-native-svg";

import { DashboardNavigation } from '@/components/admin-dashboard-navigation';
import { useNotificationUnreadCount } from '@/hooks/use-notification-unread-count';
import { createDashboardStyles, hasDashboardSidebar } from '@/styles/admin-dashboard.styles';
import { adminProfileStyles as ui } from '@/styles/admin-profile.styles';
import {
  formatBusinessHours,
  formatEditableWorkingTime,
  parseWorkingTimeInput,
  type StudioSettings,
} from "@/services/studio-settings";
import { saveMyProfileAvatar, uploadProfileAvatar } from '@/services/profile';
import { photographerStyles as styles } from "@/styles/photographer.styles";

type StudioSettingsNotice = {
  message: string;
  title: string;
};

type ComparableStudioSettings = Pick<
  StudioSettings,
  | "contactEmail"
  | "contactPhone"
  | "defaultShootLocation"
  | "studioAddress"
  | "studioName"
  | "workingEndTime"
  | "workingStartTime"
>;

export default function PhotographerProfileScreen() {
  const studio = useAdminStudioSettings();
  return <PhotographerProfileContent key={`${studio.accountId ?? 'signed-out'}:${studio.sessionKey}`} studio={studio} />;
}

function PhotographerProfileContent({ studio }: { studio: ReturnType<typeof useAdminStudioSettings> }) {
  const { settings: savedSettings, error, isLoading, isRefreshing, isSaving, refresh, save } = studio;
  const mounted = useMountedRef();
  const profile = useClientProfile();
  const photoPending = useRef(false);
  const [isChangingPhoto, setIsChangingPhoto] = useState(false);
  const [savedAvatarUrl, setSavedAvatarUrl] = useState<string | null>(null);
  const navHeight = useBottomNavHeight('admin');
  const navScroll = useNavScroll();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const desktop = hasDashboardSidebar(width, fontScale);
  const wide = width / fontScale >= 900;
  const dashboard = useMemo(() => createDashboardStyles(width, fontScale), [width, fontScale]);
  const { unreadCount } = useNotificationUnreadCount();
  const [draft, setDraft] = useState<Partial<ComparableStudioSettings>>({});
  const [studioSettingsNotice, setStudioSettingsNotice] = useState<StudioSettingsNotice | null>(null);
  const { contactEmail, contactPhone, defaultShootLocation, studioAddress, studioName, workingEndTime, workingStartTime } = {
    contactEmail: savedSettings?.contactEmail ?? '',
    contactPhone: savedSettings?.contactPhone ?? '',
    defaultShootLocation: savedSettings?.defaultShootLocation ?? '',
    studioAddress: savedSettings?.studioAddress ?? '',
    studioName: savedSettings?.studioName ?? 'PhotoSync Studio',
    workingEndTime: formatEditableWorkingTime(savedSettings?.workingEndTime ?? '17:00:00'),
    workingStartTime: formatEditableWorkingTime(savedSettings?.workingStartTime ?? '08:00:00'),
    ...draft,
  };
  const canEdit = Boolean(savedSettings && studio.accountId && !isSaving);
  const bottomPadding = (desktop ? 0 : navHeight) + insets.bottom + 24;

  const canChangePhoto = Boolean(studio.accountId && profile.accountId === studio.accountId && !isChangingPhoto);
  const avatarUrl = savedAvatarUrl ?? profile.profile?.avatarUrl;

  async function changeProfilePhoto() {
    if (!canChangePhoto || photoPending.current || !profile.isCurrentSession() || !studio.accountId) return;
    photoPending.current = true;
    setIsChangingPhoto(true);

    const options = {
      expectedAccountId: studio.accountId,
      isSessionCurrent: () => mounted.current && profile.isCurrentSession(),
    };
    try {
      if (Platform.OS !== 'web') {
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!options.isSessionCurrent()) return;
        if (!permission.granted) {
          setStudioSettingsNotice({ title: 'Photo permission needed', message: 'Allow PhotoSync to access your photo library to choose a profile photo.' });
          return;
        }
      }
      const selection = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.85,
      });
      if (selection.canceled || !selection.assets[0] || !options.isSessionCurrent()) return;

      const upload = await uploadProfileAvatar(selection.assets[0], options);
      if (!options.isSessionCurrent()) return;
      if (!upload.success || !upload.publicUrl) throw new Error('Upload failed.');
      const result = await saveMyProfileAvatar(upload.publicUrl, options);
      if (!options.isSessionCurrent()) return;
      if (!result.success) throw new Error(result.message);
      setSavedAvatarUrl(result.profile.avatarUrl);
      void profile.refresh();
    } catch {
      if (options.isSessionCurrent()) {
        setStudioSettingsNotice({ title: 'Profile photo not saved', message: 'Could not update your profile photo. Please try again.' });
      }
    } finally {
      photoPending.current = false;
      if (mounted.current) setIsChangingPhoto(false);
    }
  }

  function updateField(field: keyof ComparableStudioSettings, value: string) {
    if (!canEdit) return;
    // Keep only edited fields in the draft. Background reads can update the
    // other fields without replacing text the administrator is typing.
    setDraft((previous) => ({ ...previous, [field]: value }));
  }

  async function handleSave() {
    if (!canEdit || !savedSettings) {
      return;
    }

    if (!studioName.trim()) {
      setStudioSettingsNotice({
        message: "Please enter your studio name.",
        title: "Missing studio name",
      });
      return;
    }

    const parsedWorkingStartTime = parseWorkingTimeInput(workingStartTime);
    const parsedWorkingEndTime = parseWorkingTimeInput(workingEndTime);

    if (!parsedWorkingStartTime || !parsedWorkingEndTime) {
      setStudioSettingsNotice({
        message: "Please enter times like 8:00 AM, 1:30 PM, or 17:00.",
        title: "Check working hours",
      });
      return;
    }

    if (parsedWorkingStartTime >= parsedWorkingEndTime) {
      setStudioSettingsNotice({
        message: "End time must be later than start time.",
        title: "Check working hours",
      });
      return;
    }

    const settings: StudioSettings = {
      businessHours: formatBusinessHours(parsedWorkingStartTime, parsedWorkingEndTime),
      contactEmail,
      contactPhone,
      defaultShootLocation,
      workingEndTime: parsedWorkingEndTime,
      workingStartTime: parsedWorkingStartTime,
      studioAddress,
      studioName,
    };
    const normalizedSettings = normalizeStudioSettingsForComparison(settings);

    if (areStudioSettingsEqual(normalizedSettings, normalizeStudioSettingsForComparison(savedSettings))) {
      setStudioSettingsNotice({
        message: "Your studio information is already up to date.",
        title: "No changes to save",
      });
      return;
    }

    const result = await save(settings);
    if (!mounted.current) return;

    if (!result.success) {
      setStudioSettingsNotice({
        message: result.message ?? "Please try again.",
        title: "Studio settings not saved",
      });
      return;
    }

    setDraft({});

    setStudioSettingsNotice({
      message: "Your studio information has been updated.",
      title: "Studio settings saved",
    });
  }

  return (
    <DashboardNavigation active="profile" desktop={desktop} notifications={unreadCount} styles={dashboard}>
      <StatusBar style="dark" />
      <ScrollView
        {...navScroll}
        alwaysBounceVertical
        contentContainerStyle={[dashboard.content, ui.content, { paddingBottom: bottomPadding }]}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={() => { void refresh(); }} />}
        style={ui.screen}>
        <View>
          <Text accessibilityRole="header" style={dashboard.title}>Profile</Text>
          <Text style={dashboard.subtitle}>Manage your studio information.</Text>
        </View>
        <View style={ui.identity}>
          <View style={[ui.avatar, !wide && ui.compactAvatar]}>
            <Image contentFit={avatarUrl ? "cover" : "contain"} accessible={false}
              source={avatarUrl ? { uri: avatarUrl } : require("@/assets/images/figma-admin-profile/admin-profile-logo.png")}
              style={avatarUrl ? ui.profilePhoto : ui.logo} />
            <Pressable accessibilityRole="button" accessibilityLabel="Change profile photo"
              accessibilityState={{ disabled: !canChangePhoto, busy: isChangingPhoto }}
              disabled={!canChangePhoto} hitSlop={6} onPress={changeProfilePhoto}
              style={({ pressed }) => [ui.camera, (pressed || isChangingPhoto) && ui.cameraPressed]}>
              <CameraBadgeIcon />
            </Pressable>
          </View>
          <View style={ui.identityCopy}>
            <Text style={ui.name}>{studioName || "Admin"}</Text>
            <Text style={ui.role}>Studio Administrator</Text>
          </View>
        </View>

        {isLoading ? <Text accessibilityLiveRegion="polite" style={ui.description}>Loading studio information...</Text> : null}
        {error ? <Text accessibilityRole="alert" style={ui.description}>{error}</Text> : null}
        {savedSettings ? <>
          <View style={[ui.group, wide && ui.wideGroup]}>
            <View style={[ui.card, wide && ui.column]}>
              <View>
                <Text accessibilityRole="header" style={ui.sectionHeading}>Studio Information</Text>
                <Text style={ui.description}>Keep your details up to date for every client session.</Text>
              </View>
              <StudioInput editable={canEdit} label="Studio Name"
                onChangeText={(value) => updateField('studioName', value)} value={studioName} />
              <StudioInput editable={canEdit} label="Studio Address" multiline
                onChangeText={(value) => updateField('studioAddress', value)} value={studioAddress} />
            </View>
            <View style={[ui.card, wide && ui.column]}>
              <View>
                <Text accessibilityRole="header" style={ui.sectionHeading}>Client Contact</Text>
                <Text style={ui.description}>Contact details for inquiries and bookings.</Text>
              </View>
              <StudioInput editable={canEdit} keyboardType="phone-pad" label="Contact Number"
                onChangeText={(value) => updateField('contactPhone', value)} value={contactPhone} />
              <StudioInput editable={canEdit} keyboardType="email-address" label="Contact Email"
                onChangeText={(value) => updateField('contactEmail', value)} value={contactEmail} />
            </View>
          </View>
          <View style={ui.card}>
            <View>
              <Text accessibilityRole="header" style={ui.sectionHeading}>Session Defaults</Text>
              <Text style={ui.description}>Default settings for your client sessions.</Text>
            </View>
            <View style={[ui.group, wide && ui.wideGroup]}>
              <View style={wide && ui.column}>
                <StudioInput editable={canEdit} label="Default Shoot Location"
                  onChangeText={(value) => updateField('defaultShootLocation', value)}
                  placeholder="Example: PhotoSync Studio" value={defaultShootLocation} />
              </View>
              <View style={wide && [ui.column, ui.hoursSplit]}>
                <BusinessHoursInput editable={canEdit} endTime={workingEndTime}
                  onChangeEndTime={(value) => updateField('workingEndTime', value)}
                  onChangeStartTime={(value) => updateField('workingStartTime', value)} startTime={workingStartTime} />
              </View>
            </View>
          </View>
        </> : null}

        <Pressable accessibilityLabel="Save studio settings" accessibilityRole="button" disabled={!canEdit}
          onPress={handleSave} style={({ pressed }) => [ui.save, (pressed || !canEdit) && ui.pressed]}>
          <Text style={ui.saveText}>{isSaving ? "Saving..." : "Save Studio Info"}</Text>
        </Pressable>
      </ScrollView>

      <Modal
        animationType="fade"
        onRequestClose={() => setStudioSettingsNotice(null)}
        transparent
        visible={studioSettingsNotice !== null}
      >
        <View style={styles.deleteTimeSlotOverlay}>
          <View style={styles.deleteTimeSlotCard}>
            <Pressable
              accessibilityLabel="Close studio settings notice"
              accessibilityRole="button"
              hitSlop={10}
              onPress={() => setStudioSettingsNotice(null)}
              style={({ pressed }) => [
                styles.deleteTimeSlotCloseButton,
                pressed && { opacity: 0.72 },
              ]}
            >
              <NoticeCloseIcon />
            </Pressable>
            <StudioSettingsNoticeIcon />
            <Text style={styles.deleteTimeSlotTitle}>
              {studioSettingsNotice?.title}
            </Text>
            <Text style={styles.deleteTimeSlotMessage}>
              {studioSettingsNotice?.message}
            </Text>
            <View style={styles.deleteTimeSlotActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setStudioSettingsNotice(null)}
                style={({ pressed }) => [
                  styles.timeSlotNoticeOkButton,
                  pressed && { opacity: 0.82 },
                ]}
              >
                <Text style={styles.timeSlotNoticeOkText}>OK</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </DashboardNavigation>
  );
}

function StudioInput({
  editable,
  keyboardType,
  label,
  multiline = false,
  onChangeText,
  placeholder,
  value,
}: {
  editable: boolean;
  keyboardType?: "default" | "email-address" | "phone-pad";
  label: string;
  multiline?: boolean;
  onChangeText: (value: string) => void;
  placeholder?: string;
  value: string;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={ui.field}>
      <Text style={ui.fieldLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        editable={editable}
        autoCapitalize={keyboardType === "email-address" ? "none" : "sentences"}
        keyboardType={keyboardType}
        multiline={multiline}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor="#546174"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[ui.input, multiline && ui.addressInput, focused && ui.inputFocused]}
        value={value}
      />
    </View>
  );
}

function BusinessHoursInput({
  editable,
  endTime,
  onChangeEndTime,
  onChangeStartTime,
  startTime,
}: {
  editable: boolean;
  endTime: string;
  onChangeEndTime: (value: string) => void;
  onChangeStartTime: (value: string) => void;
  startTime: string;
}) {
  const { width, fontScale } = useWindowDimensions();
  const stackHours = width / fontScale < 300;
  return (
    <View style={[ui.field, ui.hours]}>
      <Text style={ui.fieldLabel}>Business Hours</Text>
      <View style={[ui.hoursRow, stackHours && ui.hoursStacked]}>
        <TextInput
          accessibilityLabel="Business opening time"
          editable={editable}
          onChangeText={onChangeStartTime}
          placeholder="8:00 AM"
          placeholderTextColor="#546174"
          style={[ui.input, ui.timeInput, stackHours && { flex: 0 }]}
          value={startTime}
        />
        <Text style={ui.timeSeparator}>to</Text>
        <TextInput
          accessibilityLabel="Business closing time"
          editable={editable}
          onChangeText={onChangeEndTime}
          placeholder="5:00 PM"
          placeholderTextColor="#546174"
          style={[ui.input, ui.timeInput, stackHours && { flex: 0 }]}
          value={endTime}
        />
      </View>
    </View>
  );
}

function normalizeStudioSettingsForComparison(settings: StudioSettings): ComparableStudioSettings {
  return {
    contactEmail: settings.contactEmail.trim(),
    contactPhone: settings.contactPhone.trim(),
    defaultShootLocation: settings.defaultShootLocation.trim(),
    studioAddress: settings.studioAddress.trim(),
    studioName: settings.studioName.trim(),
    workingEndTime: settings.workingEndTime,
    workingStartTime: settings.workingStartTime,
  };
}

function areStudioSettingsEqual(first: ComparableStudioSettings, second: ComparableStudioSettings) {
  return (
    first.contactEmail === second.contactEmail &&
    first.contactPhone === second.contactPhone &&
    first.defaultShootLocation === second.defaultShootLocation &&
    first.studioAddress === second.studioAddress &&
    first.studioName === second.studioName &&
    first.workingEndTime === second.workingEndTime &&
    first.workingStartTime === second.workingStartTime
  );
}

function CameraBadgeIcon() {
  return (
    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
      <Path
        d="M7.6 7.2L8.7 4.8C8.9 4.3 9.4 4 10 4H14C14.6 4 15.1 4.3 15.3 4.8L16.4 7.2H18.2C19.7 7.2 21 8.5 21 10V17.2C21 18.7 19.7 20 18.2 20H5.8C4.3 20 3 18.7 3 17.2V10C3 8.5 4.3 7.2 5.8 7.2H7.6Z"
        fill="#ffffff"
      />
      <Path
        d="M12 17C14.2 17 16 15.2 16 13C16 10.8 14.2 9 12 9C9.8 9 8 10.8 8 13C8 15.2 9.8 17 12 17Z"
        fill="#142C4C"
      />
      <Path
        d="M12 15.2C13.2 15.2 14.2 14.2 14.2 13C14.2 11.8 13.2 10.8 12 10.8C10.8 10.8 9.8 11.8 9.8 13C9.8 14.2 10.8 15.2 12 15.2Z"
        fill="#ffffff"
      />
    </Svg>
  );
}

function StudioSettingsNoticeIcon() {
  return (
    <Svg width={100} height={100} viewBox="0 0 100 100" fill="none">
      <Circle cx={50} cy={50} r={50} fill="#E5EEF9" />
      <Path
        d="M50 28V56"
        stroke="#142C4C"
        strokeLinecap="round"
        strokeWidth={7}
      />
      <Circle cx={50} cy={70} r={4.5} fill="#142C4C" />
    </Svg>
  );
}

function NoticeCloseIcon() {
  return (
    <Svg width={34} height={34} viewBox="0 0 34 34" fill="none">
      <Path d="M11 11L23 23M23 11L11 23" stroke="#142C4C" strokeLinecap="round" strokeWidth={2.4} />
    </Svg>
  );
}
