import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../app/theme/design_tokens.dart';
import '../../../core/error/failure.dart';
import '../../../core/json/amount_format.dart';
import '../../../core/json/json_utils.dart';
import '../../../shared/extensions/l10n_extension.dart';
import '../../../shared/utils/account_name.dart';
import '../../../shared/widgets/data_dialog.dart';
import '../../../shared/widgets/records_table.dart';
import '../../../shared/widgets/status_pill.dart';
import '../../../shared/widgets/state_views.dart';
import '../../accounting/presentation/providers/chart_of_accounts_providers.dart';
import '../../auth/domain/entities/app_user.dart';
import '../../auth/presentation/providers/auth_providers.dart';
import '../../common/presentation/screens/module_scaffold.dart';
import '../../settings/presentation/providers/company_providers.dart';
import '../../data/presentation/widgets/export_actions.dart';
import 'report_providers.dart';

/// The reporting period every tab shares.
class Period {
  const Period(this.from, this.to);

  final String from;
  final String to;

  static Period thisYear() {
    final now = DateTime.now();
    String padded(int value) => value.toString().padLeft(2, '0');
    return Period(
      '${now.year}-01-01',
      '${now.year}-${padded(now.month)}-${padded(now.day)}',
    );
  }
}

/// The period every report tab shares. Public so a test can pin it: a picture
/// of a report must not change because the calendar moved.
class PeriodController extends Notifier<Period> {
  @override
  Period build() => Period.thisYear();

  void set(Period period) => state = period;
}

final periodProvider = NotifierProvider<PeriodController, Period>(
  PeriodController.new,
);

/// The account the ledger tab is showing.
///
/// Held above the tab so the download and print buttons can see it: a ledger
/// without an account is not a report, and exporting the wrong account's
/// ledger would be worse than not exporting at all.
class _LedgerAccountController extends Notifier<String?> {
  @override
  String? build() => null;

  void choose(String? accountId) => state = accountId;
}

final ledgerAccountProvider =
    NotifierProvider<_LedgerAccountController, String?>(
      _LedgerAccountController.new,
    );

/// The filters the operational reports keep while the user moves between
/// tabs - a status chosen for sales stays chosen for sales.
class _FilterController extends Notifier<String> {
  _FilterController(this.initial);
  final String initial;

  @override
  String build() => initial;

  void choose(String value) => state = value;
}

final salesStatusProvider = NotifierProvider<_FilterController, String>(
  () => _FilterController('ALL'),
);
final purchaseStatusProvider = NotifierProvider<_FilterController, String>(
  () => _FilterController('ALL'),
);
final paymentsKindProvider = NotifierProvider<_FilterController, String>(
  () => _FilterController('ALL'),
);
final outstandingKindProvider = NotifierProvider<_FilterController, String>(
  () => _FilterController('ALL'),
);
/// Stagnant stock is measured in idle days back from the report date, so its
/// only window control is this one - the period above the tabs does not
/// shorten or lengthen it.
final stagnantDaysProvider = NotifierProvider<_FilterController, String>(
  () => _FilterController('90'),
);
final stagnantZeroProvider = NotifierProvider<_FilterController, String>(
  () => _FilterController('HIDE'),
);

/// Trial balance, profit and loss, party balances and the account ledger.
class ReportsScreen extends ConsumerStatefulWidget {
  const ReportsScreen({super.key, this.initialTab});

  /// Report slug passed by the Outputs centre for a direct-open report.
  final String? initialTab;

  @override
  ConsumerState<ReportsScreen> createState() => _ReportsScreenState();
}

class _ReportsScreenState extends ConsumerState<ReportsScreen>
    with TickerProviderStateMixin {
  late TabController _tabs;
  List<int> _visibleTabs = const [];
  bool _tabsInitialized = false;

  static const _tabSlugs = <String>[
    'trial-balance', 'profit-and-loss', 'balance-sheet', 'cash-flow',
    'equity-changes', 'customer-balances', 'supplier-balances',
    'account-ledger', 'general-journal', 'sales', 'purchases', 'payments',
    'cash', 'outstanding-invoices', 'expenses', 'income',
    'receivables-reconciliation', 'payables-reconciliation', 'fixed-assets',
    'cost-centers', 'budgets', 'reconciliation-center', 'vat-return',
    'stagnant-stock', 'receivables-aging', 'item-profit',
    'reorder-suggestions', 'daily-summary', 'stock-valuation',
    'customer-profit',
  ];

  @override
  void initState() {
    super.initState();
    _tabs = TabController(length: 0, vsync: this);
  }

  @override
  void dispose() {
    _tabs.dispose();
    super.dispose();
  }

  void _updateVisibleTabs(AppUser? user) {
    final visible = <int>[
      for (var i = 0; i < _tabSlugs.length; i++)
        if (_mayReadReport(user, _tabSlugs[i])) i,
    ];
    if (_tabsInitialized && visible.join(',') == _visibleTabs.join(',')) return;
    final previous = _visibleTabs.isNotEmpty ? _visibleTabs[_tabs.index] : null;
    final preferred = previous ?? _tabSlugs.indexOf(widget.initialTab ?? '');
    final position = visible.indexOf(preferred);
    _tabs.dispose();
    _visibleTabs = visible;
    _tabsInitialized = true;
    _tabs = TabController(
      length: visible.length,
      initialIndex: position < 0 ? 0 : position,
      vsync: this,
    )..addListener(() {
        if (mounted) setState(() {});
      });
  }

  void _openOriginalTab(int originalIndex) {
    final index = _visibleTabs.indexOf(originalIndex);
    if (index >= 0) _tabs.animateTo(index);
  }

  int get _originalIndex => _visibleTabs.isEmpty ? -1 : _visibleTabs[_tabs.index];

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final period = ref.watch(periodProvider);
    final user = ref.watch(currentUserProvider);
    _updateVisibleTabs(user);
    final mayReadCurrentReport = _visibleTabs.isNotEmpty;

    return ModuleScaffold(
      title: l10n.reports,
      trailing: Wrap(
        spacing: 12,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Text('${l10n.from}: ${period.from}'),
          Text('${l10n.to}: ${period.to}'),
          OutlinedButton.icon(
            onPressed: _pickPeriod,
            icon: const Icon(Icons.date_range_outlined),
            label: Text(l10n.period),
          ),
          IconButton(
            tooltip: l10n.retry,
            icon: const Icon(Icons.refresh),
            onPressed: () => ref.invalidate(reportProvider),
          ),
        ],
      ),
      body: Column(
        children: [
          if (_visibleTabs.isNotEmpty)
            _ReportMenus(
              labels: {
                'trial-balance': l10n.trialBalance,
                'profit-and-loss': l10n.profitAndLoss,
                'balance-sheet': _t(context, 'الميزانية العمومية', 'Balance sheet'),
                'cash-flow': _t(context, 'التدفقات النقدية', 'Cash flow'),
                'equity-changes':
                    _t(context, 'التغيرات في حقوق الملكية', 'Changes in equity'),
                'customer-balances': l10n.customerBalances,
                'supplier-balances': l10n.supplierBalances,
                'account-ledger': l10n.accountLedger,
                'general-journal': _t(context, 'اليومية العامة', 'General journal'),
                'sales': l10n.sales,
                'purchases': l10n.purchases,
                'payments': _t(context, 'المقبوضات والمدفوعات', 'Payments'),
                'cash': _t(context, 'النقدية', 'Cash'),
                'outstanding-invoices':
                    _t(context, 'الفواتير غير المسددة', 'Outstanding invoices'),
                'expenses': l10n.expenses,
                'income': _t(context, 'الإيرادات', 'Income'),
                'receivables-reconciliation':
                    _t(context, 'تسوية العملاء', 'Receivables reconciliation'),
                'payables-reconciliation':
                    _t(context, 'تسوية الموردين', 'Payables reconciliation'),
                'fixed-assets': l10n.fixedAssets,
                'cost-centers': l10n.costCenterReport,
                'budgets': l10n.budgetReport,
                'reconciliation-center':
                    _t(context, 'مركز التسويات', 'Reconciliation center'),
                'vat-return': _t(context, 'إقرار القيمة المضافة', 'VAT return'),
                'stagnant-stock': _t(context, 'المخزون الراكد', 'Stagnant inventory'),
                'receivables-aging': _t(context, 'تقرير الأعمار', 'Aging report'),
                'item-profit': _t(context, 'ربح الأصناف', 'Item profit'),
                'reorder-suggestions':
                    _t(context, 'اقتراحات إعادة الطلب', 'Reorder suggestions'),
                'daily-summary': _t(context, 'ملخص اليوم', 'Daily summary'),
                'stock-valuation': _t(context, 'تقييم المخزون', 'Stock valuation'),
                'customer-profit':
                    _t(context, 'ربحية العملاء', 'Customer profit'),
              },
              slugs: _tabSlugs,
              visible: _visibleTabs,
              selected: _originalIndex,
              onPick: (original) => _openOriginalTab(original),
            ),
          // The branch filter and the export buttons share one line: the
          // reports screen is read for its figures, and two separate control
          // rows above them cost more room than either control is worth.
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
            child: Row(
              children: [
                Builder(
                  builder: (context) {
                    final branches =
                        ref.watch(branchesProvider).asData?.value ?? const [];
                    final chosen = ref.watch(reportBranchProvider);
                    // A branch that is no longer in the list must not keep
                    // filtering requests while the picker shows "All branches".
                    if (branches.isNotEmpty &&
                        chosen != null &&
                        !branches.any((b) => text(b, 'id') == chosen)) {
                      Future.microtask(
                        () => ref
                            .read(reportBranchProvider.notifier)
                            .choose(null),
                      );
                    }
                    // The cost-centre report is read from the whole company
                    // ledger and has no branch filter, so a picker above it
                    // would promise a filter it cannot apply.
                    if (branches.length < 2 || _originalIndex == 19) {
                      return const SizedBox.shrink();
                    }
                    final arabic =
                        Localizations.localeOf(context).languageCode == 'ar';
                    return DropdownButton<String?>(
                      value: branches.any(
                            (b) => text(b, 'id') == ref.watch(reportBranchProvider),
                          )
                          ? ref.watch(reportBranchProvider)
                          : null,
                      hint: Text(_t(context, 'كل الفروع', 'All branches')),
                      items: [
                        DropdownMenuItem<String?>(
                          value: null,
                          child: Text(_t(context, 'كل الفروع', 'All branches')),
                        ),
                        for (final b in branches)
                          DropdownMenuItem<String?>(
                            value: text(b, 'id'),
                            child: Text(localizedRecordName(b, arabic: arabic)),
                          ),
                      ],
                      onChanged: (v) =>
                          ref.read(reportBranchProvider.notifier).choose(v),
                    );
                  },
                ),
                const Spacer(),
                // Download and print always reflect the tab that is open and
                // the period on screen, because they are built from the same
                // values. The exported report catalogue does not include the
                // two cost-centre reports yet, so the buttons are not offered
                // for a report they would fail to produce.
                if (!((_originalIndex >= 19 && _originalIndex != 23) ||
                    !mayReadCurrentReport))
                  ReportExportActions(
                    report: _reportSlug,
                    from: period.from,
                    to: period.to,
                    accountId: _originalIndex == 7
                        ? ref.watch(ledgerAccountProvider)
                        : null,
                  ),
              ],
            ),
          ),
          Expanded(
            child: !mayReadCurrentReport
                ? Center(child: Text(_t(context, 'لا تملك صلاحية هذا التقرير', 'You are not allowed to view this report.')))
                : switch (_originalIndex) {
              0 => _TrialBalanceTab(
                onOpenAccount: (accountId) {
                  ref.read(ledgerAccountProvider.notifier).choose(accountId);
                  _openOriginalTab(7);
                },
              ),
              1 => const _IncomeStatementTab(),
              2 => const _BalanceSheetTab(),
              3 => const _CashFlowTab(),
              4 => const _EquityChangesTab(),
              5 => const _BalancesTab(
                path: '/reports/customer-balances',
                isCustomer: true,
              ),
              6 => const _BalancesTab(
                path: '/reports/supplier-balances',
                isCustomer: false,
              ),
              7 => const _AccountLedgerTab(),
              8 => const _GeneralJournalTab(),
              9 => const _SalesReportTab(),
              10 => const _PurchasesReportTab(),
              11 => const _PaymentsReportTab(),
              12 => const _CashReportTab(),
              13 => const _OutstandingInvoicesTab(),
              14 => const _ExpensesIncomeTab(isExpense: true),
              15 => const _ExpensesIncomeTab(isExpense: false),
              16 => const _ReconciliationTab(side: 'receivables'),
              17 => const _ReconciliationTab(side: 'payables'),
              18 => const _FixedAssetsReportTab(),
              19 => const _CostCentersTab(),
              20 => const _BudgetReportTab(),
              22 => const _VatReturnTab(),
              23 => const _StagnantStockTab(),
              24 => const _AgingTab(),
              25 => const _ItemProfitTab(),
              26 => const _ReorderTab(),
              27 => const _DailySummaryTab(),
              28 => const _StockValuationTab(),
              29 => _CustomerProfitTab(onOpenTab: _openOriginalTab),
              _ => _ReconciliationCenterTab(
                onOpenTab: _openOriginalTab,
              ),
            },
          ),
        ],
      ),
    );
  }

  /// The report the open tab shows, in the name the API uses.
  String get _reportSlug => switch (_originalIndex) {
    0 => 'trial-balance',
    1 => 'profit-and-loss',
    2 => 'balance-sheet',
    3 => 'cash-flow',
    4 => 'equity-changes',
    5 => 'customer-balances',
    6 => 'supplier-balances',
    7 => 'account-ledger',
    8 => 'general-journal',
    9 => 'sales',
    10 => 'purchases',
    11 => 'payments',
    12 => 'cash',
    13 => 'outstanding-invoices',
    14 => 'expenses',
    15 => 'income',
    16 => 'receivables-reconciliation',
    17 => 'payables-reconciliation',
    18 => 'fixed-assets',
    19 => 'cost-centers',
    20 => 'budgets',
    22 => 'vat-return',
    23 => 'stagnant-stock',
    24 => 'receivables-aging',
    25 => 'item-profit',
    26 => 'reorder-suggestions',
    27 => 'daily-summary',
    28 => 'stock-valuation',
    29 => 'customer-profit',
    _ => 'reconciliation-center',
  };

  bool _mayReadReport(AppUser? user, String slug) {
    if (user == null) return false;
    // One tab shows both sides of the ageing report, and each side answers to
    // its own grant: either one opens the tab, and the API refuses the side the
    // person cannot read.
    if (slug == 'receivables-aging') {
      return user.can('reports.receivables-aging.read') ||
          user.can('reports.payables-aging.read');
    }
    final permission = switch (slug) {
      'cost-centers' => 'accounting.costcenters.read',
      'budgets' => 'accounting.budgets.read',
      'fixed-assets' => 'accounting.fixedassets.read',
      // The same grant the other stock reports answer to.
      'stagnant-stock' => 'inventory.stock.read',
      'stock-valuation' => 'inventory.stock.read',
      'reorder-suggestions' => 'inventory.stock.read',
      // The summary is the same day's numbers the sales report shows.
      'daily-summary' => 'reports.sales.read',
      _ => 'reports.$slug.read',
    };
    return user.can(permission);
  }

  Future<void> _pickPeriod() async {
    final period = ref.read(periodProvider);
    final picked = await showDateRangePicker(
      context: context,
      firstDate: DateTime(2000),
      lastDate: DateTime(DateTime.now().year + 5),
      initialDateRange: DateTimeRange(
        start: DateTime.tryParse(period.from) ?? DateTime.now(),
        end: DateTime.tryParse(period.to) ?? DateTime.now(),
      ),
    );
    if (picked == null) return;
    String format(DateTime value) =>
        '${value.year.toString().padLeft(4, '0')}-'
        '${value.month.toString().padLeft(2, '0')}-'
        '${value.day.toString().padLeft(2, '0')}';
    ref
        .read(periodProvider.notifier)
        .set(Period(format(picked.start), format(picked.end)));
  }
}

