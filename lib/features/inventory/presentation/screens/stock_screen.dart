import 'item_locations_screen.dart';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/router/draft_exit_guard.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/data_dialog.dart';
import '../../../../shared/widgets/download_feedback.dart';
import '../../../../shared/widgets/records_table.dart';
import '../../../../shared/widgets/resizable_table.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../data/presentation/providers/data_providers.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../providers/stock_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../../../data/presentation/widgets/list_export_actions.dart';
import 'stock_vouchers_screen.dart';
import '../../../../core/text/search_text.dart';

export '../providers/stock_providers.dart'
    show stockListProvider, StockController;

/// Stock on hand per item and branch, with the moving average cost the ledger
/// is carrying.
///
/// REQUIRES BUSINESS DECISION: weighted average is the valuation method the
/// stock tables are built on. FIFO or standard costing would change these
/// figures and needs an explicit decision.
class StockScreen extends ConsumerStatefulWidget {
  const StockScreen({
    super.key,
    this.navigationKey,
    this.autoCreateVoucherKind,
  });
  final ValueKey<String>? navigationKey;
  final String? autoCreateVoucherKind;

  @override
  ConsumerState<StockScreen> createState() => _StockScreenState();
}

class _StockScreenState extends ConsumerState<StockScreen> {
  String _query = '';
  late final DraftExitGuard _exitGuard;
  final _exitRelay = DraftExitRelay();
  @override
  void initState() {
    super.initState();
    _exitGuard = ref.read(draftExitGuardProvider);
    if (widget.autoCreateVoucherKind != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _openVouchers(initialKind: widget.autoCreateVoucherKind);
      });
    }
    final key = widget.navigationKey;
    if (key != null) _exitGuard.register(key, _exitRelay.canLeave);
  }

  @override
  void dispose() {
    final key = widget.navigationKey;
    if (key != null) _exitGuard.unregister(key, _exitRelay.canLeave);
    super.dispose();
  }

  Future<void> _openVouchers({String? initialKind}) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) => StockVouchersScreen(
          exitRelay: _exitRelay,
          initialKind: initialKind,
        ),
      ),
    );
    if (mounted) ref.invalidate(stockListProvider);
  }

  Future<void> _openCostCenterReport() async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute(builder: (_) => const StockCostCenterReportScreen()),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final canReadLocations =
        ref.watch(currentUserProvider)?.can('inventory.warehouses.read') ??
        false;
    final async = ref.watch(stockListProvider);
    final canReadCost = ref.watch(currentUserProvider)?.canReadCost ?? false;

    return ModuleScaffold(
      title: l10n.stockBalances,
      actions: [
        IconButton(
          tooltip: l10n.refresh,
          icon: const Icon(Icons.refresh),
          onPressed: () => ref.read(stockListProvider.notifier).reload(),
        ),
        OutlinedButton.icon(
          onPressed: _openVouchers,
          icon: const Icon(Icons.inventory_2_outlined),
          label: Text(
            Localizations.localeOf(context).languageCode == 'ar'
                ? 'أذون المخزون'
                : 'Stock vouchers',
          ),
        ),
        OutlinedButton.icon(
          onPressed: _openCostCenterReport,
          icon: const Icon(Icons.account_tree_outlined),
          label: Text(
            Localizations.localeOf(context).languageCode == 'ar'
                ? 'حركة المخزون حسب مركز التكلفة'
                : 'Stock by cost center',
          ),
        ),
        ListExportActions(
          list: 'stock',
          filters: {if (_query.isNotEmpty) 'q': _query},
        ),
      ],
      trailing: SearchField(
        hint: l10n.searchItems,
        onChanged: (value) => setState(() => _query = value.trim()),
      ),
      body: AsyncStateView<List<Json>>(
        value: async,
        onRetry: () => ref.read(stockListProvider.notifier).reload(),
        isEmpty: (rows) => _filter(rows).isEmpty,
        emptyMessage: Localizations.localeOf(context).languageCode == 'ar'
            ? 'لا يوجد رصيد لعرضه. اضغط تحديث بعد أول استلام، أو ابحث بكود صنف آخر.'
            : 'No stock to show. Refresh after the first receipt, or search another item code.',
        data: (rows) {
          final visible = _filter(rows);
          final arabic = Localizations.localeOf(context).languageCode == 'ar';
          // What the table draws: the shelves themselves, plus one line per
          // item that sits on more than one of them, so the item's own total is
          // on the same screen as the shelves it came from.
          final display = _withItemTotals(visible, arabic);
          return Column(
            children: [
              _Totals(rows: visible, canReadCost: canReadCost),
              Expanded(
                child: RecordsTable(
                  rows: display,
                  emphasiseRow: (row) => row['itemTotal'] == true,
                  onTap: _openLedger,
                  actions: (row) => [
                    if (canReadLocations)
                      IconButton(
                        tooltip:
                            Localizations.localeOf(context).languageCode == 'ar'
                            ? 'مواقع الصنف والكميات'
                            : 'Item locations and quantities',
                        icon: const Icon(Icons.location_on_outlined),
                        onPressed: () => Navigator.of(context).push(
                          MaterialPageRoute<void>(
                            builder: (_) => ItemLocationsScreen(
                              itemId: text(row, 'itemId'),
                              itemName: text(
                                row,
                                Localizations.localeOf(context).languageCode ==
                                        'ar'
                                    ? 'itemNameAr'
                                    : 'itemNameEn',
                              ),
                            ),
                          ),
                        ),
                      ),
                  ],
                  columns: [
                    ColumnSpec(
                      l10n.accountCode,
                      value: (r) => text(r, 'itemCode'),
                      emphasise: true,
                    ),
                    ColumnSpec(
                      Localizations.localeOf(context).languageCode == 'ar'
                          ? 'الصنف'
                          : 'Item',
                      value: (r) {
                        final arabic =
                            Localizations.localeOf(context).languageCode ==
                            'ar';
                        final name = text(
                          r,
                          arabic ? 'itemNameAr' : 'itemNameEn',
                        );
                        // An item saved in one language only still shows a
                        // name rather than an empty cell.
                        return name.isEmpty
                            ? text(r, arabic ? 'itemNameEn' : 'itemNameAr')
                            : name;
                      },
                    ),
                    ColumnSpec(
                      arabic ? 'المخزن' : 'Warehouse',
                      id: 'warehouse',
                      value: (r) {
                        if (r['itemTotal'] == true) {
                          return arabic ? 'إجمالي الصنف' : 'Item total';
                        }
                        final name = arabic
                            ? text(
                                r,
                                'warehouseNameAr',
                                fallback: text(r, 'warehouseNameEn'),
                              )
                            : text(
                                r,
                                'warehouseNameEn',
                                fallback: text(r, 'warehouseNameAr'),
                              );
                        return name.isEmpty
                            ? (arabic ? 'بدون مخزن' : 'No warehouse')
                            : name;
                      },
                    ),
                    ColumnSpec(l10n.unit, value: (r) => text(r, 'unit')),
                    ColumnSpec(
                      l10n.onHand,
                      numeric: true,
                      value: (r) => formatQuantity(asString(r['quantity'])),
                    ),
                    if (canReadCost)
                      ColumnSpec(
                        l10n.averageCost,
                        numeric: true,
                        value: (r) => formatAmount(asString(r['averageCost'])),
                      ),
                    if (canReadCost)
                      ColumnSpec(
                        l10n.stockValue,
                        numeric: true,
                        value: (r) => formatAmount(asString(r['value'])),
                      ),
                  ],
                ),
              ),
            ],
          );
        },
      ),
    );
  }

  /// One line per warehouse, and - under the shelves of an item that sits on
  /// more than one - the line that says what the item adds up to.
  ///
  /// The item screen shows one balance per item. Without this line the same
  /// item arrived here as three unrelated lines, and the difference between the
  /// two screens read as a mistake in the balance rather than as a sum.
  List<Json> _withItemTotals(List<Json> rows, bool arabic) {
    final byItem = <String, List<Json>>{};
    for (final row in rows) {
      byItem.putIfAbsent(text(row, 'itemId'), () => <Json>[]).add(row);
    }
    final out = <Json>[];
    for (final shelves in byItem.values) {
      out.addAll(shelves);
      if (shelves.length < 2) continue;
      var quantity = BigInt.zero;
      var value = BigInt.zero;
      var valueKnown = true;
      for (final row in shelves) {
        quantity += _scaledAmount(asString(row['quantity']));
        final amount = asString(row['value']);
        if (amount == null) {
          valueKnown = false;
        } else {
          value += _scaledAmount(amount);
        }
      }
      final total = Map<String, dynamic>.from(shelves.first);
      total['itemTotal'] = true;
      total['quantity'] = _showAmount(quantity, _amountScale);
      total['value'] = valueKnown ? _showAmount(value, _amountScale) : null;
      total['averageCost'] = valueKnown && quantity != BigInt.zero
          ? (value.toDouble() / quantity.toDouble()).toStringAsFixed(
              _amountScale,
            )
          : null;
      // The total belongs to the item, not to one of its shelves.
      total['warehouseId'] = null;
      out.add(total);
    }
    return out;
  }

  List<Json> _filter(List<Json> rows) {
    if (_query.isEmpty) return rows;
    final needle = _query.toLowerCase();
    return rows
        .where(
          (r) =>
              text(r, 'itemCode').containsSearch(needle) ||
              text(r, 'itemNameEn').containsSearch(needle) ||
              text(r, 'itemNameAr').contains(_query),
        )
        .toList(growable: false);
  }

  void _openLedger(Json row) {
    final itemId = asString(row['itemId']);
    if (itemId == null) return;
    showDataDialog<void>(
      context,
      storageKey: 'stock-ledger',
      title:
          '${text(row, 'itemCode')} — ${Localizations.localeOf(context).languageCode == 'ar' ? text(row, 'itemNameAr', fallback: text(row, 'itemNameEn')) : text(row, 'itemNameEn')}',
      icon: Icons.receipt_long_outlined,
      initialSize: const Size(1000, 620),
      child: _LedgerDialog(
        itemId: itemId,
        row: row,
        title:
            '${text(row, 'itemCode')} — ${Localizations.localeOf(context).languageCode == 'ar' ? text(row, 'itemNameAr', fallback: text(row, 'itemNameEn')) : text(row, 'itemNameEn')}',
      ),
    );
  }
}

