import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import {
  CalendarDays,
  ChevronDown,
  Dumbbell,
  Sprout,
  Trophy,
  type LucideIcon,
} from 'lucide-react-native';
import { BottomSheet } from '@/shared/components/ui/BottomSheet';
import { Button } from '@/shared/components/ui/Button';
import { SegmentedControl } from '@/shared/components/ui/SegmentedControl';
import { TextField } from '@/shared/components/ui/TextField';
import { useProfileSetupStore, type ProfileSetup } from '../store/profileSetupStore';
import { experienceLevels, fitnessGoals, workoutPlaces } from '../constants/options';
import { useTheme } from '@/hooks/use-theme';
import { MeasurementInput, SetupPill } from './OnboardingControls';
import { bodyGoalStartingValues, isValidBirthday } from '../utils/onboarding';
import { formatBirthday, type CalendarDate } from '../utils/birthday-calendar';
import { BirthdayCalendar } from './BirthdayCalendar';

function SectionTitle({ children, caption }: { children: string; caption?: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.sectionHead}>
      <Text style={[styles.sectionTitle, { color: colors.ink }]}>{children}</Text>
      {caption ? <Text style={[styles.caption, { color: colors.muted }]}>{caption}</Text> : null}
    </View>
  );
}

function BirthdayField() {
  const { colors } = useTheme();
  const { dobDay, dobMonth, dobYear, update } = useProfileSetupStore();
  const value = isValidBirthday(dobDay, dobMonth, dobYear) ? { year: dobYear, month: dobMonth, day: dobDay } : null;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<CalendarDate | null>(value);
  const close = () => setOpen(false);
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: colors.ink }]}>Date of birth</Text>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={value ? `Date of birth, ${formatBirthday(value)}. Change` : 'Select your date of birth'}
        activeOpacity={0.75}
        onPress={() => {
          setDraft(value);
          setOpen(true);
        }}
        style={[styles.pickerField, { backgroundColor: colors.surface, borderColor: colors.line }]}
      >
        <CalendarDays size={20} color={colors.accentStrong} />
        <Text style={[styles.pickerText, { color: value ? colors.ink : colors.muted }]}>
          {value ? formatBirthday(value) : 'Select your date of birth'}
        </Text>
        <ChevronDown size={18} color={colors.muted} />
      </TouchableOpacity>
      <BottomSheet
        open={open}
        onClose={close}
        title="Date of birth"
        description="Age adjusts your calorie needs. It isn’t shown to other members."
        footer={
          <Button
            title={draft ? `Use ${formatBirthday(draft)}` : 'Pick a day'}
            fullWidth
            disabled={!draft}
            onPress={() => {
              if (draft) update({ dobYear: draft.year, dobMonth: draft.month, dobDay: draft.day });
              close();
            }}
          />
        }
      >
        {open && <BirthdayCalendar value={draft} onChange={setDraft} />}
      </BottomSheet>
    </View>
  );
}

/** Screen 1 of 3: name, date of birth and gender (stored as `sex`). Sized to fit one phone screen without scrolling. */
export function AboutYouStep() {
  const { colors } = useTheme();
  const { name, sex, update } = useProfileSetupStore();
  return (
    <View style={styles.compactScreen}>
      <TextField
        accessibilityLabel="Your name"
        label="Your name"
        value={name}
        onChangeText={(value) => update({ name: value })}
        placeholder="What should your coach call you?"
        autoComplete="given-name"
        autoCapitalize="words"
        maxLength={80}
        returnKeyType="done"
      />
      <BirthdayField />
      <View style={styles.field}>
        <Text style={[styles.fieldLabel, { color: colors.ink }]}>Gender</Text>
        <SegmentedControl<ProfileSetup['sex']>
          options={[
            { value: 'male', label: 'Male' },
            { value: 'female', label: 'Female' },
            { value: 'unspecified', label: 'Prefer not' },
          ]}
          value={sex}
          onChange={(value) => update({ sex: value })}
        />
        <Text style={[styles.caption, { color: colors.muted }]}>
          {sex === 'unspecified'
            ? 'We’ll use an average of both calorie estimates.'
            : 'Only used for calorie estimates.'}
        </Text>
      </View>
    </View>
  );
}

