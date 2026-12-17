import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../app/theme/design_tokens.dart';
import '../../../core/json/json_utils.dart';
import '../../auth/presentation/providers/auth_providers.dart';
import '../../../shared/widgets/app_error_dialog.dart';

/// Writing a «فاتورة توريد وتركيب» for one contract.
///
/// The contract is not a field here: the invoice is opened from the contract's
/// own station, so it cannot be saved without one. In lump mode the items carry
/// a quantity and a unit and no price - the money is one figure for the station
/// and the tax is taken once on it; in itemized mode each line carries its own
/// price and rate.
Future<bool> showContractingInvoiceDialog(
  BuildContext context,
  WidgetRef ref, {
  required String contractId,
  required String contractLabel,
}) async {
  final saved = await showDialog<bool>(
    context: context,
    builder: (_) => _ContractingInvoiceDialog(contractId: contractId, contractLabel: contractLabel),
  );
  return saved ?? false;
}

class _Line {
  _Line()
      : key = UniqueKey(),
        itemId = null,
        quantity = TextEditingController(text: '1'),
        price = TextEditingController(),
        taxRate = TextEditingController();

  final Key key;
  String? itemId;
  final TextEditingController quantity;
  final TextEditingController price;
  final TextEditingController taxRate;
  String? unit;

  void dispose() {
    quantity.dispose();
    price.dispose();
    taxRate.dispose();
  }
}

class _ContractingInvoiceDialog extends ConsumerStatefulWidget {
  const _ContractingInvoiceDialog({required this.contractId, required this.contractLabel});

  final String contractId;
  final String contractLabel;

  @override
  ConsumerState<_ContractingInvoiceDialog> createState() => _ContractingInvoiceDialogState();
}

class _ContractingInvoiceDialogState extends ConsumerState<_ContractingInvoiceDialog> {
  final _date = TextEditingController();
  final _lumpAmount = TextEditingController();
  final _lumpTaxRate = TextEditingController(text: '14');
  final _discountValue = TextEditingController();
  final _notes = TextEditingController();
  final _lines = <_Line>[_Line()];
  String _pricingMode = 'LUMP';
  // Whether the customer's copy prints a price on each item. Off by default:
  // the station is sold as one job.
  bool _showItemPrices = false;
  String? _discountType;
  List<Map<String, dynamic>> _items = const [];
  bool _loading = true;
  bool _saving = false;
  String? _error;

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';

  @override
  void initState() {
    super.initState();
    final now = DateTime.now();
    _date.text = '${now.year}-${now.month.toString().padLeft(2, '0')}-${now.day.toString().padLeft(2, '0')}';
    _loadItems();
  }

  @override
  void dispose() {
    _date.dispose();
    _lumpAmount.dispose();
    _lumpTaxRate.dispose();
    _discountValue.dispose();
    _notes.dispose();
    for (final line in _lines) {
      line.dispose();
    }
    super.dispose();
  }

  Future<void> _loadItems() async {
    try {
      final rows = await ref.read(apiClientProvider).getList('/inventory/items', query: {'pageSize': 300, 'page': 1});
      if (!mounted) return;
      setState(() {
        _items = [for (final row in rows) Map<String, dynamic>.from(row)];
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = presentErrorText(context, error);
        _loading = false;
      });
    }
  }

  Map<String, dynamic>? _itemOf(String? id) {
    for (final item in _items) {
      if (text(item, 'id') == id) return item;
    }
    return null;
  }

