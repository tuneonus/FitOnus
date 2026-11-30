import React, { useRef, useState } from 'react';
import { View, Text, TextInput, StyleSheet, TouchableOpacity } from 'react-native';
import { Dumbbell, Sprout, Trophy } from 'lucide-react-native';
import { TextField } from '@/shared/components/ui/TextField';
import { useProfileSetupStore } from '../store/profileSetupStore';
import { experienceLevels, fitnessGoals, workoutPlaces } from '../constants/options';
import { useTheme } from '@/hooks/use-theme';
import { MeasurementInput, SetupChoice, SetupNote, SetupPill } from './OnboardingControls';
import { isValidBirthday } from '../utils/onboarding';

const twoDigits = (n: number) => (Number.isFinite(n) ? String(n).padStart(2, '0') : '');

function SectionTitle({ children, caption }: { children: string; caption?: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.sectionHead}>
      <Text style={[styles.sectionTitle, { color: colors.ink }]}>{children}</Text>
      {caption ? <Text style={[styles.caption, { color: colors.muted }]}>{caption}</Text> : null}
    </View>
  );
}

function BirthdayFields() {
  const { colors } = useTheme();
  const { dobDay, dobMonth, dobYear, update } = useProfileSetupStore();
  // Empty until the member types: never a placeholder birthday that could be submitted by accident.
  const [day, setDay] = useState(twoDigits(dobDay));
  const [month, setMonth] = useState(twoDigits(dobMonth));
  const [year, setYear] = useState(Number.isFinite(dobYear) ? String(dobYear) : '');
  const monthInput = useRef<React.ComponentRef<typeof TextInput>>(null);
  const yearInput = useRef<React.ComponentRef<typeof TextInput>>(null);
  const complete = day.length > 0 && month.length > 0 && year.length === 4;
  const valid = isValidBirthday(dobDay, dobMonth, dobYear);
  const fields = [
    {
      label: 'Day',
      placeholder: 'DD',
      value: day,
      length: 2,
      ref: undefined,
      change: (text: string) => {
        setDay(text);
        update({ dobDay: text ? Number(text) : NaN });
        if (text.length === 2) monthInput.current?.focus();
      },
    },
    {
      label: 'Month',
      placeholder: 'MM',
      value: month,
      length: 2,
      ref: monthInput,
      change: (text: string) => {
        setMonth(text);
        update({ dobMonth: text ? Number(text) : NaN });
        if (text.length === 2) yearInput.current?.focus();
      },
    },
    {
      label: 'Year',
      placeholder: 'YYYY',
      value: year,
      length: 4,
      ref: yearInput,
      change: (text: string) => {
        setYear(text);
        update({ dobYear: text ? Number(text) : NaN });
      },
    },
  ];
  return (
    <View style={styles.stack}>
      <SectionTitle caption="Age adjusts your calorie needs. It isn’t shown to other members.">
        Date of birth
      </SectionTitle>
      <View style={styles.dateRow}>
        {fields.map((field) => (
          <View key={field.label} style={[styles.dateField, field.label === 'Year' && { flex: 1.4 }]}>
            <Text style={[styles.inputLabel, { color: colors.muted }]}>{field.label}</Text>
            <TextInput
              ref={field.ref}
              accessibilityLabel={`Birth ${field.label.toLowerCase()}`}
              value={field.value}
              placeholder={field.placeholder}
              placeholderTextColor={colors.muted}
              keyboardType="number-pad"
              maxLength={field.length}
              selectTextOnFocus
              onChangeText={(text) => field.change(text.replace(/\D/g, ''))}
              style={[
                styles.dateInput,
                {
                  backgroundColor: colors.surface,
                  borderColor: complete && !valid ? colors.bad : colors.line,
                  color: colors.ink,
                },
              ]}
            />
          </View>
        ))}
      </View>
      {complete && !valid && (
        <Text accessibilityLiveRegion="polite" style={[styles.caption, { color: colors.bad }]}>
          Enter a real date in the past.
        </Text>
      )}
    </View>
  );
}

/** Screen 1 of 3: name, date of birth and sex. */
export function AboutYouStep() {
  const { colors } = useTheme();
  const { name, sex, update } = useProfileSetupStore();
  return (
    <View style={styles.screen}>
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
      <BirthdayFields />
      <View style={styles.stack}>
        <SectionTitle caption="Used for calorie estimates. Choose what you’re comfortable sharing.">
          Sex
        </SectionTitle>
        <View style={styles.wrap}>
          {(
            [
              ['male', 'Male'],
              ['female', 'Female'],
              ['unspecified', 'Prefer not to say'],
            ] as const
          ).map(([value, label]) => (
            <SetupPill
              key={value}
              label={label}
              selected={sex === value}
              multi={false}
              onPress={() => update({ sex: value })}
            />
          ))}
        </View>
        {sex === 'unspecified' && (
          <Text style={[styles.caption, { color: colors.muted }]}>
            We’ll use an average of both estimates.
          </Text>
        )}
      </View>
    </View>
  );
}

/** Screen 2 of 3: height, weight and the main goal. Together these set the daily calorie and protein targets. */
export function BodyGoalStep() {
  const { heightCm, weightKg, goal, update } = useProfileSetupStore();
  return (
    <View style={styles.screen}>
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
        <SectionTitle caption="Pick the one that matters most right now. You can change it later.">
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

/** Screen 3 of 3 (skippable): experience, where they train and how many days a week. */
export function TrainingStep() {
  const { colors } = useTheme();
  const { experience, place, daysPerWeek, update } = useProfileSetupStore();
  const icons = [Sprout, Dumbbell, Trophy];
  return (
    <View style={styles.screen}>
      <View style={styles.stack}>
        <SectionTitle>Experience</SectionTitle>
        {experienceLevels.map((level, index) => (
          <SetupChoice
            key={level.value}
            title={level.label}
            description={level.description}
            icon={icons[index]}
            selected={experience === level.value}
            onPress={() => update({ experience: level.value })}
          />
        ))}
      </View>
      <View style={styles.stack}>
        <SectionTitle>Where you train</SectionTitle>
        <View style={styles.wrap}>
          {workoutPlaces.map((item) => (
            <SetupPill
              key={item.value}
              label={item.label}
              selected={place === item.value}
              multi={false}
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
      <SetupNote>Equipment, session length and food preferences can wait. We’ll ask when they matter.</SetupNote>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { gap: 24 },
  stack: { gap: 10 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  sectionHead: { gap: 4 },
  sectionTitle: { fontSize: 16, fontWeight: '700', letterSpacing: -0.3 },
  caption: { fontSize: 12.5, lineHeight: 19 },
  measureRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  // Side by side on wide screens, stacked on phones (each needs ~210pt for −, value, +).
  measureCell: { flexGrow: 1, flexBasis: 230 },
  dateRow: { flexDirection: 'row', gap: 10 },
  dateField: { flex: 1, gap: 8 },
  inputLabel: { fontSize: 12, fontWeight: '600' },
  dateInput: {
    minHeight: 58,
    paddingHorizontal: 6,
    paddingVertical: 10,
    borderRadius: 18,
    borderWidth: 1.5,
    fontSize: 22,
    fontWeight: '600',
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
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
