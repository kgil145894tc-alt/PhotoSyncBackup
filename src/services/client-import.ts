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
  if (file.size > clientImportFileLimit) throw new Error('The file is larger than 512 KB. Split it into smaller files.');
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  if (extension === 'csv') {
    const csv = await file.text().catch(() => { throw new Error('Could not read the selected CSV file.'); });
    if (csv.includes('\ufffd') || csv.includes('\u0000')) throw new Error('Save the CSV as UTF-8 and try again.');
    return prepareClientImport(parseClientImportCsv(csv));
  }
  if (extension !== 'xlsx') throw new Error('Choose a CSV or Excel (.xlsx) file.');

  let sheets;
  try {
    const bytes = await file.arrayBuffer();
    const { default: readWorkbook } = await import('read-excel-file/universal-single-thread');
    sheets = await readWorkbook(bytes);
  } catch {
    throw new Error('Could not read the Excel workbook. Save it as a standard .xlsx or UTF-8 CSV file and try again.');
  }
  if (sheets.length !== 1) throw new Error('Use a workbook with exactly one worksheet. Import other sheets separately.');
  const data = sheets[0].data;
  if (data.length > clientImportRowLimit + 1) throw new Error('This file contains more than 200 client rows. Split it into smaller files.');
  return prepareClientImport(data.map((cells, index) => ({
    cells: index === 0 || cells.length >= 4 ? cells : [...cells, ...Array<null>(4 - cells.length).fill(null)],
    rowNumber: index + 1,
  })));
}

export async function importClientProfiles(prepared: PreparedClientImport): Promise<ClientImportResult[]> {
  const results = [...prepared.rejected];
  if (!prepared.rows.length) return results.sort((a, b) => a.rowNumber - b.rowNumber);
  if (!supabase) throw new Error('PhotoSync is not connected to Supabase.');

  const uncertainResult = 'PhotoSync could not confirm the import result. Retry with the same file to verify which rows still need changes.';
  const { data, error } = await Promise.resolve(supabase.rpc('import_client_profiles', {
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