/// The reports, as menus instead of one strip.
///
/// The strip held every report the user may read, sideways: at a shop's window
/// the first name was cut at one edge and the last at the other, and the only
/// way to find a report was to drag the strip and read as it went by. A menu
/// per group says what is inside it before anything is opened, and the report
/// that is open is written above them, so the screen always answers "where am
/// I" without a sideways scroll.
class _ReportMenus extends StatefulWidget {
  const _ReportMenus({
    required this.labels,
    required this.slugs,
    required this.visible,
    required this.selected,
    required this.onPick,
  });

  final Map<String, String> labels;
  final List<String> slugs;
  final List<int> visible;
  final int selected;
  final ValueChanged<int> onPick;

  @override
  State<_ReportMenus> createState() => _ReportMenusState();
}

class _ReportMenusState extends State<_ReportMenus> {
  final _controller = ScrollController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  /// The groups a person looks for, not the order the reports were written in.
  static const _groups = <(String, String, List<String>)>[
    (
      'القوائم المالية',
      'Financial statements',
      ['trial-balance', 'profit-and-loss', 'balance-sheet', 'cash-flow', 'equity-changes'],
    ),
    ('الدفاتر', 'Books', ['account-ledger', 'general-journal']),
    (
      'المبيعات',
      'Sales',
      [
        'sales',
        'item-profit',
        'customer-profit',
        'outstanding-invoices',
        'receivables-aging',
      ],
    ),
    ('المشتريات', 'Purchases', ['purchases']),
    (
      'العملاء والموردون',
      'Parties',
      [
        'customer-balances',
        'supplier-balances',
        'receivables-reconciliation',
        'payables-reconciliation',
      ],
    ),
    (
      'المخزون',
      'Inventory',
      ['stagnant-stock', 'reorder-suggestions', 'stock-valuation'],
    ),
    (
      'النقدية',
      'Cash',
      ['cash', 'payments', 'reconciliation-center', 'daily-summary'],
    ),
    ('الضرائب', 'Tax', ['vat-return']),
    ('المصروفات', 'Expenses', ['expenses', 'income']),
    (
      'الأصول',
      'Assets',
      ['fixed-assets', 'cost-centers', 'budgets'],
    ),
  ];

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // One line of menus, scrolled sideways when the window is narrower
          // than the row, with the bar drawn rather than hidden: at 1366 the
          // last menu was cut at the edge and nothing on screen said the row
          // could be dragged, so the reports behind it were never opened.
          Scrollbar(
            controller: _controller,
            thumbVisibility: true,
            scrollbarOrientation: ScrollbarOrientation.bottom,
            child: SingleChildScrollView(
              controller: _controller,
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.only(bottom: 10),
              child: Row(
                children: [
                for (final group in _groups)
                  if (_offered(group.$3).isNotEmpty)
                    Builder(
                      builder: (context) => PopupMenuButton<int>(
                        key: ValueKey('report-menu-${group.$3.first}'),
                        tooltip: arabic ? group.$1 : group.$2,
                        onSelected: widget.onPick,
                        itemBuilder: (context) => [
                          for (final entry in _offered(group.$3))
                            PopupMenuItem<int>(
                              value: entry.$1,
                              child: Text(entry.$2),
                            ),
                        ],
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 6,
                          ),
                          decoration: BoxDecoration(
                            border: Border.all(color: theme.dividerColor),
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(
                                arabic ? group.$1 : group.$2,
                                style: theme.textTheme.bodyMedium,
                              ),
                              const SizedBox(width: 4),
                              const Icon(Icons.expand_more, size: 18),
                            ],
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  /// The reports of one group that this user may open, as (original index, label).
  List<(int, String)> _offered(List<String> group) {
    final offered = <(int, String)>[];
    for (final slug in group) {
      final original = widget.slugs.indexOf(slug);
      if (original < 0 || !widget.visible.contains(original)) continue;
      offered.add((original, widget.labels[slug] ?? slug));
    }
    return offered;
  }
}

class _TrialBalanceTab extends ConsumerWidget {
  const _TrialBalanceTab({required this.onOpenAccount});

  /// Opens the ledger tab on the tapped account: a trial-balance figure
  /// is a claim, and the ledger behind it is one tap away.
  final void Function(String accountId) onOpenAccount;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final period = ref.watch(periodProvider);
    final async = ref.watch(
      reportProvider(
        '/reports/trial-balance?from=${period.from}&to=${period.to}',
      ),
    );

    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        // Heading subtotals interleave with their accounts by code so the
        // page reads as the chart does. A subtotal is a sum of the rows
        // under it — never an extra row in the totals, and tapping one
        // opens nothing (a heading has no ledger of its own).
        final isArabic = Localizations.localeOf(context).languageCode == 'ar';
        final rows = <Json>[
          ...listOf(data['rows']),
          for (final group in listOf(data['groups']))
            {...group, 'isGroup': true},
        ]..sort((a, b) => text(a, 'code').compareTo(text(b, 'code')));
        final totals = data['totals'] is Map
            ? Map<String, dynamic>.from(data['totals'] as Map)
            : <String, dynamic>{};
        final balanced = amount(totals, 'difference') == '0.0000';
        return Column(
          children: [
            // A user without the company-totals permission gets no totals: no verdict is shown for them.
            if (totals.isNotEmpty) _TotalsBar(totals: totals, balanced: balanced),
            Expanded(
              child: RecordsTable(
                rows: rows,
                onTap: (row) {
                  if (flag(row, 'isGroup')) return;
                  onOpenAccount(text(row, 'accountId'));
                },
                columns: [
                  ColumnSpec(
                    l10n.accountCode,
                    value: (r) => flag(r, 'isGroup')
                        ? '${text(r, 'code')} ▸'
                        : text(r, 'code'),
                    emphasise: true,
                  ),
                  ColumnSpec(
                    l10n.accountName,
                    value: (r) {
                      final name = isArabic
                          ? text(r, 'nameAr', fallback: text(r, 'nameEn'))
                          : text(r, 'nameEn', fallback: text(r, 'nameAr'));
                      if (!flag(r, 'isGroup')) return name;
                      final depth = (r['depth'] as num?)?.toInt() ?? 0;
                      return '${'   ' * depth}▸ $name';
                    },
                  ),
                  ColumnSpec(
                    l10n.opening,
                    numeric: true,
                    value: (r) => formatAmount(asString(r['opening'])),
                  ),
                  ColumnSpec(
                    l10n.debit,
                    numeric: true,
                    value: (r) => formatAmount(asString(r['debit'])),
                  ),
                  ColumnSpec(
                    l10n.credit,
                    numeric: true,
                    value: (r) => formatAmount(asString(r['credit'])),
                  ),
                  ColumnSpec(
                    l10n.closing,
                    numeric: true,
                    value: (r) => formatAmount(asString(r['closing'])),
                    emphasise: true,
                  ),
                ],
              ),
            ),
          ],
        );
      },
    );
  }
}

class _TotalsBar extends StatelessWidget {
  const _TotalsBar({required this.totals, required this.balanced});

  final Json totals;
  final bool balanced;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final scheme = Theme.of(context).colorScheme;
    return Card(
      margin: const EdgeInsets.fromLTRB(16, 8, 16, 8),
      color: balanced ? scheme.surfaceContainerHighest : scheme.errorContainer,
      child: Padding(
        padding: const EdgeInsets.all(12),
        // A Wrap, not a Row: a verdict plus three totals cannot share
        // one phone-width line; on narrow screens the totals flow to
        // their own line, whole, instead of overflowing the card.
        child: Wrap(
          spacing: 8,
          runSpacing: 8,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Icon(
              balanced ? Icons.verified_outlined : Icons.error_outline,
              color: balanced ? scheme.primary : scheme.error,
            ),
            Text(balanced ? l10n.balanced : l10n.outOfBalance),
            const SizedBox(width: 12),
            Text(
              '${l10n.debit}: ${formatAmount(asString(totals['closingDebit']))}',
            ),
            const SizedBox(width: 12),
            Text(
              '${l10n.credit}: ${formatAmount(asString(totals['closingCredit']))}',
            ),
            const SizedBox(width: 12),
            Text(
              '${l10n.difference}: ${formatAmount(asString(totals['difference']))}',
            ),
          ],
        ),
      ),
    );
  }
}

/// The income statement: what the period sold, what those sales cost, what
/// that earned, and what running the business took out of it.
///
/// The split between the cost of the sales and the running expenses is read
/// from the chart of accounts, and the statement says which section it read:
/// an account filed under «تكلفة المبيعات» belongs to the cost of sales here
/// without a line of code changing.
class _IncomeStatementTab extends ConsumerWidget {
  const _IncomeStatementTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final period = ref.watch(periodProvider);
    final async = ref.watch(
      reportProvider(
        '/reports/profit-and-loss?from=${period.from}&to=${period.to}',
      ),
    );

    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final totals = data['totals'] is Map
            ? Map<String, dynamic>.from(data['totals'] as Map)
            : <String, dynamic>{};
        final classification = data['classification'] is Map
            ? Map<String, dynamic>.from(data['classification'] as Map)
            : <String, dynamic>{};
        // Returns against an earlier period's sales, and the profit without them.
        final prior = data['priorPeriodReturns'] is Map
            ? Map<String, dynamic>.from(data['priorPeriodReturns'] as Map)
            : <String, dynamic>{};
        final priorCount = int.tryParse('${prior['count'] ?? 0}') ?? 0;
        final priorProfit = asString(prior['profit']) ?? '0';
        final netProfit = asString(totals['netProfit']) ?? '0';

        return SingleChildScrollView(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _StatementSection(
                  title: l10n.revenue,
                  rows: listOf(data['revenue']),
                  totalLabel: l10n.totalRevenue,
                  total: asString(totals['revenue']),
                  arabic: arabic,
                ),
                const SizedBox(height: 12),
                _StatementSection(
                  title: l10n.costOfSales,
                  rows: listOf(data['costOfSales']),
                  totalLabel: l10n.totalCostOfSales,
                  total: asString(totals['costOfSales']),
                  arabic: arabic,
                ),
                const SizedBox(height: 12),
                _StatementBand(
                  label: l10n.grossProfit,
                  value: asString(totals['grossProfit']) ?? '0',
                  tone: _BandTone.soft,
                ),
                const SizedBox(height: 12),
                _StatementSection(
                  title: l10n.operatingExpenses,
                  rows: listOf(data['operatingExpenses']),
                  totalLabel: l10n.totalOperatingExpenses,
                  total: asString(totals['operatingExpenses']),
                  arabic: arabic,
                ),
                const SizedBox(height: 12),
                _StatementBand(
                  label: l10n.netProfit,
                  value: netProfit,
                  tone: _BandTone.strong,
                  note: _marginOf(totals),
                ),
                // A return against a sale from an earlier period is not this
                // period's trade. The ledger figure above still holds it; this
                // says what the period earned without it.
                if (priorCount > 0) ...[
                  const SizedBox(height: 12),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Row(
                            children: [
                              Expanded(
                                child: Text(
                                  l10n.priorPeriodReturns,
                                  style: Theme.of(context).textTheme.bodyMedium,
                                ),
                              ),
                              Text(
                                formatAmount(
                                  priorProfit.startsWith('-')
                                      ? priorProfit.substring(1)
                                      : '-$priorProfit',
                                ),
                                style: Theme.of(context).textTheme.bodyMedium,
                              ),
                            ],
                          ),
                          const SizedBox(height: 6),
                          Row(
                            children: [
                              Expanded(
                                child: Text(
                                  l10n.periodNetProfit,
                                  style: Theme.of(context).textTheme.titleSmall,
                                ),
                              ),
                              Text(
                                formatAmount(
                                  asString(totals['periodNetProfit']),
                                ),
                                style: Theme.of(context).textTheme.titleSmall,
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: 12),
                _ClassificationNote(classification: classification),
              ],
            ),
          ),
        );
      },
    );
  }

  /// The net profit as a share of what was sold, for the band's small badge.
  ///
  /// A ratio, never an amount: the figures themselves stay the strings the
  /// server sent and are never turned into a binary float.
  static String? _marginOf(Json totals) {
    final revenue = double.tryParse(asString(totals['revenue']) ?? '');
    final profit = double.tryParse(asString(totals['netProfit']) ?? '');
    if (revenue == null || profit == null || revenue == 0) return null;
    return '${(profit / revenue * 100).toStringAsFixed(1)}%';
  }
}

/// One block of the statement: a heading, its accounts, and the section total.
class _StatementSection extends StatelessWidget {
  const _StatementSection({
    required this.title,
    required this.rows,
    required this.totalLabel,
    required this.total,
    required this.arabic,
  });

  final String title;
  final List<Json> rows;
  final String totalLabel;
  final String? total;
  final bool arabic;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(title, style: theme.textTheme.titleMedium),
            const SizedBox(height: 8),
            if (rows.isEmpty)
              Text(context.l10n.noData, style: theme.textTheme.bodySmall)
            else
              for (final row in rows)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Row(
                    children: [
                      SizedBox(
                        width: 70,
                        child: Text(
                          text(row, 'code'),
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: theme.colorScheme.onSurfaceVariant,
                          ),
                        ),
                      ),
                      Expanded(
                        child: Text(localizedRecordName(row, arabic: arabic)),
                      ),
                      Text(
                        formatAmount(asString(row['amount'])),
                        // An amount reads left to right even on an Arabic
                        // page, or the minus lands on the wrong end of it.
                        textDirection: ui.TextDirection.ltr,
                        style: theme.textTheme.bodyMedium?.copyWith(
                          // A return carries its minus from the ledger: it reads
                          // as a deduction, not as another sale.
                          color: (asString(row['amount']) ?? '').startsWith('-')
                              ? theme.colorScheme.error
                              : null,
                        ),
                      ),
                    ],
                  ),
                ),
            if (total != null) ...[
              const Divider(height: 20),
              Row(
                children: [
                  Expanded(
                    child: Text(totalLabel, style: theme.textTheme.titleSmall),
                  ),
                  Text(
                    formatAmount(total),
                    textDirection: ui.TextDirection.ltr,
                    style: theme.textTheme.titleSmall,
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}

enum _BandTone { soft, strong }

/// A line the statement turns on - the gross profit, and the net profit it
/// ends with - set apart from the account lists around it.
class _StatementBand extends StatelessWidget {
  const _StatementBand({
    required this.label,
    required this.value,
    required this.tone,
    this.note,
  });

  final String label;
  final String value;
  final _BandTone tone;
  final String? note;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final strong = tone == _BandTone.strong;
    // The pale band is the same pale blue the rest of the program uses, with
    // ink dark enough to read on it. In the dark theme that pair would be ink
    // on ink, so the band switches to the theme's own container colours - one
    // line either way, and legible in both.
    final dark = theme.brightness == Brightness.dark;
    final fill = strong
        ? AppColors.navy
        : dark
            ? theme.colorScheme.primaryContainer
            : AppColors.primarySoft;
    final foreground = strong
        ? AppColors.onNavy
        : dark
            ? theme.colorScheme.onPrimaryContainer
            : AppColors.textPrimary;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      decoration: BoxDecoration(
        color: fill,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: strong
              ? AppColors.navy
              : dark
                  ? theme.colorScheme.outlineVariant
                  : AppColors.border,
        ),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              label,
              style: theme.textTheme.titleMedium?.copyWith(
                color: foreground,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
          if (note != null) ...[
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
              decoration: BoxDecoration(
                color: strong
                    ? AppColors.navySoft
                    : dark
                        ? theme.colorScheme.surfaceContainerHighest
                        : AppColors.surface,
                borderRadius: BorderRadius.circular(999),
              ),
              child: Text(
                note!,
                textDirection: ui.TextDirection.ltr,
                style: theme.textTheme.labelSmall?.copyWith(color: foreground),
              ),
            ),
            const SizedBox(width: 12),
          ],
          Text(
            formatAmount(value),
            textDirection: ui.TextDirection.ltr,
            style: theme.textTheme.titleMedium?.copyWith(
              color: foreground,
              fontWeight: FontWeight.w700,
            ),
          ),
        ],
      ),
    );
  }
}

