/**
 * Avatar initials shared by every table, modal and menu that renders a person.
 *
 * Two or more words give the first letter of the first and last word ("Asha Rao" -> "AR");
 * a single word gives its first two letters. The email is the fallback when there is no
 * usable display name, and `fallback` is used when neither has a letter or digit. Only
 * letters, combining marks and digits count, so a name such as "(Test) User" never renders punctuation.
 */
export function getInitials(
  displayName?: string | null,
  email?: string | null,
  fallback = 'AD',
): string {
  const fromName = initialsFromText(displayName);
  if (fromName) return fromName;

  // An email has no word breaks worth splitting on, so use its local part's first two characters.
  const local = (email ?? '').split('@')[0] ?? '';
  const fromEmail = Array.from(local.replace(/[^\p{L}\p{M}\p{N}]/gu, '')).slice(0, 2).join('').toUpperCase();
  return fromEmail || fallback;
}

function initialsFromText(text?: string | null): string {
  const words = (text ?? '')
    .split(/\s+/)
    .map((word) => word.replace(/[^\p{L}\p{M}\p{N}]/gu, ''))
    .filter(Boolean);

  if (words.length === 0) return '';
  if (words.length === 1) return Array.from(words[0]).slice(0, 2).join('').toUpperCase();

  const first = Array.from(words[0])[0];
  const last = Array.from(words[words.length - 1])[0];
  return `${first}${last}`.toUpperCase();
}
