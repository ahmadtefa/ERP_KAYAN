import 'package:decimal/decimal.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/error/failure.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../core/text/western_digits.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/records_table.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import 'warehouses_screen.dart';

/// The shelf as it stands, and the adjustments already made on it.
final costAdjustmentPreviewProvider =
    FutureProvider.family<Json, ({String warehouseId, String itemId})>((
      ref,
      key,
    ) async {
      if (key.warehouseId.isEmpty || key.itemId.isEmpty) return const {};
      return ref
          .watch(apiClientProvider)
          .getObject(
            '/inventory/cost-adjustments/preview',
            query: {'warehouseId': key.warehouseId, 'itemId': key.itemId},
          );
    });

final costAdjustmentHistoryProvider =
    FutureProvider.family<List<Json>, ({String warehouseId, String itemId})>((
      ref,
      key,
    ) async {
      if (key.warehouseId.isEmpty || key.itemId.isEmpty) return const [];
      return ref
          .watch(apiClientProvider)
          .getList(
            '/inventory/cost-adjustments',
            query: {'warehouseId': key.warehouseId, 'itemId': key.itemId},
          );
    });

/// Items matching what was typed, asked of the server.
final _itemSearchProvider = FutureProvider.family<List<Json>, String>((
  ref,
  query,
) async {
  if (query.trim().isEmpty) return const [];
  return ref
      .watch(apiClientProvider)
      .getList(
        '/inventory/items',
        query: {'q': query.trim(), 'pageSize': 20},
      );
});

/// «تسوية تكلفة»: what is already on a shelf, priced again.
///
/// Nothing enters or leaves the warehouse here. The quantity is right and only
/// the price is wrong - a purchase was entered at the wrong figure, an old
/// average carried a mistake - and no receipt or issue can express that,
/// because both would move goods that did not move. The screen shows the shelf
/// as the books hold it, takes the cost one unit should carry, and the
/// difference goes to the inventory difference account with the reason on the
/// audit trail. The server owns every rule: it locks the shelf, refuses an
/// empty one, and refuses a cost that changes nothing.
class CostAdjustmentScreen extends ConsumerStatefulWidget {
  const CostAdjustmentScreen({super.key});

  @override
  ConsumerState<CostAdjustmentScreen> createState() =>
      _CostAdjustmentScreenState();
}

class _CostAdjustmentScreenState extends ConsumerState<CostAdjustmentScreen> {
  String? _warehouseId;
  Json? _item;
  String _itemQuery = '';
  final _cost = TextEditingController();
  final _reason = TextEditingController();
  bool _busy = false;
  String? _error;

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';
  String _label(String ar, String en) => _arabic ? ar : en;

  @override
  void dispose() {
    _cost.dispose();
    _reason.dispose();
    super.dispose();
  }

  String _name(Json row) {
    final ar = text(row, 'nameAr');
    final en = text(row, 'nameEn');
    return _arabic ? (ar.isNotEmpty ? ar : en) : (en.isNotEmpty ? en : ar);
  }

  ({String warehouseId, String itemId})? get _key {
    final itemId = _item == null ? '' : text(_item!, 'id');
    final warehouseId = _warehouseId ?? '';
    if (itemId.isEmpty || warehouseId.isEmpty) return null;
    return (warehouseId: warehouseId, itemId: itemId);
  }

