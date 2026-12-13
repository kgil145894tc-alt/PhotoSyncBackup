export const clientImportColumns = ['email', 'full_name', 'phone', 'username'] as const;
export const clientImportRowLimit = 200;
export const clientImportFileLimit = 5 * 1024 * 1024;

type ClientImportValues = Record<(typeof clientImportColumns)[number], string>;
type SourceRow = { cells: unknown[]; rowNumber: number; reason?: string };
export type ClientImportRow = { rowNumber: number; values: ClientImportValues };
export type ClientImportResult = {
  rowNumber: number;
  status: 'imported' | 'updated' | 'skipped' | 'failed';
  reason: string | null;
};
export type PreparedClientImport = { rows: ClientImportRow[]; rejected: ClientImportResult[] };

export function parseClientImportCsv(csv: string): SourceRow[] {
  const rows: SourceRow[] = [];
  const input = csv.replace(/^\uFEFF/, '');
  let cells: string[] = [];
  let value = '';
  let state: 'plain' | 'quoted' | 'closed' | 'invalid' = 'plain';
  let line = 1;
  let rowNumber = 1;

  function pushRow(reason?: string) {
    rows.push({ cells: [...cells, value], rowNumber, reason });
    if (rows.length > clientImportRowLimit + 1) {
      throw new Error('This file contains more than 200 client rows. Split it into smaller files.');
    }
    cells = [];
    value = '';
    state = 'plain';
  }

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (char === '\r' || char === '\n') {
      if (char === '\r' && input[index + 1] === '\n') index += 1;
      line += 1;
      if (state === 'quoted') {
        value += '\n';
      } else {
        pushRow(state === 'invalid' ? 'Malformed CSV quoting.' : undefined);
        rowNumber = line;
      }
      continue;
    }
    if (state === 'invalid') continue;
    if (state === 'quoted') {
      if (char === '"' && input[index + 1] === '"') {
        value += '"';
        index += 1;
      } else if (char === '"') {
        state = 'closed';
      } else {
        value += char;
      }
    } else if (char === ',') {
      cells.push(value);
      value = '';
      state = 'plain';
    } else if (char === '"' && state === 'plain' && value === '') {
      state = 'quoted';
    } else if (char === '"' || state === 'closed') {
      state = 'invalid';
    } else {
      value += char;
    }
  }
  if (state === 'quoted') {
    throw new Error('Row ' + rowNumber + ': An opening quote is missing its closing quote. Fix the file before importing.');
  }
  if (cells.length || value || state !== 'plain') {
    pushRow(state === 'invalid' ? 'Malformed CSV quoting.' : undefined);
  }
  return rows;
}

export function prepareClientImport(source: SourceRow[]): PreparedClientImport {
  const [header, ...entries] = source;
  const headings = header?.cells.map((value) => typeof value === 'string' ? value.trim().toLowerCase() : '');
  if (!headings || header.reason || headings.length !== clientImportColumns.length ||
    !clientImportColumns.every((column) => headings.includes(column))) {
    throw new Error('Row 1: Use exactly these column names: email, full_name, phone, username.');
  }
  if (!entries.length) throw new Error('The file contains a header but no client rows.');
  if (entries.length > clientImportRowLimit) {
    throw new Error('This file contains more than 200 client rows. Split it into smaller files.');
  }

  const rows: ClientImportRow[] = [];
  const rejected: ClientImportResult[] = [];
  const emailColumn = headings.indexOf('email');
  const emails = new Map<string, number>();
  for (const entry of entries) {
    const email = entry.cells[emailColumn];
    if (typeof email !== 'string' || !email.trim()) continue;
    const key = email.trim().toLowerCase();
    emails.set(key, (emails.get(key) ?? 0) + 1);
  }

  for (const { cells, rowNumber, reason } of entries) {
    const reject = (message: string, status: 'failed' | 'skipped' = 'failed') =>
      rejected.push({ rowNumber, reason: message, status });
    const email = cells[emailColumn];
    if (reason) {
      reject(reason);
    } else if (cells.length > headings.length) {
      reject('Expected four columns. Put commas inside quoted fields.');
    } else if (cells.every((value) => value == null || (typeof value === 'string' && !value.trim()))) {
      reject('Blank row.', 'skipped');
    } else if (cells.length !== headings.length) {
      reject('Expected four columns, including blank optional fields.');
    } else if (cells.some((value) => value != null && typeof value !== 'string')) {
      reject('Use text for all fields, especially phone numbers, to preserve leading zeroes.');
    } else if (typeof email === 'string' && (emails.get(email.trim().toLowerCase()) ?? 0) > 1) {
      reject('Duplicate email address in this file.');
    } else {
      const values = Object.fromEntries(headings.map((heading, index) =>
        [heading, typeof cells[index] === 'string' ? cells[index].trim() : ''])) as ClientImportValues;
      const fieldError = getClientImportFieldError(values);
      if (fieldError) reject(fieldError);
      else rows.push({ rowNumber, values });
    }
  }
  return { rows, rejected };
}

function getClientImportFieldError({ email, full_name: fullName, phone, username }: ClientImportValues) {
  if (!email || !fullName) return 'Email and full name are required.';
  if (email.length > 254 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) return 'Invalid email address.';
  if (fullName.length > 150 || /\p{Cc}/u.test(fullName)) return 'Full name must be 150 characters or fewer and contain no control characters.';
  if (phone.length > 40 || /\p{Cc}/u.test(phone)) return 'Phone must be 40 characters or fewer and contain no control characters.';
  if (username && !/^[a-z0-9._]{3,30}$/i.test(username)) return 'Username must be 3–30 letters, numbers, periods or underscores.';
  return null;
}

export function summarizeClientImport(results: ClientImportResult[]) {
  const summary = { total: results.length, imported: 0, updated: 0, skipped: 0, failed: 0 };
  for (const row of results) summary[row.status] += 1;
  return summary;
}