/// Where the cost of sales split came from.
///
/// It is shown rather than buried: the answer to "why is this account here?"
/// is a place in the company's own chart of accounts, and that is the thing to
/// change - not a line in the program.
class _ClassificationNote extends StatelessWidget {
  const _ClassificationNote({required this.classification});

  final Json classification;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final basis = asString(classification['basis']) ?? 'none';
    final group = classification['group'] is Map
        ? Map<String, dynamic>.from(classification['group'] as Map)
        : null;
    final groupName = group == null
        ? ''
        : (arabic ? asString(group['nameAr']) : asString(group['nameEn'])) ?? '';
    final groupCode = group == null ? '' : (asString(group['code']) ?? '');
    final message = switch (basis) {
      'chart-group' => '${l10n.classificationFromChart}: $groupName ($groupCode)',
      'mapped-accounts' => l10n.classificationMappedAccounts,
      _ => l10n.classificationNone,
    };
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(
          Icons.info_outline,
          size: 16,
          color: theme.colorScheme.onSurfaceVariant,
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            message,
            style: theme.textTheme.bodySmall?.copyWith(
              color: theme.colorScheme.onSurfaceVariant,
            ),
          ),
        ),
      ],
    );
  }
}

class _BalancesTab extends ConsumerStatefulWidget {
  const _BalancesTab({required this.path, required this.isCustomer});

  final String path;
  final bool isCustomer;

  @override
  ConsumerState<_BalancesTab> createState() => _BalancesTabState();
}

class _BalancesTabState extends ConsumerState<_BalancesTab> {
  /// A shop that sells for cash has every customer at zero. The report keeps
  /// them (they are the shop's customers, and a zero is an answer), and this
  /// asks for the ones with no document at all as well.
  bool _showZero = false;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final period = ref.watch(periodProvider);
    final path = widget.path;
    final async = ref.watch(
      reportProvider('$path?asOf=${period.to}${_showZero ? '&showZero=true' : ''}'),
    );
    final arabic = Localizations.localeOf(context).languageCode == 'ar';

    final header = Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
      child: Row(
        children: [
          Expanded(
            child: Text(
              '${_t(context, 'الرصيد حتى تاريخ', 'Balance as of')}: ${text(async.value ?? const <String, dynamic>{}, 'asOf', fallback: period.to)}',
              style: Theme.of(context).textTheme.bodyMedium,
            ),
          ),
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Checkbox(
                value: _showZero,
                onChanged: (value) => setState(() => _showZero = value ?? false),
              ),
              Text(_t(context, 'إظهار اللي رصيده صفر', 'Show zero balances')),
            ],
          ),
        ],
      ),
    );

    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final rows = listOf(data['rows']);
        // The count and the total come with the answer, so a table with no rows
        // says "zero customers, zero balance" instead of leaving the person
        // unable to tell an empty answer from a broken screen.
        final count = (data['count'] as num?)?.toInt() ?? rows.length;
        final summary = Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
          child: Align(
            alignment: AlignmentDirectional.centerStart,
            child: Text(
              '${_t(context, 'العدد', 'Count')}: $count — '
              '${_t(context, 'إجمالي الرصيد', 'Total balance')}: ${formatAmount(amount(data, 'totalBalance'))}',
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
        );
        if (rows.isEmpty) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              header,
              summary,
              Expanded(child: EmptyView(message: l10n.noBalances)),
            ],
          );
        }
        // A partner who left money on account has no document balance: the
        // report keeps the row (it explains a control-account difference) but
        // a table that stops at `balance` would print 0.00 and hide why. The
        // credit and the net it produces appear only when there is one.
        final showsOnAccount = rows.any(
          (row) => amount(row, 'onAccount') != '0.0000',
        );
        return Column(
          children: [
            header,
            summary,
            Expanded(
              child: RecordsTable(
                rows: rows,
                columns: [
                  ColumnSpec(
                    l10n.accountCode,
                    value: (r) => text(r, 'code'),
                    emphasise: true,
                  ),
                  ColumnSpec(
                    widget.isCustomer ? l10n.customer : l10n.supplier,
                    value: (r) => localizedRecordName(r, arabic: arabic),
                  ),
                  ColumnSpec(
                    _t(context, 'رصيد أول المدة', 'Opening balance'),
                    numeric: true,
                    value: (r) => formatAmount(amount(r, 'openingBalance')),
                  ),
                  ColumnSpec(
                    widget.isCustomer
                        ? _t(context, 'إجمالي الفواتير', 'Invoiced')
                        : _t(context, 'إجمالي فواتير الشراء', 'Purchased'),
                    numeric: true,
                    value: (r) => formatAmount(amount(r, 'invoiced')),
                  ),
                  ColumnSpec(
                    _t(context, 'المسدَّد', 'Paid'),
                    numeric: true,
                    value: (r) => formatAmount(amount(r, 'paid')),
                  ),
                  ColumnSpec(
                    // أي رقم يطابق أي حساب: عمود الرصيد هو حساب المدينين،
                    // وعمود الصافي هو كشف الحساب، والفرق بينهم هو «على الحساب».
                    _t(context, 'الرصيد (مدينون)', 'Balance (receivables)'),
                    numeric: true,
                    value: (r) => formatAmount(asString(r['balance'])),
                    emphasise: !showsOnAccount,
                  ),
                  if (showsOnAccount) ...[
                    ColumnSpec(
                      _t(context, 'على الحساب', 'On account'),
                      numeric: true,
                      value: (r) => formatAmount(amount(r, 'onAccount')),
                    ),
                    ColumnSpec(
                      _t(context, 'الصافي (كشف الحساب)', 'Net (statement)'),
                      numeric: true,
                      value: (r) => formatAmount(amount(r, 'netBalance')),
                      emphasise: true,
                    ),
                  ],
                ],
              ),
            ),
          ],
        );
      },
    );
  }
}

class _AccountLedgerTab extends ConsumerStatefulWidget {
  const _AccountLedgerTab();

  @override
  ConsumerState<_AccountLedgerTab> createState() => _AccountLedgerTabState();
}

class _AccountLedgerTabState extends ConsumerState<_AccountLedgerTab> {
  /// The ledger is read one page at a time: two hundred lines is what the
  /// screen shows, and the running balance on each page still counts
  /// everything before it.
  int _page = 1;

  /// A new account or a new period starts again at the first page.
  String? _pageKey;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final accountId = ref.watch(ledgerAccountProvider);
    final accounts = ref.watch(chartOfAccountsProvider);
    final period = ref.watch(periodProvider);
    // Only postable accounts appear in the ledger; a heading has nothing in it.
    final postable = (accounts.value ?? const [])
        .where((account) => account.isPostable)
        .toList(growable: false);

    if (accountId == null) {
      return Padding(
        padding: const EdgeInsets.all(24),
        child: Center(child: Text(l10n.accountRequired)),
      );
    }

    final pageKey = '$accountId|${period.from}|${period.to}';
    if (pageKey != _pageKey) {
      _pageKey = pageKey;
      _page = 1;
    }

    final async = ref.watch(
      reportProvider(
        '/reports/account-ledger/$accountId?from=${period.from}&to=${period.to}'
        '&page=$_page&pageSize=200',
      ),
    );

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.all(16),
          child: DropdownButtonFormField<String>(
            initialValue: accountId,
            isExpanded: true,
            decoration: InputDecoration(
              labelText: l10n.account,
              border: const OutlineInputBorder(),
            ),
            items: [
              for (final account in postable)
                DropdownMenuItem(
                  value: account.id,
                  child: Text(
                    accountLabel(
                      account,
                      Localizations.localeOf(context).languageCode,
                    ),
                  ),
                ),
            ],
            onChanged: (value) =>
                ref.read(ledgerAccountProvider.notifier).choose(value),
          ),
        ),
        Expanded(
          child: AsyncStateView<Json>(
            value: async,
            onRetry: () => ref.invalidate(reportProvider),
            data: (data) {
              final movements = listOf(data['movements']);
              return Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: Row(
                      children: [
                        Text(
                          '${l10n.opening}: ${formatAmount(asString(data['opening']))}',
                        ),
                        const Spacer(),
                        Text(
                          '${l10n.closing}: ${formatAmount(asString(data['closing']))}',
                        ),
                      ],
                    ),
                  ),
                  Builder(
                    builder: (context) {
                      final paging = data['paging'];
                      final totalPages = paging is Map && paging['totalPages'] is num
                          ? (paging['totalPages'] as num).toInt()
                          : 1;
                      final totalLines = paging is Map && paging['totalLines'] is num
                          ? (paging['totalLines'] as num).toInt()
                          : movements.length;
                      if (totalPages <= 1) return const SizedBox.shrink();
                      return Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 8),
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            IconButton(
                              tooltip: _t(context, 'السابق', 'Previous'),
                              onPressed:
                                  _page > 1 ? () => setState(() => _page -= 1) : null,
                              icon: const Icon(Icons.chevron_right),
                            ),
                            Text(
                              '${_t(context, 'صفحة', 'Page')} $_page / $totalPages'
                              '  ($totalLines)',
                            ),
                            IconButton(
                              tooltip: _t(context, 'التالي', 'Next'),
                              onPressed: _page < totalPages
                                  ? () => setState(() => _page += 1)
                                  : null,
                              icon: const Icon(Icons.chevron_left),
                            ),
                          ],
                        ),
                      );
                    },
                  ),
                  Expanded(
                    child: movements.isEmpty
                        ? EmptyView(message: l10n.noMovements)
                        : RecordsTable(
                            rows: movements,
                            columns: [
                              ColumnSpec(
                                l10n.invoiceNumber,
                                value: (r) => text(r, 'entryNumber'),
                                emphasise: true,
                              ),
                              ColumnSpec(
                                l10n.invoiceDate,
                                value: (r) => _dateLabel(context, text(r, 'entryDate')),
                              ),
                              ColumnSpec(
                                l10n.description,
                                value: (r) => text(r, 'description'),
                              ),
                              ColumnSpec(
                                l10n.debit,
                                numeric: true,
                                value: (r) =>
                                    formatAmount(asString(r['debit'])),
                              ),
                              ColumnSpec(
                                l10n.credit,
                                numeric: true,
                                value: (r) =>
                                    formatAmount(asString(r['credit'])),
                              ),
                              ColumnSpec(
                                l10n.runningBalance,
                                numeric: true,
                                value: (r) =>
                                    formatAmount(asString(r['runningBalance'])),
                              ),
                            ],
                          ),
                  ),
                ],
              );
            },
          ),
        ),
      ],
    );
  }
}

/// Inline bilingual label: the report center grows faster than the
/// translation files, and a hard-coded English label is worse than this.
String _t(BuildContext context, String ar, String en) =>
    Localizations.localeOf(context).languageCode == 'ar' ? ar : en;

/// A date the way a reader says it: 3 فبراير 2026, or 3 February 2026.
String _dateLabel(BuildContext context, String raw) {
  final parsed = DateTime.tryParse(raw);
  if (parsed == null) return raw;
  return DateFormat.yMMMMd(
    Localizations.localeOf(context).toLanguageTag(),
  ).format(parsed);
}

/// A compact totals strip: label + formatted amount pairs from `data['totals']`.
class _SummaryStrip extends StatelessWidget {
  const _SummaryStrip({required this.entries});

  final List<MapEntry<String, String>> entries;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
      child: Wrap(
        spacing: 18,
        runSpacing: 6,
        children: [
          for (final entry in entries)
            Text(
              '${entry.key}: ${entry.value}',
              style: theme.textTheme.bodyMedium?.copyWith(
                fontWeight: FontWeight.w700,
              ),
            ),
        ],
      ),
    );
  }
}

/// Rows + totals, the shape shared by the operational reports.
class _RowsTab extends ConsumerWidget {
  const _RowsTab({
    required this.path,
    required this.columns,
    this.summary = const {},
    this.filters = const [],
    this.note,
    this.onTap,
  });

  final String path;
  final List<ColumnSpec> columns;
  final Map<String, String> summary;
  final List<Widget> filters;
  /// A sentence the report owes the reader under the table - what a total
  /// leaves out, for instance - or null when there is nothing to say.
  final String? Function(Json data)? note;

  /// Pressing a row. Only the reports whose rows lead somewhere set it.
  final void Function(Json row)? onTap;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(reportProvider(path));
    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final rows = listOf(data['rows']);
        final totals = data['totals'] is Map
            ? Map<String, dynamic>.from(data['totals'] as Map)
            : <String, dynamic>{};
        // The negative-balance lines are only shown when there is a negative
        final showNegative = (asString(totals['negativeRows']) ?? '0') != '0';
        return Column(
          children: [
            if (filters.isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                child: Row(children: filters),
              ),
            if (summary.isNotEmpty)
              _SummaryStrip(
                entries: [
                  // A negative line only earns its place when there is one.
                  for (final entry in summary.entries)
                    if (!entry.key.startsWith('negative') ||
                        (showNegative && asString(totals[entry.key]) != null))
                      MapEntry(
                        entry.value,
                        (entry.key == 'count' ||
                                entry.key == 'documents' ||
                                entry.key == 'customers' ||
                                entry.key == 'negativeRows')
                            ? '${totals[entry.key] ?? ''}'
                            : formatAmount(asString(totals[entry.key])),
                      ),
                ],
              ),
            Expanded(
              child: RecordsTable(
                rows: rows,
                columns: columns,
                onTap: onTap,
              ),
            ),
            if (note != null && (note!(data) ?? '').isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                child: Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: Text(
                    note!(data)!,
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                ),
              ),
          ],
        );
      },
    );
  }
}

/// A status/kind filter dropdown bound to its provider.
class _FilterChoice extends ConsumerWidget {
  const _FilterChoice({
    required this.provider,
    required this.options,
    required this.label,
  });

  final NotifierProvider<_FilterController, String> provider;
  final Map<String, String> options;
  final String label;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final current = ref.watch(provider);
    return SizedBox(
      width: 220,
      child: DropdownButtonFormField<String>(
        initialValue: options.containsKey(current) ? current : options.keys.first,
        decoration: InputDecoration(
          labelText: label,
          border: const OutlineInputBorder(),
          isDense: true,
        ),
        items: [
          for (final entry in options.entries)
            DropdownMenuItem(value: entry.key, child: Text(entry.value)),
        ],
        onChanged: (value) {
          if (value != null) ref.read(provider.notifier).choose(value);
        },
      ),
    );
  }
}

class _BalanceSheetTab extends ConsumerWidget {
  const _BalanceSheetTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final async = ref.watch(
      reportProvider('/reports/balance-sheet?from=${period.from}&to=${period.to}'),
    );
    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final totals = data['totals'] is Map
            ? Map<String, dynamic>.from(data['totals'] as Map)
            : <String, dynamic>{};
        String section(String key) {
          final rows = listOf(data[key]);
          final lines = StringBuffer();
          for (final row in rows) {
            lines.writeln(
              '${text(row, 'code')}  '
              '${localizedRecordName(row, arabic: Localizations.localeOf(context).languageCode == 'ar')}  '
              '${formatAmount(asString(row['balance']))}',
            );
          }
          return lines.toString().trim();
        }

