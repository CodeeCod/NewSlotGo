/** Normalize Russian phone numbers to E.164. International numbers are preserved. */
export function normalizePhone(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  if (!/^[+\\d\\s().-]+$/.test(raw)) return null;
  let digits = raw.replace(/\\D/g, '');
  if (raw.startsWith('+')) {
    if (digits.length < 10 || digits.length > 15 || digits.startsWith('0')) return null;
    return '+' + digits;
  }
  if (digits.length === 11 && digits.startsWith('8')) digits = '7' + digits.slice(1);
  else if (digits.length === 10 && !digits.startsWith('8')) digits = '7' + digits;
  if (digits.length !== 11 || !digits.startsWith('7')) return null;
  return '+' + digits;
}
export function isValidPhone(value: string): boolean {
  return normalizePhone(value) !== null;
}
