/// A report reduced to a plain table, so that one writer can render it as
/// Excel, as CSV or as a printable page without knowing which report it is.

export interface TableColumn {
  key: string;
  labelEn: string;
  labelAr: string;
  /// Numbers are written as numbers into a spreadsheet and right-aligned in
  /// print, so the column type has to travel with the column.
  numeric?: boolean;
  /// Excel column width in characters. Sensible defaults are computed when
  /// this is left out.
  width?: number;
  /// A yes/no column. Written as Yes/No in the file rather than true/false,
  /// which is what a person reading it expects.
  boolean?: boolean;
  /// A date. Written in the reader's format, and as a real date in Excel so it
  /// can be sorted and filtered rather than treated as text.
  date?: boolean;
  /// Kept in the spreadsheet and on screen, left off the printed page: an
  /// account code helps whoever reads the data and only crowds the paper a
  /// manager signs.
  printHidden?: boolean;
  /// A money column: written with exactly two decimals, rounded half up. A
  /// statement is read in pounds and piastres, not in the four decimals the
  /// ledger stores.
  money?: boolean;
}

export interface TableTotal {
  labelEn: string;
  labelAr: string;
  value: string;
  /// How many of the leading columns the label spans in the printed page.
  stretch?: number;
  /// Key of the column the value is printed under (its label spans the columns before it).
  /// Without it the value sits under the last column.
  column?: string;
}

export interface TableMeta {
  labelEn: string;
  labelAr: string;
  value: string;
}

/// How a row reads: a section heading, a subtotal, the bottom line.
export type ReportRowStyle = 'section' | 'subtotal' | 'total';

export type ReportRow = Record<string, unknown> & { __style?: ReportRowStyle };

/// A second block on the same sheet: its own heading, its own columns, its
/// own rows. Used where a document has a part that is not a difference - a
/// stock take lists the items nobody counted beside the differences, and the
/// printed sheet has to carry the same list the screen shows.
export interface ReportSection {
  titleEn: string;
  titleAr: string;
  columns: TableColumn[];
  rows: Array<Record<string, unknown>>;
}

export interface ReportTable {
  slug: string;
  titleEn: string;
  titleAr: string;
  meta: TableMeta[];
  columns: TableColumn[];
  /// Anything the report returned. The writer turns each value into text,
  /// and a null or missing value becomes an empty cell rather than "null".
  /// A row may carry `__style` to say it is a section heading, a subtotal or
  /// the bottom line; the writers give those weight and print nothing else.
  rows: ReportRow[];
  totals: TableTotal[];
  notes: Array<{ en: string; ar: string }>;
  /// Optional extra blocks printed under the main table. Absent means none.
  sections?: ReportSection[];
}
