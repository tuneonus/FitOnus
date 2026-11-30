/** Calendar maths for the date-of-birth picker. Months are 1-12 throughout, like the profile store. */

export const EARLIEST_BIRTH_YEAR = 1920;

export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export const WEEKDAY_INITIALS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const;

export interface CalendarDate {
  year: number;
  month: number;
  day: number;
}

export const daysInMonth = (year: number, month: number) => new Date(year, month, 0).getDate();

/** The month as week rows of 7 cells (Sunday first); null cells pad before the 1st and after the last day. */
export function monthGrid(year: number, month: number): (number | null)[][] {
  const leading = new Date(year, month - 1, 1).getDay();
  const cells: (number | null)[] = [
    ...Array.from({ length: leading }, () => null),
    ...Array.from({ length: daysInMonth(year, month) }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, row) => cells.slice(row * 7, row * 7 + 7));
}

const key = (d: CalendarDate) => d.year * 10_000 + d.month * 100 + d.day;

export function todayDate(now: Date = new Date()): CalendarDate {
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

/** A birthday can be any day from 1 Jan 1920 up to and including today. Age policy is the server's to check. */
export function isSelectableBirthday(date: CalendarDate, today: CalendarDate = todayDate()): boolean {
  return date.year >= EARLIEST_BIRTH_YEAR && key(date) <= key(today);
}

/** Years offered, newest first. */
export function birthYears(today: CalendarDate = todayDate()): number[] {
  return Array.from({ length: today.year - EARLIEST_BIRTH_YEAR + 1 }, (_, i) => today.year - i);
}

/** Moves the visible month by `delta`, staying within January 1920 and the current month. */
export function shiftMonth(
  view: { year: number; month: number },
  delta: number,
  today: CalendarDate = todayDate(),
): { year: number; month: number } {
  const index = view.year * 12 + (view.month - 1) + delta;
  const min = EARLIEST_BIRTH_YEAR * 12;
  const max = today.year * 12 + (today.month - 1);
  const clamped = Math.min(max, Math.max(min, index));
  return { year: Math.floor(clamped / 12), month: (clamped % 12) + 1 };
}

/** "14 March 1997", independent of the device's Intl support. */
export function formatBirthday(date: CalendarDate): string {
  return `${date.day} ${MONTH_NAMES[date.month - 1]} ${date.year}`;
}