  Future<void> _submit(Json preview) async {
    final key = _key;
    if (key == null || _busy) return;
    final raw = westernDigits(_cost.text.trim());
    final cost = Decimal.tryParse(raw);
    if (cost == null || cost < Decimal.zero) {
      setState(
        () => _error = _label(
          'اكتب التكلفة الجديدة بالأرقام (صفر أو أكثر).',
          'Enter the new cost in digits (zero or more).',
        ),
      );
      return;
    }
    if (_reason.text.trim().isEmpty) {
      setState(
        () => _error = _label(
          'اكتب سبب التسوية، لأنه بيتسجل في الأوديت.',
          'Write the reason; it goes on the audit trail.',
        ),
      );
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final result = await ref
          .read(apiClientProvider)
          .post(
            '/inventory/cost-adjustments',
            body: {
              'warehouseId': key.warehouseId,
              'itemId': key.itemId,
              'newUnitCost': num.parse(raw),
              'reason': _reason.text.trim(),
            },
          );
      if (!mounted) return;
      _cost.clear();
      _reason.clear();
      ref.invalidate(costAdjustmentPreviewProvider(key));
      ref.invalidate(costAdjustmentHistoryProvider(key));
      await showDialog<void>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(_label('تم تسجيل التسوية', 'Adjustment recorded')),
          content: Text(
            _label(
              'المستند ${text(result, 'documentNumber')} — قيد ${text(result, 'journalEntryNumber')}\n'
                  'التكلفة: ${text(result, 'unitCostBefore')} ← ${text(result, 'unitCostAfter')}\n'
                  'قيمة المخزن: ${text(result, 'valueBefore')} ← ${text(result, 'valueAfter')}\n'
                  'الفرق المرحّل: ${text(result, 'difference')}',
              'Document ${text(result, 'documentNumber')} — entry ${text(result, 'journalEntryNumber')}\n'
                  'Cost: ${text(result, 'unitCostBefore')} → ${text(result, 'unitCostAfter')}\n'
                  'Stock value: ${text(result, 'valueBefore')} → ${text(result, 'valueAfter')}\n'
                  'Difference posted: ${text(result, 'difference')}',
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: Text(_label('تمام', 'Done')),
            ),
          ],
        ),
      );
    } on Object catch (error) {
      if (!mounted) return;
      if (error is ApiFailure && error.code == 'COST_ADJUST_NO_STOCK') {
        setState(
          () => _error = _label(
            'مفيش رصيد للصنف في المخزن ده، فمفيش تكلفة تتظبط. سجّل الرصيد الأول.',
            'There is no stock of this item in that warehouse, so there is no cost to adjust. Record the stock first.',
          ),
        );
      } else if (error is ApiFailure && error.code == 'COST_ADJUST_NO_CHANGE') {
        setState(
          () => _error = _label(
            'التكلفة دي هي نفس التكلفة الحالية، فمفيش فرق يتسجل.',
            'That is already the cost, so there is nothing to post.',
          ),
        );
      } else {
        showAppError(context, error);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final warehouses = ref.watch(warehousesListProvider);
    final key = _key;

    return ModuleScaffold(
      title: _label('تسوية تكلفة', 'Cost adjustment'),
      eyebrow: _label('المخزون', 'Inventory'),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              _label(
                'تسوية تكلفة تغيّر سعر اللي في المخزن من غير ما تحرّك كمية. الفرق بيتسجل على حساب فروق المخزون.',
                'A cost adjustment re-prices what is already on the shelf without moving any of it. The difference goes to the inventory difference account.',
              ),
              style: Theme.of(context).textTheme.bodyMedium,
            ),
            const SizedBox(height: 16),
            warehouses.when(
              loading: () => const Padding(
                padding: EdgeInsets.symmetric(vertical: 24),
                child: Center(child: CircularProgressIndicator()),
              ),
              error: (error, _) => ErrorView(
                message: error,
                onRetry: () => ref.invalidate(warehousesListProvider),
              ),
              data: (rows) => DropdownButtonFormField<String>(
                initialValue: _warehouseId,
                isExpanded: true,
                decoration: InputDecoration(
                  labelText: _label('المخزن', 'Warehouse'),
                  border: const OutlineInputBorder(),
                ),
                items: [
                  for (final row in rows)
                    if (text(row, 'id').isNotEmpty)
                      DropdownMenuItem(
                        value: text(row, 'id'),
                        child: Text(
                          '${text(row, 'code')} — ${_name(row)}',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                ],
                onChanged: (value) => setState(() {
                  _warehouseId = value;
                  _error = null;
                }),
              ),
            ),
            const SizedBox(height: 16),
            TextField(
              decoration: InputDecoration(
                labelText: _label('ابحث عن الصنف بالكود أو الاسم', 'Search the item by code or name'),
                border: const OutlineInputBorder(),
                prefixIcon: const Icon(Icons.search),
              ),
              onChanged: (value) => setState(() => _itemQuery = value),
            ),
            if (_item == null && _itemQuery.trim().isNotEmpty)
              _ItemResults(
                query: _itemQuery,
                onPick: (row) => setState(() {
                  _item = row;
                  _itemQuery = '';
                  _error = null;
                }),
              ),
            if (_item != null) ...[
              const SizedBox(height: 8),
              Card(
                child: ListTile(
                  leading: const Icon(Icons.inventory_2_outlined),
                  title: Text('${text(_item!, 'code')} — ${_name(_item!)}'),
                  subtitle: Text(text(_item!, 'unit')),
                  trailing: IconButton(
                    tooltip: _label('تغيير الصنف', 'Change the item'),
                    icon: const Icon(Icons.close),
                    onPressed: () => setState(() => _item = null),
                  ),
                ),
              ),
            ],
            if (key != null) ...[
              const SizedBox(height: 24),
              _ShelfPanel(shelf: key),
              const SizedBox(height: 16),
              TextField(
                controller: _cost,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                decoration: InputDecoration(
                  labelText: _label('التكلفة الجديدة للوحدة', 'New cost per unit'),
                  border: const OutlineInputBorder(),
                ),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _reason,
                maxLength: 500,
                decoration: InputDecoration(
                  labelText: _label('سبب التسوية', 'Reason for the adjustment'),
                  border: const OutlineInputBorder(),
                ),
              ),
              _ProjectedDifference(shelf: key, cost: _cost.text),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Text(
                    _error!,
                    style: TextStyle(color: Theme.of(context).colorScheme.error),
                  ),
                ),
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: FilledButton.icon(
                  onPressed: _busy
                      ? null
                      : () async {
                          final data = ref
                              .read(costAdjustmentPreviewProvider(key))
                              .asData
                              ?.value;
                          if (data == null || data.isEmpty) {
                            setState(
                              () => _error = _label(
                                'اختر المخزن والصنف الأول.',
                                'Choose the warehouse and the item first.',
                              ),
                            );
                            return;
                          }
                          await _submit(data);
                        },
                  icon: const Icon(Icons.price_change_outlined),
                  label: Text(_label('تسجيل التسوية', 'Record the adjustment')),
                ),
              ),
              const SizedBox(height: 24),
              _AdjustmentHistory(shelf: key),
            ],
          ],
        ),
      ),
    );
  }
}

