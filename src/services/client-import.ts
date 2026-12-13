import { supabase } from '@/lib/supabase';
import {
  clientImportFileLimit,
  clientImportRowLimit,
  parseClientImportCsv,
  prepareClientImport,
  type ClientImportResult,
  type PreparedClientImport,
} from '@/services/client-import-file';

export type ClientImportFile = {
  name: string;
  size: number;
  text: () => Promise<string>;
  arrayBuffer: () => Promise<ArrayBuffer>;
};

export async function readClientImportFile(file: ClientImportFile): Promise<PreparedClientImport> {
  if (!file.size) throw new Error('The selected file is empty.');
  if (file.size > clientImportFileLimit) throw new Error('The file is larger than 5 MB. Split it into smaller files.');
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  if (extension === 'csv') {
    const csv = await file.text().catch(() => { throw new Error('Could not read the selected CSV file.'); });
    if (csv.includes('\ufffd') || csv.includes('\u0000')) throw new Error('Save the CSV as UTF-8 and try again.');
    return prepareClientImport(parseClientImportCsv(csv));
  }
  if (extension !== 'xls' && extension !== 'xlsx') throw new Error('Choose a CSV, XLS, or XLSX file.');

  let data;
  try {
    const bytes = await file.arrayBuffer();
    if (bytes.byteLength > clientImportFileLimit) throw new Error('Workbook exceeded upload limit.');
    if (extension === 'xls') {
      const signature = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
      const header = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, signature.length));
      if (!signature.every((value, index) => header[index] === value)) throw new Error('Invalid XLS file.');
      const { read, utils } = await import('xlsx');
      const workbook = read(bytes, { type: 'array', sheetRows: clientImportRowLimit + 2, cellHTML: false });
      if (workbook.SheetNames.length !== 1) throw new Error('WORKSHEET_COUNT');
      const worksheet = workbook.Sheets[workbook.SheetNames[0]];
      const range = worksheet['!fullref'] ?? worksheet['!ref'];
      if (range && utils.decode_range(range).e.r > clientImportRowLimit) throw new Error('ROW_COUNT');
      data = utils.sheet_to_json<unknown[]>(worksheet, { header: 1, raw: true, defval: null, range: 0 });
    } else {
      validateXlsxArchive(bytes);
      const { default: readWorkbook } = await import('read-excel-file/universal-single-thread');
      const sheets = await readWorkbook(bytes);
      if (sheets.length !== 1) throw new Error('WORKSHEET_COUNT');
      data = sheets[0].data;
    }
  } catch (problem) {
    if (problem instanceof Error && problem.message === 'ROW_COUNT') {
      throw new Error('This file contains more than 200 client rows. Split it into smaller files.');
    }
    if (problem instanceof Error && problem.message === 'WORKSHEET_COUNT') {
      throw new Error('Use a workbook with exactly one worksheet. Import other sheets separately.');
    }
    throw new Error('Could not read the Excel workbook. Save it as a standard .xls, .xlsx, or UTF-8 CSV file and try again.');
  }
  if (data.length > clientImportRowLimit + 1) throw new Error('This file contains more than 200 client rows. Split it into smaller files.');
  return prepareClientImport(data.map((cells, index) => ({
    cells: index === 0 || cells.length >= 4 ? cells : [...cells, ...Array<null>(4 - cells.length).fill(null)],
    rowNumber: index + 1,
  })));
}

// Bound the expanded archive before passing its contents to the workbook parser.
function validateXlsxArchive(bytes: ArrayBuffer) {
  const zip = new DataView(bytes);
  const fail = () => { throw new Error('Unsupported or oversized Excel archive.'); };
  for (let end = zip.byteLength - 22; end >= Math.max(0, zip.byteLength - 65_557); end--) {
    if (zip.getUint32(end, true) !== 0x06054b50 || end + 22 + zip.getUint16(end + 20, true) !== zip.byteLength) continue;
    const count = zip.getUint16(end + 10, true);
    const start = zip.getUint32(end + 16, true);
    if (!count || count > 512 || start + zip.getUint32(end + 12, true) !== end) fail();
    let cursor = start;
    let expanded = 0;
    for (let entry = 0; entry < count; entry++) {
      if (cursor + 46 > end || zip.getUint32(cursor, true) !== 0x02014b50) fail();
      expanded += zip.getUint32(cursor + 24, true);
      if (expanded > 32 * 1024 * 1024) fail();
      cursor += 46 + zip.getUint16(cursor + 28, true) + zip.getUint16(cursor + 30, true) + zip.getUint16(cursor + 32, true);
    }
    if (cursor !== end) fail();
    return;
  }
  fail();
}

export async function importClientProfiles(prepared: PreparedClientImport, requireAccount = false): Promise<ClientImportResult[]> {
  const results = [...prepared.rejected];
  if (!prepared.rows.length) return results.sort((a, b) => a.rowNumber - b.rowNumber);
  if (!supabase) throw new Error('PhotoSync is not connected to Supabase.');

  const uncertainResult = 'PhotoSync could not confirm the import result. Retry with the same file to verify which rows still need changes.';
  const { data, error } = await Promise.resolve(supabase.rpc(requireAccount ? 'import_registered_client_profiles' : 'import_client_profiles', {
    p_rows: prepared.rows.map((row) => row.values),
  })).catch(() => { throw new Error(uncertainResult); });
  if (error?.code === '42501') throw new Error('Only an authorized administrator can import clients. Sign in again and retry.');
  if (error?.code === 'PGRST202') throw new Error('Client import is not configured in this database yet.');
  if (error || !Array.isArray(data) || data.length !== prepared.rows.length) {
    throw new Error(uncertainResult);
  }

  for (const [index, row] of prepared.rows.entries()) {
    const outcome = data[index] as Omit<ClientImportResult, 'rowNumber'> | null;
    if (!outcome || !['imported', 'updated', 'skipped', 'failed'].includes(outcome.status) ||
      (outcome.reason !== null && typeof outcome.reason !== 'string')) {
      throw new Error('PhotoSync received an incomplete import result. Retry with the same file.');
    }
    results.push({ rowNumber: row.rowNumber, status: outcome.status, reason: outcome.reason });
  }
  return results.sort((a, b) => a.rowNumber - b.rowNumber);
}
