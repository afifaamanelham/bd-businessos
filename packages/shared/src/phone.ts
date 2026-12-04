/**
 * Bangladesh mobile numbers in E.164 look like +8801XXXXXXXXX.
 * People type them in many ways (017..., 8801..., with spaces).
 * This function turns those into one stored form, or returns null
 * when the number is not a valid BD mobile number.
 *
 * Accepted operator prefixes: 013–019.
 */
export function normalizeBdPhone(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  let digits = trimmed.replace(/[^\d]/g, '');
  if (digits.startsWith('880')) digits = digits.slice(3);
  else if (digits.startsWith('0')) digits = digits.slice(1);

  if (!/^1[3-9]\d{8}$/.test(digits)) return null;
  return `+880${digits}`;
}