        return SingleChildScrollView(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text(
                  _t(
                    context,
                    'الميزانية تراكمية: تعرض الأرصدة منذ بدء النشاط حتى ${period.to}، ولا تقتصر على حركة الفترة.',
                    'The balance sheet is cumulative: it shows balances from the start of the business up to ${period.to}, not only the movement of the period.',
                  ),
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ),
              _SummaryStrip(
                entries: [
                  MapEntry(
                    _t(context, 'الأصول', 'Assets'),
                    formatAmount(asString(totals['assets'])),
                  ),
                  MapEntry(
                    _t(context, 'الالتزامات', 'Liabilities'),
                    formatAmount(asString(totals['liabilities'])),
                  ),
                  MapEntry(
                    _t(context, 'حقوق الملكية', 'Equity'),
                    formatAmount(asString(totals['equity'])),
                  ),
                  MapEntry(
                    _t(context, 'الفرق (يجب أن يكون صفر)', 'Difference (must be zero)'),
                    formatAmount(asString(totals['difference'])),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              for (final entry in <MapEntry<String, String>>[
                MapEntry(_t(context, 'الأصول', 'Assets'), section('assets')),
                MapEntry(
                  _t(context, 'الالتزامات', 'Liabilities'),
                  section('liabilities'),
                ),
                MapEntry(
                  _t(context, 'حقوق الملكية', 'Equity'),
                  section('equity'),
                ),
              ])
                Card(
                  margin: const EdgeInsets.only(bottom: 12),
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Text(
                          entry.key,
                          style: Theme.of(context).textTheme.titleMedium,
                        ),
                        const SizedBox(height: 8),
                        Text(
                          entry.value.isEmpty
                              ? context.l10n.noData
                              : entry.value,
                          style: Theme.of(context).textTheme.bodyMedium
                              ?.copyWith(fontFamily: 'monospace'),
                        ),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}

class _CashFlowTab extends ConsumerWidget {
  const _CashFlowTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final async = ref.watch(
      reportProvider('/reports/cash-flow?from=${period.from}&to=${period.to}'),
    );
    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final rows = [
          ...listOf(data['inflows']),
          ...listOf(data['outflows']),
        ];
        final totals = data['totals'] is Map
            ? Map<String, dynamic>.from(data['totals'] as Map)
            : <String, dynamic>{};
        return Column(
          children: [
            _SummaryStrip(
              entries: [
                MapEntry(
                  _t(context, 'النقدية أول الفترة', 'Opening cash'),
                  formatAmount(asString(totals['opening'])),
                ),
                MapEntry(
                  _t(context, 'وارد', 'Inflow'),
                  formatAmount(asString(totals['inflow'])),
                ),
                MapEntry(
                  _t(context, 'صادر', 'Outflow'),
                  formatAmount(asString(totals['outflow'])),
                ),
                MapEntry(
                  _t(context, 'الصافي', 'Net'),
                  formatAmount(asString(totals['net'])),
                ),
                MapEntry(
                  _t(context, 'النقدية آخر الفترة', 'Closing cash'),
                  formatAmount(asString(totals['closing'])),
                ),
                for (final section in listOf(data['sections']))
                  if ((double.tryParse(asString(section['net']) ?? '') ?? 0) !=
                      0)
                    MapEntry(
                      _cashFlowClassLabel(
                        context,
                        asString(section['cashFlowClass']),
                      ),
                      formatAmount(asString(section['net'])),
                    ),
              ],
            ),
            Expanded(
              child: RecordsTable(
                rows: rows,
                columns: [
                  ColumnSpec('Code', value: (r) => text(r, 'code')),
                  ColumnSpec('Name', value: (r) => text(r, 'nameEn')),
                  ColumnSpec(
                    _t(context, 'الاسم بالعربية', 'Name (Arabic)'),
                    value: (r) => text(r, 'nameAr'),
                  ),
                  ColumnSpec(
                    _t(context, 'المبلغ', 'Amount'),
                    numeric: true,
                    value: (r) => formatAmount(asString(r['movement'])),
                    emphasise: true,
                  ),
                ],
              ),
            ),
          ],
        );
      },
    );
  }
}

String _cashFlowClassLabel(BuildContext context, String? value) =>
    switch (value) {
      'operating' => _t(context, 'تشغيلية', 'Operating'),
      'investing' => _t(context, 'استثمارية', 'Investing'),
      'financing' => _t(context, 'تمويلية', 'Financing'),
      _ => _t(context, 'غير مصنّفة', 'Unclassified'),
    };

/// Subledger against control account, with the difference explained:
/// advances held, the postings no party document wrote (listed), and
/// whatever is left unexplained — zero on consistent books.
class _ReconciliationTab extends ConsumerWidget {
  const _ReconciliationTab({required this.side});

  final String side;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final async = ref.watch(
      reportProvider('/reports/$side-reconciliation?asOf=${period.to}'),
    );
    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final subledger = data['subledger'] is Map
            ? Map<String, dynamic>.from(data['subledger'] as Map)
            : <String, dynamic>{};
        final rows = listOf(data['otherPostings']);
        return Column(
          children: [
            _SummaryStrip(
              entries: [
                MapEntry(
                  _t(context, 'الأستاذ المساعد', 'Subledger'),
                  formatAmount(asString(subledger['total'])),
                ),
                MapEntry(
                  _t(context, 'حساب الرقابة', 'Control account'),
                  formatAmount(asString(data['controlBalance'])),
                ),
                MapEntry(
                  _t(context, 'مقدّمات غير مطبّقة', 'Advances held'),
                  formatAmount(asString(data['advances'])),
                ),
                if (data['settlements'] != null && asString(data['settlements']) != '0.0000')
                  MapEntry(
                    _t(context, 'مقاصة أطراف', 'Party settlements'),
                    formatAmount(asString(data['settlements'])),
                  ),
                MapEntry(
                  _t(context, 'الفرق', 'Difference'),
                  formatAmount(asString(data['difference'])),
                ),
                MapEntry(
                  _t(context, 'غير مفسَّر', 'Unexplained'),
                  formatAmount(asString(data['unexplained'])),
                ),
              ],
            ),
            Expanded(
              child: RecordsTable(
                rows: rows,
                columns: [
                  ColumnSpec(
                    _t(context, 'القيد', 'Entry'),
                    value: (r) => text(r, 'entryNumber'),
                    emphasise: true,
                  ),
                  ColumnSpec(
                    _t(context, 'التاريخ', 'Date'),
                    value: (r) => _dateLabel(context, text(r, 'entryDate')),
                  ),
                  ColumnSpec(
                    _t(context, 'المصدر', 'Source'),
                    value: (r) => text(r, 'sourceType'),
                  ),
                  ColumnSpec(
                    _t(context, 'المستند', 'Document'),
                    value: (r) => text(r, 'sourceNumber'),
                  ),
                  ColumnSpec(
                    _t(context, 'المبلغ', 'Amount'),
                    numeric: true,
                    value: (r) => formatAmount(asString(r['amount'])),
                  ),
                ],
              ),
            ),
          ],
        );
      },
    );
  }
}

/// Every subledger against its control account, on one page: the
/// receivables and payables reconciliations in summary, the stock
/// valuation against the inventory account, and the asset register
/// against its ledger accounts. A difference is shown with what
/// explains it — advances held, postings with no document — and a
/// section that cannot be computed says so instead of pretending.
/// Nothing here adjusts a balance; tapping a section opens the detail
/// report where the difference can be chased.
class _ReconciliationCenterTab extends ConsumerWidget {
  const _ReconciliationCenterTab({required this.onOpenTab});

  final void Function(int index) onOpenTab;

  /// The detail tab behind each section, where one exists.
  static const _detailTab = {
    'receivables': 16,
    'payables': 17,
    'fixedAssets': 18,
  };

  String _title(BuildContext context, String key) => switch (key) {
    'receivables' => _t(context, 'تسوية العملاء', 'Receivables reconciliation'),
    'payables' => _t(context, 'تسوية الموردين', 'Payables reconciliation'),
    'inventory' => _t(context, 'تسوية المخزون', 'Inventory reconciliation'),
    _ => _t(context, 'تسوية الأصول الثابتة', 'Fixed assets reconciliation'),
  };

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final async = ref.watch(
      reportProvider('/reports/reconciliation-center?asOf=${period.to}'),
    );
    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final sections = listOf(data['sections']);
        return ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text(
              '${_t(context, 'حتى تاريخ', 'As of')}: ${text(data, 'asOf')}',
              style: Theme.of(context).textTheme.labelLarge,
            ),
            const SizedBox(height: 12),
            for (final section in sections)
              _ReconciliationSectionCard(
                section: section,
                title: _title(context, text(section, 'key')),
                onOpen: _detailTab[text(section, 'key')] == null
                    ? null
                    : () => onOpenTab(_detailTab[text(section, 'key')]!),
              ),
          ],
        );
      },
    );
  }
}

class _ReconciliationSectionCard extends StatelessWidget {
  const _ReconciliationSectionCard({
    required this.section,
    required this.title,
    required this.onOpen,
  });

  final Json section;
  final String title;
  final VoidCallback? onOpen;

  @override
  Widget build(BuildContext context) {
    final status = text(section, 'status');
    final explained = flag(section, 'fullyExplained');
    final (tone, statusLabel, icon) = switch (status) {
      'matched' => (
        AppTone.success,
        _t(context, 'متطابق', 'Matched'),
        Icons.check_circle_outline,
      ),
      'incomplete' => (
        AppTone.neutral,
        _t(context, 'غير مكتمل', 'Incomplete'),
        Icons.help_outline,
      ),
      _ when explained => (
        AppTone.warning,
        _t(context, 'يوجد فرق مفسَّر', 'Explained difference'),
        Icons.info_outline,
      ),
      _ => (
        AppTone.danger,
        _t(context, 'يوجد فرق', 'Difference'),
        Icons.error_outline,
      ),
    };
    final details = section['details'] is Map
        ? Map<String, dynamic>.from(section['details'] as Map)
        : <String, dynamic>{};

    Widget line(String label, String? raw) => Padding(
      padding: const EdgeInsets.only(top: 4),
      child: Row(
        children: [
          Expanded(child: Text(label)),
          Text(
            raw == null ? '—' : formatAmount(raw),
            style: const TextStyle(fontWeight: FontWeight.w600),
          ),
        ],
      ),
    );

    return Card(
      margin: const EdgeInsets.only(bottom: 12),
      child: InkWell(
        onTap: onOpen,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(icon, size: 20, color: tone.foreground),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      title,
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                  ),
                  if (onOpen != null) ...[
                    const SizedBox(width: 4),
                    const Icon(Icons.chevron_right, size: 20),
                  ],
                ],
              ),
              const SizedBox(height: 8),
              // The status pill gets its own line: beside the title it
              // left so little room on a phone that a single long word
              // ('reconciliation') overflowed the header row outright.
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 4,
                  ),
                  decoration: BoxDecoration(
                    color: tone.background,
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    statusLabel,
                    style: TextStyle(
                      color: tone.foreground,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ),
              if (status == 'incomplete')
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: Text(text(section, 'reason')),
                )
              else ...[
                line(
                  _t(context, 'الأستاذ المساعد', 'Subledger'),
                  asString(section['subledger']),
                ),
                line(
                  _t(context, 'حساب الرقابة', 'Control account'),
                  asString(section['control']),
                ),
                line(
                  _t(context, 'الفرق', 'Difference'),
                  asString(section['difference']),
                ),
                if (details['advances'] != null &&
                    asString(details['advances']) != '0.0000')
                  line(
                    _t(context, 'مقدّمات غير مطبّقة', 'Advances held'),
                    asString(details['advances']),
                  ),
                if (details['otherPostings'] != null &&
                    (details['otherPostings'] as num? ?? 0) > 0)
                  line(
                    _t(
                      context,
                      'قيود دون مستند فرعي',
                      'Postings without a document',
                    ),
                    asString(details['otherPostingsTotal']),
                  ),
                if (details['unexplained'] != null)
                  line(
                    _t(context, 'غير مفسَّر', 'Unexplained'),
                    asString(details['unexplained']),
                  ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// The asset register as a report: what the company owns, what has
/// been charged against it, and what it is still worth on the books.
class _FixedAssetsReportTab extends ConsumerWidget {
  const _FixedAssetsReportTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final async = ref.watch(
      reportProvider('/fixed-assets/reports/summary'),
    );
    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final totals = data['totals'] is Map
            ? Map<String, dynamic>.from(data['totals'] as Map)
            : <String, dynamic>{};
        final rows = listOf(data['items']);
        return Column(
          children: [
            _SummaryStrip(
              entries: [
                MapEntry(
                  l10n.assetCost,
                  formatAmount(asString(totals['cost'])),
                ),
                MapEntry(
                  l10n.accumulatedDepreciation,
                  formatAmount(asString(totals['accumulatedDepreciation'])),
                ),
                MapEntry(
                  l10n.bookValue,
                  formatAmount(asString(totals['bookValue'])),
                ),
              ],
            ),
            Expanded(
              child: RecordsTable(
                rows: rows,
                columns: [
                  ColumnSpec(
                    l10n.assetCode,
                    value: (r) => text(r, 'code'),
                    emphasise: true,
                  ),
                  ColumnSpec('Name', value: (r) => text(r, 'nameEn')),
                  ColumnSpec(
                    _t(context, 'الاسم بالعربية', 'Name (Arabic)'),
                    value: (r) => text(r, 'nameAr'),
                  ),
                  ColumnSpec(
                    l10n.assetCategory,
                    value: (r) => text(r, 'category'),
                  ),
                  ColumnSpec(
                    l10n.status,
                    value: (r) => text(r, 'status'),
                  ),
                  ColumnSpec(
                    l10n.assetCost,
                    numeric: true,
                    value: (r) => formatAmount(asString(r['cost'])),
                  ),
                  ColumnSpec(
                    l10n.accumulatedDepreciation,
                    numeric: true,
                    value: (r) =>
                        formatAmount(asString(r['accumulatedDepreciation'])),
                  ),
                  ColumnSpec(
                    l10n.bookValue,
                    numeric: true,
                    emphasise: true,
                    value: (r) => formatAmount(asString(r['bookValue'])),
                  ),
                ],
              ),
            ),
          ],
        );
      },
    );
  }
}

class _EquityChangesTab extends ConsumerWidget {
  const _EquityChangesTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final async = ref.watch(
      reportProvider(
        '/reports/equity-changes?from=${period.from}&to=${period.to}',
      ),
    );
    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final result = data['result'] is Map
            ? Map<String, dynamic>.from(data['result'] as Map)
            : <String, dynamic>{};
        final totals = data['totals'] is Map
            ? Map<String, dynamic>.from(data['totals'] as Map)
            : <String, dynamic>{};
        // The unclosed-result row reads opening - transferred + period
        // result = closing, so its transferred amount flips sign to keep
        // every row adding up on screen the way the statement is printed.
        final transferred = asString(result['transferredToEquity']) ?? '';
        final unclosedTransferred = transferred.startsWith('-')
            ? transferred.substring(1)
            : (double.tryParse(transferred) ?? 0) == 0
            ? transferred
            : '-$transferred';
        final rows = [
          ...listOf(data['accounts']),
          {
            'code': '',
            'nameEn': 'Result not yet closed',
            'nameAr': 'نتيجة لم تُرحَّل بعد',
            'opening': result['openingUnclosed'],
            'transferredResult': unclosedTransferred,
            'otherMovements': result['forPeriod'],
            'closing': result['closingUnclosed'],
          },
        ];
        return Column(
          children: [
            _SummaryStrip(
              entries: [
                MapEntry(
                  _t(context, 'أول الفترة', 'Opening equity'),
                  formatAmount(asString(totals['opening'])),
                ),
                MapEntry(
                  _t(context, 'نتيجة الفترة', 'Result for the period'),
                  formatAmount(asString(totals['resultForPeriod'])),
                ),
                MapEntry(
                  _t(context, 'حركات أخرى', 'Other movements'),
                  formatAmount(asString(totals['otherMovements'])),
                ),
                MapEntry(
                  _t(context, 'آخر الفترة', 'Closing equity'),
                  formatAmount(asString(totals['closing'])),
                ),
              ],
            ),
            Expanded(
              child: RecordsTable(
                rows: rows,
                columns: [
                  ColumnSpec('Code', value: (r) => text(r, 'code')),
                  ColumnSpec('Name', value: (r) => text(r, 'nameEn')),
                  ColumnSpec(
                    _t(context, 'الاسم بالعربية', 'Name (Arabic)'),
                    value: (r) => text(r, 'nameAr'),
                  ),
                  ColumnSpec(
                    _t(context, 'أول الفترة', 'Opening'),
                    numeric: true,
                    value: (r) => formatAmount(asString(r['opening'])),
                  ),
                  ColumnSpec(
                    _t(context, 'النتيجة المرحَّلة', 'Transferred result'),
                    numeric: true,
                    value: (r) =>
                        formatAmount(asString(r['transferredResult'])),
                  ),
                  ColumnSpec(
                    _t(context, 'الحركات', 'Movements'),
                    numeric: true,
                    value: (r) =>
                        formatAmount(asString(r['otherMovements'])),
                  ),
                  ColumnSpec(
                    _t(context, 'آخر الفترة', 'Closing'),
                    numeric: true,
                    value: (r) => formatAmount(asString(r['closing'])),
                    emphasise: true,
                  ),
                ],
              ),
            ),
          ],
        );
      },
    );
  }
}

