import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { useTheme } from '@/hooks/use-theme';
import {
  EARLIEST_BIRTH_YEAR,
  MONTH_NAMES,
  WEEKDAY_INITIALS,
  isSelectableBirthday,
  monthGrid,
  shiftMonth,
  todayDate,
  type CalendarDate,
} from '../utils/birthday-calendar';

type Mode = 'years' | 'months' | 'days';

const YEARS_PER_PAGE = 12;
const pageStart = (year: number) => year - ((year - EARLIEST_BIRTH_YEAR) % YEARS_PER_PAGE);

/**
 * Calendar for a date of birth. With nothing chosen it opens on years (birthdays are decades back), then months,
 * then days; with a date chosen it opens on that month. Days after today and before 1920 cannot be picked.
 */
export function BirthdayCalendar({
  value,
  onChange,
}: {
  value: CalendarDate | null;
  onChange: (date: CalendarDate) => void;
}) {
  const { colors } = useTheme();
  const today = todayDate();
  const [mode, setMode] = useState<Mode>(value ? 'days' : 'years');
  const [view, setView] = useState(() =>
    value ? { year: value.year, month: value.month } : { year: today.year - 25, month: 1 },
  );
  const [yearPage, setYearPage] = useState(() => pageStart(value?.year ?? today.year - 25));

  const lastPage = pageStart(today.year);
  const canPrev =
    mode === 'years'
      ? yearPage > EARLIEST_BIRTH_YEAR
      : mode === 'months'
        ? view.year > EARLIEST_BIRTH_YEAR
        : view.year * 12 + view.month > EARLIEST_BIRTH_YEAR * 12 + 1;
  const canNext =
    mode === 'years'
      ? yearPage < lastPage
      : mode === 'months'
        ? view.year < today.year
        : view.year * 12 + view.month < today.year * 12 + today.month;

  const step = (direction: -1 | 1) => {
    if (mode === 'years') setYearPage((page) => page + direction * YEARS_PER_PAGE);
    else if (mode === 'months') setView((v) => ({ ...v, year: v.year + direction }));
    else setView((v) => shiftMonth(v, direction, today));
  };

  const title =
    mode === 'years'
      ? `${yearPage} – ${Math.min(yearPage + YEARS_PER_PAGE - 1, today.year)}`
      : mode === 'months'
        ? String(view.year)
        : `${MONTH_NAMES[view.month - 1]} ${view.year}`;

  const cell = (selected: boolean, disabled: boolean) => [
    styles.cell,
    {
      backgroundColor: selected ? colors.accent : 'transparent',
      borderColor: selected ? colors.accentStrong : 'transparent',
      opacity: disabled ? 0.3 : 1,
    },
  ];
  const cellText = (selected: boolean) => [
    styles.cellText,
    { color: selected ? colors.accentInk : colors.ink },
  ];

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Previous"
          disabled={!canPrev}
          onPress={() => step(-1)}
          style={[styles.nav, { backgroundColor: colors.surface2, opacity: canPrev ? 1 : 0.35 }]}
        >
          <ChevronLeft size={20} color={colors.ink} />
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`${title}. Change ${mode === 'days' ? 'month and year' : 'year'}`}
          disabled={mode === 'years'}
          onPress={() => {
            if (mode === 'months') setYearPage(pageStart(view.year));
            setMode(mode === 'days' ? 'months' : 'years');
          }}
          style={styles.titleButton}
        >
          <Text style={[styles.title, { color: colors.ink }]}>{title}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Next"
          disabled={!canNext}
          onPress={() => step(1)}
          style={[styles.nav, { backgroundColor: colors.surface2, opacity: canNext ? 1 : 0.35 }]}
        >
          <ChevronRight size={20} color={colors.ink} />
        </TouchableOpacity>
      </View>

      {mode === 'years' && (
        <View style={styles.grid}>
          {Array.from({ length: YEARS_PER_PAGE }, (_, i) => yearPage + i).map((year) => {
            const disabled = year > today.year;
            const selected = value?.year === year;
            return (
              <TouchableOpacity
                key={year}
                accessibilityRole="button"
                accessibilityState={{ selected, disabled }}
                disabled={disabled}
                onPress={() => {
                  setView((v) => ({ year, month: year === today.year ? Math.min(v.month, today.month) : v.month }));
                  setMode('months');
                }}
                style={[cell(selected, disabled), styles.wide]}
              >
                <Text style={cellText(selected)}>{year}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      )}

      {mode === 'months' && (
        <View style={styles.grid}>
          {MONTH_NAMES.map((name, i) => {
            const month = i + 1;
            const disabled = view.year === today.year && month > today.month;
            const selected = value?.year === view.year && value.month === month;
            return (
              <TouchableOpacity
                key={name}
                accessibilityRole="button"
                accessibilityLabel={`${name} ${view.year}`}
                accessibilityState={{ selected, disabled }}
                disabled={disabled}
                onPress={() => {
                  setView({ year: view.year, month });
                  setMode('days');
                }}
                style={[cell(selected, disabled), styles.wide]}
              >
                <Text style={cellText(selected)}>{name.slice(0, 3)}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      )}

      {mode === 'days' && (
        <View>
          <View style={styles.week}>
            {WEEKDAY_INITIALS.map((initial, i) => (
              <Text key={i} style={[styles.weekday, { color: colors.muted }]}>
                {initial}
              </Text>
            ))}
          </View>
          {monthGrid(view.year, view.month).map((row, r) => (
            <View key={r} style={styles.week}>
              {row.map((day, c) => {
                if (day === null) return <View key={c} style={styles.cell} />;
                const date = { year: view.year, month: view.month, day };
                const disabled = !isSelectableBirthday(date, today);
                const selected =
                  value?.year === date.year && value.month === date.month && value.day === day;
                return (
                  <TouchableOpacity
                    key={c}
                    accessibilityRole="button"
                    accessibilityLabel={`${day} ${MONTH_NAMES[view.month - 1]} ${view.year}`}
                    accessibilityState={{ selected, disabled }}
                    disabled={disabled}
                    onPress={() => onChange(date)}
                    style={cell(selected, disabled)}
                  >
                    <Text style={cellText(selected)}>{day}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: 12 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  nav: { width: 44, height: 44, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  titleButton: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 16, fontWeight: '700', letterSpacing: -0.3 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 8 },
  wide: { flexBasis: '33.33%', flexGrow: 0 },
  week: { flexDirection: 'row' },
  weekday: { flex: 1, textAlign: 'center', fontSize: 12, fontWeight: '600', paddingVertical: 4 },
  cell: {
    flex: 1,
    minHeight: 44,
    borderRadius: 14,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cellText: { fontSize: 15, fontWeight: '600', fontVariant: ['tabular-nums'] },
});