/// Attributes append-only stock movements through their saved source document.
class StockCostCenterReportScreen extends ConsumerStatefulWidget {
  const StockCostCenterReportScreen({super.key});
  @override
  ConsumerState<StockCostCenterReportScreen> createState() =>
      _StockCostCenterReportScreenState();
}

class _StockCostCenterReportScreenState
    extends ConsumerState<StockCostCenterReportScreen> {
  late Future<Json> _future;
  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  Future<Json> _load() => ref
      .read(apiClientProvider)
      .getObject('/inventory/reports/cost-center-movements');
  void _refresh() => setState(() {
    _future = _load();
  });

  @override
  Widget build(BuildContext context) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final canReadCost = ref.watch(currentUserProvider)?.canReadCost ?? false;
    return Scaffold(
      appBar: AppBar(
        title: Text(
          arabic ? 'حركة المخزون حسب مركز التكلفة' : 'Stock by cost center',
        ),
        actions: [
          IconButton(
            tooltip: arabic ? 'تحديث' : 'Refresh',
            onPressed: _refresh,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: FutureBuilder<Json>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snapshot.hasError) {
            return ErrorView(message: snapshot.error!, onRetry: _refresh);
          }
          if (!snapshot.hasData) return const SizedBox.shrink();
          final data = snapshot.data!;
          final totals = listOf(data['totals']);
          final movements = listOf(data['items']);
          if (movements.isEmpty) {
            return Center(
              child: Text(
                arabic ? 'لا توجد حركات مخزنية' : 'No stock movements',
              ),
            );
          }
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              for (final total in totals)
                Card(
                  child: ListTile(
                    title: Text(
                      text(total, 'costCenterCode').isEmpty
                          ? (arabic
                                ? 'حركات قديمة بلا مركز تكلفة'
                                : 'Legacy movements without a cost center')
                          : '${text(total, 'costCenterCode')} • ${arabic ? text(total, 'costCenterNameAr', fallback: text(total, 'costCenterNameEn')) : text(total, 'costCenterNameEn')}',
                    ),
                    subtitle: Text(
                      '${arabic ? 'الحركات' : 'Movements'}: ${text(total, 'movementCount')} • ${arabic ? 'داخل' : 'In'}: ${text(total, 'quantityIn')} • ${arabic ? 'خارج' : 'Out'}: ${text(total, 'quantityOut')}'
                      '${canReadCost ? ' • ${arabic ? 'صافي القيمة' : 'Net value'}: ${text(total, 'netValue')}' : ''}',
                    ),
                  ),
                ),
              const Divider(),
              for (final row in movements)
                ListTile(
                  title: Text(
                    '${text(row, 'referenceNumber', fallback: text(row, 'referenceType'))} • ${text(row, 'itemCode')} • ${arabic ? text(row, 'itemNameAr', fallback: text(row, 'itemNameEn')) : text(row, 'itemNameEn')}',
                  ),
                  subtitle: Text(
                    '${text(row, 'movementDate')} • ${text(row, 'direction') == 'IN' ? (arabic ? 'دخول' : 'IN') : (arabic ? 'خروج' : 'OUT')} ${text(row, 'quantity')} ${text(row, 'unit')} • ${text(row, 'costCenterCode', fallback: arabic ? 'بلا مركز' : 'No center')}',
                  ),
                  trailing: canReadCost ? Text(text(row, 'value')) : null,
                ),
            ],
          );
        },
      ),
    );
  }
}