class _GeneralJournalTab extends ConsumerWidget {
  const _GeneralJournalTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final async = ref.watch(
      reportProvider(
        '/reports/general-journal?from=${period.from}&to=${period.to}',
      ),
    );
    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final rows = listOf(data['items']);
        return Column(
          children: [
            _SummaryStrip(
              entries: [
                MapEntry(
                  _t(context, 'عدد القيود', 'Entries'),
                  '${data['total'] ?? rows.length}',
                ),
                MapEntry(
                  _t(context, 'الصفحة', 'Page'),
                  '${data['page'] ?? 1}',
                ),
              ],
            ),
            Expanded(
              child: RecordsTable(
                rows: rows,
                columns: [
                  ColumnSpec(
                    _t(context, 'القيد', 'Entry'),
                    value: (r) => text(r, 'entryNumber'),
                    emphasise: true,
                  ),
                  ColumnSpec(
                    _t(context, 'التاريخ', 'Date'),
                    value: (r) => _dateLabel(context, text(r, 'entryDate')),
                  ),
                  ColumnSpec(
                    _t(context, 'البيان', 'Description'),
                    value: (r) => text(r, 'description'),
                  ),
                  ColumnSpec(
                    _t(context, 'المصدر', 'Source'),
                    value: (r) {
                      final source = r['source'];
                      final kind = source is Map
                          ? text(source as Map<String, dynamic>, 'type')
                          : '';
                      // The server nests the number inside `source`; a flat field is kept as a fallback.
                      final number = source is Map
                          ? text(source as Map<String, dynamic>, 'number')
                          : text(r, 'sourceNumber');
                      return [
                        kind,
                        number,
                      ].where((part) => part.isNotEmpty).join(' ');
                    },
                  ),
                  ColumnSpec(
                    _t(context, 'الحالة', 'Status'),
                    value: (r) => text(r, 'status'),
                  ),
                  ColumnSpec(
                    _t(context, 'الإجمالي', 'Total'),
                    numeric: true,
                    value: (r) => formatAmount(asString(r['totalDebit'])),
                  ),
                ],
              ),
            ),
          ],
        );
      },
    );
  }
}

class _SalesReportTab extends ConsumerWidget {
  const _SalesReportTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final status = ref.watch(salesStatusProvider);
    final customer = ref.watch(reportCustomerProvider);
    final filter = status == 'ALL' ? '' : '&status=$status';
    final narrowed = customer.id == null
        ? ''
        : '&customerId=${Uri.encodeQueryComponent(customer.id!)}';
    // A dive comes from a figure the person has just read. The list under it
    // is made of invoice totals, which carry tax, so the two numbers are only
    // honest together when the screen says what each one is.
    final diveNote = customer.id == null
        ? null
        : (Json data) {
            final documents = customer.documents;
            final revenue = customer.revenue;
            if (documents == null || revenue == null) return null;
            final totals = data['totals'] is Map
                ? Map<String, dynamic>.from(data['totals'] as Map)
                : const <String, dynamic>{};
            final listed = formatAmount(asString(totals['total']));
            return _t(
              context,
              'من جدول ربحية العملاء: $documents مستند بإيراد صافي قبل الضريبة '
                  '${formatAmount(revenue)} بعد الخصومات والمرتجعات. الفواتير تحت '
                  'إجماليها $listed شامل الضريبة، فالفرق بين الرقمين ضريبة '
                  'وخصومات ومرتجعات، مش فواتير ناقصة.',
              'From the customer profit report: $documents documents with net '
                  'revenue before tax of ${formatAmount(revenue)} after '
                  'discounts and returns. The invoices below total $listed '
                  'including tax, so the difference is tax, discounts and '
                  'returns, not missing invoices.',
            );
          };
    return _RowsTab(
      path:
          '/reports/sales?from=${period.from}&to=${period.to}$filter$narrowed',
      note: diveNote,
      summary: {
        'total': _t(context, 'الإجمالي', 'Total'),
        'paid': _t(context, 'المسدَّد', 'Paid'),
        'outstanding': _t(context, 'المتبقي', 'Outstanding'),
        'grossProfit': _t(context, 'مجمل الربح', 'Gross profit'),
        'documents': _t(context, 'الفواتير', 'Invoices'),
      },
      filters: [
        // The dive from the customer-profit report lands here, so the customer
        // the list is narrowed to is named and can be dropped in one press.
        if (customer.id != null)
          Padding(
            padding: const EdgeInsetsDirectional.only(end: 8),
            child: InputChip(
              label: Text(
                '${_t(context, 'العميل', 'Customer')}: ${customer.name ?? ''}',
              ),
              onDeleted: () => ref.read(reportCustomerProvider.notifier).clear(),
            ),
          ),
        _FilterChoice(
          provider: salesStatusProvider,
          label: _t(context, 'الحالة', 'Status'),
          options: {
            'ALL': _t(context, 'الكل', 'All'),
            'DRAFT': _t(context, 'مسودة', 'Draft'),
            'POSTED': _t(context, 'مرحّلة', 'Posted'),
            'CANCELLED': _t(context, 'ملغاة', 'Cancelled'),
          },
        ),
      ],
      columns: [
        ColumnSpec(
          _t(context, 'الفاتورة', 'Invoice'),
          value: (r) => text(r, 'invoiceNumber'),
          emphasise: true,
        ),
        ColumnSpec(
          _t(context, 'التاريخ', 'Date'),
          value: (r) => _dateLabel(context, text(r, 'invoiceDate')),
        ),
        ColumnSpec(
          _t(context, 'العميل', 'Customer'),
          // The report is read in the language of the screen; a customer named
          // in Arabic on every other list is not renamed here.
          value: (r) => r['customer'] is Map
              ? (Localizations.localeOf(context).languageCode == 'ar'
                    ? text(
                        r['customer'] as Map<String, dynamic>,
                        'nameAr',
                        fallback: text(
                          r['customer'] as Map<String, dynamic>,
                          'nameEn',
                        ),
                      )
                    : text(r['customer'] as Map<String, dynamic>, 'nameEn'))
              : '',
        ),
        ColumnSpec(
          _t(context, 'الإجمالي', 'Total'),
          numeric: true,
          value: (r) => formatAmount(asString(r['totalAmount'])),
        ),
        ColumnSpec(
          _t(context, 'المسدَّد', 'Paid'),
          numeric: true,
          value: (r) => formatAmount(asString(r['paidAmount'])),
        ),
        ColumnSpec(
          _t(context, 'المتبقي', 'Outstanding'),
          numeric: true,
          value: (r) => formatAmount(asString(r['outstanding'])),
        ),
        ColumnSpec(
          _t(context, 'مجمل الربح', 'Gross profit'),
          numeric: true,
          value: (r) => formatAmount(asString(r['grossProfit'])),
        ),
      ],
    );
  }
}

/// Stagnant inventory: the items nothing has moved, and the capital sitting in
/// them. The window is a number of idle days counted back from the report date
/// (the period's end), so the period's start neither shortens nor lengthens it.
class _StagnantStockTab extends ConsumerWidget {
  const _StagnantStockTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final days = ref.watch(stagnantDaysProvider);
    final zero = ref.watch(stagnantZeroProvider);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return _RowsTab(
      path: '/reports/stagnant-stock?to=${period.to}&days=$days'
          '&excludeZero=${zero == 'SHOW' ? 'false' : 'true'}',
      // The negative balances are their own line: the balance value above is
      // what the stagnant stock ties up, and a negative balance would have
      // quietly reduced it.
      summary: {
        'value': _t(context, 'قيمة الرصيد', 'Balance value'),
        'items': _t(context, 'عدد الأصناف', 'Items'),
        'negativeValue': _t(context, 'أرصدة سالبة', 'Negative balances'),
        'negativeRows': _t(context, 'عدد الأرصدة السالبة', 'Negative balance rows'),
      },
      filters: [
        _FilterChoice(
          provider: stagnantDaysProvider,
          label: _t(context, 'المدة بالأيام', 'Idle days'),
          options: {
            '30': _t(context, '30 يوم', '30 days'),
            '60': _t(context, '60 يوم', '60 days'),
            '90': _t(context, '90 يوم', '90 days'),
            '180': _t(context, '180 يوم', '180 days'),
            '365': _t(context, '365 يوم', '365 days'),
          },
        ),
        const SizedBox(width: 12),
        _FilterChoice(
          provider: stagnantZeroProvider,
          label: _t(context, 'الرصيد الصفري', 'Zero balance'),
          options: {
            'HIDE': _t(context, 'مستبعد', 'Hidden'),
            'SHOW': _t(context, 'ظاهر', 'Shown'),
          },
        ),
      ],
      columns: [
        ColumnSpec(
          _t(context, 'كود الصنف', 'Item code'),
          value: (r) => text(r, 'itemCode'),
          emphasise: true,
        ),
        ColumnSpec(
          _t(context, 'اسم الصنف', 'Item'),
          value: (r) => arabic ? text(r, 'itemNameAr') : text(r, 'itemNameEn'),
        ),
        ColumnSpec(
          _t(context, 'الوحدة', 'Unit'),
          value: (r) => text(r, 'unit'),
        ),
        ColumnSpec(
          _t(context, 'الفرع', 'Branch'),
          value: (r) =>
              arabic ? text(r, 'branchNameAr') : text(r, 'branchNameEn'),
        ),
        ColumnSpec(
          _t(context, 'الرصيد الحالي', 'Balance'),
          numeric: true,
          value: (r) => formatAmount(asString(r['quantity'])),
        ),
        ColumnSpec(
          _t(context, 'متوسط التكلفة', 'Unit cost'),
          numeric: true,
          value: (r) =>
              r['unitCost'] == null ? '' : formatAmount(asString(r['unitCost'])),
        ),
        ColumnSpec(
          _t(context, 'قيمة الرصيد', 'Balance value'),
          numeric: true,
          value: (r) =>
              r['value'] == null ? '' : formatAmount(asString(r['value'])),
        ),
        ColumnSpec(
          _t(context, 'آخر حركة', 'Last movement'),
          value: (r) => _lastMovementLabel(context, r),
        ),
        ColumnSpec(
          _t(context, 'نوع آخر حركة', 'Last movement kind'),
          value: (r) => arabic
              ? text(r, 'lastMovementTypeAr')
              : text(r, 'lastMovementTypeEn'),
        ),
        ColumnSpec(
          _t(context, 'سعر آخر حركة', 'Last movement price'),
          numeric: true,
          value: (r) => r['lastMovementPrice'] == null
              ? ''
              : formatAmount(asString(r['lastMovementPrice'])),
        ),
        ColumnSpec(
          _t(context, 'عمر الرصيد بالأيام', 'Age (days)'),
          numeric: true,
          value: (r) => r['ageDays']?.toString() ?? '',
        ),
        ColumnSpec(
          _t(context, 'آخر جهة تعامل', 'Last party'),
          value: (r) =>
              arabic ? text(r, 'partyNameAr') : text(r, 'partyNameEn'),
        ),
        ColumnSpec(
          _t(context, 'المدة المطبقة', 'Applied days'),
          numeric: true,
          value: (r) => r['appliedDays']?.toString() ?? '',
        ),
        ColumnSpec(
          _t(context, 'التكلفة تقديرية', 'Cost estimated'),
          value: (r) => r['costEstimated'] == true
              ? _t(context, 'نعم', 'Yes')
              : _t(context, 'لا', 'No'),
        ),
      ],
    );
  }
}

/// What the last-movement column says: the date of the movement, the opening
/// balance that started the stock, or that nothing was ever recorded.
String _lastMovementLabel(BuildContext context, Json row) {
  final kind = text(row, 'lastMovementKind');
  if (kind == 'MOVEMENT') {
    final on = _dateLabel(context, text(row, 'lastMovementOn'));
    // A branch that only received the goods by transfer has no movement of its
    // own, so the date shown is the last real movement anywhere: say so.
    if (row['lastMovementOtherBranch'] == true) {
      return '$on ${_t(context, '(فرع آخر)', '(another branch)')}';
    }
    return on;
  }
  if (kind == 'OPENING') {
    return '${_t(context, 'رصيد افتتاحي', 'Opening balance')} '
        '${_dateLabel(context, text(row, 'lastMovementOn'))}';
  }
  return _t(context, 'لا توجد حركة مسجلة', 'No movement recorded');
}

class _PurchasesReportTab extends ConsumerWidget {
  const _PurchasesReportTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final status = ref.watch(purchaseStatusProvider);
    final filter = status == 'ALL' ? '' : '&status=$status';
    return _RowsTab(
      path:
          '/reports/purchases?from=${period.from}&to=${period.to}$filter',
      summary: {
        'total': _t(context, 'الإجمالي', 'Total'),
        'paid': _t(context, 'المسدَّد', 'Paid'),
        'outstanding': _t(context, 'المتبقي', 'Outstanding'),
        'documents': _t(context, 'الفواتير', 'Invoices'),
      },
      filters: [
        _FilterChoice(
          provider: purchaseStatusProvider,
          label: _t(context, 'الحالة', 'Status'),
          options: {
            'ALL': _t(context, 'الكل', 'All'),
            'DRAFT': _t(context, 'مسودة', 'Draft'),
            'POSTED': _t(context, 'مرحّلة', 'Posted'),
            'CANCELLED': _t(context, 'ملغاة', 'Cancelled'),
          },
        ),
      ],
      columns: [
        ColumnSpec(
          _t(context, 'الفاتورة', 'Invoice'),
          value: (r) => text(r, 'invoiceNumber'),
          emphasise: true,
        ),
        ColumnSpec(
          _t(context, 'التاريخ', 'Date'),
          value: (r) => _dateLabel(context, text(r, 'invoiceDate')),
        ),
        ColumnSpec(
          _t(context, 'المورد', 'Supplier'),
          value: (r) => r['supplier'] is Map
              ? text(r['supplier'] as Map<String, dynamic>, 'nameEn')
              : '',
        ),
        ColumnSpec(
          _t(context, 'الإجمالي', 'Total'),
          numeric: true,
          value: (r) => formatAmount(asString(r['totalAmount'])),
        ),
        ColumnSpec(
          _t(context, 'المسدَّد', 'Paid'),
          numeric: true,
          value: (r) => formatAmount(asString(r['paidAmount'])),
        ),
        ColumnSpec(
          _t(context, 'المتبقي', 'Outstanding'),
          numeric: true,
          value: (r) => formatAmount(asString(r['outstanding'])),
        ),
      ],
    );
  }
}

class _PaymentsReportTab extends ConsumerWidget {
  const _PaymentsReportTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final kind = ref.watch(paymentsKindProvider);
    final filter = kind == 'ALL' ? '' : '&kind=$kind';
    return _RowsTab(
      path: '/reports/payments?from=${period.from}&to=${period.to}$filter',
      summary: {
        'receipts': _t(context, 'المقبوضات', 'Receipts'),
        'payments': _t(context, 'المدفوعات', 'Payments'),
        'net': _t(context, 'الصافي', 'Net'),
        'count': _t(context, 'السندات', 'Vouchers'),
      },
      filters: [
        _FilterChoice(
          provider: paymentsKindProvider,
          label: _t(context, 'النوع', 'Kind'),
          options: {
            'ALL': _t(context, 'الكل', 'All'),
            'RECEIPT': _t(context, 'قبض', 'Receipt'),
            'PAYMENT': _t(context, 'دفع', 'Payment'),
          },
        ),
      ],
      columns: [
        ColumnSpec(
          _t(context, 'السند', 'Voucher'),
          value: (r) => text(r, 'voucherNumber'),
          emphasise: true,
        ),
        ColumnSpec(
          _t(context, 'التاريخ', 'Date'),
          value: (r) => _dateLabel(context, text(r, 'voucherDate')),
        ),
        ColumnSpec(
          _t(context, 'النوع', 'Kind'),
          value: (r) => text(r, 'kind'),
        ),
        ColumnSpec(
          _t(context, 'الطرف', 'Party'),
          value: (r) {
            for (final key in ['customer', 'supplier', 'counterAccount']) {
              if (r[key] is Map) {
                final name = text(r[key] as Map<String, dynamic>, 'nameEn');
                if (name.isNotEmpty) return name;
              }
            }
            return '';
          },
        ),
        ColumnSpec(
          _t(context, 'المبلغ', 'Amount'),
          numeric: true,
          value: (r) => formatAmount(asString(r['amount'])),
          emphasise: true,
        ),
      ],
    );
  }
}

