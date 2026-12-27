import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart' show DateFormat;

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../providers/cash_providers.dart';
import '../widgets/cash_statement_table.dart';
import '../widgets/cash_statement_toolbar.dart';

/// A short label in the reader's language.
String _t(BuildContext context, String ar, String en) =>
    Localizations.localeOf(context).languageCode == 'ar' ? ar : en;

/// Rows per page. Fifty is a printed page: enough to read the shape of a
/// month, few enough that the table never becomes a scroll to the bottom.
const int _pageSize = 50;

/// The statement of one cash box or bank account: every movement of a period,
/// in order, with the balance it left behind.
///
/// This used to be a 640×420 dialogue that stacked each movement as its own
/// card: no period, no opening balance, no totals, no search, and no way to
/// print it. A bank statement without a period and without a printout is not a
/// smaller version of the report - it is the report missing. So it is a screen
/// of its own now, laid out the way an accountant reads a ledger: one row per
/// movement, the oldest first, the balance running down the page, the opening
/// balance above the movements and the closing balance below them.
class CashStatementScreen extends ConsumerStatefulWidget {
  const CashStatementScreen({super.key, required this.cashAccountId});

  final String cashAccountId;

  @override
  ConsumerState<CashStatementScreen> createState() =>
      _CashStatementScreenState();
}

class _CashStatementScreenState extends ConsumerState<CashStatementScreen> {
  late DateTime _from;
  late DateTime _to;
  final _search = TextEditingController();
  String _query = '';
  int _page = 0;
  /// The rows the last build drew, in period order. A jump to a date looks
  /// here rather than re-reading the statement.
  List<Json> _rows = const [];
  final _vertical = ScrollController();
  final _horizontal = ScrollController();

  @override
  void initState() {
    super.initState();
    _backToTheYear();
  }

  @override
  void dispose() {
    _search.dispose();
    _vertical.dispose();
    _horizontal.dispose();
    super.dispose();
  }

  void _backToTheYear() {
    final now = DateTime.now();
    _from = DateTime(now.year, 1, 1);
    _to = now;
  }

  String get _fromIso => _fmt(_from);
  String get _toIso => _fmt(_to);

  static String _fmt(DateTime date) =>
      '${date.year.toString().padLeft(4, '0')}-'
      '${date.month.toString().padLeft(2, '0')}-'
      '${date.day.toString().padLeft(2, '0')}';

  String _dayLabel(String raw) {
    final parsed = DateTime.tryParse(raw);
    if (parsed == null) return raw;
    return DateFormat('yyyy-MM-dd').format(parsed);
  }

  Future<void> _pickPeriod() async {
    final picked = await showDateRangePicker(
      context: context,
      firstDate: DateTime(2000),
      lastDate: DateTime(DateTime.now().year + 5),
      initialDateRange: DateTimeRange(start: _from, end: _to),
    );
    if (picked == null) return;
    setState(() {
      _from = picked.start;
      _to = picked.end;
      _page = 0;
    });
  }

