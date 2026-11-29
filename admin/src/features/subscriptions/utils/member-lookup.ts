/** Member lookup is by email address only (approved: no phone collection). */
export const MIN_LOOKUP_LENGTH = 3;

export function normalizeLookupQuery(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * Keeps the members whose email contains the query: the exact address first, then addresses that start with it, then
 * the rest in API order. The users API also matches display names; those rows are dropped so the lookup stays
 * email-only.
 */
export function rankEmailMatches<T extends { email: string }>(users: readonly T[], rawQuery: string): T[] {
  const query = normalizeLookupQuery(rawQuery);
  if (!query) return [];
  const rank = (email: string) => (email === query ? 0 : email.startsWith(query) ? 1 : 2);
  return users
    .map((user, index) => ({ user, index, email: user.email.toLowerCase() }))
    .filter((row) => row.email.includes(query))
    .sort((a, b) => rank(a.email) - rank(b.email) || a.index - b.index)
    .map((row) => row.user);
}