/** Screen 2 of 3: height, weight and the main goal. Together these set the daily calorie and protein targets. */
export function BodyGoalStep() {
  const { sex, goal, update } = useProfileSetupStore();
  // Start the steppers at the member's saved values, or typical ones for their gender (computed once on entry).
  const heightCm = useProfileSetupStore((s) => s.heightCm);
  const weightKg = useProfileSetupStore((s) => s.weightKg);
  useEffect(() => {
    const { heightCm: h, weightKg: w } = useProfileSetupStore.getState();
    const start = bodyGoalStartingValues({ sex, heightCm: h, weightKg: w });
    if (start.heightCm !== h || start.weightKg !== w) update(start);
    // Only on entry: afterwards the member's own edits (including clearing a field) are kept.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <View style={styles.compactScreen}>
      <View style={styles.measureRow}>
        <View style={styles.measureCell}>
          <MeasurementInput
            compact
            value={heightCm}
            onChange={(next) => update({ heightCm: next })}
            label="Height"
            unit="cm"
            min={120}
            max={230}
          />
        </View>
        <View style={styles.measureCell}>
          <MeasurementInput
            compact
            value={weightKg}
            onChange={(next) => update({ weightKg: next })}
            label="Weight"
            unit="kg"
            min={35}
            max={220}
            step={0.5}
          />
        </View>
      </View>
      <View style={styles.stack}>
        <SectionTitle caption="You can change it later.">
          Main goal
        </SectionTitle>
        <View style={styles.wrap}>
          {fitnessGoals.map((item) => (
            <SetupPill
              key={item.value}
              label={item.label}
              selected={goal === item.value}
              multi={false}
              onPress={() => update({ goal: item.value })}
            />
          ))}
        </View>
      </View>
    </View>
  );
}

/** A compact selectable tile (icon over label) for one row of choices. */
function ChoiceTile({
  icon: Icon,
  title,
  caption,
  selected,
  onPress,
}: {
  icon: LucideIcon;
  title: string;
  caption?: string | undefined;
  selected: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <TouchableOpacity
      accessibilityRole="radio"
      accessibilityLabel={caption ? `${title}, ${caption}` : title}
      accessibilityState={{ checked: selected }}
      activeOpacity={0.75}
      onPress={onPress}
      style={[
        styles.tile,
        {
          backgroundColor: selected ? colors.primaryLight : colors.surface,
          borderColor: selected ? colors.accentStrong : colors.line,
        },
      ]}
    >
      <View style={[styles.tileIcon, { backgroundColor: selected ? colors.accent : colors.surface2 }]}>
        <Icon size={18} color={selected ? colors.accentInk : colors.muted} strokeWidth={1.9} />
      </View>
      <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.tileTitle, { color: colors.ink }]}>
        {title}
      </Text>
      {caption ? (
        <Text numberOfLines={1} style={[styles.tileCaption, { color: colors.muted }]}>
          {caption}
        </Text>
      ) : null}
    </TouchableOpacity>
  );
}

// Short forms of the experience descriptions, sized for a three-across row.
const experienceCaptions: Record<string, string> = {
  beginner: 'New or returning',
  intermediate: '1–3 years',
  advanced: '3+ years',
};
const experienceIcons: Record<string, LucideIcon> = {
  beginner: Sprout,
  intermediate: Dumbbell,
  advanced: Trophy,
};

/** Screen 3 of 3 (skippable): experience, where they train and how many days a week. */
export function TrainingStep() {
  const { colors } = useTheme();
  const { experience, place, daysPerWeek, update } = useProfileSetupStore();
  return (
    <View style={styles.compactScreen}>
      <View style={styles.stack}>
        <SectionTitle>Experience</SectionTitle>
        <View style={styles.tileRow}>
          {experienceLevels.map((level) => (
            <ChoiceTile
              key={level.value}
              icon={experienceIcons[level.value]!}
              title={level.label}
              caption={experienceCaptions[level.value]}
              selected={experience === level.value}
              onPress={() => update({ experience: level.value })}
            />
          ))}
        </View>
      </View>
      <View style={styles.stack}>
        <SectionTitle>Where you train</SectionTitle>
        <View style={styles.tileRow}>
          {workoutPlaces.map((item) => (
            <ChoiceTile
              key={item.value}
              icon={item.icon}
              title={item.label}
              selected={place === item.value}
              onPress={() => update({ place: item.value })}
            />
          ))}
        </View>
      </View>
      <View style={styles.stack}>
        <SectionTitle>Days per week</SectionTitle>
        <View style={styles.daysRow}>
          {Array.from({ length: 7 }, (_, index) => index + 1).map((day) => (
            <TouchableOpacity
              key={day}
              accessibilityRole="radio"
              accessibilityLabel={`${day} ${day === 1 ? 'day' : 'days'} per week`}
              accessibilityState={{ checked: daysPerWeek === day }}
              onPress={() => update({ daysPerWeek: day })}
              style={[
                styles.dayButton,
                {
                  backgroundColor: daysPerWeek === day ? colors.accent : colors.surface,
                  borderColor: daysPerWeek === day ? colors.accentStrong : colors.line,
                },
              ]}
            >
              <Text style={[styles.dayValue, { color: daysPerWeek === day ? colors.accentInk : colors.ink }]}>
                {day}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 10 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  sectionHead: { gap: 4 },
  sectionTitle: { fontSize: 16, fontWeight: '700', letterSpacing: -0.3 },
  caption: { fontSize: 12.5, lineHeight: 19 },
  measureRow: { flexDirection: 'row', gap: 12 },
  measureCell: { flex: 1 },
  tileRow: { flexDirection: 'row', gap: 8 },
  tile: {
    flex: 1,
    alignItems: 'center',
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderRadius: 18,
    borderWidth: 1.5,
  },
  tileIcon: { width: 34, height: 34, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  tileTitle: { fontSize: 13, fontWeight: '700', letterSpacing: -0.2 },
  tileCaption: { fontSize: 11, lineHeight: 14 },
  compactScreen: { gap: 18 },
  field: { gap: 8 },
  // Matches the shared TextField label and input box.
  fieldLabel: { fontSize: 13, fontWeight: '600', letterSpacing: -0.1 },
  pickerField: {
    minHeight: 54,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    borderRadius: 16,
    borderWidth: 1.5,
  },
  pickerText: { flex: 1, fontSize: 16, fontWeight: '500' },
  daysRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  dayButton: {
    flex: 1,
    minWidth: 40,
    minHeight: 48,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayValue: { fontSize: 16, fontWeight: '700' },
});