  /// Reaching a month is one click, not a scroll through the whole year.
  void _usePreset(StatementPeriod preset) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final start = switch (preset) {
      StatementPeriod.thisMonth => DateTime(now.year, now.month, 1),
      StatementPeriod.lastMonth => DateTime(now.year, now.month - 1, 1),
      StatementPeriod.lastThreeMonths => DateTime(now.year, now.month - 2, 1),
      StatementPeriod.yearToDate => DateTime(now.year, 1, 1),
    };
    final end =
        preset == StatementPeriod.lastMonth ? DateTime(now.year, now.month, 0) : today;
    setState(() {
      _from = start;
      _to = end;
      _page = 0;
    });
  }

  /// The page holding the first movement on or after [date]. The period and
  /// the balances stay exactly as they were: the reader asked to be taken to a
  /// day, not to be given a different statement.
  void _jumpToDate(DateTime date) {
    final wanted = _fmt(date);
    final index = _rows.indexWhere(
      (row) => text(row, 'entryDate').compareTo(wanted) >= 0,
    );
    final target = index < 0 ? _rows.length - 1 : index;
    if (target < 0) return;
    setState(() => _page = target ~/ _pageSize);
    if (_vertical.hasClients) _vertical.jumpTo(0);
  }

  void _clearFilters() {
    setState(() {
      _search.clear();
      _query = '';
      _page = 0;
      _backToTheYear();
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final key = (id: widget.cashAccountId, from: _fromIso, to: _toIso);
    final statement = ref.watch(cashStatementDetailProvider(key));

    final account = statement.asData?.value['cashAccount'] is Map
        ? Map<String, dynamic>.from(
            statement.asData!.value['cashAccount'] as Map,
          )
        : const <String, dynamic>{};
    final name = localizedRecordName(account, arabic: arabic);
    final code = text(account, 'code');

    return ModuleScaffold(
      title: _t(context, 'كشف حساب', 'Statement'),
      subtitle: [code, name].where((part) => part.isNotEmpty).join(' — '),
      trailing: IconButton(
        tooltip: l10n.refresh,
        onPressed: () => ref.invalidate(cashStatementDetailProvider(key)),
        icon: const Icon(Icons.refresh),
      ),
      body: statement.when(
        loading: () => const LoadingView(),
        error: (error, _) => ErrorView(
          message: error,
          onRetry: () => ref.invalidate(cashStatementDetailProvider(key)),
        ),
        data: (data) {
          final all = listOf(data['movements']);
          final opening = text(data, 'opening', fallback: '0');
          final closing = text(data, 'closing', fallback: '0');

          // The search narrows what is shown, never what the balances mean:
          // opening and closing are the period's own figures and arrive from
          // the server for exactly the dates above the table.
          final needle = _query.trim().toLowerCase();
          final rows = needle.isEmpty
              ? all
              : all.where((row) {
                  final type = text(row, 'sourceType');
                  final haystack = [
                    text(row, 'description'),
                    text(row, 'entryNumber'),
                    text(row, 'sourceNumber'),
                    type,
                    cashDocumentType(
                      context,
                      type,
                      moneyIn: cashCents(amount(row, 'debit')) > BigInt.zero,
                    ),
                  ].join(' ').toLowerCase();
                  return haystack.contains(needle);
                }).toList();

          var debit = BigInt.zero;
          var credit = BigInt.zero;
          for (final row in all) {
            debit += cashCents(amount(row, 'debit'));
            credit += cashCents(amount(row, 'credit'));
          }

          final pageCount =
              rows.isEmpty ? 1 : ((rows.length - 1) ~/ _pageSize) + 1;
          final page = _page.clamp(0, pageCount - 1);
          final start = page * _pageSize;
          final end = (start + _pageSize).clamp(0, rows.length);
          final pageRows = rows.sublist(start, end);
          _rows = rows;

          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              CashStatementToolbar(
                from: _fromIso,
                to: _toIso,
                accountId: widget.cashAccountId,
                search: _search,
                query: _query,
                onQuery: (value) => setState(() {
                  _query = value;
                  _page = 0;
                }),
                onPickPeriod: _pickPeriod,
                onPreset: _usePreset,
                onClear: _clearFilters,
                onJumpToDate: _jumpToDate,
              ),
              _Summary(
                opening: opening,
                debit: cashMoney(debit),
                credit: cashMoney(credit),
                closing: closing,
              ),
              const SizedBox(height: AppSpacing.sm),
              Expanded(
                child: CashStatementTable(
                  rows: pageRows,
                  opening: opening,
                  closing: closing,
                  vertical: _vertical,
                  horizontal: _horizontal,
                  dayLabel: _dayLabel,
                ),
              ),
              _Pager(
                shown: pageRows.length,
                total: rows.length,
                page: page,
                pageCount: pageCount,
                onPage: (value) => setState(() => _page = value),
              ),
            ],
          );
        },
      ),
    );
  }
}