class _CashReportTab extends ConsumerWidget {
  const _CashReportTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    return _RowsTab(
      path: '/reports/cash?from=${period.from}&to=${period.to}',
      summary: {
        'opening': _t(context, 'رصيد افتتاحي', 'Opening'),
        'inflow': _t(context, 'وارد', 'Inflow'),
        'outflow': _t(context, 'صادر', 'Outflow'),
        'closing': _t(context, 'رصيد ختامي', 'Closing'),
      },
      columns: [
        ColumnSpec('Code', value: (r) => text(r, 'code'), emphasise: true),
        ColumnSpec('Name', value: (r) => text(r, 'nameEn')),
        ColumnSpec(
          _t(context, 'النوع', 'Kind'),
          value: (r) => text(r, 'kind'),
        ),
        ColumnSpec(
          _t(context, 'رصيد افتتاحي', 'Opening'),
          numeric: true,
          value: (r) => formatAmount(asString(r['opening'])),
        ),
        ColumnSpec(
          _t(context, 'وارد', 'In'),
          numeric: true,
          value: (r) => formatAmount(asString(r['inflow'])),
        ),
        ColumnSpec(
          _t(context, 'صادر', 'Out'),
          numeric: true,
          value: (r) => formatAmount(asString(r['outflow'])),
        ),
        ColumnSpec(
          _t(context, 'رصيد ختامي', 'Closing'),
          numeric: true,
          value: (r) => formatAmount(asString(r['closing'])),
          emphasise: true,
        ),
      ],
    );
  }
}

/// The VAT return: output VAT on sales and input VAT on purchases per rate,
/// credit notes subtracted, and the net due to (or refundable from) the tax authority.
class _VatReturnTab extends ConsumerWidget {
  const _VatReturnTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    return _RowsTab(
      path: '/reports/vat-return?from=${period.from}&to=${period.to}',
      summary: {
        'outputTax': _t(context, 'ضريبة المبيعات (مخرجات)', 'Output VAT (sales)'),
        'inputTax': _t(context, 'ضريبة المشتريات (مدخلات)', 'Input VAT (purchases)'),
        'net': _t(context, 'الصافي (موجب = مستحق للضرائب)', 'Net (positive = payable)'),
      },
      columns: [
        ColumnSpec(
          _t(context, 'الجانب', 'Side'),
          value: (r) => text(r, 'side') == 'OUTPUT'
              ? _t(context, 'مبيعات', 'Sales')
              : _t(context, 'مشتريات', 'Purchases'),
          emphasise: true,
        ),
        ColumnSpec(
          _t(context, 'النسبة %', 'Rate %'),
          numeric: true,
          value: (r) => asString(r['rate']),
        ),
        ColumnSpec(
          _t(context, 'الوعاء الضريبي', 'Taxable base'),
          numeric: true,
          value: (r) => formatAmount(asString(r['taxableBase'])),
        ),
        ColumnSpec(
          _t(context, 'الضريبة', 'VAT'),
          numeric: true,
          value: (r) => formatAmount(asString(r['tax'])),
          emphasise: true,
        ),
        ColumnSpec(
          _t(context, 'المستندات', 'Documents'),
          numeric: true,
          value: (r) => asString(r['documents']),
        ),
      ],
    );
  }
}

class _OutstandingInvoicesTab extends ConsumerWidget {
  const _OutstandingInvoicesTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final kind = ref.watch(outstandingKindProvider);
    final filter = kind == 'ALL' ? '' : '&kind=$kind';
    return _RowsTab(
      path:
          '/reports/outstanding-invoices?from=${period.from}&to=${period.to}'
          '$filter',
      summary: {
        'outstanding': _t(context, 'المتبقي', 'Outstanding'),
        'overdue': _t(context, 'متأخر', 'Overdue'),
        'count': _t(context, 'الفواتير', 'Invoices'),
      },
      filters: [
        _FilterChoice(
          provider: outstandingKindProvider,
          label: _t(context, 'النوع', 'Kind'),
          options: {
            'ALL': _t(context, 'الكل', 'All'),
            'sales': _t(context, 'مبيعات', 'Sales'),
            'purchases': _t(context, 'مشتريات', 'Purchases'),
          },
        ),
      ],
      columns: [
        ColumnSpec(
          _t(context, 'الفاتورة', 'Invoice'),
          value: (r) => text(r, 'invoiceNumber'),
          emphasise: true,
        ),
        ColumnSpec(
          _t(context, 'التاريخ', 'Date'),
          value: (r) => _dateLabel(context, text(r, 'invoiceDate')),
        ),
        ColumnSpec(
          _t(context, 'الاستحقاق', 'Due'),
          value: (r) => _dateLabel(context, text(r, 'dueDate')),
        ),
        ColumnSpec(
          _t(context, 'الطرف', 'Party'),
          value: (r) => r['party'] is Map
              ? text(r['party'] as Map<String, dynamic>, 'nameEn')
              : '',
        ),
        ColumnSpec(
          _t(context, 'المتبقي', 'Outstanding'),
          numeric: true,
          value: (r) => formatAmount(asString(r['outstanding'])),
          emphasise: true,
        ),
        ColumnSpec(
          _t(context, 'أيام التأخير', 'Days overdue'),
          numeric: true,
          value: (r) => asString(r['daysOverdue']),
        ),
        ColumnSpec(
          _t(context, 'الحالة', 'State'),
          value: (r) => text(r, 'state'),
        ),
      ],
    );
  }
}

class _ExpensesIncomeTab extends ConsumerWidget {
  const _ExpensesIncomeTab({required this.isExpense});

  final bool isExpense;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final path = isExpense ? '/reports/expenses' : '/reports/income';
    return _RowsTab(
      path: '$path?from=${period.from}&to=${period.to}',
      summary: {
        'total': isExpense
            ? _t(context, 'إجمالي المصروفات', 'Total expenses')
            : _t(context, 'إجمالي الإيرادات', 'Total income'),
        'count': _t(context, 'الحسابات', 'Accounts'),
      },
      columns: [
        ColumnSpec('Code', value: (r) => text(r, 'code'), emphasise: true),
        ColumnSpec('Name', value: (r) => text(r, 'nameEn')),
        ColumnSpec(
          _t(context, 'الاسم بالعربية', 'Name (Arabic)'),
          value: (r) => text(r, 'nameAr'),
        ),
        ColumnSpec(
          _t(context, 'عدد القيود', 'Entries'),
          numeric: true,
          value: (r) => asString(r['entries']),
        ),
        ColumnSpec(
          _t(context, 'الصافي', 'Net'),
          numeric: true,
          value: (r) => formatAmount(asString(r['net'])),
          emphasise: true,
        ),
      ],
    );
  }
}


/// A decimal string is zero when nothing but zeros, a dot and a sign remain.
/// Kept as text: no amount in this screen is ever parsed into a double.
bool _isZeroAmount(String value) => value.replaceAll(RegExp(r'[0.\-+]'), '').isEmpty;

/// Cost-center revenue, expenses and result, with the unattributed bucket and
/// the ledger reconciliation the API returns. The figures come from posted
/// entries only; the screen adds nothing to them.
class _CostCentersTab extends ConsumerWidget {
  const _CostCentersTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final period = ref.watch(periodProvider);
    final language = Localizations.localeOf(context).languageCode;
    final path =
        '/reports/cost-centers?from=${period.from}&to=${period.to}&includeInactive=true';
    final async = ref.watch(reportProvider(path));

    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final centres = listOf(data['items']);
        final unallocated = data['unallocated'] is Map
            ? Map<String, dynamic>.from(data['unallocated'] as Map)
            : <String, dynamic>{};
        final totals = data['totals'] is Map
            ? Map<String, dynamic>.from(data['totals'] as Map)
            : <String, dynamic>{};
        // The unattributed lines are a row of the report, not a footnote. They
        // are real revenue and real expense, and leaving them out of the table
        // is how a reader adds the rows and does not reach the company total.
        final unallocatedShown = !_isZeroAmount(text(unallocated, 'revenue')) ||
            !_isZeroAmount(text(unallocated, 'expenses'));
        final rows = <Json>[
          ...centres,
          if (unallocatedShown)
            <String, dynamic>{
              'costCenterId': 'unallocated',
              'code': '',
              'nameEn': 'Unallocated',
              'nameAr': l10n.unallocated,
              'ownRevenue': text(unallocated, 'revenue'),
              'ownExpenses': text(unallocated, 'expenses'),
              'ownResult': text(unallocated, 'result'),
              'revenue': text(unallocated, 'revenue'),
              'expenses': text(unallocated, 'expenses'),
              'result': text(unallocated, 'result'),
            },
        ];
        return Column(
          children: [
            _SummaryStrip(
              entries: [
                MapEntry(l10n.revenue, formatAmount(asString(totals['revenue']))),
                MapEntry(l10n.expenses, formatAmount(asString(totals['expenses']))),
                MapEntry(l10n.netProfit, formatAmount(asString(totals['result']))),
                MapEntry(
                  l10n.unallocated,
                  '${formatAmount(asString(unallocated['revenue']))} / '
                      '${formatAmount(asString(unallocated['expenses']))}',
                ),
              ],
            ),
            Expanded(
              child: RecordsTable(
                rows: rows,
                columns: [
                  ColumnSpec(
                    l10n.costCenter,
                    emphasise: true,
                    value: (row) {
                      final name = language == 'ar'
                          ? text(row, 'nameAr', fallback: text(row, 'nameEn'))
                          : text(row, 'nameEn', fallback: text(row, 'nameAr'));
                      final code = text(row, 'code');
                      return code.isEmpty ? name : '$code — $name';
                    },
                  ),
                  ColumnSpec(
                    l10n.costCenterType,
                    value: (row) => text(row, 'type').isEmpty
                        ? '—'
                        : _costCenterTypeLabel(context, text(row, 'type')),
                  ),
                  ColumnSpec(
                    l10n.ownAmount,
                    numeric: true,
                    value: (row) =>
                        '${formatAmount(asString(row['ownRevenue']))} / '
                        '${formatAmount(asString(row['ownExpenses']))}',
                  ),
                  ColumnSpec(
                    l10n.rolledUp,
                    numeric: true,
                    value: (row) =>
                        '${formatAmount(asString(row['revenue']))} / '
                        '${formatAmount(asString(row['expenses']))}',
                  ),
                  ColumnSpec(
                    l10n.netProfit,
                    numeric: true,
                    value: (row) => formatAmount(asString(row['result'])),
                    emphasise: true,
                  ),
                  ColumnSpec(
                    l10n.status,
                    value: (row) => row['isActive'] == null
                        ? '—'
                        : flag(row, 'isActive', fallback: true)
                            ? l10n.active
                            : l10n.inactive,
                    tone: (row) => row['isActive'] == null
                        ? AppTone.neutral
                        : flag(row, 'isActive', fallback: true)
                            ? AppTone.success
                            : AppTone.neutral,
                  ),
                ],
                actions: (row) => [
                  IconButton(
                    tooltip: l10n.drillDown,
                    icon: const Icon(Icons.list_alt_outlined, size: 20),
                    onPressed: () => _showLines(
                      context,
                      ref,
                      id: text(row, 'costCenterId'),
                      title: '${text(row, 'code')} — ${language == 'ar' ? text(row, 'nameAr', fallback: text(row, 'nameEn')) : text(row, 'nameEn', fallback: text(row, 'nameAr'))}',
                    ),
                  ),
                ],
              ),
            ),
          ],
        );
      },
    );
  }

  Future<void> _showLines(
    BuildContext context,
    WidgetRef ref, {
    required String id,
    required String title,
  }) async {
    final period = ref.read(periodProvider);
    Json data;
    try {
      data = await ref.read(apiClientProvider).getObject(
        '/reports/cost-centers/$id/transactions',
        query: {'from': period.from, 'to': period.to, 'pageSize': '200'},
      );
    } on Failure catch (error) {
      if (context.mounted) showMessage(context, error, error: true);
      return;
    }
    if (!context.mounted) return;
    final l10n = context.l10n;
    final rows = listOf(data['items']);
    await showDataDialog<void>(
      context,
      storageKey: 'cost-center-transactions',
      title: title,
      icon: Icons.account_tree_outlined,
      initialSize: const Size(900, 560),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: rows.isEmpty
            ? Center(child: Text(l10n.noTransactions))
            : RecordsTable(
                rows: rows,
                columns: [
                  ColumnSpec(
                    l10n.entryNumber,
                    emphasise: true,
                    value: (row) => text(row, 'entryNumber'),
                  ),
                  ColumnSpec(l10n.invoiceDate, value: (row) => _dateLabel(context, text(row, 'entryDate'))),
                  ColumnSpec(
                    l10n.account,
                    value: (row) => '${text(row, 'accountCode')} — '
                        '${Localizations.localeOf(context).languageCode == 'ar' ? text(row, 'accountNameAr', fallback: text(row, 'accountNameEn')) : text(row, 'accountNameEn', fallback: text(row, 'accountNameAr'))}',
                  ),
                  ColumnSpec(
                    l10n.description,
                    value: (row) => text(row, 'description'),
                  ),
                  ColumnSpec(
                    l10n.amount,
                    numeric: true,
                    value: (row) => formatAmount(asString(row['amount'])),
                  ),
                  ColumnSpec(
                    l10n.status,
                    value: (row) => switch (text(row, 'status')) {
                      'posted' => l10n.posted,
                      'reversed' => l10n.reversed,
                      final other => other,
                    },
                    tone: (row) => toneForStatus(text(row, 'status')),
                  ),
                ],
              ),
      ),
    );
  }
}

String _costCenterTypeLabel(BuildContext context, String type) {
  final l10n = context.l10n;
  return switch (type) {
    'DEPARTMENT' => l10n.department,
    'ADMINISTRATIVE_UNIT' => l10n.administrativeUnit,
    'PROJECT' => l10n.project,
    _ => type,
  };
}