  Future<void> _save() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await ref.read(apiClientProvider).post('/contracting/invoices', body: {
        'contractId': widget.contractId,
        'invoiceDate': _date.text.trim(),
        'pricingMode': _pricingMode,
        'showItemPrices': _showItemPrices,
        if (_pricingMode == 'LUMP') 'lumpAmount': _lumpAmount.text.trim(),
        if (_pricingMode == 'LUMP' && _lumpTaxRate.text.trim().isNotEmpty) 'lumpTaxRate': _lumpTaxRate.text.trim(),
        if (_discountType != null) 'discountType': _discountType,
        if (_discountType != null && _discountValue.text.trim().isNotEmpty)
          _discountType == 'PERCENT' ? 'discountPercent' : 'discountAmount': _discountValue.text.trim(),
        if (_notes.text.trim().isNotEmpty) 'notes': _notes.text.trim(),
        'lines': [
          for (final line in _lines)
            if (line.itemId != null)
              {
                'itemId': line.itemId,
                'quantity': line.quantity.text.trim(),
                if (line.unit != null && line.unit!.isNotEmpty) 'unitName': line.unit,
                if (_pricingMode == 'ITEMIZED') 'unitPrice': line.price.text.trim(),
                if (_pricingMode == 'ITEMIZED' && line.taxRate.text.trim().isNotEmpty) 'taxRate': line.taxRate.text.trim(),
              },
        ],
      });
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _error = presentErrorText(context, error);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width > 720;
    return AlertDialog(
      title: Text(_arabic ? 'فاتورة توريد وتركيب - ${widget.contractLabel}' : 'Supply and installation invoice - ${widget.contractLabel}'),
      content: SizedBox(
        width: wide ? 760 : 520,
        height: 560,
        child: _loading
            ? const Center(child: CircularProgressIndicator())
            : ListView(
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: TextField(
                          key: const ValueKey('contracting-invoice-date'),
                          controller: _date,
                          decoration: InputDecoration(labelText: _arabic ? 'التاريخ' : 'Date', hintText: '2026-12-09'),
                        ),
                      ),
                      const SizedBox(width: AppSpacing.sm),
                      Expanded(
                        child: SegmentedButton<String>(
                          key: const ValueKey('contracting-invoice-mode'),
                          segments: [
                            ButtonSegment(value: 'LUMP', label: Text(_arabic ? 'إجمالي للمحطة' : 'One lump for the station')),
                            ButtonSegment(value: 'ITEMIZED', label: Text(_arabic ? 'سعر لكل بند' : 'A price per line')),
                          ],
                          selected: {_pricingMode},
                          onSelectionChanged: (value) => setState(() => _pricingMode = value.first),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: AppSpacing.sm),
                  if (_pricingMode == 'ITEMIZED')
                    SwitchListTile(
                      key: const ValueKey('contracting-invoice-show-prices'),
                      contentPadding: EdgeInsets.zero,
                      value: _showItemPrices,
                      onChanged: (value) => setState(() => _showItemPrices = value),
                      title: Text(_arabic ? 'إظهار أسعار البنود للعميل' : 'Show item prices to the customer'),
                      subtitle: Text(_arabic
                          ? 'مقفول: العميل يشوف الكمية والوحدة والإجمالي بس'
                          : 'Off: the customer sees quantities, units and the total only'),
                    ),
                  if (_pricingMode == 'LUMP')
                    Row(
                      children: [
                        Expanded(
                          child: TextField(
                            key: const ValueKey('contracting-invoice-lump'),
                            controller: _lumpAmount,
                            keyboardType: const TextInputType.numberWithOptions(decimal: true),
                            decoration: InputDecoration(labelText: _arabic ? 'إجمالي أعمال التوريد والتركيب' : 'Total supply and installation work'),
                          ),
                        ),
                        const SizedBox(width: AppSpacing.sm),
                        SizedBox(
                          width: 140,
                          child: TextField(
                            key: const ValueKey('contracting-invoice-tax'),
                            controller: _lumpTaxRate,
                            keyboardType: const TextInputType.numberWithOptions(decimal: true),
                            decoration: InputDecoration(labelText: _arabic ? 'ضريبة %' : 'Tax %'),
                          ),
                        ),
                      ],
                    ),
                  const SizedBox(height: AppSpacing.sm),
                  Row(
                    children: [
                      Expanded(
                        child: DropdownButtonFormField<String?>(
                          key: const ValueKey('contracting-invoice-discount-type'),
                          initialValue: _discountType,
                          decoration: InputDecoration(labelText: _arabic ? 'الخصم' : 'Discount'),
                          items: [
                            DropdownMenuItem(value: null, child: Text(_arabic ? 'بدون خصم' : 'No discount')),
                            DropdownMenuItem(value: 'PERCENT', child: Text(_arabic ? 'نسبة %' : 'Percent %')),
                            DropdownMenuItem(value: 'AMOUNT', child: Text(_arabic ? 'مبلغ' : 'Amount')),
                          ],
                          onChanged: (value) => setState(() => _discountType = value),
                        ),
                      ),
                      const SizedBox(width: AppSpacing.sm),
                      Expanded(
                        child: TextField(
                          key: const ValueKey('contracting-invoice-discount-value'),
                          controller: _discountValue,
                          enabled: _discountType != null,
                          keyboardType: const TextInputType.numberWithOptions(decimal: true),
                          decoration: InputDecoration(labelText: _arabic ? 'قيمة الخصم' : 'Discount value'),
                        ),
                      ),
                    ],
                  ),
                  const Divider(height: AppSpacing.lg),
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          _arabic ? 'البنود (الكمية والوحدة، والسعر لو التسعير بالبنود)' : 'Lines (quantity and unit, with a price when priced per line)',
                          style: const TextStyle(fontWeight: FontWeight.w600),
                        ),
                      ),
                      TextButton.icon(
                        key: const ValueKey('contracting-invoice-add-line'),
                        onPressed: () => setState(() => _lines.add(_Line())),
                        icon: const Icon(Icons.add, size: 18),
                        label: Text(_arabic ? 'بند' : 'Line'),
                      ),
                    ],
                  ),
                  for (final line in _lines) _lineRow(line),
                  const SizedBox(height: AppSpacing.sm),
                  TextField(
                    key: const ValueKey('contracting-invoice-notes'),
                    controller: _notes,
                    maxLines: 2,
                    decoration: InputDecoration(labelText: _arabic ? 'ملاحظة' : 'Note'),
                  ),
                  if (_error != null)
                    Padding(
                      padding: const EdgeInsets.only(top: AppSpacing.sm),
                      child: Text(_error!, style: TextStyle(color: AppColors.error)),
                    ),
                ],
              ),
      ),
      actions: [
        TextButton(onPressed: _saving ? null : () => Navigator.of(context).pop(false), child: Text(_arabic ? 'إلغاء' : 'Cancel')),
        FilledButton(
          key: const ValueKey('contracting-invoice-save'),
          onPressed: _saving ? null : _save,
          child: Text(_arabic ? 'حفظ الفاتورة' : 'Save the invoice'),
        ),
      ],
    );
  }

  Widget _lineRow(_Line line) {
    final item = _itemOf(line.itemId);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            flex: 4,
            child: DropdownButtonFormField<String>(
              key: ValueKey('contracting-line-item-${line.key}'),
              initialValue: line.itemId,
              decoration: InputDecoration(labelText: _arabic ? 'الصنف' : 'Item'),
              items: [
                for (final row in _items)
                  DropdownMenuItem(
                    value: text(row, 'id'),
                    child: Text(
                      '${text(row, 'code')} - ${_arabic ? text(row, 'nameAr', fallback: text(row, 'nameEn')) : text(row, 'nameEn', fallback: text(row, 'nameAr'))}',
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: (value) => setState(() {
                line.itemId = value;
                line.unit = text(_itemOf(value) ?? const <String, dynamic>{}, 'unit');
              }),
            ),
          ),
          const SizedBox(width: 6),
          SizedBox(
            width: 90,
            child: TextField(
              key: ValueKey('contracting-line-qty-${line.key}'),
              controller: line.quantity,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              decoration: InputDecoration(labelText: _arabic ? 'الكمية' : 'Qty'),
            ),
          ),
          const SizedBox(width: 6),
          SizedBox(
            width: 70,
            child: InputDecorator(
              decoration: InputDecoration(labelText: _arabic ? 'الوحدة' : 'Unit'),
              child: Text(item == null ? '—' : text(item, 'unit', fallback: '—')),
            ),
          ),
          if (_pricingMode == 'ITEMIZED') ...[
            const SizedBox(width: 6),
            SizedBox(
              width: 100,
              child: TextField(
                key: ValueKey('contracting-line-price-${line.key}'),
                controller: line.price,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                decoration: InputDecoration(labelText: _arabic ? 'السعر' : 'Price'),
              ),
            ),
            const SizedBox(width: 6),
            SizedBox(
              width: 80,
              child: TextField(
                key: ValueKey('contracting-line-tax-${line.key}'),
                controller: line.taxRate,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                decoration: InputDecoration(labelText: _arabic ? 'ضريبة %' : 'Tax %'),
              ),
            ),
          ],
          IconButton(
            tooltip: _arabic ? 'حذف البند' : 'Remove the line',
            onPressed: _lines.length == 1
                ? null
                : () => setState(() {
                      _lines.remove(line);
                      line.dispose();
                    }),
            icon: const Icon(Icons.delete_outline, size: 20),
          ),
        ],
      ),
    );
  }
}