class _Totals extends StatelessWidget {
  const _Totals({required this.rows, required this.canReadCost});

  /// The number of decimals the API sends amounts with.
  static const scale = 4;

  final List<Json> rows;
  final bool canReadCost;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    // Summed as decimal strings so the total matches the ledger exactly.
    var quantity = BigInt.zero;
    var value = BigInt.zero;
    for (final row in rows) {
      quantity += _scaled(asString(row['quantity']));
      value += _scaled(asString(row['value']));
    }
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      child: Row(
        children: [
          Text(
            '${l10n.totalQuantity}: ${_show(quantity, scale)}',
            style: Theme.of(context).textTheme.bodyMedium,
          ),
          if (canReadCost) ...[
            const SizedBox(width: 24),
            Text(
              '${l10n.totalValue}: ${rows.every((row) => RegExp(r'^-?\d+(?:\.\d{1,4})?$').hasMatch(asString(row['value']) ?? '')) ? _show(value, scale) : '—'}',
              style: Theme.of(context).textTheme.bodyMedium,
            ),
          ],
        ],
      ),
    );
  }

  BigInt _scaled(String? raw) => _scaledAmount(raw);

  String _show(BigInt value, int scale) => _showAmount(value, scale);
}

/// The number of decimals the API sends stock amounts with.
const _amountScale = 4;

