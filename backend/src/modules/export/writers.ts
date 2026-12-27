import { Workbook, Worksheet } from 'exceljs';

/// exceljs accepts a Buffer for an image; the type says ArrayBufferView.
type ExcelBuffer = Parameters<Workbook['addImage']>[0]['buffer'];

import { ReportTable } from './report-table';

export type Lang = 'ar' | 'en';

/// ─────────────────────────────────────────────────────────────── Excel

/**
 * Writes the table as a real .xlsx workbook.
 *
 * A number column is written as a number with a thousands separator, so the
 * sheet can be summed in Excel rather than only read. The header row is frozen
 * and the columns are sized, because a report nobody can read is not a report.
 */
export async function toXlsx(
  table: ReportTable,
  lang: Lang,
  companyName: string,
  options: {
    logo?: { data: Buffer; mime: string } | null;
    companyDetails?: Array<{ labelEn: string; labelAr: string; value: string }>;
  } = {},
): Promise<Buffer> {
  const workbook = new Workbook();
  workbook.creator = 'KAYAN ERP';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(take(table.titleEn), {
    views: [
      {
        state: 'frozen',
        ySplit: 4 + (options.companyDetails?.length ?? 0) + table.meta.length,
        // An Arabic sheet reads right to left, the same direction as the
        // screen it was exported from. Without this Excel opens it with the
        // columns the wrong way round.
        rightToLeft: lang === 'ar',
      },
    ],
    pageSetup: { fitToPage: true, fitToWidth: 1, orientation: 'landscape' },
  });

  const columnCount = Math.max(table.columns.length, 2);

  // Title
  const titleRow = sheet.addRow([lang === 'ar' ? table.titleAr : table.titleEn]);
  titleRow.font = { bold: true, size: 14 };
  sheet.mergeCells(titleRow.number, 1, titleRow.number, columnCount);

  sheet.addRow([companyName]).font = { bold: true, size: 11 };
  for (const detail of options.companyDetails ?? []) {
    const row = sheet.addRow([
      lang === 'ar' ? detail.labelAr : detail.labelEn,
      detail.value,
    ]);
    row.getCell(1).font = { italic: true, color: { argb: 'FF526174' } };
  }

  // The company's logo, when it has one, sits by the title. It is decoration
  // with a job: the printed sheet has to say whose numbers these are.
  // Excel takes PNG and JPEG only; another format (WebP) is left out rather than stored under the wrong type.
  if (options.logo?.data?.length && /^image\/(png|jpe?g)$/i.test(options.logo.mime)) {
    const extension = options.logo.mime === 'image/png' ? 'png' : 'jpeg';
    const imageId = workbook.addImage({
      buffer: options.logo.data as unknown as ExcelBuffer,
      extension,
    });
    // Top-left three rows, out of the way of the merged title cell.
    sheet.addImage(imageId, {
      tl: { col: 0, row: 0 },
      ext: { width: 90, height: 42 },
    });
    // The title moves clear of the logo.
    sheet.getRow(1).height = 30;
  }

  // Metadata: period, as-at date, account.
  //
  // The label sits across the first two columns and the value in the third.
  // Written into one column each, a label longer than the first column's width
  // ("رصيد أول المدة", "إجمالي مدين") ran into the figure beside it, and the
  // printed sheet read as one run of overlapping words.
  const metaRows: number[] = [];
  for (const meta of table.meta) {
    const row = sheet.addRow([]);
    row.getCell(1).value = lang === 'ar' ? meta.labelAr : meta.labelEn;
    row.getCell(1).font = { italic: true, color: { argb: 'FF526174' } };
    sheet.mergeCells(row.number, 1, row.number, 2);
    row.getCell(3).value = meta.value;
    sheet.mergeCells(row.number, 3, row.number, 4);
    // The value sits against its label, on the side the language starts
    // from: left in English, right in Arabic. Left in both put the figure a
    // column away from the words that name it.
    row.getCell(3).alignment = { horizontal: lang === 'ar' ? 'right' : 'left' };
    metaRows.push(row.number);
  }

  sheet.addRow([]);

  // Header
  const header = sheet.addRow(
    table.columns.map((column) => (lang === 'ar' ? column.labelAr : column.labelEn)),
  );
  header.font = { bold: true };
  header.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE8EEF7' },
    };
    cell.border = { bottom: { style: 'thin', color: { argb: 'FF9AA7B8' } } };
  });

  // Rows
  for (const row of table.rows) {
    const line = sheet.addRow(
      table.columns.map((column) => {
        const raw = row[column.key];

        // A date goes in as a date, so Excel can sort and filter it; a yes/no
        // flag goes in as Yes/No, which is what a person reads.
        if (column.date) {
          const day = dateOf(raw);
          if (day) return day;
        }
        if (column.boolean) {
          const flag = flagOf(raw);
          if (flag !== null) return flag ? 'Yes' : 'No';
        }
        if (column.numeric) {
          const parsed = numberOf(raw);
          if (parsed !== null) return parsed;
        }
        return textOf(raw);
      }),
    );
    // A section heading, a subtotal and the bottom line read heavier than an
    // account line in the sheet too, the way they do on paper.
    if (row.__style) {
      line.font = { bold: row.__style !== 'subtotal' };
      if (row.__style !== 'subtotal') {
        line.eachCell((cell) => {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF3F9' } };
        });
      }
    }
  }

  // Totals
  if (table.totals.length || table.notes.length) sheet.addRow([]);
  const totalRows: number[] = [];
  for (const total of table.totals) {
    const row = sheet.addRow([]);
    row.getCell(1).value = lang === 'ar' ? total.labelAr : total.labelEn;
    sheet.mergeCells(row.number, 1, row.number, 2);
    // The figure goes under the column it totals, the way it does on paper: a
    // debit total above the debit column, a balance under the balance column.
    const columnIndex = total.column
      ? table.columns.findIndex((column) => column.key === total.column) + 1
      : 0;
    const cell = row.getCell(columnIndex > 0 ? columnIndex : 3);
    cell.value = Number.isFinite(Number(total.value))
      ? Number(total.value)
      : total.value;
    cell.numFmt = MONEY_FORMAT;
    row.font = { bold: true };
    totalRows.push(row.number);
  }

  // Notes
  if (table.notes.length) {
    sheet.addRow([]);
    for (const note of table.notes) {
      const row = sheet.addRow([lang === 'ar' ? note.ar : note.en]);
      row.font = { italic: true, size: 9, color: { argb: 'FF666666' } };
      sheet.mergeCells(row.number, 1, row.number, columnCount);
    }
  }

  // Extra blocks: their own heading, their own header row, their own rows.
  for (const section of table.sections ?? []) {
    sheet.addRow([]);
    const sectionTitle = sheet.addRow([
      lang === 'ar' ? section.titleAr : section.titleEn,
    ]);
    sectionTitle.font = { bold: true, size: 12 };
    sheet.mergeCells(sectionTitle.number, 1, sectionTitle.number, columnCount);
    const sectionHeader = sheet.addRow(
      section.columns.map((column) => (lang === 'ar' ? column.labelAr : column.labelEn)),
    );
    sectionHeader.font = { bold: true };
    sectionHeader.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EEF7' } };
      cell.border = { bottom: { style: 'thin', color: { argb: 'FF9AA7B8' } } };
    });
    for (const row of section.rows) {
      sheet.addRow(
        section.columns.map((column) => {
          const raw = row[column.key];
          if (column.numeric) {
            const parsed = numberOf(raw);
            if (parsed !== null) return parsed;
          }
          return textOf(raw);
        }),
      );
    }
  }

  // Dates are shown the way a person writes them, and flags are centred.
  const dateColumns = table.columns
    .map((column, index) => ({ column, index: index + 1 }))
    .filter((entry) => entry.column.date);
  for (const entry of dateColumns) {
    sheet.getColumn(entry.index).numFmt = 'yyyy-mm-dd';
  }

  // ── the sheet as a document ──
  //
  // What leaves the program and reaches a customer is a sheet of paper, not a
  // list of numbers floating on white. So: a hairline grid from the heading
  // down, a pale wash on every second data row (the same stripe the screen
  // uses), a box around the header block, the heading repeated on every
  // printed page, and a footer that says whose paper this is and which page.
  const hairline = { style: 'thin' as const, color: { argb: 'FFBFC9D6' } };
  const gridCell = (rowNumber: number, col: number) => {
    const cell = sheet.getRow(rowNumber).getCell(col);
    cell.border = {
      top: hairline,
      left: hairline,
      bottom: hairline,
      right: hairline,
    };
  };

  for (const rowNumber of metaRows) {
    for (let col = 1; col <= 4; col += 1) gridCell(rowNumber, col);
  }
  // The totals are part of the sheet, not a note under it.
  for (const rowNumber of totalRows) {
    for (let col = 1; col <= columnCount; col += 1) gridCell(rowNumber, col);
  }

  const firstData = header.number + 1;
  const lastData = header.number + table.rows.length;
  for (let rowNumber = header.number; rowNumber <= lastData; rowNumber += 1) {
    for (let col = 1; col <= columnCount; col += 1) gridCell(rowNumber, col);
  }
  for (let rowNumber = firstData; rowNumber <= lastData; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const styled = Boolean(table.rows[rowNumber - firstData]?.__style);
    if (!styled && (rowNumber - firstData) % 2 === 1) {
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F7FB' } };
      });
    }
  }

  // The heading again at the top of every printed page.
  sheet.pageSetup.printTitlesRow = `${header.number}:${header.number}`;

  const printed = new Date();
  const stamp = `${String(printed.getDate()).padStart(2, '0')}/${String(printed.getMonth() + 1).padStart(2, '0')}/${printed.getFullYear()}`;
  // The page numbers stay in Latin order: "صفحة &P من &N" came out as
  // "1صفحه من 1" once the sheet's right-to-left direction reached it.
  const pageWord = '&P / &N';
  const printedWord = lang === 'ar' ? 'طُبع في' : 'Printed';
  sheet.headerFooter = {
    oddFooter: `&L${companyName}&C${printedWord} ${stamp}&R${pageWord}`,
    evenFooter: `&L${companyName}&C${printedWord} ${stamp}&R${pageWord}`,
  };

  // Column widths, and the number format on every numeric column.
  table.columns.forEach((column, index) => {
    const letter = sheet.getColumn(index + 1).letter;
    sheet.getColumn(index + 1).width =
      column.width ?? Math.min(Math.max(column.labelEn.length + 4, 12), 40);
    if (column.numeric) {
      for (let rowNumber = header.number + 1; rowNumber <= sheet.rowCount; rowNumber += 1) {
        const cell = sheet.getCell(`${letter}${rowNumber}`);
        // A line number is a counting number, not an amount: "1", never "1.00".
        const isCounter = isCounterColumn(column);
        if (typeof cell.value === 'number') cell.numFmt = isCounter ? '0' : MONEY_FORMAT;
      }
    }
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

const MONEY_FORMAT = '#,##0.00;-#,##0.00';

/// A cell value as text. A number keeps its own digits; anything absent, null
/// or not printable becomes an empty cell rather than the word "null".
/// Turns whatever a record holds into what a cell should say.
///
/// The lists carry three kinds of value the reports never had: a date, a
/// yes/no flag and a number that arrived as a Decimal. Each of them has one
/// obvious reading, and writing the raw object instead would put
/// "[object Object]" in a customer's spreadsheet.
function textOf(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (value instanceof Date) return isoDay(value);
  if (typeof value === 'object') {
    // Prisma returns Decimal objects; they carry their exact value in
    // toString, which is why the amount is never turned into a float.
    const maybe = value as { toString?: () => string; toFixed?: (n: number) => string };
    if (typeof maybe.toString === 'function') {
      const text = maybe.toString();
      return text === '[object Object]' ? '' : text;
    }
  }
  return '';
}

/// A date as a person writes it, in the reader's own convention.
function isoDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/// Whether a cell holds a date, so Excel can treat it as one rather than as
/// text that only looks like a date.
function dateOf(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(T|$)/.test(value)) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

/// Whether a cell holds a yes/no flag, and which way it fell.
function flagOf(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  return null;
}

/// Whether text reads as a number, so a column can stay numeric in Excel even
/// when the value arrived as a string to protect its precision.
function numberOf(value: unknown): number | null {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text === '' || !/^-?\d+(\.\d+)?$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/// Excel rejects a sheet name longer than 31 characters and some punctuation.
function take(text: string): string {
  return text.replace(/[\\/*?:[\]]/g, '-').slice(0, 31) || 'Report';
}

/// ─────────────────────────────────────────────────────────────── CSV

/**
 * Comma-separated values, with a byte-order mark.
 *
 * The mark matters: without it Excel opens an Arabic file as mojibake. The
 * values are kept exactly as the API produced them.
 */
export function toCsv(
  table: ReportTable,
  lang: Lang,
  companyName: string,
  companyDetails: Array<{ labelEn: string; labelAr: string; value: string }> = [],
): Buffer {
  const lines: string[] = [];

  lines.push(csvRow([lang === 'ar' ? table.titleAr : table.titleEn]));
  lines.push(csvRow([companyName]));
  for (const detail of companyDetails) {
    lines.push(csvRow([lang === 'ar' ? detail.labelAr : detail.labelEn, detail.value]));
  }
  for (const meta of table.meta) {
    lines.push(csvRow([lang === 'ar' ? meta.labelAr : meta.labelEn, meta.value]));
  }
  lines.push('');

  lines.push(
    csvRow(table.columns.map((c) => (lang === 'ar' ? c.labelAr : c.labelEn))),
  );
  for (const row of table.rows) {
    lines.push(csvRow(table.columns.map((c) => textOf(row[c.key]))));
  }

  if (table.totals.length) lines.push('');
  for (const total of table.totals) {
    lines.push(csvRow([lang === 'ar' ? total.labelAr : total.labelEn, total.value]));
  }

  for (const section of table.sections ?? []) {
    lines.push('');
    lines.push(csvRow([lang === 'ar' ? section.titleAr : section.titleEn]));
    lines.push(
      csvRow(section.columns.map((c) => (lang === 'ar' ? c.labelAr : c.labelEn))),
    );
    for (const row of section.rows) {
      lines.push(csvRow(section.columns.map((c) => textOf(row[c.key]))));
    }
  }

  if (table.notes.length) {
    lines.push('');
    for (const note of table.notes) {
      lines.push(csvRow([lang === 'ar' ? note.ar : note.en]));
    }
  }

  return Buffer.from('\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8');
}

function csvRow(values: string[]): string {
  return values
    .map((value) => {
      // A cell that starts with = + - @ (or a tab/CR) would run as a formula when the file is opened in Excel; a leading quote keeps it text. A plain negative number stays a number.
      let text = value ?? '';
      if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    })
    .join(',');
}

/// ───────────────────────────────────────────────────────── PDF / print

/**
 * A complete, self-contained page that prints correctly and can be saved as a
 * PDF from the browser's own print dialogue.
 *
 * The PDF is produced by the browser on purpose. Arabic needs a font with the
 * right glyphs and the right letter shaping, and every browser already has one
 * plus a print-to-PDF engine that handles it perfectly. Generating the page
 * here means the Arabic in the PDF is right, not merely present.
 */
export function toPrintHtml(
  table: ReportTable,
  lang: Lang,
  companyName: string,
  options: {
    autoPrint?: boolean;
    generatedAt?: Date;
    logo?: { data: Buffer; mime: string } | null;
    companyDetails?: Array<{ labelEn: string; labelAr: string; value: string }>;
  } = {},
): string {
  const rtl = lang === 'ar';
  const title = rtl ? table.titleAr : table.titleEn;
  const generatedAt = options.generatedAt ?? new Date();
  const logo =
    options.logo?.data?.length
      ? `data:${options.logo.mime};base64,${options.logo.data.toString('base64')}`
      : null;

  // A column marked printHidden (an account code, say) is in the file and off
  // the paper: the printed statement is read by name.
  const printed = table.columns.filter((column) => !column.printHidden);

  const head = printed
    .map(
      (column) =>
        `<th class="${column.numeric ? 'num' : ''}">${
          rtl ? column.labelAr : column.labelEn
        }</th>`,
    )
    .join('');

  const bodyRows = table.rows
    .map((row) => {
      // A section heading spans the sheet, the way a paper statement rules off
      // "Revenue" before the accounts under it.
      if (row.__style === 'section') {
        const label = printed
          .filter((column) => !column.numeric)
          .map((column) => textOf(row[column.key]))
          .filter((text) => text.length > 0)
          .join(' — ');
        return `<tr class="section"><td colspan="${Math.max(printed.length, 1)}">${escapeHtml(label)}</td></tr>`;
      }
      const weight = row.__style === 'subtotal' ? ' class="subtotal"' : row.__style === 'total' ? ' class="total"' : '';
      return (
        `<tr${weight}>` +
        printed
          .map((column) => {
            const raw = textOf(row[column.key]);
            const value = escapeHtml(
              column.money
                ? printMoney(raw)
                : column.numeric && !isCounterColumn(column)
                  ? printNumber(raw)
                  : raw,
            );
            // An empty amount stays empty: a dash in a money column reads as
            // "nothing here", which is not the same as "no figure".
            const blank = column.numeric ? '' : '—';
            return `<td class="${column.numeric ? 'num' : ''}"${column.numeric ? ' dir="ltr"' : ''}>${value || blank}</td>`;
          })
          .join('') +
        '</tr>'
      );
    });

  const totals = table.totals
    .map((total) => {
      const at = total.column ? printed.findIndex((c) => c.key === total.column) : -1;
      const index = at > 0 ? at : printed.length - 1;
      const rest = printed.length - 1 - index;
      const label = rtl ? total.labelAr : total.labelEn;
      return `<tr><th colspan="${Math.max(index, 1)}">${label}</th><td class="num" dir="ltr">${escapeHtml(printNumber(total.value))}</td>${rest > 0 ? `<td colspan="${rest}"></td>` : ''}</tr>`;
    })
    .join('');

  const meta = table.meta
    .map(
      (item) =>
        `<div><span class="label">${rtl ? item.labelAr : item.labelEn}</span> ${escapeHtml(
          item.value,
        )}</div>`,
    )
    .join('');

  const sectionsHtml = (table.sections ?? [])
    .map((section) => {
      const sectionHead = section.columns
        .map(
          (column) =>
            `<th class="${column.numeric ? 'num' : ''}">${
              rtl ? column.labelAr : column.labelEn
            }</th>`,
        )
        .join('');
      const sectionBody = section.rows
        .map(
          (row) =>
            '<tr>' +
            section.columns
              .map((column) => {
                const raw = textOf(row[column.key]);
                const value = escapeHtml(
                  column.numeric && !isCounterColumn(column) ? printNumber(raw) : raw,
                );
                return `<td class="${column.numeric ? 'num' : ''}"${column.numeric ? ' dir="ltr"' : ''}>${value || '—'}</td>`;
              })
              .join('') +
            '</tr>',
        )
        .join('');
      return `<h2 class="section-title">${escapeHtml(rtl ? section.titleAr : section.titleEn)}</h2>
    <table>
      <thead><tr>${sectionHead}</tr></thead>
      <tbody>${sectionBody || `<tr><td colspan="${section.columns.length}">${rtl ? 'لا توجد بيانات' : 'No data'}</td></tr>`}</tbody>
    </table>`;
    })
    .join('');

  const notes = table.notes
    .map((note) => `<li>${escapeHtml(rtl ? note.ar : note.en)}</li>`)
    .join('');

  const companyDetailsHtml = (options.companyDetails ?? [])
    .map((detail) => `<div><span class="label">${escapeHtml(rtl ? detail.labelAr : detail.labelEn)}</span> ${escapeHtml(detail.value)}</div>`)
    .join('');

  const stamp = cairoStamp(generatedAt);

  // ── the pages ──
  //
  // The sheet is cut into pages here rather than left to the browser. A print
  // footer drawn by the browser is a setting the person printing can turn off,
  // and a statement that arrives as three loose sheets with no "page 2 of 3" on
  // them reads as a draft. Every page therefore carries its own heading row and
  // its own footer with the company, the report, the period and its number.
  const ROWS_PER_PAGE = 35;
  const chunks: string[][] = [];
  for (let index = 0; index < bodyRows.length; index += ROWS_PER_PAGE) {
    chunks.push(bodyRows.slice(index, index + ROWS_PER_PAGE));
  }
  if (chunks.length === 0) chunks.push([]);

  // The footer has one line of A4 to live in. The period goes in as its two
  // dates, not as "from date: … · to date: …", and the title loses its tail
  // when it carries one: a footer that runs past the paper is a footer the
  // printer cuts in half, and the half it keeps is not the page number.
  const periodValues = table.meta
    .filter((item) => /^(from|to)$/i.test(item.labelEn))
    .map((item) => item.value)
    .join(' → ');
  const shortTitle =
    title.length > 44 ? `${title.slice(0, 44).trimEnd()}…` : title;
  const metaLine = periodValues;

  const pageHtml = chunks
    .map((rowsOfPage, pageIndex) => {
      const isLast = pageIndex === chunks.length - 1;
      const emptyRow = `<tr><td colspan="${Math.max(printed.length, 1)}">${
        rtl ? 'لا توجد بيانات' : 'No data'
      }</td></tr>`;
      const foot = [
        escapeHtml(companyName),
        escapeHtml(shortTitle),
        metaLine ? escapeHtml(metaLine) : '',
        rtl
          ? `صفحة ${pageIndex + 1} من ${chunks.length}`
          : `Page ${pageIndex + 1} of ${chunks.length}`,
      ]
        .filter((part) => part.length > 0)
        .join(' — ');
      return `<div class="page">
    <table>
      <thead><tr>${head}</tr></thead>
      <tbody>${rowsOfPage.length > 0 ? rowsOfPage.join('') : emptyRow}</tbody>
      ${totals && isLast ? `<tfoot>${totals}</tfoot>` : ''}
    </table>
    <div class="page-foot">${foot}</div>
  </div>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="${lang}" dir="${rtl ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)} — ${escapeHtml(companyName)}</title>
<style>
  @page { size: A4; margin: 12mm; }
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    font-family: 'Segoe UI', Tahoma, 'Noto Naskh Arabic', 'Arial', sans-serif;
    margin: 0; padding: 24px; color: #111; background: #f5f6f8;
  }
  .sheet {
    background: #fff; margin: 0 auto; padding: 24px;
    max-width: 1100px; box-shadow: 0 1px 4px rgba(0,0,0,.12);
  }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .company { font-size: 14px; color: #444; margin-bottom: 12px; }
  .head { display: flex; align-items: center; gap: 14px; margin-bottom: 12px; }
  .head .logo { height: 52px; width: auto; }
  .head h1 { margin: 0 0 2px; }
  .head .company { margin: 0; }
  .company-details { display: flex; flex-wrap: wrap; gap: 4px 18px; margin-top: 6px; font-size: 11px; color: #526174; }
  .company-details .label { color: #777; font-weight: 600; }
  .meta { display: flex; flex-wrap: wrap; gap: 6px 24px; font-size: 13px; color: #333;
          border-top: 1px solid #ddd; border-bottom: 1px solid #ddd; padding: 8px 0; margin-bottom: 14px; }
  .meta .label { color: #666; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { border: 1px solid #d5d9e0; padding: 6px 8px; text-align: start; }
  thead th { background: #e8eef7; font-weight: 600; }
  tbody tr:nth-child(even) { background: #fafbfd; }
  tbody tr.section td { background: #e9eef6; font-weight: 700; }
  tbody tr.subtotal td { font-weight: 600; }
  tbody tr.total td { background: #e3eaf5; font-weight: 700; }
  .num { text-align: ${rtl ? 'left' : 'right'}; font-variant-numeric: tabular-nums; white-space: nowrap; unicode-bidi: isolate; }
  tfoot th, tfoot td { background: #f0f3f8; font-weight: 700; }
  .section-title { font-size: 15px; margin: 20px 0 6px; }
  .notes { margin-top: 14px; font-size: 12px; color: #666; }
  .notes ul { margin: 6px 0 0; padding-inline-start: 18px; }
  .stamp { margin-top: 18px; font-size: 11px; color: #888; }
  .toolbar { max-width: 1100px; margin: 0 auto 12px; display: flex; gap: 8px; justify-content: flex-end; }
  .toolbar button {
    font: inherit; padding: 8px 16px; border-radius: 6px; border: 1px solid #c3cbd6;
    background: #fff; cursor: pointer;
  }
  .toolbar button.primary { background: #1f4e8c; border-color: #1f4e8c; color: #fff; }
  @media print {
    body { background: #fff; padding: 0; }
    /* Keep the header and total shading when printed from the browser. */
    * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .sheet { box-shadow: none; padding: 0; max-width: none; }
    .toolbar { display: none; }
    /* The header row repeats at the top of every page, the identity line at
       the bottom of every page, so no printed page is ever orphaned. */
    thead { display: table-header-group; }
    tfoot { display: table-row-group; }
    tr { page-break-inside: avoid; }
    tfoot tr { break-inside: avoid; }
    .print-foot { display: block; position: fixed; bottom: 0; inset-inline: 0; }
  }
  .print-foot { display: none; font-size: 10px; color: #888; margin-top: 10px; }
  /* A page is a sheet: it breaks after itself, and its footer belongs to it. */
  .page { break-after: page; page-break-after: always; }
  .page:last-of-type { break-after: auto; page-break-after: auto; }
  .page-foot { margin-top: 8px; padding-top: 6px; border-top: 1px solid #d5d9e0;
               font-size: 10px; color: #666; display: flex; justify-content: space-between; }
</style>
</head>
<body>
  <div class="toolbar">
    <button class="primary" onclick="window.print()">${
      rtl ? 'طباعة / حفظ PDF' : 'Print / Save as PDF'
    }</button>
    <button onclick="window.close()">${rtl ? 'إغلاق' : 'Close'}</button>
  </div>
  <div class="sheet">
    <div class="head">
      ${logo ? `<img class="logo" src="${logo}" alt="">` : ''}
      <div>
        <h1>${escapeHtml(title)}</h1>
        <div class="company">${escapeHtml(companyName)}</div>
        ${companyDetailsHtml ? `<div class="company-details">${companyDetailsHtml}</div>` : ''}
      </div>
    </div>
    <div class="meta">${meta}</div>
    ${pageHtml}
    ${sectionsHtml}
    ${notes ? `<div class="notes"><ul>${notes}</ul></div>` : ''}
    <div class="stamp">${rtl ? 'أُنشئ في' : 'Generated'} ${stamp}</div>
    <div class="print-foot">${escapeHtml(companyName)} — ${escapeHtml(title)} — ${stamp}</div>
  </div>
  ${options.autoPrint ? '<script>window.addEventListener("load",()=>setTimeout(()=>window.print(),300));</script>' : ''}
</body>
</html>`;
}

/// A figure as a person reads it on paper: thousands separators and at least two decimals
/// (never fewer, never rounded: the stored digits are kept up to four decimals).
/// A line number counts rows; it is never shown as an amount ("1", not "1.00").
function isCounterColumn(column: { key: string; labelEn: string }): boolean {
  return column.key === 'lineNumber' || column.labelEn === '#';
}

/// A money figure as a statement carries it: thousands separators and exactly
/// two decimals, rounded half up on the digit string so no binary float is
/// ever involved. A whole amount keeps its ".00" - it is a sum of money, not a
/// count.
export function printMoney(text: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(text ?? '').trim());
  if (!m) return String(text ?? '');
  const negative = m[1] === '-';
  const whole = m[2];
  const fraction = (m[3] ?? '').padEnd(3, '0');
  const kept = fraction.slice(0, 2);
  const roundUp = fraction.charCodeAt(2) >= 0x35; // '5'
  let digits = BigInt(whole + kept) + (roundUp ? 1n : 0n);
  const padded = digits.toString().padStart(3, '0');
  const pounds = padded.slice(0, padded.length - 2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const piastres = padded.slice(padded.length - 2);
  const isZero = /^0+$/.test(kept) && /^0+$/.test(whole) && !roundUp;
  return `${negative && !isZero ? '-' : ''}${pounds}.${piastres}`;
}

export function printNumber(text: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m) return text;
  const whole = m[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let frac = m[3] ?? '';
  while (frac.length > 2 && frac.endsWith('0')) frac = frac.slice(0, -1);
  while (frac.length < 2) frac += '0';
  return `${m[1]}${whole}.${frac}`;
}

/// The time on the page is the company's (Cairo), with the zone written, not UTC without a label.
export function cairoStamp(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(at);
  const g = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')} (Cairo)`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/// Referenced so the type is exported from one place for the workbook code.
export type { Worksheet };