/// Budget against actual, row by row. Every figure is the API's answer from
/// posted ledger lines; the screen only arranges it.
class _BudgetReportTab extends ConsumerWidget {
  const _BudgetReportTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final period = ref.watch(periodProvider);
    final language = Localizations.localeOf(context).languageCode;
    final path =
        '/reports/budgets?from=${period.from}&to=${period.to}&includeInactive=true';
    final async = ref.watch(reportProvider(path));

    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final rows = listOf(data['rows']);
        final totals = data['totals'] is Map
            ? Map<String, dynamic>.from(data['totals'] as Map)
            : <String, dynamic>{};
        final expense = totals['expense'] is Map
            ? Map<String, dynamic>.from(totals['expense'] as Map)
            : <String, dynamic>{};
        final revenue = totals['revenue'] is Map
            ? Map<String, dynamic>.from(totals['revenue'] as Map)
            : <String, dynamic>{};
        return Column(
          children: [
            _SummaryStrip(
              entries: [
                MapEntry(
                  '${l10n.expenses} — ${l10n.budget}',
                  formatAmount(asString(expense['budget'])),
                ),
                MapEntry(
                  '${l10n.expenses} — ${l10n.actualAmount}',
                  formatAmount(asString(expense['actual'])),
                ),
                MapEntry(
                  '${l10n.revenue} — ${l10n.budget}',
                  formatAmount(asString(revenue['budget'])),
                ),
                MapEntry(
                  '${l10n.revenue} — ${l10n.actualAmount}',
                  formatAmount(asString(revenue['actual'])),
                ),
              ],
            ),
            Expanded(
              child: rows.isEmpty
                  ? Center(child: Text(l10n.noBudgets))
                  : RecordsTable(
                      rows: rows,
                      columns: [
                        ColumnSpec(
                          l10n.costCenter,
                          emphasise: true,
                          value: (row) =>
                              '${text(row, 'costCenterCode')} — '
                              '${language == 'ar' ? text(row, 'costCenterNameAr') : text(row, 'costCenterNameEn')}',
                        ),
                        ColumnSpec(
                          l10n.account,
                          value: (row) =>
                              '${text(row, 'accountCode')} — '
                              '${language == 'ar' ? text(row, 'accountNameAr') : text(row, 'accountNameEn')}',
                        ),
                        ColumnSpec(
                          l10n.budgetPeriod,
                          value: (row) =>
                              '${text(row, 'periodStart')} → ${text(row, 'periodEnd')}',
                        ),
                        ColumnSpec(
                          l10n.budgetAmount,
                          numeric: true,
                          value: (row) => formatAmount(asString(row['budget'])),
                        ),
                        ColumnSpec(
                          l10n.actualAmount,
                          numeric: true,
                          value: (row) => formatAmount(asString(row['actual'])),
                        ),
                        ColumnSpec(
                          l10n.variance,
                          numeric: true,
                          value: (row) => formatAmount(asString(row['variance'])),
                          emphasise: true,
                        ),
                        ColumnSpec(
                          l10n.variancePercent,
                          numeric: true,
                          value: (row) => row['variancePercent'] == null
                              ? '—'
                              : '${text(row, 'variancePercent')}%',
                        ),
                        ColumnSpec(
                          l10n.status,
                          value: (row) => row['retired'] == true
                              ? l10n.budgetRetired
                              : (flag(row, 'isActive', fallback: true)
                                    ? l10n.active
                                    : l10n.inactive),
                          tone: (row) => row['retired'] == true
                              ? AppTone.neutral
                              : (flag(row, 'isActive', fallback: true)
                                    ? AppTone.success
                                    : AppTone.neutral),
                        ),
                        ColumnSpec(
                          l10n.resultLabel,
                          value: (row) => row['favorable'] == true
                              ? l10n.favorable
                              : l10n.unfavorable,
                        ),
                      ],
                    ),
            ),
          ],
        );
      },
    );
  }
}

/// The ageing report: one row per party, its balance split across the buckets
/// an accountant chases, and - opened in place - the documents behind that
/// balance with their own ages. A party's invoices are asked for only when its
/// row is opened, so a report over a thousand customers still opens at once,
/// and reading one customer never means leaving the report.
class _AgingTab extends ConsumerStatefulWidget {
  const _AgingTab();

  @override
  ConsumerState<_AgingTab> createState() => _AgingTabState();
}

class _AgingTabState extends ConsumerState<_AgingTab> {
  bool _customers = true;

  @override
  Widget build(BuildContext context) {
    final period = ref.watch(periodProvider);
    final side = _customers ? 'receivables' : 'payables';
    final path = '/reports/$side-aging?asOf=${period.to}';
    final async = ref.watch(reportProvider(path));
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final rows = listOf(data['rows']);
        final buckets = listOf(data['buckets']);
        final asOf = text(data, 'asOf', fallback: period.to);
        final totals = data['totals'] is Map
            ? Map<String, dynamic>.from(data['totals'] as Map)
            : <String, dynamic>{};
        return Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
              child: Row(
                children: [
                  SegmentedButton<bool>(
                    segments: [
                      ButtonSegment<bool>(
                        value: true,
                        label: Text(_t(context, 'عملاء', 'Customers')),
                      ),
                      ButtonSegment<bool>(
                        value: false,
                        label: Text(_t(context, 'موردون', 'Suppliers')),
                      ),
                    ],
                    selected: {_customers},
                    onSelectionChanged: (selection) =>
                        setState(() => _customers = selection.first),
                  ),
                  const SizedBox(width: 16),
                  Text(
                    '${_t(context, 'حتى تاريخ', 'As of')}: $asOf',
                    style: Theme.of(context).textTheme.bodyMedium,
                  ),
                  const Spacer(),
                  Text(
                    '${_t(context, 'الإجمالي', 'Total')}: '
                    '${formatAmount(asString(totals['total']))}',
                    style: Theme.of(context).textTheme.titleSmall,
                  ),
                ],
              ),
            ),
            if (rows.isEmpty)
              Expanded(
                child: EmptyView(
                  message: _t(
                    context,
                    'لا توجد أرصدة مستحقة في هذه الفترة',
                    'No balances in this period',
                  ),
                ),
              )
            else ...[
              _AgingHeader(buckets: buckets),
              const Divider(height: 1),
              Expanded(
                child: ListView.separated(
                  itemCount: rows.length,
                  separatorBuilder: (context, index) => const Divider(height: 1),
                  itemBuilder: (context, index) => _AgingPartyRow(
                    side: side,
                    asOf: asOf,
                    row: rows[index],
                    buckets: buckets,
                    arabic: arabic,
                  ),
                ),
              ),
            ],
          ],
        );
      },
    );
  }
}

/// The column headings, laid out with the same flex weights as the rows so the
/// figures stay under their bucket.
class _AgingHeader extends StatelessWidget {
  const _AgingHeader({required this.buckets});

  final List<Json> buckets;

  @override
  Widget build(BuildContext context) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final style = Theme.of(context).textTheme.labelMedium;
    Widget cell(String label, int flex, {bool end = false}) => Expanded(
      flex: flex,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
        child: Text(
          label,
          style: style,
          textAlign: end ? TextAlign.end : TextAlign.start,
        ),
      ),
    );
    return Row(
      children: [
        cell(_t(context, 'الطرف', 'Party'), 3),
        for (final bucket in buckets)
          cell(
            arabic ? text(bucket, 'labelAr') : text(bucket, 'labelEn'),
            2,
            end: true,
          ),
        cell(_t(context, 'الإجمالي', 'Total'), 2, end: true),
        const SizedBox(width: 40),
      ],
    );
  }
}

/// One party. Opening it asks for that party's page and shows the documents
/// underneath the row it belongs to.
class _AgingPartyRow extends ConsumerStatefulWidget {
  const _AgingPartyRow({
    required this.side,
    required this.asOf,
    required this.row,
    required this.buckets,
    required this.arabic,
  });

  final String side;
  final String asOf;
  final Json row;
  final List<Json> buckets;
  final bool arabic;

  @override
  ConsumerState<_AgingPartyRow> createState() => _AgingPartyRowState();
}

class _AgingPartyRowState extends ConsumerState<_AgingPartyRow> {
  bool _open = false;
  int _pageSize = 50;

  @override
  Widget build(BuildContext context) {
    final row = widget.row;
    final style = Theme.of(context).textTheme.bodyMedium;
    Widget cell(
      String value,
      int flex, {
      bool end = false,
      bool strong = false,
    }) => Expanded(
      flex: flex,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 10),
        child: Text(
          value,
          style: strong ? style?.copyWith(fontWeight: FontWeight.w600) : style,
          textAlign: end ? TextAlign.end : TextAlign.start,
        ),
      ),
    );
    return Column(
      children: [
        InkWell(
          onTap: () => setState(() => _open = !_open),
          child: Row(
            children: [
              cell(
                '${text(row, 'code')} · '
                '${localizedRecordName(row, arabic: widget.arabic)}',
                3,
                strong: true,
              ),
              for (final bucket in widget.buckets)
                cell(
                  formatAmount(amount(row, text(bucket, 'key'))),
                  2,
                  end: true,
                ),
              cell(
                formatAmount(asString(row['total'])),
                2,
                end: true,
                strong: true,
              ),
              SizedBox(
                width: 40,
                child: Icon(
                  _open ? Icons.expand_less : Icons.expand_more,
                  size: 20,
                ),
              ),
            ],
          ),
        ),
        if (_open)
          _AgingInvoices(
            side: widget.side,
            asOf: widget.asOf,
            partyId: text(row, 'partyId'),
            buckets: widget.buckets,
            arabic: widget.arabic,
            pageSize: _pageSize,
            onMore: () => setState(() => _pageSize += 50),
          ),
      ],
    );
  }
}

/// The documents behind one party's balance, read from that party's page. A
/// credit note is a negative balance here, which is what makes it a reduction
/// of the balance rather than a line beside it.
class _AgingInvoices extends ConsumerWidget {
  const _AgingInvoices({
    required this.side,
    required this.asOf,
    required this.partyId,
    required this.buckets,
    required this.arabic,
    required this.pageSize,
    required this.onMore,
  });

  final String side;
  final String asOf;
  final String partyId;
  final List<Json> buckets;
  final bool arabic;
  final int pageSize;
  final VoidCallback onMore;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final path = '/reports/$side-aging?asOf=$asOf'
        '&detailPartyId=$partyId&invoicePageSize=$pageSize';
    final async = ref.watch(reportProvider(path));
    return Padding(
      padding: const EdgeInsets.fromLTRB(24, 0, 8, 12),
      child: AsyncStateView<Json>(
        value: async,
        onRetry: () => ref.invalidate(reportProvider),
        data: (data) {
          final page = data['invoices'] is Map
              ? Map<String, dynamic>.from(data['invoices'] as Map)
              : <String, dynamic>{};
          final rows = listOf(page['rows']);
          final total = page['total'] is num
              ? (page['total'] as num).toInt()
              : rows.length;
          if (rows.isEmpty) {
            return Text(
              _t(
                context,
                'لا توجد فواتير مفتوحة على هذا الطرف',
                'This party has no open documents',
              ),
              style: Theme.of(context).textTheme.bodySmall,
            );
          }
          final labels = <String, String>{
            for (final bucket in buckets)
              text(bucket, 'key'):
                  arabic ? text(bucket, 'labelAr') : text(bucket, 'labelEn'),
          };
          final head = Theme.of(context).textTheme.labelSmall;
          final cell = Theme.of(context).textTheme.bodySmall;
          String day(String raw) => raw.isEmpty ? '—' : _dateLabel(context, raw);
          // A credit note is named as one, so a negative balance reads as a
          // return of goods rather than a mistake.
          String documentLabel(Json invoice) {
            final number = text(invoice, 'invoiceNumber');
            if (text(invoice, 'documentType') != 'credit_note') return number;
            return '$number ${_t(context, '(إشعار دائن)', '(credit note)')}';
          }
          Widget part(String value, int flex, {bool end = false, TextStyle? style}) =>
              Expanded(
                flex: flex,
                child: Text(
                  value,
                  style: style,
                  textAlign: end ? TextAlign.end : TextAlign.start,
                ),
              );
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Row(
                  children: [
                    part(_t(context, 'الفاتورة', 'Document'), 3, style: head),
                    part(_t(context, 'التاريخ', 'Date'), 2, style: head),
                    part(_t(context, 'الاستحقاق', 'Due'), 2, style: head),
                    part(
                      _t(context, 'أيام التأخير', 'Days overdue'),
                      2,
                      end: true,
                      style: head,
                    ),
                    part(_t(context, 'الفترة', 'Bucket'), 2, end: true, style: head),
                    part(
                      _t(context, 'المتبقي', 'Balance'),
                      2,
                      end: true,
                      style: head,
                    ),
                  ],
                ),
              ),
              for (final invoice in rows)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 3),
                  child: Row(
                    children: [
                      part(documentLabel(invoice), 3, style: cell),
                      part(day(text(invoice, 'invoiceDate')), 2, style: cell),
                      part(day(text(invoice, 'dueDate')), 2, style: cell),
                      part(
                        asString(invoice['daysOverdue']) ?? '',
                        2,
                        end: true,
                        style: cell,
                      ),
                      part(
                        labels[text(invoice, 'bucket')] ?? '',
                        2,
                        end: true,
                        style: cell,
                      ),
                      part(
                        formatAmount(asString(invoice['balance'])),
                        2,
                        end: true,
                        style: cell,
                      ),
                    ],
                  ),
                ),
              if (rows.length < total)
                Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: TextButton(
                    onPressed: onMore,
                    child: Text(
                      '${_t(context, 'عرض المزيد', 'Show more')} '
                      '(${rows.length}/$total)',
                    ),
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}

/// Which items earned and which were given away, over a period.
///
/// A reader who may see profit reads it by margin; a reader who may not reads
/// it by what sold. Either way the items whose cost the books never recorded
/// sit at the bottom, out of the totals, and the line under the table says how
/// much revenue the totals are leaving out.
/// What each customer earned the company in the period: net revenue after
/// returns and discounts, less what the goods sold to them actually cost when
/// the stock moved. Ordered by margin, largest first, because the question
/// this report answers is who earns the most, not who buys the most.
///
/// A customer whose goods never moved has no cost behind them, so they are
/// kept out of every total and named under the table instead of being counted
/// at a margin of the full price. Pressing a customer opens their invoices on
/// the sales report, narrowed to them.
class _CustomerProfitTab extends ConsumerWidget {
  const _CustomerProfitTab({required this.onOpenTab});

  final void Function(int index) onOpenTab;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final path =
        '/reports/customer-profit?from=${period.from}&to=${period.to}';
    // The same cached answer decides whether the margin belongs on the strip:
    // a reader without cost access is sent rows with the cost redacted, and a
    // margin chip reading zero would be a lie.
    final loaded = ref.watch(reportProvider(path)).asData?.value;
    final showCost = loaded == null || loaded['canSeeCost'] != false;
    return _RowsTab(
      path: path,
      summary: {
        'revenue': _t(context, 'الإيراد قبل الضريبة', 'Revenue before tax'),
        if (showCost) 'cost': _t(context, 'التكلفة', 'Cost'),
        if (showCost) 'margin': _t(context, 'الهامش', 'Margin'),
        if (showCost)
          'marginPercent': _t(context, 'نسبة الهامش', 'Margin %'),
        'customers': _t(context, 'عدد العملاء', 'Customers'),
      },
      onTap: (row) {
        final id = text(row, 'customerId');
        if (id.isEmpty) return;
        ref
            .read(reportCustomerProvider.notifier)
            .choose(
              id,
              arabic ? text(row, 'nameAr') : text(row, 'nameEn'),
              documents: int.tryParse('${row['documents']}'),
              revenue: asString(row['revenue']),
            );
        // The figures above count posted documents only, so the list behind
        // them must not mix drafts in and contradict the number just read.
        ref.read(salesStatusProvider.notifier).choose('POSTED');
        onOpenTab(9);
      },
      columns: [
        ColumnSpec(
          _t(context, 'كود العميل', 'Customer code'),
          value: (r) => text(r, 'code'),
          emphasise: true,
        ),
        ColumnSpec(
          _t(context, 'اسم العميل', 'Customer'),
          value: (r) => arabic ? text(r, 'nameAr') : text(r, 'nameEn'),
        ),
        ColumnSpec(
          _t(context, 'الفواتير', 'Invoices'),
          numeric: true,
          value: (r) => r['documents']?.toString() ?? '',
        ),
        ColumnSpec(
          _t(context, 'الكمية', 'Quantity'),
          numeric: true,
          value: (r) => asString(r['quantity']) ?? '',
        ),
        ColumnSpec(
          _t(context, 'الإيراد قبل الضريبة', 'Revenue before tax'),
          numeric: true,
          value: (r) => formatAmount(asString(r['revenue'])),
        ),
        ColumnSpec(
          _t(context, 'التكلفة', 'Cost'),
          numeric: true,
          value: (r) =>
              r['cost'] == null ? '—' : formatAmount(asString(r['cost'])),
        ),
        ColumnSpec(
          _t(context, 'الهامش', 'Margin'),
          numeric: true,
          value: (r) =>
              r['margin'] == null ? '—' : formatAmount(asString(r['margin'])),
        ),
        ColumnSpec(
          _t(context, 'نسبة الهامش', 'Margin %'),
          numeric: true,
          value: (r) => r['marginPercent'] == null
              ? _t(context, 'مش محسوبة', 'Not computed')
              : '${formatAmount(asString(r['marginPercent']))}%',
        ),
        ColumnSpec(
          _t(context, 'تنبيه', 'Alert'),
          value: (r) => _alertLabel(context, r),
        ),
      ],
      note: (data) {
        final parts = <String>[];
        final excluded = data['excluded'] is Map
            ? Map<String, dynamic>.from(data['excluded'] as Map)
            : const <String, dynamic>{};
        final count = asString(excluded['customers']) ?? '0';
        if (count != '0') {
          final revenue = formatAmount(asString(excluded['revenue']));
          final quantity = asString(excluded['quantity']) ?? '';
          parts.add(
            arabic
                ? 'عملاء برّه الإجماليات: $count، وإيرادهم $revenue، ومجموع كمياتهم '
                    '$quantity. البضاعة اللي اتقالعت لهم ما اتحركتش من المخزن في الفترة، '
                    'فمفيش تكلفة مسجلة ورا السطور دي.'
                : 'Customers left out of the totals: $count, their revenue $revenue, '
                    'their quantity $quantity. The goods sold to them never moved '
                    'out of stock in the period, so no cost is recorded behind '
                    'those lines.',
          );
        }
        if (!showCost) {
          parts.add(
            _t(
              context,
              'الهامش والتكلفة مش معروضين لأن صلاحية رؤية التكلفة مش معاك.',
              'Cost and margin are hidden because you cannot see cost.',
            ),
          );
        }
        return parts.isEmpty ? null : parts.join(' ');
      },
    );
  }