/// A decimal string as a whole number of the smallest unit, so totals add up
/// exactly instead of drifting through binary fractions.
BigInt _scaledAmount(String? raw) {
  if (raw == null || raw.isEmpty) return BigInt.zero;
  final negative = raw.startsWith('-');
  final parts = (negative ? raw.substring(1) : raw).split('.');
  final fraction = parts.length > 1 ? parts[1] : '';
  final digits =
      '${parts.first}${fraction.padRight(_amountScale, '0').substring(0, _amountScale)}';
  final parsed = BigInt.tryParse(digits) ?? BigInt.zero;
  return negative ? -parsed : parsed;
}

String _showAmount(BigInt value, int scale) {
  final negative = value.isNegative;
  final digits = (negative ? -value : value).toString().padLeft(scale + 1, '0');
  final whole = digits.substring(0, digits.length - scale);
  final fraction = digits.substring(digits.length - scale);
  return '${negative ? '-' : ''}$whole.$fraction';
}

/// Replays every movement of one item, the way a stock card does.
class _LedgerDialog extends ConsumerStatefulWidget {
  const _LedgerDialog({
    required this.itemId,
    required this.row,
    required this.title,
  });

  final String itemId;

  /// The stock row the dialog was opened from: the balance, value and average
  /// cost this branch is carrying. Shown as they are — never recomputed from
  /// the movements, which would invent a number the ledger does not hold.
  final Json row;
  final String title;

