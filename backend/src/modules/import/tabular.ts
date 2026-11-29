import { Workbook } from 'exceljs';

/// Reading a spreadsheet or a CSV into rows of text.
///
/// Nothing here knows what the columns mean: it turns a file into a header row
/// and a list of records. The importer decides what to do with them, which
/// keeps the reading testable on its own.

export interface Sheet {
  headers: string[];
  rows: Array<{ rowNumber: number; values: Record<string, string> }>;
  /// Columns found in the file that the importer does not know about. Reported
  /// rather than silently dropped, so a user can see that a column was ignored.
  unknownColumns: string[];
}

export class ImportFormatError extends Error {
  constructor(message: string, readonly code: string = 'IMPORT_FILE_UNREADABLE') {
    super(message);
  }
}

/// `.xlsx` files arrive as a zip. The signature is checked so a renamed file
/// produces a clear message instead of a confusing parse failure.
export function isXlsx(buffer: Buffer): boolean {
  return (
    buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b
  ); // "PK"
}

export async function readXlsx(buffer: Buffer): Promise<Sheet> {
  const workbook = new Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new ImportFormatError(
      'The file could not be read as an Excel workbook. If it was saved as .xls, open it and save it as .xlsx first.',
      'IMPORT_NOT_XLSX',
    );
  }

  const sheet = workbook.worksheets[0];
  if (!sheet) throw new ImportFormatError('The workbook has no sheets.', 'IMPORT_NO_SHEETS');

  const grid: string[][] = [];
  const numbers: number[] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    numbers.push(row.number);
    const cells: string[] = [];
    const width = row.cellCount;
    for (let index = 1; index <= width; index += 1) {
      cells.push(cellText(row.getCell(index).value));
    }
    grid.push(cells);
  });

  // Error messages quote the row number Excel shows, so blank rows in between do not shift it.
  return gridToSheet(grid, numbers);
}

export function readCsv(buffer: Buffer): Sheet {
  // A byte-order mark is common in files exported from Excel; it would
  // otherwise glue itself to the first header and break matching.
  const content = decodeCsv(buffer).replace(/^\uFEFF/, '');
  const grid = parseCsv(content, detectDelimiter(content));
  return gridToSheet(grid);
}

/// UTF-8 when the bytes are valid UTF-8. Arabic CSV saved by older Excel is Windows-1256, which
/// is not valid UTF-8 and would otherwise turn every name into garbage: it is decoded as such.
function decodeCsv(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder('windows-1256').decode(buffer);
    } catch {
      throw new ImportFormatError(
        'الملف ليس بترميز UTF-8 ولا Windows-1256، فلا يمكن قراءة الحروف العربية. احفظه من إكسل بصيغة «CSV UTF-8» أو بصيغة xlsx ثم ارفعه من جديد. The file encoding is not UTF-8 or Windows-1256, so Arabic text cannot be read. Save it from Excel as "CSV UTF-8" or as .xlsx and upload it again.',
        'IMPORT_ENCODING',
      );
    }
  }
}

/// Arabic-Indic and Persian digits to Latin, so a code typed on an Arabic keyboard matches.
export function toLatinDigits(text: string): string {
  return text
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

/// A computed cell such as =0.1+0.2 arrives as 0.30000000000000004; four decimals is the scale kept.
function numberText(value: number): string {
  if (Number.isInteger(value)) return String(value);
  const rounded = Number(value.toFixed(4));
  return String(rounded);
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return numberText(value);
  if (typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);

  // Excel cells can be rich text, a formula result, or a hyperlink.
  const cell = value as {
    text?: string;
    result?: unknown;
    richText?: Array<{ text: string }>;
    hyperlink?: string;
    formula?: string;
  };
  if (typeof cell.text === 'string') return cell.text.trim();
  if (cell.richText) return cell.richText.map((part) => part.text).join('').trim();
  if (cell.result !== undefined && cell.result !== null) {
    return typeof cell.result === 'number' ? numberText(cell.result) : String(cell.result).trim();
  }
  return '';
}

/// Normalises a header so that "Name (English)", "name_en" and "  NAME-EN "
/// all mean the same column.
export function normaliseHeader(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s_.\-()/\\%]/g, '')
    .trim();
}

function gridToSheet(grid: string[][], numbers?: number[]): Sheet {
  const filled = (row: string[]) => row.filter((cell) => cell.trim() !== '').length;
  let headerRowIndex = grid.findIndex((row) => filled(row) > 0);
  // A file this program exported starts with a title, the company name and a few
  // "label, value" lines before the column headings. Skip those lead-in rows: a row
  // of one or two cells is a lead-in when a wider row follows within the next 15 rows.
  while (headerRowIndex !== -1 && filled(grid[headerRowIndex]) <= 2) {
    const width = filled(grid[headerRowIndex]);
    const next = grid.findIndex((row, i) => i > headerRowIndex && i <= headerRowIndex + 15 && filled(row) >= 3 && filled(row) > width);
    if (next === -1) break;
    headerRowIndex = grid.findIndex((row, i) => i > headerRowIndex && filled(row) > 0);
  }
  if (headerRowIndex === -1) {
    throw new ImportFormatError('The file is empty.', 'IMPORT_EMPTY_FILE');
  }

  const headers = grid[headerRowIndex].map((cell) => cell.trim());
  const rows: Sheet['rows'] = [];

  for (let index = headerRowIndex + 1; index < grid.length; index += 1) {
    const cells = grid[index];
    // A row of empty cells is padding, not a record.
    if (!cells.some((cell) => cell.trim() !== '')) continue;
    const values: Record<string, string> = {};
    headers.forEach((header, columnIndex) => {
      if (!header) return;
      const cell = (cells[columnIndex] ?? '').trim();
      // A cell made only of digits typed with Arabic numerals reads as the same number.
      values[normaliseHeader(header)] = /^[\u0660-\u0669\u06F0-\u06F9\u066B\u066C.,\-+\s]+$/.test(cell) ? toLatinDigits(cell).replace(/\u066B/g, '.').replace(/\u066C/g, '') : cell;
    });
    rows.push({ rowNumber: numbers?.[index] ?? index + 1, values });
  }

  return { headers, rows, unknownColumns: [] };
}

/// A small RFC-4180 CSV reader: quoted fields, escaped quotes, and both CRLF
/// and LF line endings. Written out rather than pulled in, because it is
/// twenty lines and it is on the path of every import.
/// Excel with Arabic or European regional settings writes `;` (and some tools write a tab) instead of
/// a comma. The separator is the one most used outside quotes on the first non-empty line.
function detectDelimiter(content: string): string {
  const line = content.split('\n').find((l) => l.trim() !== '') ?? '';
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (const char of line) {
    if (char === '"') inQuotes = !inQuotes;
    else if (!inQuotes && char in counts) counts[char] += 1;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 && best[1] > counts[','] ? best[0] : ',';
}

function parseCsv(content: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];

    if (inQuotes) {
      if (char === '"') {
        if (content[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\r') {
      // handled by the \n
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}
