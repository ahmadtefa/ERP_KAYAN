import 'package:data_table_2/data_table_2.dart';
import 'package:flutter/material.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/widgets/table_stripes.dart';

/// A short label in the reader's language.
String _t(BuildContext context, String ar, String en) =>
    Localizations.localeOf(context).languageCode == 'ar' ? ar : en;

/// True when an amount that arrived as a string is below zero.
bool cashIsNegative(String raw) => raw.trim().startsWith('-');

/// The value in hundredths, so totals are added as whole numbers and never
/// drift the way a double does on money.
BigInt cashCents(String raw) {
  final value = raw.trim();
  if (value.isEmpty) return BigInt.zero;
  final negative = value.startsWith('-');
  final digits = negative ? value.substring(1) : value;
  final parts = digits.split('.');
  final whole = parts.first.isEmpty ? '0' : parts.first;
  final fraction =
      (parts.length > 1 ? parts[1] : '').padRight(2, '0').substring(0, 2);
  final total = BigInt.parse('$whole$fraction');
  return negative ? -total : total;
}

/// Hundredths back to the decimal string the screen formats.
String cashMoney(BigInt cents) {
  final negative = cents.isNegative;
  final digits = cents.abs().toString().padLeft(3, '0');
  final whole = digits.substring(0, digits.length - 2);
  final fraction = digits.substring(digits.length - 2);
  return '${negative ? '-' : ''}$whole.$fraction';
}

/// One row per movement, oldest first, the balance running down the page.
///
/// The opening balance is a line of its own above the movements and the
/// closing balance closes the page below them, because that is how the paper
/// statement an accountant is used to reads. Everything is one table: a card
/// per movement turns seven comparable figures into seven separate paragraphs.
class CashStatementTable extends StatelessWidget {
  const CashStatementTable({
    super.key,
    required this.rows,
    required this.opening,
    required this.closing,
    required this.vertical,
    required this.horizontal,
    required this.dayLabel,
  });

  final List<Json> rows;
  final String opening;
  final String closing;
  final ScrollController vertical;
  final ScrollController horizontal;
  final String Function(String) dayLabel;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;

    final numberStyle = theme.textTheme.bodyMedium?.copyWith(
      fontFeatures: const [FontFeature.tabularFigures()],
    );

    Widget amountCell(
      String raw, {
      bool bold = false,
      bool toneNegative = true,
    }) {
      final negative = cashIsNegative(raw);
      return Align(
        // A number is read from its left edge, the same edge in every row, so
        // the digits line up and a column of them can be scanned. In an
        // Arabic screen this is the physical left.
        alignment: AlignmentDirectional.centerEnd,
        // The digits read left to right even on an Arabic page: a minus that
        // bidi moves to the far end ("20,903.25-") reads as a different number
        // from the one the ledger holds.
        child: Directionality(
          textDirection: TextDirection.ltr,
          child: Text(
            raw.isEmpty ? '—' : formatAmount(raw, decimals: 2),
            style: numberStyle?.copyWith(
              fontWeight: bold ? FontWeight.w700 : null,
              color: toneNegative && negative ? scheme.error : null,
            ),
          ),
        ),
      );
    }

    Widget plainCell(String value, {bool bold = false}) => Align(
          alignment: AlignmentDirectional.centerStart,
          child: Text(
            value,
            style: theme.textTheme.bodyMedium?.copyWith(
              fontWeight: bold ? FontWeight.w700 : null,
            ),
          ),
        );

    final headerBand =
        theme.dataTableTheme.headingRowColor?.resolve({}) ?? scheme.primary;
    final bandText =
        theme.dataTableTheme.headingTextStyle ?? theme.textTheme.labelLarge;

    final headers = [
      _t(context, 'التاريخ', 'Date'),
      _t(context, 'نوع المستند', 'Document type'),
      _t(context, 'رقم المستند', 'Document no.'),
      _t(context, 'البيان', 'Description'),
      _t(context, 'مدين', 'Debit'),
      _t(context, 'دائن', 'Credit'),
      _t(context, 'الرصيد', 'Balance'),
    ];
    const numericFrom = 4;
    // Every column has its width except the description, which takes whatever
    // is left: the statement fills the page instead of floating in the middle
    // of it with empty margins either side.
    // The balance is the column the reader is following, so at a narrow window
    // every column gives up a little width rather than the last one falling off
    // the edge: seven columns fit inside 1024 without any sideways scroll.
    final compact = MediaQuery.sizeOf(context).width < 1200;
    final fixed = compact
        ? const <double>[92, 116, 104, 0, 104, 104, 118]
        : const <double>[110, 150, 130, 0, 130, 130, 140];
    final descriptionFloor = compact ? 190.0 : 300.0;
    final fixedTotal = fixed.fold<double>(0, (sum, width) => sum + width);

    DataCell blank() => const DataCell(SizedBox.shrink());

    DataRow bandRow(String label, String value) => DataRow(
          color: WidgetStatePropertyAll(
            scheme.surfaceContainerHighest.withValues(alpha: 0.6),
          ),
          cells: [
            DataCell(plainCell('', bold: true)),
            DataCell(plainCell('', bold: true)),
            DataCell(plainCell('', bold: true)),
            DataCell(plainCell(label, bold: true)),
            blank(),
            blank(),
            DataCell(amountCell(value, bold: true)),
          ],
        );