/// The shelf as the books hold it: quantity, value, average cost.
class _ShelfPanel extends ConsumerWidget {
  const _ShelfPanel({required this.shelf});

  final ({String warehouseId, String itemId}) shelf;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final async = ref.watch(costAdjustmentPreviewProvider(shelf));
    return async.when(
      loading: () => const LinearProgressIndicator(),
      error: (error, _) => ErrorView(
        message: error,
        onRetry: () => ref.invalidate(costAdjustmentPreviewProvider(shelf)),
      ),
      data: (data) => Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Wrap(
            spacing: 32,
            runSpacing: 12,
            children: [
              _figure(
                context,
                arabic ? 'الكمية في المخزن' : 'Quantity on hand',
                formatQuantity(asString(data['quantity']) ?? '0'),
              ),
              _figure(
                context,
                arabic ? 'قيمة المخزن' : 'Stock value',
                formatAmount(asString(data['value']) ?? '0'),
              ),
              _figure(
                context,
                arabic ? 'متوسط التكلفة الحالية' : 'Current average cost',
                formatAmount(asString(data['unitCost']) ?? '0'),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _figure(BuildContext context, String label, String value) {
    return SizedBox(
      width: 180,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label, style: Theme.of(context).textTheme.labelMedium),
          const SizedBox(height: 4),
          Text(value, style: Theme.of(context).textTheme.titleMedium),
        ],
      ),
    );
  }
}

class _ItemResults extends ConsumerWidget {
  const _ItemResults({required this.query, required this.onPick});

