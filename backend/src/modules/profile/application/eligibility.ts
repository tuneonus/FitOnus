import { AppError } from '../../../shared/errors/app-error.js';
import { assessDateOfBirth, EARLIEST_DATE_OF_BIRTH } from '../domain/age-eligibility.js';

/**
 * Throws unless `dateOfBirth` is a real YYYY-MM-DD date between 1920 and today belonging to someone at least
 * `minimumAge` years old. Every path that stores a member's date of birth calls this first.
 */
export function assertEligibleDateOfBirth(dateOfBirth: string, minimumAge: number, today: Date = new Date()): void {
  const result = assessDateOfBirth(dateOfBirth, minimumAge, today);
  if (result.ok) return;
  if (result.reason === 'below_minimum_age') {
    throw new AppError(
      'unprocessable',
      'AGE_NOT_ELIGIBLE',
      `You must be at least ${minimumAge} years old to use this app.`,
      { minimumAge },
    );
  }
  throw new AppError(
    'validation',
    'VALIDATION_FAILED',
    result.reason === 'invalid'
      ? 'Date of birth must be a real calendar date (YYYY-MM-DD).'
      : `Date of birth must be between ${EARLIEST_DATE_OF_BIRTH} and today.`,
    { field: 'dateOfBirth' },
  );
}