    final tableRows = <DataRow>[
      bandRow(_t(context, 'رصيد أول المدة', 'Opening balance'), opening),
      for (var index = 0; index < rows.length; index++)
        DataRow(
          // The stripe the rest of the program uses, so the eye can follow one
          // row across seven columns without losing its place.
          color: TableRowTint.states(context, index),
          cells: [
            DataCell(plainCell(dayLabel(text(rows[index], 'entryDate')))),
            DataCell(
              plainCell(
                cashDocumentType(
                  context,
                  text(rows[index], 'sourceType'),
                  moneyIn: !cashIsNegative(amount(rows[index], 'debit')) &&
                      amount(rows[index], 'debit').trim() != '0' &&
                      amount(rows[index], 'debit').trim() != '0.0000',
                ),
              ),
            ),
            DataCell(
              plainCell(
                text(
                  rows[index],
                  'sourceNumber',
                  fallback: text(rows[index], 'entryNumber'),
                ),
              ),
            ),
            DataCell(
              plainCell(
                text(
                  rows[index],
                  'description',
                  fallback: text(rows[index], 'entryNumber'),
                ),
              ),
            ),
            DataCell(amountCell(amount(rows[index], 'debit'))),
            DataCell(amountCell(amount(rows[index], 'credit'))),
            DataCell(
              amountCell(amount(rows[index], 'runningBalance'), bold: true),
            ),
          ],
        ),
      bandRow(_t(context, 'رصيد آخر المدة', 'Closing balance'), closing),
    ];

    if (rows.isEmpty) {
      tableRows.insert(
        1,
        DataRow(
          cells: [
            blank(),
            blank(),
            blank(),
            DataCell(
              plainCell(
                _t(
                  context,
                  'مفيش حركات في الفترة المختارة — الرصيدين فوق وتحت زي ما هما',
                  'No movements in this period — the two balances above and below still stand',
                ),
              ),
            ),
            blank(),
            blank(),
            blank(),
          ],
        ),
      );
    }

    final bars = ScrollbarThemeData(
      thumbVisibility: const WidgetStatePropertyAll(true),
      thickness: const WidgetStatePropertyAll(7),
      radius: const Radius.circular(4),
      // A quiet grey thumb: the balance column is where the eye has to land,
      // and a coloured bar drawn over its edge reads as a mark on the number.
      thumbColor: WidgetStatePropertyAll(scheme.outlineVariant),
    );

    return Padding(
      padding: const EdgeInsetsDirectional.only(
        start: AppSpacing.md,
        end: AppSpacing.md,
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final floor =
              fixedTotal + descriptionFloor + (compact ? 60 : 140);
          final width =
              constraints.maxWidth > floor ? constraints.maxWidth : floor;
          return ScrollbarTheme(
            data: bars,
            child: DataTable2(
              showCheckboxColumn: false,
              // The heading is row zero and never scrolls away.
              fixedTopRows: 1,
              isVerticalScrollBarVisible: true,
              isHorizontalScrollBarVisible: true,
              scrollController: vertical,
              horizontalScrollController: horizontal,
              columnSpacing: compact ? 8 : AppSpacing.md,
              horizontalMargin: compact ? 8 : AppSpacing.md,
              dividerThickness: 0.4,
              minWidth: width,
              headingRowColor: WidgetStatePropertyAll(headerBand),
              columns: [
                for (var index = 0; index < headers.length; index++)
                  index == 3
                      ? DataColumn2(
                          label: Text(
                            headers[index],
                            softWrap: false,
                            style: bandText
                                ?.copyWith(color: bandText.color ?? Colors.white),
                          ),
                          size: ColumnSize.L,
                        )
                      : DataColumn2(
                          label: Text(
                            headers[index],
                            softWrap: false,
                            style: bandText
                                ?.copyWith(color: bandText.color ?? Colors.white),
                          ),
                          numeric: index >= numericFrom,
                          fixedWidth: fixed[index],
                        ),
              ],
              rows: tableRows,
            ),
          );
        },
      ),
    );
  }
}

/// The document behind a ledger line, in the reader's language.
///
/// The server stores the source as a code (SALES_INVOICE, CASH_VOUCHER …); a
/// statement that printed the code would be the database speaking, not the
/// accountant's page.
String cashDocumentType(BuildContext context, String code, {bool moneyIn = false}) {
  final arabic = Localizations.localeOf(context).languageCode == 'ar';
  final known = <String, (String ar, String en)>{
    'SALES_INVOICE': ('فاتورة بيع', 'Sales invoice'),
    'PURCHASE_INVOICE': ('فاتورة شراء', 'Purchase invoice'),
    'SALES_RETURN': ('مرتجع بيع', 'Sales return'),
    'PURCHASE_RETURN': ('مرتجع شراء', 'Purchase return'),
    // The server writes one source code for both vouchers - the receipt and
    // the payment are the same document type to the ledger. Which one it was
    // is in the direction the money moved on this account, so the statement
    // says "receipt" for money in and "payment" for money out rather than a
    // word that could be either.
    'CASH_VOUCHER': moneyIn
        ? ('سند قبض', 'Receipt voucher')
        : ('سند صرف', 'Payment voucher'),
    'RECEIPT_VOUCHER': ('سند قبض', 'Receipt voucher'),
    'PAYMENT_VOUCHER': ('سند صرف', 'Payment voucher'),
    'CASH_TRANSFER': ('تحويل نقدية', 'Cash transfer'),
    'OPENING_BALANCE': ('رصيد افتتاحي', 'Opening balance'),
    'JOURNAL_ENTRY': ('قيد يومية', 'Journal entry'),
    'MANUAL': ('قيد يومية', 'Journal entry'),
  };
  if (code.isEmpty) return arabic ? 'قيد يومية' : 'Journal entry';
  final hit = known[code.toUpperCase()];
  if (hit != null) return arabic ? hit.$1 : hit.$2;
  // An unmapped source is shown as the code it is, not hidden: a movement
  // whose document cannot be named is still a movement.
  return code;
}