  final String query;
  final ValueChanged<Json> onPick;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final async = ref.watch(_itemSearchProvider(query));
    return async.when(
      loading: () => const Padding(
        padding: EdgeInsets.symmetric(vertical: 12),
        child: LinearProgressIndicator(),
      ),
      error: (error, _) => ErrorView(
        message: error,
        onRetry: () => ref.invalidate(_itemSearchProvider(query)),
      ),
      data: (rows) => rows.isEmpty
          ? Padding(
              padding: const EdgeInsets.symmetric(vertical: 12),
              child: Text(
                arabic
                    ? 'مفيش صنف بالكود أو الاسم ده. جرّب كلمة تانية.'
                    : 'No item matches that code or name. Try another word.',
              ),
            )
          : Card(
              child: Column(
                children: [
                  for (final row in rows.take(8))
                    ListTile(
                      dense: true,
                      title: Text(text(row, 'code')),
                      subtitle: Text(
                        arabic
                            ? text(row, 'nameAr')
                            : text(row, 'nameEn'),
                      ),
                      onTap: () => onPick(row),
                    ),
                ],
              ),
            ),
    );
  }
}

class _AdjustmentHistory extends ConsumerWidget {
  const _AdjustmentHistory({required this.shelf});

  final ({String warehouseId, String itemId}) shelf;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final async = ref.watch(costAdjustmentHistoryProvider(shelf));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          arabic ? 'التسويات السابقة على المخزن ده' : 'Earlier adjustments on this shelf',
          style: Theme.of(context).textTheme.titleSmall,
        ),
        const SizedBox(height: 8),
        async.when(
          loading: () => const LinearProgressIndicator(),
          error: (error, _) => ErrorView(
            message: error,
            onRetry: () => ref.invalidate(costAdjustmentHistoryProvider(shelf)),
          ),
          data: (rows) => rows.isEmpty
              ? Text(
                  arabic
                      ? 'مفيش تسويات سابقة للصنف ده في المخزن ده.'
                      : 'No earlier adjustments for this item in this warehouse.',
                )
              : RecordsTable(
                  rows: rows,
                  columns: [
                    ColumnSpec(
                      arabic ? 'التاريخ' : 'Date',
                      value: (r) => text(r, 'date'),
                    ),
                    ColumnSpec(
                      arabic ? 'الفرق' : 'Difference',
                      numeric: true,
                      value: (r) => formatAmount(asString(r['difference']) ?? '0'),
                    ),
                    ColumnSpec(
                      arabic ? 'التكلفة بعد التسوية' : 'Cost after',
                      numeric: true,
                      value: (r) =>
                          formatAmount(asString(r['unitCostAfter']) ?? '0'),
                    ),
                    ColumnSpec(
                      arabic ? 'قيمة المخزن بعد' : 'Value after',
                      numeric: true,
                      value: (r) =>
                          formatAmount(asString(r['valueAfter']) ?? '0'),
                    ),
                  ],
                ),
        ),
      ],
    );
  }
}

/// What the shelf would be worth at the cost typed in the box, and the figure
/// that would be posted. Shown before saving: the number that moves money is
/// the one a reviewer asks about, so it is visible while it is still a draft.
class _ProjectedDifference extends ConsumerWidget {
  const _ProjectedDifference({required this.shelf, required this.cost});

  final ({String warehouseId, String itemId}) shelf;
  final String cost;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final preview = ref
        .watch(costAdjustmentPreviewProvider(shelf))
        .asData
        ?.value;
    final raw = westernDigits(cost.trim());
    final parsed = raw.isEmpty ? null : Decimal.tryParse(raw);
    final quantity = preview == null
        ? null
        : Decimal.tryParse(asString(preview['quantity']) ?? '');
    final value = preview == null
        ? null
        : Decimal.tryParse(asString(preview['value']) ?? '');
    if (parsed == null || quantity == null || value == null) {
      return const SizedBox.shrink();
    }
    final newValue = (quantity * parsed).round(scale: 4);
    final difference = newValue - value;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Text(
        arabic
            ? 'قيمة المخزن بعد التسوية: $newValue — الفرق: $difference'
            : 'Stock value after: $newValue — difference: $difference',
        style: Theme.of(context).textTheme.bodyMedium,
      ),
    );
  }
}
