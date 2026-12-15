/**
 * Escapes HTML special characters to neutralize injection in emails and rendered fragments.
 */
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\//g, '&#x2F;');
}

/**
 * Strips potentially dangerous HTML tags/attributes from arbitrary message text
 * and encodes all entities cleanly while preserving line breaks as `<br />`.
 */
export function sanitizePlainTextToSafeHtml(
  input: string | null | undefined,
): string {
  if (!input || typeof input !== 'string') {
    return '';
  }

  const trimmed = input.trim();
  if (!trimmed) {
    return '';
  }

  return escapeHtml(trimmed).replace(/\r?\n/g, '<br />');
}