  String _alertLabel(BuildContext context, Json row) {
    return switch (asString(row['alert'])) {
      'BELOW_COST' => _t(context, 'الهامش سالب', 'Margin is negative'),
      'ZERO_REVENUE' => _t(context, 'إيراد صفر', 'No revenue'),
      'COST_UNKNOWN' => _t(context, 'تكلفة مش مسجلة', 'Cost not recorded'),
      _ => '',
    };
  }
}

class _ItemProfitTab extends ConsumerWidget {
  const _ItemProfitTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return _RowsTab(
      path: '/reports/item-profit?from=${period.from}&to=${period.to}',
      summary: {
        'revenue': _t(context, 'الإيراد قبل الضريبة', 'Revenue before tax'),
        'cost': _t(context, 'التكلفة', 'Cost'),
        'margin': _t(context, 'الهامش', 'Margin'),
        'marginPercent': _t(context, 'نسبة الهامش', 'Margin %'),
        'items': _t(context, 'عدد الأصناف', 'Items'),
      },
      columns: [
        ColumnSpec(
          _t(context, 'كود الصنف', 'Item code'),
          value: (r) => text(r, 'code'),
          emphasise: true,
        ),
        ColumnSpec(
          _t(context, 'اسم الصنف', 'Item'),
          value: (r) => arabic ? text(r, 'nameAr') : text(r, 'nameEn'),
        ),
        ColumnSpec(
          _t(context, 'الوحدة', 'Unit'),
          value: (r) => text(r, 'unit'),
        ),
        ColumnSpec(
          _t(context, 'الكمية المبيعة', 'Quantity sold'),
          numeric: true,
          value: (r) => asString(r['quantity']) ?? '',
        ),
        ColumnSpec(
          _t(context, 'الإيراد قبل الضريبة', 'Revenue before tax'),
          numeric: true,
          value: (r) => formatAmount(asString(r['revenue'])),
        ),
        ColumnSpec(
          _t(context, 'الضريبة المستخرجة', 'Tax inside'),
          numeric: true,
          value: (r) =>
              r['tax'] == null ? '' : formatAmount(asString(r['tax'])),
        ),
        ColumnSpec(
          _t(context, 'التكلفة', 'Cost'),
          numeric: true,
          value: (r) =>
              r['cost'] == null ? '—' : formatAmount(asString(r['cost'])),
        ),
        ColumnSpec(
          _t(context, 'الهامش', 'Margin'),
          numeric: true,
          value: (r) =>
              r['margin'] == null ? '—' : formatAmount(asString(r['margin'])),
        ),
        ColumnSpec(
          _t(context, 'نسبة الهامش', 'Margin %'),
          numeric: true,
          value: (r) => r['marginPercent'] == null
              ? _t(context, 'مش محسوبة', 'Not computed')
              : '${formatAmount(asString(r['marginPercent']))}%',
        ),
        ColumnSpec(
          _t(context, 'سعر البيع المقترح', 'Suggested price'),
          numeric: true,
          value: (r) => r['suggestedPrice'] == null
              ? '—'
              : formatAmount(asString(r['suggestedPrice'])),
        ),
        ColumnSpec(
          _t(context, 'الفرق', 'Difference'),
          numeric: true,
          value: (r) => r['priceDifference'] == null
              ? '—'
              : formatAmount(asString(r['priceDifference'])),
        ),
        ColumnSpec(
          _t(context, 'عدد الحركات', 'Movements'),
          numeric: true,
          value: (r) => r['movements']?.toString() ?? '',
        ),
        ColumnSpec(
          _t(context, 'تنبيه', 'Alert'),
          value: (r) => _alertLabel(context, r),
        ),
      ],
      note: (data) {
        final excluded = data['excluded'] is Map
            ? Map<String, dynamic>.from(data['excluded'] as Map)
            : const <String, dynamic>{};
        final count = asString(excluded['items']) ?? '0';
        if (count == '0') return null;
        final revenue = formatAmount(asString(excluded['revenue']));
        final quantity = asString(excluded['quantity']) ?? '';
        return arabic
            ? 'عدد الأصناف المستبعدة: $count، وإجمالي إيرادهم المستبعد قبل الضريبة: '
                '$revenue، ومجموع أرصدتهم الكمية: $quantity. تكلفة الأصناف دي مش مسجلة، '
                'فمش داخلة في الإجماليات.'
            : 'Items left out of the totals: $count, their excluded revenue before '
                'tax: $revenue, their quantity: $quantity. Their cost is not '
                'recorded, so they are not in the totals.';
      },
    );
  }

  String _alertLabel(BuildContext context, Json row) {
    return switch (asString(row['alert'])) {
      'BELOW_COST' => _t(context, 'أقل من التكلفة', 'Below cost'),
      'ZERO_REVENUE' => _t(context, 'إيراد صفر', 'No revenue'),
      'COST_UNKNOWN' => _t(context, 'تكلفة مش مسجلة', 'Cost not recorded'),
      _ => '',
    };
  }
}


/// How much to order of each item, and when, from what the company already has.
///
/// The window is the company's own setting; the reader can narrow the list to
/// the items whose order date has already arrived. An item whose lead time is
/// nowhere written down is listed rather than guessed at.
class _ReorderTab extends ConsumerStatefulWidget {
  const _ReorderTab();

  @override
  ConsumerState<_ReorderTab> createState() => _ReorderTabState();
}

class _ReorderTabState extends ConsumerState<_ReorderTab> {
  bool _dueOnly = false;

  @override
  Widget build(BuildContext context) {
    final period = ref.watch(periodProvider);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return _RowsTab(
      path: '/inventory/reorder-suggestions?to=${period.to}'
          '${_dueOnly ? '&dueOnly=true' : ''}',
      filters: [
        FilterChip(
          selected: _dueOnly,
          label: Text(_t(context, 'المطلوب طلبه النهارده', 'Due today only')),
          onSelected: (value) => setState(() => _dueOnly = value),
        ),
      ],
      columns: [
        ColumnSpec(
          _t(context, 'كود الصنف', 'Item code'),
          value: (r) => text(r, 'code'),
          emphasise: true,
        ),
        ColumnSpec(
          _t(context, 'اسم الصنف', 'Item'),
          value: (r) => arabic ? text(r, 'nameAr') : text(r, 'nameEn'),
        ),
        ColumnSpec(
          _t(context, 'الفرع', 'Branch'),
          value: (r) =>
              arabic ? text(r, 'branchNameAr') : text(r, 'branchNameEn'),
        ),
        ColumnSpec(
          _t(context, 'الرصيد', 'Balance'),
          numeric: true,
          value: (r) => asString(r['balance']) ?? '',
        ),
        ColumnSpec(
          _t(context, 'معدل البيع اليومي', 'Daily rate'),
          numeric: true,
          value: (r) => asString(r['dailyRate']) ?? '',
        ),
        ColumnSpec(
          _t(context, 'مدة التوريد (يوم)', 'Lead time (days)'),
          numeric: true,
          value: (r) => r['leadTimeDays']?.toString() ?? '',
        ),
        ColumnSpec(
          _t(context, 'آخر شراء', 'Last purchase'),
          value: (r) => asString(r['lastPurchaseDate']) ?? '',
        ),
        ColumnSpec(
          _t(context, 'الكمية المقترحة', 'Suggested quantity'),
          numeric: true,
          value: (r) => r['suggestedQuantity']?.toString() ?? '—',
        ),
        ColumnSpec(
          _t(context, 'تاريخ الطلب', 'Order date'),
          value: (r) => asString(r['orderDate']) ?? '',
        ),
        ColumnSpec(
          _t(context, 'الحالة', 'Status'),
          value: (r) => _statusLabel(context, r),
        ),
      ],
      note: (data) {
        if (data['enabled'] == false) {
          return arabic
              ? 'اقتراح إعادة الطلب مقفول من إعدادات الشركة، فالتقرير بيرجع فاضي.'
              : 'The reorder suggestion is turned off in the company settings, so the report comes back empty.';
        }
        final windowDays = data['windowDays']?.toString() ?? '';
        final safetyDays = data['safetyDays']?.toString() ?? '';
        final missing = listOf(data['rows'])
            .where((row) => asString(row['status']) == 'LEAD_MISSING')
            .length;
        final base = arabic
            ? 'المعدل محسوب على آخر $windowDays يوم، وفوق مدة التوريد $safetyDays يوم أمان. '
                'الكمية المقترحة مقرّبة لأعلى، وبتظهر بس لو الرصيد مش كافي.'
            : 'The rate is read over the last $windowDays days, with $safetyDays safety days on top of '
                'the lead time. The quantity is rounded up and shown only when the balance is not enough.';
        if (missing == 0) return base;
        return arabic
            ? '$base وفي $missing صنف مكتوبلهمش مدة توريد ولا للمورد بتاعهم، فمش اتحسبلهم اقتراح.'
            : '$base $missing items have no lead time on the item or its supplier, so no suggestion is made for them.';
      },
    );
  }

  String _statusLabel(BuildContext context, Json row) {
    return switch (asString(row['status'])) {
      'ORDER_TODAY' => _t(context, 'اطلب النهارده', 'Order today'),
      'AFTER_DAYS' => _t(context, 'بعد كام يوم', 'Later'),
      'NO_SUGGESTION' => _t(context, 'مش محتاج طلب', 'Not yet'),
      'NO_RATE' => _t(context, 'مفيش مبيعات', 'No sales'),
      'LEAD_MISSING' => _t(context, 'مدة التوريد مش مكتوبة', 'No lead time'),
      _ => '',
    };
  }
}


/// One day, said in a paragraph and shown as a table.
///
/// The sentence is the point: a person who has just closed a shift reads it
/// out. The tables under it are the same numbers, so the sentence can be
/// checked rather than trusted.
class _DailySummaryTab extends ConsumerWidget {
  const _DailySummaryTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final period = ref.watch(periodProvider);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final async = ref.watch(reportProvider('/reports/daily-summary?date=${period.to}'));
    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(reportProvider),
      data: (data) {
        final rows = listOf(data['rows']);
        final topItems = listOf(data['topItems']);
        final debtors = listOf(data['topDebtors']);
        final paragraph = arabic ? text(data, 'textAr') : text(data, 'textEn');
        final theme = Theme.of(context);
        return SingleChildScrollView(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Text(paragraph, style: theme.textTheme.bodyLarge),
                ),
              ),
              const SizedBox(height: 12),
              RecordsTable(
                rows: rows,
                columns: [
                  ColumnSpec(
                    _t(context, 'البند', 'Item'),
                    value: (r) => arabic ? text(r, 'labelAr') : text(r, 'labelEn'),
                    emphasise: true,
                  ),
                  ColumnSpec(
                    _t(context, 'الرقم', 'Figure'),
                    numeric: true,
                    value: (r) => asString(r['value']) ?? '',
                  ),
                ],
              ),
              if (topItems.isNotEmpty) ...[
                const SizedBox(height: 16),
                Text(
                  _t(context, 'أعلى الأصناف', 'Top items'),
                  style: theme.textTheme.titleMedium,
                ),
                const SizedBox(height: 8),
                RecordsTable(
                  rows: topItems,
                  columns: [
                    ColumnSpec(
                      _t(context, 'الصنف', 'Item'),
                      value: (r) => arabic ? text(r, 'nameAr') : text(r, 'nameEn'),
                      emphasise: true,
                    ),
                    ColumnSpec(
                      _t(context, 'الكمية', 'Quantity'),
                      numeric: true,
                      value: (r) => asString(r['quantity']) ?? '',
                    ),
                    ColumnSpec(
                      _t(context, 'قيمة البيع', 'Sales value'),
                      numeric: true,
                      value: (r) => formatAmount(asString(r['value'])),
                    ),
                  ],
                ),
              ],
              if (debtors.isNotEmpty) ...[
                const SizedBox(height: 16),
                Text(
                  _t(context, 'أكبر مديونية', 'Largest balances'),
                  style: theme.textTheme.titleMedium,
                ),
                const SizedBox(height: 8),
                RecordsTable(
                  rows: debtors,
                  columns: [
                    ColumnSpec(
                      _t(context, 'العميل', 'Customer'),
                      value: (r) => arabic ? text(r, 'nameAr') : text(r, 'nameEn'),
                      emphasise: true,
                    ),
                    ColumnSpec(
                      _t(context, 'الرصيد المدين', 'Balance owed'),
                      numeric: true,
                      value: (r) => formatAmount(asString(r['balance'])),
                    ),
                  ],
                ),
              ],
            ],
          ),
        );
      },
    );
  }
}

/// The stock valuation, and under it the items standing on a shelf with no cost
/// behind them: selling one would book its whole price as profit, so the report
/// names them instead of letting its total look complete.
class _StockValuationTab extends ConsumerWidget {
  const _StockValuationTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return _RowsTab(
      path: '/inventory/reports/valuation',
      summary: {
        'value': _t(context, 'قيمة المخزون', 'Stock value'),
        'ledgerValue': _t(context, 'رصيد حساب المخزون', 'Inventory account'),
        'difference': _t(context, 'الفرق', 'Difference'),
        'zeroCostItems': _t(context, 'أصناف بتكلفة صفر', 'Items with no cost'),
      },
      columns: [
        ColumnSpec(
          _t(context, 'كود الصنف', 'Item code'),
          value: (r) => text(r, 'itemCode'),
          emphasise: true,
        ),
        ColumnSpec(
          _t(context, 'اسم الصنف', 'Item'),
          value: (r) => arabic ? text(r, 'itemNameAr') : text(r, 'itemNameEn'),
        ),
        ColumnSpec(
          _t(context, 'الوحدة', 'Unit'),
          value: (r) => text(r, 'unit'),
        ),
        ColumnSpec(
          _t(context, 'الفرع', 'Branch'),
          value: (r) => text(r, 'branchCode'),
        ),
        ColumnSpec(
          _t(context, 'الكمية', 'Quantity'),
          numeric: true,
          value: (r) => asString(r['quantity']) ?? '',
        ),
        ColumnSpec(
          _t(context, 'متوسط التكلفة', 'Average cost'),
          numeric: true,
          value: (r) => r['averageCost'] == null
              ? '—'
              : formatAmount(asString(r['averageCost'])),
        ),
        ColumnSpec(
          _t(context, 'القيمة', 'Value'),
          numeric: true,
          value: (r) =>
              r['value'] == null ? '—' : formatAmount(asString(r['value'])),
        ),
      ],
      note: (data) {
        final zero = listOf(data['zeroCostItems']);
        if (zero.isEmpty) return null;
        final codes = zero.take(8).map((row) => text(row, 'itemCode')).join('، ');
        final more = zero.length > 8 ? _t(context, ' وغيرها', ' and others') : '';
        return _t(
          context,
          '${zero.length} صنف على الرفوف بتكلفة صفر ($codes$more): بيعه هيسجل سعره كله ربح. حدّد تكلفته من فاتورة شراء أو تسوية تكلفة.',
          '${zero.length} items stand on a shelf with no cost ($codes$more): selling one would book its whole price as profit. Set its cost from a purchase invoice or a cost adjustment.',
        );
      },
    );
  }
}
