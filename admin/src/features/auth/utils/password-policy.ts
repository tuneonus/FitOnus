/**
 * Password-change rules and the advisory strength meter for the account & security modal.
 *
 * The backend enforces only an 8-character minimum (see backend/docs/authentication.md), so the
 * three checks below are the only things that can block a submit. The strength score is guidance
 * for the admin and never gates the form.
 */

export const MIN_PASSWORD_LENGTH = 8;

export interface PasswordChangeInput {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export interface PasswordChangeChecks {
  isMinLength: boolean;
  isDifferentFromCurrent: boolean;
  isMatching: boolean;
  /** True when every check passes and the current password is filled in. */
  isValid: boolean;
}

export function checkPasswordChange(input: PasswordChangeInput): PasswordChangeChecks {
  const { currentPassword, newPassword, confirmPassword } = input;

  const isMinLength = newPassword.length >= MIN_PASSWORD_LENGTH;
  const isDifferentFromCurrent =
    newPassword.length > 0 && currentPassword.length > 0 && newPassword !== currentPassword;
  const isMatching = newPassword.length > 0 && newPassword === confirmPassword;

  return {
    isMinLength,
    isDifferentFromCurrent,
    isMatching,
    isValid:
      currentPassword.trim().length > 0 && isMinLength && isDifferentFromCurrent && isMatching,
  };
}

export type PasswordStrengthLevel = 0 | 1 | 2 | 3;

export interface PasswordStrength {
  level: PasswordStrengthLevel;
  label: 'Too short' | 'Weak' | 'Good' | 'Strong';
}

const STRENGTH_LABELS: Record<PasswordStrengthLevel, PasswordStrength['label']> = {
  0: 'Too short',
  1: 'Weak',
  2: 'Good',
  3: 'Strong',
};

function countCharacterClasses(password: string): number {
  return [/\p{Ll}/u, /\p{Lu}/u, /\p{N}/u, /[^\p{L}\p{N}]/u].filter((re) => re.test(password))
    .length;
}

/**
 * Scores a password 0-3. Length matters most; character variety lifts a short password to "Good"
 * and a long, varied one to "Strong". A password that repeats one character stays "Weak".
 */
export function scorePasswordStrength(password: string): PasswordStrength {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { level: 0, label: STRENGTH_LABELS[0] };
  }

  const distinctCharacters = new Set(password).size;
  if (distinctCharacters <= 2) {
    return { level: 1, label: STRENGTH_LABELS[1] };
  }

  const classes = countCharacterClasses(password);
  let level: PasswordStrengthLevel = 1;
  if (password.length >= 12 || classes >= 3) level = 2;
  if ((password.length >= 12 && classes >= 3) || password.length >= 16) level = 3;

  return { level, label: STRENGTH_LABELS[level] };
}