  @override
  ConsumerState<_LedgerDialog> createState() => _LedgerDialogState();
}

class _LedgerDialogState extends ConsumerState<_LedgerDialog> {
  late Future<Json> _future;
  DateTime? _from;
  DateTime? _to;

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  static String _day(DateTime d) =>
      '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

  Future<Json> _load() {
    final query = <String>[
      if (_from != null) 'from=${_day(_from!)}',
      if (_to != null) 'to=${_day(_to!)}',
    ];
    return ref
        .read(apiClientProvider)
        .getObject(
          '/inventory/stock/${widget.itemId}/ledger${query.isEmpty ? '' : '?${query.join('&')}'}',
        );
  }

  Future<void> _pick(bool isFrom) async {
    final now = DateTime.now();
    final current = (isFrom ? _from : _to) ?? now;
    final picked = await showDatePicker(
      context: context,
      initialDate: current.isBefore(DateTime(2000)) ? DateTime(2000) : current,
      firstDate: DateTime(2000),
      lastDate: DateTime(now.year + 1, 12, 31),
    );
    if (picked == null) return;
    setState(() {
      if (isFrom) {
        _from = picked;
      } else {
        _to = picked;
      }
      _future = _load();
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final language = Localizations.localeOf(context).languageCode;
    final canReadCost = ref.watch(currentUserProvider)?.canReadCost ?? false;
    final links = ref.read(reportLinkProvider);
    final filters = {
      'itemId': widget.itemId,
      if (_from != null) 'from': _day(_from!),
      if (_to != null) 'to': _day(_to!),
    };

    return Padding(
      padding: const EdgeInsets.fromLTRB(18, 4, 18, 18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            spacing: 24,
            runSpacing: 8,
            children: [
              _stat(
                l10n.onHand,
                formatQuantity(asString(widget.row['quantity'])),
              ),
              if (canReadCost)
                _stat(
                  l10n.averageCost,
                  formatAmount(asString(widget.row['averageCost'])),
                ),
              if (canReadCost)
                _stat(
                  l10n.stockValue,
                  formatAmount(asString(widget.row['value'])),
                ),
              _stat(l10n.branch, text(widget.row, 'branchCode')),
            ],
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            children: [
              OutlinedButton.icon(
                onPressed: () => runPrint(
                  context,
                  links.listPrint(
                    list: 'stock-ledger',
                    language: language,
                    filters: filters,
                  ),
                ),
                icon: const Icon(Icons.print_outlined, size: 18),
                label: Text(l10n.printPreview),
              ),
              OutlinedButton.icon(
                onPressed: () => runDownload(
                  context,
                  links.listPdf(
                    list: 'stock-ledger',
                    language: language,
                    filters: filters,
                  ),
                ),
                icon: const Icon(Icons.picture_as_pdf_outlined, size: 18),
                label: Text(l10n.exportPdf),
              ),
              OutlinedButton.icon(
                onPressed: () => runDownload(
                  context,
                  links.listFile(
                    list: 'stock-ledger',
                    format: 'xlsx',
                    language: language,
                    filters: filters,
                  ),
                ),
                icon: const Icon(Icons.table_view_outlined, size: 18),
                label: Text(l10n.exportExcel),
              ),
              OutlinedButton.icon(
                onPressed: () => runDownload(
                  context,
                  links.listFile(
                    list: 'stock-ledger',
                    format: 'csv',
                    language: language,
                    filters: filters,
                  ),
                ),
                icon: const Icon(Icons.text_snippet_outlined, size: 18),
                label: Text(l10n.exportCsv),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 12,
            runSpacing: 4,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              OutlinedButton.icon(
                onPressed: () => _pick(true),
                icon: const Icon(Icons.date_range_outlined, size: 18),
                label: Text(
                  '${Localizations.localeOf(context).languageCode == 'ar' ? 'من' : 'From'}: ${_from == null ? (Localizations.localeOf(context).languageCode == 'ar' ? 'البداية' : 'Start') : _day(_from!)}',
                ),
              ),
              OutlinedButton.icon(
                onPressed: () => _pick(false),
                icon: const Icon(Icons.date_range_outlined, size: 18),
                label: Text(
                  '${Localizations.localeOf(context).languageCode == 'ar' ? 'إلى' : 'To'}: ${_to == null ? (Localizations.localeOf(context).languageCode == 'ar' ? 'اليوم' : 'Today') : _day(_to!)}',
                ),
              ),
              if (_from != null || _to != null)
                TextButton(
                  onPressed: () => setState(() {
                    _from = null;
                    _to = null;
                    _future = _load();
                  }),
                  child: Text(
                    Localizations.localeOf(context).languageCode == 'ar'
                        ? 'كل الفترة'
                        : 'Whole history',
                  ),
                ),
            ],
          ),
          const SizedBox(height: 8),
          Expanded(
            child: FutureBuilder<Json>(
              future: _future,
              builder: (context, snapshot) {
                if (snapshot.hasError) {
                  final error = snapshot.error!;
                  return ErrorView(
                    message: error,
                    onRetry: () => setState(() {
                      _future = _load();
                    }),
                  );
                }
                if (!snapshot.hasData) return const LoadingView();
                final data = snapshot.data!;
                final movements = listOf(data['movements']);
                if (movements.isEmpty) {
                  return EmptyView(message: l10n.noMovements);
                }
                return ResizableTable(
                  storageKey: 'stock-ledger',
                  rows: movements,
                  columns: [
                    ResizableColumn(
                      l10n.invoiceDate,
                      width: 110,
                      value: (r) => text(r, 'date').split('T').first,
                    ),
                    ResizableColumn(
                      l10n.reference,
                      width: 200,
                      value: (r) =>
                          '${text(r, 'referenceType')} ${text(r, 'referenceNumber')}',
                    ),
                    ResizableColumn(
                      l10n.direction,
                      width: 90,
                      value: (r) => text(r, 'direction').toLowerCase() == 'in'
                          ? l10n.movementIn
                          : l10n.movementOut,
                    ),
                    ResizableColumn(
                      l10n.quantity,
                      width: 110,
                      numeric: true,
                      value: (r) => formatQuantity(asString(r['quantity'])),
                    ),
                    if (canReadCost)
                      ResizableColumn(
                        l10n.unitPrice,
                        width: 120,
                        numeric: true,
                        value: (r) => formatAmount(asString(r['unitCost'])),
                      ),
                    if (canReadCost)
                      ResizableColumn(
                        l10n.lineTotal,
                        width: 120,
                        numeric: true,
                        value: (r) => formatAmount(asString(r['totalCost'])),
                      ),
                    ResizableColumn(
                      l10n.runningBalance,
                      width: 190,
                      numeric: true,
                      value: (r) => canReadCost
                          ? '${formatQuantity(asString(r['runningQuantity']))} / ${formatAmount(asString(r['runningValue']))}'
                          : formatQuantity(asString(r['runningQuantity'])),
                    ),
                  ],
                );
              },
            ),
          ),
          Align(
            alignment: AlignmentDirectional.centerEnd,
            child: TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: Text(l10n.close),
            ),
          ),
        ],
      ),
    );
  }

  Widget _stat(String label, String value) {
    return Builder(
      builder: (context) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label, style: Theme.of(context).textTheme.bodySmall),
          Text(value, style: Theme.of(context).textTheme.titleSmall),
        ],
      ),
    );
  }
}
