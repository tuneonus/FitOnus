/** Password-reset OTP: exactly six digits. Always a string: leading zeros are significant. */
export const OTP_LENGTH = 6;
export const sanitizeOtp = (value: string): string => value.replace(/\D/g, '').slice(0, OTP_LENGTH);
export const isValidOtp = (value: string): boolean => /^\d{6}$/.test(value);
/** Mirrors the server's 60 second resend cooldown (the server enforces it; this only drives the UI). */
export const RESEND_COOLDOWN_SECONDS = 60;

export const isValidEmail = (email: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export function passwordStrength(password: string) {
  const checks = [
    { label: `At least ${PASSWORD_MIN_LENGTH} characters`, ok: password.length >= PASSWORD_MIN_LENGTH },
    { label: 'Add a number (optional)', ok: /\d/.test(password) },
    { label: 'Add an uppercase letter (optional)', ok: /[A-Z]/.test(password) },
  ];

  const score = checks.filter((c) => c.ok).length;
  return {
    checks,
    score,
    label: ['Too short', 'Okay', 'Good', 'Strong'][score],
  };
}

