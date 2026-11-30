/**
 * Member age eligibility. The minimum age is a deployment policy (MEMBER_MIN_AGE: 18 for DEV/internal testing,
 * stated explicitly in production); the earliest date matches the user_profiles_dob_valid CHECK so a date this
 * accepts never reaches the database as a constraint violation.
 */
export const EARLIEST_DATE_OF_BIRTH = '1920-01-01';

export type DateOfBirthAssessment =
  | { ok: true; age: number }
  | { ok: false; reason: 'invalid' | 'out_of_range' | 'below_minimum_age' };

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whole years between a calendar date (YYYY-MM-DD) and `today`, in UTC so the server's zone never shifts it. */
export function wholeYearsBetween(year: number, month: number, day: number, today: Date): number {
  let age = today.getUTCFullYear() - year;
  const monthDiff = today.getUTCMonth() + 1 - month;
  if (monthDiff < 0 || (monthDiff === 0 && today.getUTCDate() < day)) age--;
  return age;
}

/** Validates a YYYY-MM-DD date of birth: a real calendar date, not before 1920, and at least `minimumAge` years ago. */
export function assessDateOfBirth(dateOfBirth: string, minimumAge: number, today: Date = new Date()): DateOfBirthAssessment {
  const match = DATE.exec(dateOfBirth);
  if (!match) return { ok: false, reason: 'invalid' };
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return { ok: false, reason: 'invalid' };
  }
  if (dateOfBirth < EARLIEST_DATE_OF_BIRTH || date.getTime() > today.getTime()) {
    return { ok: false, reason: 'out_of_range' };
  }
  const age = wholeYearsBetween(year, month, day, today);
  return age >= minimumAge ? { ok: true, age } : { ok: false, reason: 'below_minimum_age' };
}
