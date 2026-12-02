/**
 * Masks an account number, showing only the last 4 digits (e.g. "••••••••1234" or "********1234").
 * If the input is shorter than 5 characters, masks all characters.
 */
export function maskAccountNumber(accountNumber?: string | null): string {
  if (!accountNumber) return '';
  const clean = accountNumber.trim();
  if (clean.length <= 4) {
    return '*'.repeat(clean.length);
  }
  const visible = clean.slice(-4);
  const maskedLength = clean.length - 4;
  return '*'.repeat(maskedLength) + visible;
}