/// Opening balance, the two totals and the closing balance, before the rows.
class _Summary extends StatelessWidget {
  const _Summary({
    required this.opening,
    required this.debit,
    required this.credit,
    required this.closing,
  });

  final String opening;
  final String debit;
  final String credit;
  final String closing;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    Widget figure(String label, String value, {bool strong = false}) =>
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                label,
                style: Theme.of(context)
                    .textTheme
                    .labelSmall
                    ?.copyWith(color: scheme.onSurfaceVariant),
              ),
              const SizedBox(height: 2),
              Directionality(
                textDirection: TextDirection.ltr,
                child: Text(
                  formatAmount(value, decimals: 2),
                  style: Theme.of(context).textTheme.titleSmall?.copyWith(
                        fontWeight: strong ? FontWeight.w800 : FontWeight.w600,
                        fontFeatures: const [FontFeature.tabularFigures()],
                        color: cashIsNegative(value) ? scheme.error : null,
                      ),
                ),
              ),
            ],
          ),
        );

    return Container(
      margin: const EdgeInsets.symmetric(horizontal: AppSpacing.md),
      padding: const EdgeInsets.symmetric(
        horizontal: AppSpacing.md,
        vertical: AppSpacing.sm,
      ),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest.withValues(alpha: 0.45),
        borderRadius: BorderRadius.circular(AppRadii.md),
        border: Border.all(color: scheme.outlineVariant),
      ),
      child: Row(
        children: [
          figure(_t(context, 'رصيد أول المدة', 'Opening balance'), opening),
          figure(_t(context, 'إجمالي مدين', 'Total debit'), debit),
          figure(_t(context, 'إجمالي دائن', 'Total credit'), credit),
          figure(
            _t(context, 'رصيد آخر المدة', 'Closing balance'),
            closing,
            strong: true,
          ),
        ],
      ),
    );
  }
}

/// Where the reader is in the list: "51–100 / 1,240", and the way to the next
/// page without scrolling through everything in between.
class _Pager extends StatelessWidget {
  const _Pager({
    required this.shown,
    required this.total,
    required this.page,
    required this.pageCount,
    required this.onPage,
  });

  final int shown;
  final int total;
  final int page;
  final int pageCount;
  final ValueChanged<int> onPage;

  @override
  Widget build(BuildContext context) {
    final first = total == 0 ? 0 : page * _pageSize + 1;
    final last = total == 0 ? 0 : page * _pageSize + shown;
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.md,
        0,
        AppSpacing.md,
        AppSpacing.sm,
      ),
      child: Row(
        children: [
          Text(
            total == 0
                ? _t(context, 'لا توجد حركات', 'No movements')
                : _t(context, 'حركات', 'movements'),
            style: Theme.of(context).textTheme.bodySmall,
          ),
          if (total > 0) ...[
            const SizedBox(width: 6),
            // The range reads left to right even in an Arabic sentence: a
            // swapped pair ("50–1") is a range nobody can trust.
            Directionality(
              textDirection: TextDirection.ltr,
              child: Text(
                '$first–$last / $total',
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
              ),
            ),
          ],
          const Spacer(),
          IconButton(
            tooltip: _t(context, 'السابق', 'Previous'),
            onPressed: page > 0 ? () => onPage(page - 1) : null,
            icon: const Icon(Icons.chevron_right, size: 20),
          ),
          Directionality(
            textDirection: TextDirection.ltr,
            child: Text(
              '${page + 1} / $pageCount',
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
            ),
          ),
          IconButton(
            tooltip: _t(context, 'التالي', 'Next'),
            onPressed: page + 1 < pageCount ? () => onPage(page + 1) : null,
            icon: const Icon(Icons.chevron_left, size: 20),
          ),
        ],
      ),
    );
  }
}
