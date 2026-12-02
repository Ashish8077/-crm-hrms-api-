/**
 * Utilities for safe RFC-4180 CSV export with Spreadsheet Formula Injection prevention.
 */

const FORMULA_INJECTION_PREFIX_REGEX = /^[=+\-@\t\r]/;

export function sanitizeCsvValue(val: unknown): string {
  if (val === null || val === undefined) return '';

  let str: string;
  if (
    typeof val === 'string' ||
    typeof val === 'number' ||
    typeof val === 'boolean' ||
    typeof val === 'bigint'
  ) {
    str = String(val);
  } else if (val instanceof Date) {
    str = val.toISOString();
  } else if (Array.isArray(val)) {
    str = val.map((item) => String(item ?? '')).join(', ');
  } else if (
    typeof val === 'object' &&
    'toHexString' in val &&
    typeof (val as { toHexString?: unknown }).toHexString === 'function'
  ) {
    str = (val as { toHexString(): string }).toHexString();
  } else if (
    typeof val === 'object' &&
    typeof (val as { toString?: unknown }).toString === 'function' &&
    (val as { toString(): string }).toString() !== '[object Object]'
  ) {
    str = (val as { toString(): string }).toString();
  } else {
    str = JSON.stringify(val) ?? '';
  }

  // Normalize line breaks inside cells so rows don't break structure
  str = str.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Neutralize Excel/Google Sheets/Calc formula execution prefixes
  if (FORMULA_INJECTION_PREFIX_REGEX.test(str)) {
    str = `'${str}`;
  }

  return str;
}

export function escapeCsvCell(sanitized: string): string {
  return `"${sanitized.replace(/"/g, '""')}"`;
}

export function buildCsvDocument(
  headers: Array<{ key: string; label: string }>,
  rows: Array<Record<string, unknown>>,
): string {
  const headerLine = headers
    .map((h) => escapeCsvCell(sanitizeCsvValue(h.label)))
    .join(',');
  const dataLines = rows.map((row) =>
    headers.map((h) => escapeCsvCell(sanitizeCsvValue(row[h.key]))).join(','),
  );
  // Prepend UTF-8 BOM for proper Excel UTF-8 rendering
  return '\uFEFF' + [headerLine, ...dataLines].join('\r\n') + '\r\n';
}
