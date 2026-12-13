import { readFile } from 'node:fs/promises';
import { beforeEach, expect, it, vi } from 'vitest';

import { importClientProfiles, readClientImportFile } from '@/services/client-import';
import { summarizeClientImport } from '@/services/client-import-file';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/lib/supabase', () => ({ supabase: { rpc } }));
beforeEach(() => rpc.mockReset());

const header = 'email,full_name,phone,username';
const csv = (text: string) => new File([text], 'clients.csv');

it('reads BOM, quoted commas, escaped quotes and leading phone zeroes', async () => {
  const prepared = await readClientImportFile(csv('\uFEFF' + header +
    '\r\nclient@example.com,"Jane ""JJ"", Jr.",09123456789,jane.jr\r\n'));
  expect(prepared).toEqual({
    rows: [{ rowNumber: 2, values: {
      email: 'client@example.com', full_name: 'Jane "JJ", Jr.', phone: '09123456789', username: 'jane.jr',
    } }],
    rejected: [],
  });
  expect(rpc).not.toHaveBeenCalled();
});

it('preserves original physical row numbers and reports every invalid row', async () => {
  const prepared = await readClientImportFile(csv([
    header,
    'same@example.com,First,,first',
    'SaMe@example.com,Second,,second',
    'bad-email,Invalid,,',
    'missing@example.com,,,',
    'broken@example.com,Wrong"quotes,,',
    'long@example.com,Too,many,fields,here',
    '',
    'valid@example.com,"First line',
    'Second line",,valid',
    'next@example.com,Next,,next',
  ].join('\n')));
  expect(prepared.rows.map((row) => row.rowNumber)).toEqual([11]);
  expect(prepared.rejected).toEqual([
    { rowNumber: 2, status: 'failed', reason: 'Duplicate email address in this file.' },
    { rowNumber: 3, status: 'failed', reason: 'Duplicate email address in this file.' },
    { rowNumber: 4, status: 'failed', reason: 'Invalid email address.' },
    { rowNumber: 5, status: 'failed', reason: 'Email and full name are required.' },
    { rowNumber: 6, status: 'failed', reason: 'Malformed CSV quoting.' },
    { rowNumber: 7, status: 'failed', reason: 'Expected four columns. Put commas inside quoted fields.' },
    { rowNumber: 8, status: 'skipped', reason: 'Blank row.' },
    { rowNumber: 9, status: 'failed', reason: 'Full name must be 150 characters or fewer and contain no control characters.' },
  ]);
});

it('rejects malformed files, unsafe columns and files beyond the limits', async () => {
  await expect(readClientImportFile(csv(header + '\nclient@example.com,"no closing quote')))
    .rejects.toThrow('Row 2');
  await expect(readClientImportFile(csv('email,full_name,phone,role\nclient@example.com,Client,,admin')))
    .rejects.toThrow('Row 1');
  await expect(readClientImportFile(csv(header + '\n' + 'a@example.com,Name,,\n'.repeat(201))))
    .rejects.toThrow('more than 200');
  await expect(readClientImportFile(csv('x'.repeat(5 * 1024 * 1024 + 1))))
    .rejects.toThrow('5 MB');
});

it('reads a real Excel workbook and refuses numeric phone cells', async () => {
  const workbook = await readFile(new URL('../../scripts/fixtures/client-import.xlsx', import.meta.url));
  const prepared = await readClientImportFile(new File([workbook], 'clients.xlsx'));
  expect(prepared.rows[0]).toEqual({ rowNumber: 2, values: {
    email: 'client@example.com', full_name: 'Excel Client', phone: '09123456789', username: 'excel.client',
  } });
  expect(prepared.rejected).toEqual([{
    rowNumber: 3, status: 'failed', reason: expect.stringContaining('leading zeroes'),
  }]);
});

it('reconciles local errors and server outcomes into one complete summary', async () => {
  const prepared = await readClientImportFile(csv([
    header,
    'created@example.com,Created,,',
    'not-email,Bad,,',
    'update@example.com,Updated,,',
    'same@example.com,Unchanged,,',
    'protected@example.com,Protected,,',
  ].join('\n')));
  rpc.mockResolvedValue({ error: null, data: [
    { status: 'imported', reason: null },
    { status: 'updated', reason: null },
    { status: 'skipped', reason: 'Already current.' },
    { status: 'failed', reason: 'Only client accounts can be imported.' },
  ] });
  const result = await importClientProfiles(prepared);
  expect(rpc).toHaveBeenCalledWith('import_client_profiles', { p_rows: prepared.rows.map((row) => row.values) });
  expect(result.map(({ rowNumber }) => rowNumber)).toEqual([2, 3, 4, 5, 6]);
  expect(summarizeClientImport(result)).toEqual({ total: 5, imported: 1, updated: 1, skipped: 1, failed: 2 });
});

it('distinguishes permissions and request failures without exposing internal errors', async () => {
  const prepared = await readClientImportFile(csv(header + '\nclient@example.com,Client,,'));
  rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'private' } });
  await expect(importClientProfiles(prepared)).rejects.toThrow('authorized administrator');
  rpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000', message: 'private' } });
  await expect(importClientProfiles(prepared)).rejects.toThrow('could not confirm');
  rpc.mockResolvedValueOnce({ data: [], error: null });
  await expect(importClientProfiles(prepared)).rejects.toThrow('could not confirm');
});

it('reads a real legacy Excel workbook and preserves text phone numbers', async () => {
  const { utils, write } = await import('xlsx');
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([
    ['email', 'full_name', 'phone', 'username'],
    ['person@example.test', 'Studio Client', '09171234567', 'studio.client'],
  ]), 'Clients');
  const bytes = write(workbook, { type: 'array', bookType: 'biff8' });
  const prepared = await readClientImportFile(new File([bytes], 'clients.xls'));
  expect(prepared.rows[0].values.phone).toBe('09171234567');
});

it('rejects an invalid legacy workbook with a spreadsheet extension', async () => {
  await expect(readClientImportFile(new File(['not a workbook'], 'clients.xls')))
    .rejects.toThrow('Could not read the Excel workbook');
});

it('reports unmatched emails from the registered-client import RPC', async () => {
  const prepared = await readClientImportFile(csv('email,full_name,phone,username\nmissing@example.test,Missing,,'));
  rpc.mockResolvedValue({ error: null, data: [{ status: 'failed', reason: 'No existing client authentication account matches this email.' }] });
  await expect(importClientProfiles(prepared, true)).resolves.toEqual([
    { rowNumber: 2, status: 'failed', reason: 'No existing client authentication account matches this email.' },
  ]);
  expect(rpc).toHaveBeenCalledWith('import_registered_client_profiles', { p_rows: prepared.rows.map((row) => row.values) });
});
