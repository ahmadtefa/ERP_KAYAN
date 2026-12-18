part of '../invoice_editor_screen.dart';

class _Header extends StatelessWidget {
  const _Header({
    required this.errors,
    super.key,
    required this.kind,
    required this.invoiceDate,
    required this.onDateChanged,
    required this.deliveryDate,
    required this.onDeliveryDateChanged,
    required this.partyId,
    required this.onPartyChanged,
    required this.supplierReference,
    required this.onSupplierReferenceChanged,
    required this.notes,
    required this.onNotesChanged,
    required this.isCash,
    required this.cashAccountId,
    required this.cashAccounts,
    required this.onIsCashChanged,
    required this.onCashAccountChanged,
    required this.discountKind,
    required this.discountController,
    required this.onDiscountKindChanged,
    required this.onDiscountChanged,
    required this.parties,
  });

  final InvoiceKind kind;

  /// Reasons by `party` / `date`, shown beside those two fields.
  final Map<String, String> errors;
  final String invoiceDate;
  final ValueChanged<String> onDateChanged;
  final String? deliveryDate;
  final ValueChanged<String?> onDeliveryDateChanged;
  final String? partyId;
  final ValueChanged<String?> onPartyChanged;
  final String? supplierReference;
  final ValueChanged<String?> onSupplierReferenceChanged;
  final String? notes;
  final ValueChanged<String?> onNotesChanged;

  /// Paid at the counter as the invoice is issued.
  final bool isCash;
  final String? cashAccountId;

  /// The boxes and banks the money can go into or come out of.
  final List<Json> cashAccounts;
  final ValueChanged<bool> onIsCashChanged;
  final ValueChanged<String?> onCashAccountChanged;
  final DiscountKind discountKind;
  final TextEditingController discountController;
  final ValueChanged<DiscountKind> onDiscountKindChanged;
  final VoidCallback onDiscountChanged;
  final List<Json> parties;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          children: [
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text(
                  arabic ? 'بيانات الفاتورة' : 'Invoice details',
                  style: Theme.of(context).textTheme.titleSmall,
                ),
              ),
            ),
            Row(
              children: [
                Expanded(
                  child: InkWell(
                    onTap: () async {
                      final now = DateTime.now();
                      final picked = await showDatePicker(
                        context: context,
                        initialDate: DateTime.tryParse(invoiceDate) ?? now,
                        firstDate: DateTime(now.year - 5),
                        lastDate: DateTime(now.year + 5),
                      );
                      if (picked == null) return;
                      onDateChanged(
                        '${picked.year.toString().padLeft(4, '0')}-'
                        '${picked.month.toString().padLeft(2, '0')}-'
                        '${picked.day.toString().padLeft(2, '0')}',
                      );
                    },
                    child: InputDecorator(
                      decoration: InputDecoration(
                        errorText: errors['date'],
                        labelText: l10n.invoiceDate,
                        helperText: arabic
                            ? 'تاريخ إصدار الفاتورة'
                            : 'The day the invoice is issued',
                        helperMaxLines: 1,
                        border: const OutlineInputBorder(),
                        suffixIcon: const Icon(Icons.calendar_today_outlined),
                      ),
                      child: Text(invoiceDate),
                    ),
                  ),
                ),
                const SizedBox(width: 16),
                Expanded(
                  child: DropdownButtonFormField<String>(
                    key: const ValueKey('invoice-party'),
                    initialValue: partyId,
                    decoration: InputDecoration(
                      errorText: errors['party'],
                      labelText: kind.isSales ? l10n.selectCustomer : l10n.selectSupplier,
                      helperText: kind.isSales
                          ? (arabic
                                ? 'العميل الذي تُسجَّل عليه الفاتورة'
                                : 'The customer this invoice is for')
                          : (arabic
                                ? 'المورد الذي تُسجَّل عليه الفاتورة'
                                : 'The supplier this invoice is from'),
                      helperMaxLines: 1,
                      border: const OutlineInputBorder(),
                    ),
                    items: [
                      // Preserve an existing draft selection if a source refresh
                      // deactivates/removes it. It remains visible but cannot be
                      // newly selected; the server still validates on save/post.
                      if (partyId != null && !parties.any((party) => text(party, 'id') == partyId))
                        DropdownMenuItem(
                          value: partyId,
                          enabled: false,
                          child: Text(
                            Localizations.localeOf(context).languageCode == 'ar'
                                ? 'الطرف المحدد غير متاح'
                                : 'Selected party unavailable',
                          ),
                        ),
                      for (final party in parties)
                        DropdownMenuItem(
                          value: text(party, 'id'),
                          child: Text(
                            '${text(party, 'code')} — ${localizedRecordName(party, arabic: arabic)}',
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                    ],
                    onChanged: onPartyChanged,
                  ),
                ),
                if (!kind.isSales) ...[
                  const SizedBox(width: 16),
                  Expanded(
                    child: TextFormField(
                      textInputAction: TextInputAction.next,
                      initialValue: supplierReference,
                      decoration: InputDecoration(
                        labelText: l10n.supplierReference,
                        helperText: arabic
                            ? 'رقم فاتورة المورد إن وُجد'
                            : "The supplier's own invoice number, if any",
                        helperMaxLines: 1,
                        border: const OutlineInputBorder(),
                      ),
                      onChanged: onSupplierReferenceChanged,
                    ),
                  ),
                ],
              ],
            ),
            if (kind.isSales) ...[
              const SizedBox(height: 12),
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: SizedBox(
                  width: 320,
                  child: InkWell(
                    key: const ValueKey('delivery-date'),
                    onTap: () async {
                      final now = DateTime.now();
                      final picked = await showDatePicker(
                        context: context,
                        initialDate:
                            DateTime.tryParse(deliveryDate ?? '') ??
                            DateTime.tryParse(invoiceDate) ??
                            now,
                        firstDate: DateTime(now.year - 5),
                        lastDate: DateTime(now.year + 5),
                      );
                      if (picked == null) return;
                      onDeliveryDateChanged(
                        '${picked.year.toString().padLeft(4, '0')}-'
                        '${picked.month.toString().padLeft(2, '0')}-'
                        '${picked.day.toString().padLeft(2, '0')}',
                      );
                    },
                    child: InputDecorator(
                      decoration: InputDecoration(
                        labelText: arabic
                            ? 'تاريخ التسليم أو الاستلام (اختياري)'
                            : 'Delivery or receipt date (optional)',
                        helperText: arabic
                            ? 'يُستخدم إن كانت مدة سداد العميل تُحسب من التسليم'
                            : "Used when the customer's payment term counts from delivery",
                        border: const OutlineInputBorder(),
                        suffixIcon: deliveryDate == null
                            ? const Icon(Icons.calendar_today_outlined)
                            : IconButton(
                                tooltip: arabic ? 'مسح' : 'Clear',
                                icon: const Icon(Icons.clear),
                                onPressed: () => onDeliveryDateChanged(null),
                              ),
                      ),
                      child: Text(deliveryDate ?? ''),
                    ),
                  ),
                ),
              ),
            ],
            const SizedBox(height: 12),
            // «كاش»: the invoice is paid as it is issued. Posting then settles
            // it inside its own entry, so the customer (or the supplier) is
            // closed in the same posting and no voucher has to be written.
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(
                  width: 210,
                  child: CheckboxListTile(
                    key: const ValueKey('invoice-cash'),
                    contentPadding: EdgeInsets.zero,
                    controlAffinity: ListTileControlAffinity.leading,
                    value: isCash,
                    onChanged: cashAccounts.isEmpty
                        ? null
                        : (value) => onIsCashChanged(value ?? false),
                    title: Text(arabic ? 'كاش' : 'Cash'),
                    subtitle: Text(
                      cashAccounts.isEmpty
                          ? (arabic
                                ? 'محتاج صلاحية عرض الخزائن عشان تستخدم الخانة دي'
                                : 'Reading the cash boxes needs a permission')
                          : (arabic ? 'سداد فوري مع الفاتورة' : 'Paid as the invoice is issued'),
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: DropdownButtonFormField<String>(
                    key: const ValueKey('invoice-cash-account'),
                    initialValue: cashAccountId,
                    isExpanded: true,
                    decoration: InputDecoration(
                      labelText: arabic ? 'الخزينة أو البنك' : 'Cash box or bank',
                      helperText: arabic
                          ? 'سيبه فاضي والبرنامج هيستخدم الخزينة الافتراضية من الإعدادات'
                          : 'Leave it empty to use the default cash account from the settings',
                      helperMaxLines: 2,
                      border: const OutlineInputBorder(),
                    ),
                    items: [
                      for (final box in cashAccounts)
                        DropdownMenuItem(
                          value: text(box, 'id'),
                          child: Text(
                            '${text(box, 'code')} — ${localizedRecordName(box, arabic: arabic)}',
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                    ],
                    onChanged: isCash ? onCashAccountChanged : null,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            TextFormField(
              initialValue: notes,
              maxLines: 2,
              decoration: InputDecoration(
                labelText: l10n.description,
                border: const OutlineInputBorder(),
              ),
              onChanged: onNotesChanged,
            ),
            const SizedBox(height: 12),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text(
                  arabic ? 'الخصم على الفاتورة كلها' : 'Discount on the whole invoice',
                  style: Theme.of(context).textTheme.titleSmall,
                ),
              ),
            ),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(
                  width: 220,
                  child: DropdownButtonFormField<DiscountKind>(
                    key: const ValueKey('document-discount'),
                    initialValue: discountKind,
                    isExpanded: true,
                    decoration: InputDecoration(
                      labelText: l10n.invoiceDiscount,
                      helperText: l10n.discountBeforeTaxHint,
                      border: const OutlineInputBorder(),
                    ),
                    items: [
                      for (final kind in DiscountKind.values)
                        DropdownMenuItem(
                          value: kind,
                          child: Text(discountKindLabel(context, kind)),
                        ),
                    ],
                    onChanged: (value) {
                      if (value == null) return;
                      onDiscountKindChanged(value);
                      if (value == DiscountKind.none) {
                        discountController.clear();
                      }
                    },
                  ),
                ),
                const SizedBox(width: 12),
                SizedBox(
                  width: 200,
                  child: TextField(
                    textInputAction: TextInputAction.next,
                    key: const ValueKey('document-discount-value'),
                    controller: discountController,
                    enabled: discountKind != DiscountKind.none,
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    decoration: InputDecoration(
                      labelText: discountKind == DiscountKind.percent
                          ? l10n.discountPercentValue
                          : l10n.discountAmountValue,
                      border: const OutlineInputBorder(),
                      isDense: true,
                    ),
                    onChanged: (_) => onDiscountChanged(),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// The value the dropdown may start on. A value outside the choices would make
/// the widget assert, and the line's own value is kept in the payload anyway.
String? _costCenterChoice(List<Json> centres, String? id) {
  if (id == null || id.isEmpty) return null;
  return centres.any((center) => text(center, 'id') == id) ? id : null;
}

class _LinesTable extends StatelessWidget {
  const _LinesTable({
    required this.kind,
    required this.pricesIncludeTax,
    required this.lines,
    required this.items,
    required this.pictures,
    required this.costCenters,
    required this.language,
    required this.onChanged,
    required this.onAdd,
    required this.onRemove,
    required this.onPickLocations,
    required this.onItemDefaults,
    required this.lineErrors,
    required this.lineKey,
    required this.onLineEdited,
  });

  final InvoiceKind kind;

  /// Server reasons by `index.field`, the key that scrolls to a field, and
  /// the callback that forgets a reason once the field is edited.
  final Map<String, String> lineErrors;
  final GlobalKey Function(int index, String field) lineKey;
  final void Function(int index, String field) onLineEdited;
  final bool pricesIncludeTax;
  final List<_LineDraft> lines;
  final List<Json> items;

  /// Small pictures by item id; an absent entry means the item has none.
  final Map<String, Uint8List> pictures;
  final List<Json> costCenters;
  final String language;
  final VoidCallback onChanged;
  final VoidCallback onAdd;
  final void Function(int index) onRemove;
  final void Function(_LineDraft line) onPickLocations;
  final void Function(_LineDraft line, Json item) onItemDefaults;

  /// The item this line already names, or an empty record when it names none.
  Json _chosen(int index) => items.firstWhere(
    (item) => text(item, 'id') == lines[index].itemId,
    orElse: () => const <String, dynamic>{},
  );

  /// What the closed field shows: the name on two lines, or the hint.
  Widget _itemFieldContent(
    BuildContext context,
    int index,
    AppLocalizations l10n,
    String language,
  ) {
    final chosen = _chosen(index);
    if (chosen.isEmpty) {
      return Text(
        l10n.selectItem,
        style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant),
      );
    }
    return ItemChoiceLabel(
      code: text(chosen, 'code'),
      name: localizedRecordName(chosen, arabic: language == 'ar'),
      picture: pictures[text(chosen, 'id')],
    );
  }

  /// The item list, opened under the field the operator touched. Its rows are
  /// the same two-line labels the closed field draws.
  Future<void> _openItemMenu(BuildContext fieldContext, int index) async {
    final box = fieldContext.findRenderObject() as RenderBox?;
    final overlay = Overlay.of(fieldContext).context.findRenderObject() as RenderBox?;
    if (box == null || overlay == null) return;
    final topLeft = box.localToGlobal(Offset.zero, ancestor: overlay);
    final bottomRight = box.localToGlobal(box.size.bottomRight(Offset.zero), ancestor: overlay);
    final picked = await showMenu<Json>(
      context: fieldContext,
      position: RelativeRect.fromRect(
        Rect.fromPoints(topLeft, bottomRight),
        Offset.zero & overlay.size,
      ),
      items: [
        for (final item in items)
          PopupMenuItem<Json>(
            value: item,
            height: 64,
            child: ItemChoiceLabel(
              code: text(item, 'code'),
              name: localizedRecordName(item, arabic: language == 'ar'),
              picture: pictures[text(item, 'id')],
            ),
          ),
      ],
    );
    if (picked == null) return;
    _applyItem(index, picked);
  }

  /// Puts [item] on the line, dropping what belonged to the old one.
  void _applyItem(int index, Json item) {
    final id = text(item, 'id');
    if (lines[index].itemId != id) {
      lines[index].unitName = null;
      lines[index].locationAllocations = [];
      lines[index].batchNumber = '';
      lines[index].batchProductionDate = '';
      lines[index].batchExpiryDate = '';
    }
    lines[index].itemId = id;
    if (item.isNotEmpty) onItemDefaults(lines[index], item);
    onChanged();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(8),
        child: Column(
          children: [
            for (var index = 0; index < lines.length; index++)
              Container(
                key: ValueKey(lines[index]),
                // Every second line is tinted, so the eye keeps its place in a
                // long invoice without counting rows.
                margin: const EdgeInsets.symmetric(vertical: 3),
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                decoration: BoxDecoration(
                  color: TableRowTint.of(context, index),
                  borderRadius: AppRadii.control,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _ResponsiveLineRow(
                      children: [
                        // The item is the line's identity, so its column is
                        // the widest one on the row: the cost centre and the
                        // figures follow it.
                        Expanded(
                          flex: 5,
                          child: Row(
                            children: [
                              Expanded(
                                // A plain field, not a DropdownButton: the
                                // closed box has to show the item's name on
                                // two full lines, and a dropdown's display is
                                // one line. Tapping it opens the same list.
                                child: Builder(
                                  builder: (fieldContext) => InkWell(
                                    key: ValueKey('item-choice-${lines[index].itemId}'),
                                    onTap: () => _openItemMenu(fieldContext, index),
                                    child: InputDecorator(
                                      decoration: InputDecoration(
                                        labelText: l10n.item,
                                        border: const OutlineInputBorder(),
                                      ),
                                      child: _itemFieldContent(context, index, l10n, language),
                                    ),
                                  ),
                                ),
                              ),
                              IconButton(
                                tooltip: l10n.selectItem,
                                visualDensity: VisualDensity.compact,
                                icon: const Icon(Icons.search, size: 18),
                                onPressed: () async {
                                  final picked = await showItemPicker(
                                    context,
                                    title: l10n.selectItem,
                                  );
                                  if (picked == null) return;
                                  final itemId = text(picked, 'id');
                                  if (lines[index].itemId != itemId) {
                                    lines[index].locationAllocations = [];
                                    lines[index].batchNumber = '';
                                    lines[index].batchProductionDate = '';
                                    lines[index].batchExpiryDate = '';
                                    lines[index].unitName = null;
                                  }
                                  lines[index].itemId = itemId;
                                  onItemDefaults(lines[index], picked);
                                  onChanged();
                                },
                              ),
                            ],
                          ),
                        ),
                        if (costCenters.isNotEmpty) ...[
                          const SizedBox(width: 8),
                          Expanded(
                            flex: 3,
                            child: DropdownButtonFormField<String>(
                              key: ValueKey('line-cost-center-$index'),
                              initialValue: _costCenterChoice(
                                costCenters,
                                lines[index].costCenterId,
                              ),
                              isExpanded: true,
                              decoration: InputDecoration(
                                labelText: l10n.costCenter,
                                isDense: true,
                                border: const OutlineInputBorder(),
                              ),
                              items: [
                                DropdownMenuItem(
                                  value: '',
                                  child: Text(l10n.noAllocation, overflow: TextOverflow.ellipsis),
                                ),
                                for (final center in costCenters)
                                  DropdownMenuItem(
                                    value: text(center, 'id'),
                                    child: Text(
                                      flag(center, 'isActive', fallback: true)
                                          ? costCenterLabel(center, language)
                                          : '${costCenterLabel(center, language)} '
                                                '(${l10n.inactive})',
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ),
                              ],
                              onChanged: (value) {
                                lines[index].costCenterId = value == null || value.isEmpty
                                    ? null
                                    : value;
                                onChanged();
                              },
                            ),
                          ),
                        ],
                        const SizedBox(width: 8),
                        Expanded(
                          flex: 2,
                          child: Builder(
                            builder: (context) {
                              Json? selected;
                              for (final candidate in items) {
                                if (text(candidate, 'id') == lines[index].itemId) {
                                  selected = candidate;
                                  break;
                                }
                              }
                              final units = lineUnitsOf(selected);
                              final names = units.map((unit) => text(unit, 'unit')).toList();
                              final chosen = names.contains(lines[index].unitName)
                                  ? lines[index].unitName
                                  : (names.isNotEmpty
                                        ? defaultLineUnit(selected!, isSales: kind.isSales)
                                        : null);
                              return DropdownButtonFormField<String>(
                                key: ValueKey('line-unit-$index'),
                                initialValue: chosen,
                                isExpanded: true,
                                isDense: true,
                                decoration: InputDecoration(
                                  labelText: l10n.unit,
                                  isDense: true,
                                  border: const OutlineInputBorder(),
                                ),
                                items: [
                                  for (final unit in units)
                                    DropdownMenuItem<String>(
                                      value: text(unit, 'unit'),
                                      child: Text(
                                        flag(unit, 'isBase', fallback: false)
                                            ? text(unit, 'unit')
                                            : '${text(unit, 'unit')} '
                                                  '×${formatQuantity(asString(unit['factor']), decimals: 6)}',
                                        overflow: TextOverflow.ellipsis,
                                      ),
                                    ),
                                ],
                                onChanged: units.isEmpty
                                    ? null
                                    : (value) {
                                        if (value == null) return;
                                        if (lines[index].unitName != value) {
                                          lines[index].locationAllocations = [];
                                        }
                                        lines[index].unitName = value;
                                        final line = lines[index];
                                        if (maySuggestUnitPrice(
                                          line.unitPrice.text,
                                          automatic: line.unitPriceAutomatic,
                                          edited: line.unitPriceEdited,
                                        )) {
                                          final price = selected == null
                                              ? ''
                                              : unitListPrice(
                                                  selected,
                                                  value,
                                                  isSales: kind.isSales,
                                                );
                                          line.unitPrice.text = formatQuantity(price, decimals: 4);
                                          line.unitPriceAutomatic = true;
                                        }
                                        onChanged();
                                      },
                              );
                            },
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          flex: 2,
                          child: KeyedSubtree(
                            key: lineKey(index, 'quantity'),
                            child: TextFormField(
                              textInputAction: TextInputAction.next,
                              key: ValueKey('line-quantity-$index'),
                              controller: lines[index].quantity,
                              keyboardType: const TextInputType.numberWithOptions(decimal: true),
                              decoration: InputDecoration(
                                errorText: lineErrors['$index.quantity'],
                                labelText: l10n.quantity,
                                isDense: true,
                                border: const OutlineInputBorder(),
                              ),
                              onChanged: (_) {
                                onLineEdited(index, 'quantity');
                                onChanged();
                              },
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        // What the quantity above means in base units. Shown,
                        // never posted: the server multiplies by the factor
                        // once, and a second multiplication here would store a
                        // carton of 24 as 576 pieces. The line is absent for a
                        // base-unit line, where the two numbers are identical.
                        SizedBox(
                          width: 150,
                          child: _LineBaseEquivalent(
                            key: ValueKey('line-base-equivalent-$index'),
                            item: itemForInvoiceLine(items, lines[index].itemId),
                            unitName: lines[index].unitName,
                            quantity: lines[index].quantity,
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          flex: 2,
                          child: KeyedSubtree(
                            key: lineKey(index, 'unitPrice'),
                            child: TextFormField(
                              textInputAction: TextInputAction.next,
                              key: ValueKey('line-price-$index'),
                              controller: lines[index].unitPrice,
                              keyboardType: const TextInputType.numberWithOptions(decimal: true),
                              decoration: InputDecoration(
                                errorText: lineErrors['$index.unitPrice'],
                                labelText: l10n.unitPrice,
                                isDense: true,
                                border: const OutlineInputBorder(),
                              ),
                              onChanged: (_) {
                                onLineEdited(index, 'unitPrice');
                                lines[index].unitPriceAutomatic = false;
                                lines[index].unitPriceEdited = true;
                                onChanged();
                              },
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          flex: 2,
                          child: KeyedSubtree(
                            key: lineKey(index, 'taxRate'),
                            child: TextFormField(
                              textInputAction: TextInputAction.next,
                              key: ValueKey('line-tax-rate-$index'),
                              controller: lines[index].taxRate,
                              keyboardType: const TextInputType.numberWithOptions(decimal: true),
                              decoration: InputDecoration(
                                errorText: lineErrors['$index.taxRate'],
                                labelText: l10n.taxRate,
                                isDense: true,
                                border: const OutlineInputBorder(),
                              ),
                              onChanged: (_) {
                                onLineEdited(index, 'taxRate');
                                lines[index].taxRateEdited = true;
                                onChanged();
                              },
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        SizedBox(
                          width: 120,
                          child: _LineTotal(line: lines[index], pricesIncludeTax: pricesIncludeTax),
                        ),
                        IconButton(
                          tooltip: l10n.removeLine,
                          icon: const Icon(Icons.delete_outline),
                          onPressed: lines.length == 1 ? null : () => onRemove(index),
                        ),
                      ],
                    ),
                    if (lines[index].itemId != null)
                      Align(
                        alignment: AlignmentDirectional.centerStart,
                        child: TextButton.icon(
                          onPressed: () => onPickLocations(lines[index]),
                          icon: const Icon(Icons.location_on_outlined),
                          label: Text(
                            !kind.isSales
                                ? (language == 'ar'
                                      ? (lines[index].storageLocationId == null
                                            ? 'موقع الاستلام: بدون موقع'
                                            : 'موقع الاستلام: محدد')
                                      : (lines[index].storageLocationId == null
                                            ? 'Receiving location: unlocated'
                                            : 'Receiving location: selected'))
                                : language == 'ar'
                                ? 'مواقع الصرف (${lines[index].locationAllocations.length})'
                                : 'Source locations (${lines[index].locationAllocations.length})',
                          ),
                        ),
                      ),
                    if (!kind.isSales && lines[index].itemId != null)
                      Padding(
                        padding: const EdgeInsetsDirectional.only(start: 8),
                        child: Text(
                          [
                            if (items
                                    .where((i) => text(i, 'id') == lines[index].itemId)
                                    .firstOrNull?['requiresBatch'] ==
                                true)
                              language == 'ar'
                                  ? 'رقم الدفعة مطلوب للترحيل'
                                  : 'Batch number required for posting',
                            if (items
                                    .where((i) => text(i, 'id') == lines[index].itemId)
                                    .firstOrNull?['requiresProductionDate'] ==
                                true)
                              language == 'ar'
                                  ? 'تاريخ الإنتاج مطلوب للترحيل'
                                  : 'Production date required for posting',
                            if (items
                                    .where((i) => text(i, 'id') == lines[index].itemId)
                                    .firstOrNull?['requiresExpiryDate'] ==
                                true)
                              language == 'ar'
                                  ? 'تاريخ الانتهاء مطلوب للترحيل'
                                  : 'Expiry date required for posting',
                          ].join(' • '),
                        ),
                      ),
                    if (!kind.isSales && lines[index].itemId != null)
                      Padding(
                        padding: const EdgeInsets.all(8),
                        child: Wrap(
                          spacing: 12,
                          runSpacing: 8,
                          children: [
                            SizedBox(
                              width: 220,
                              child: TextFormField(
                                textInputAction: TextInputAction.next,
                                key: ValueKey('purchase-batch-$index-${lines[index].itemId}'),
                                initialValue: lines[index].batchNumber,
                                decoration: InputDecoration(
                                  labelText: language == 'ar' ? 'رقم الدفعة' : 'Batch number',
                                ),
                                onChanged: (v) {
                                  lines[index].batchNumber = v;
                                  onChanged();
                                },
                              ),
                            ),
                            SizedBox(
                              width: 220,
                              child: TextFormField(
                                textInputAction: TextInputAction.next,
                                key: ValueKey('purchase-production-$index-${lines[index].itemId}'),
                                initialValue: lines[index].batchProductionDate,
                                decoration: InputDecoration(
                                  labelText: language == 'ar' ? 'تاريخ الإنتاج' : 'Production date',
                                  hintText: 'YYYY-MM-DD',
                                ),
                                onChanged: (v) {
                                  lines[index].batchProductionDate = v;
                                  onChanged();
                                },
                              ),
                            ),
                            SizedBox(
                              width: 220,
                              child: TextFormField(
                                textInputAction: TextInputAction.next,
                                key: ValueKey('purchase-expiry-$index-${lines[index].itemId}'),
                                initialValue: lines[index].batchExpiryDate,
                                decoration: InputDecoration(
                                  labelText: language == 'ar' ? 'تاريخ الانتهاء' : 'Expiry date',
                                  hintText: 'YYYY-MM-DD',
                                ),
                                onChanged: (v) {
                                  lines[index].batchExpiryDate = v;
                                  onChanged();
                                },
                              ),
                            ),
                          ],
                        ),
                      ),
                    // The item, unit and quantity in one sentence, under the
                    // controls that hold them. A scanned label changes three
                    // fields at once, and this is the line that says which
                    // three, in the reader's own language.
                    Padding(
                      padding: const EdgeInsetsDirectional.only(start: 12, top: 6),
                      child: Row(
                        children: [
                          Expanded(
                            child: _LineScanSummary(
                              key: ValueKey('line-scan-summary-$index'),
                              item: itemForInvoiceLine(items, lines[index].itemId),
                              unitName: lines[index].unitName,
                              quantity: lines[index].quantity,
                              language: language,
                            ),
                          ),
                        ],
                      ),
                    ),
                    Padding(
                      padding: const EdgeInsetsDirectional.only(start: 12, top: 4),
                      child: Row(
                        children: [
                          SizedBox(
                            width: 170,
                            child: DropdownButtonFormField<DiscountKind>(
                              key: ValueKey('line-discount-$index'),
                              initialValue: lines[index].discountKind,
                              isDense: true,
                              isExpanded: true,
                              decoration: InputDecoration(
                                labelText: l10n.lineDiscount,
                                border: const OutlineInputBorder(),
                              ),
                              items: [
                                for (final kind in DiscountKind.values)
                                  DropdownMenuItem(
                                    value: kind,
                                    child: Text(discountKindLabel(context, kind)),
                                  ),
                              ],
                              onChanged: (value) {
                                if (value == null) return;
                                lines[index].discountKind = value;
                                if (value == DiscountKind.none) {
                                  lines[index].discountValue.clear();
                                }
                                onChanged();
                              },
                            ),
                          ),
                          const SizedBox(width: 8),
                          SizedBox(
                            width: 150,
                            child: KeyedSubtree(
                              key: lineKey(index, 'discount'),
                              child: TextFormField(
                                textInputAction: TextInputAction.next,
                                key: ValueKey('line-discount-value-$index'),
                                controller: lines[index].discountValue,
                                enabled: lines[index].discountKind != DiscountKind.none,
                                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                                decoration: InputDecoration(
                                  errorText: lineErrors['$index.discount'],
                                  labelText: lines[index].discountKind == DiscountKind.percent
                                      ? l10n.discountPercentValue
                                      : l10n.discountAmountValue,
                                  isDense: true,
                                  border: const OutlineInputBorder(),
                                ),
                                onChanged: (_) {
                                  onLineEdited(index, 'discount');
                                  onChanged();
                                },
                              ),
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Text(
                              '${l10n.beforeDiscount}: '
                              '${formatAmount(lines[index].pricing(pricesIncludeTax: pricesIncludeTax).gross.toString())}'
                              '  −  ${formatAmount(lines[index].pricing(pricesIncludeTax: pricesIncludeTax).discount.amount.toString())}'
                              '  =  ${l10n.netLine}: '
                              '${formatAmount(lines[index].pricing(pricesIncludeTax: pricesIncludeTax).discount.net.toString())}',
                              style: Theme.of(context).textTheme.bodySmall,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// "مياه — 1 كرتونة": the item, the unit and the quantity, in the reader's
/// language, in one glance.
///
/// Built only from what the row already holds, so it can never disagree with
/// the fields above it. It listens to the quantity box, so it follows typing as
/// well as a scan.
/// Keep invoice controls usable on compact windows instead of squeezing labels.
class _ResponsiveLineRow extends StatelessWidget {
  const _ResponsiveLineRow({required this.children});
  final List<Widget> children;
  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      if (constraints.maxWidth >= 1100) {
        return Row(crossAxisAlignment: CrossAxisAlignment.start, children: children);
      }
      final width = constraints.maxWidth;
      return Wrap(
        spacing: 8,
        runSpacing: 12,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          for (final child in children)
            if (child is Expanded)
              SizedBox(
                width: child.flex == 3 || width < 500 ? width : (width - 8) / 2,
                child: child.child,
              )
            else if (child is! SizedBox || child.child != null)
              child,
        ],
      );
    },
  );
}

class _LineScanSummary extends StatelessWidget {
  const _LineScanSummary({
    super.key,
    required this.item,
    required this.unitName,
    required this.quantity,
    required this.language,
  });

  final Json? item;
  final String? unitName;
  final TextEditingController quantity;
  final String language;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<TextEditingValue>(
      valueListenable: quantity,
      builder: (context, value, _) {
        final current = item;
        final qty = value.text.trim();
        if (current == null || qty.isEmpty) return const SizedBox.shrink();
        final arabic = language == 'ar';
        final name = arabic
            ? text(current, 'nameAr', fallback: text(current, 'nameEn'))
            : text(current, 'nameEn', fallback: text(current, 'nameAr'));
        final unit = (unitName == null || unitName!.isEmpty) ? text(current, 'unit') : unitName!;
        return Align(
          alignment: AlignmentDirectional.centerStart,
          // A single sentence, so an Arabic reader and an English one both read
          // it in the direction their locale gives them. The base equivalent is
          // its own line further along the row, so it is not repeated here.
          child: Text(
            '$name — $qty $unit',
            style: Theme.of(context).textTheme.bodySmall,
            overflow: TextOverflow.ellipsis,
            maxLines: 2,
          ),
        );
      },
    );
  }
}

/// The base-unit equivalent of a line's quantity, next to the box that holds
/// the chosen unit's figure.
///
/// It listens to the quantity controller, so typing 2 next to "carton x24"
/// immediately reads "= 48 piece" without a rebuild of the whole table. An
/// item or unit without a known factor shows nothing rather than a guess: a
/// wrong equivalent is worse than none, because the operator would trust it.
class _LineBaseEquivalent extends StatelessWidget {
  const _LineBaseEquivalent({
    super.key,
    required this.item,
    required this.unitName,
    required this.quantity,
  });

  final Json? item;
  final String? unitName;
  final TextEditingController quantity;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<TextEditingValue>(
      valueListenable: quantity,
      builder: (context, value, _) {
        final equivalent = baseEquivalentLabel(
          item: item,
          unitName: unitName,
          quantityText: value.text,
        );
        if (equivalent == null) {
          return const SizedBox.shrink();
        }
        return Align(
          alignment: AlignmentDirectional.centerStart,
          child: Text(
            '= $equivalent',
            style: Theme.of(context).textTheme.bodySmall,
            overflow: TextOverflow.ellipsis,
          ),
        );
      },
    );
  }
}

class _LineTotal extends StatelessWidget {
  const _LineTotal({required this.line, required this.pricesIncludeTax});

  final _LineDraft line;
  final bool pricesIncludeTax;

  @override
  Widget build(BuildContext context) {
    final quantity = Decimal.tryParse(line.quantity.text.trim());
    final price = Decimal.tryParse(line.unitPrice.text.trim());
    if (quantity == null || price == null) {
      return const InputDecorator(
        decoration: InputDecoration(labelText: '', isDense: true, border: OutlineInputBorder()),
        child: Text('—', textAlign: TextAlign.end),
      );
    }
    final pricing = line.pricing(pricesIncludeTax: pricesIncludeTax);
    final hasDiscount = pricing.discount.amount > Decimal.zero;
    return InputDecorator(
      decoration: const InputDecoration(labelText: '', isDense: true, border: OutlineInputBorder()),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (hasDiscount) ...[
            Text(
              formatAmount(pricing.gross.toString()),
              textAlign: TextAlign.end,
              style: Theme.of(context).textTheme.bodySmall
                  ?.copyWith(decoration: TextDecoration.lineThrough),
            ),
            Text(
              '− ${formatAmount(pricing.discount.amount.toString())}',
              textAlign: TextAlign.end,
              style: Theme.of(context).textTheme.bodySmall,
            ),
            const Divider(height: 4),
          ],
          Text(
            formatAmount(pricing.discount.net.toString()),
            textAlign: TextAlign.end,
            style: Theme.of(context).textTheme.bodyMedium,
          ),
        ],
      ),
    );
  }
}

class _Totals extends StatelessWidget {
  const _Totals({required this.totals, required this.isSales});

  final ({
    Decimal gross,
    Decimal lineDiscount,
    Decimal invoiceDiscount,
    Decimal subTotal,
    Decimal tax,
    Decimal landedCost,
    Decimal total,
  })
  totals;

  final bool isSales;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    Widget row(String label, Decimal value, {bool strong = false}) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.end,
        children: [
          Text(label, style: strong ? theme.textTheme.titleMedium : null),
          const SizedBox(width: 24),
          SizedBox(
            width: 160,
            child: Text(
              formatAmount(value.toString()),
              textAlign: TextAlign.end,
              style: strong ? theme.textTheme.titleMedium : theme.textTheme.bodyMedium,
            ),
          ),
        ],
      ),
    );

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          children: [
            row(l10n.beforeDiscount, totals.gross),
            if (totals.lineDiscount != Decimal.zero) row(l10n.lineDiscounts, totals.lineDiscount),
            if (totals.invoiceDiscount != Decimal.zero)
              row(l10n.invoiceDiscount, totals.invoiceDiscount),
            row(l10n.subTotal, totals.subTotal),
            row(l10n.taxAmount, totals.tax),
            if (!isSales || totals.landedCost != Decimal.zero)
              row(
                isSales
                    ? (Localizations.localeOf(context).languageCode == 'ar'
                          ? 'المصاريف الإضافية'
                          : 'Additional charges')
                    : l10n.landedCosts,
                totals.landedCost,
              ),
            const Divider(),
            row(l10n.totalAmount, totals.total, strong: true),
          ],
        ),
      ),
    );
  }
}

/// The add-item bar pinned under an invoice's lines.
///
/// In an invoice of forty lines the operator used to scroll back to the top to
/// add the forty-first. The box and the button now stay in view under the
/// table: a scan or a typed name plus Enter adds the line, and the focus
/// returns to the box so the next scan lands without a click.
class _AddLineBar extends StatelessWidget {
  const _AddLineBar({
    required this.controller,
    required this.focusNode,
    required this.enabled,
    required this.arabic,
    required this.addLabel,
    required this.onAdd,
    required this.onSubmitted,
  });

  final TextEditingController controller;
  final FocusNode focusNode;
  final bool enabled;
  final bool arabic;
  final String addLabel;
  final VoidCallback onAdd;
  final ValueChanged<String> onSubmitted;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Material(
      color: theme.colorScheme.surface,
      child: Container(
        decoration: BoxDecoration(
          border: Border(top: BorderSide(color: theme.colorScheme.outlineVariant)),
        ),
        padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: AppSpacing.sm),
        child: Row(
          children: [
            Expanded(
              child: BarcodeScanField(
                key: const ValueKey('invoice-barcode'),
                controller: controller,
                focusNode: focusNode,
                arabic: arabic,
                label: arabic
                    ? 'امسح الباركود أو اكتب اسم الصنف ثم Enter'
                    : 'Scan a barcode or type the item name, then Enter',
                enabled: enabled,
                onSubmitted: onSubmitted,
              ),
            ),
            const SizedBox(width: AppSpacing.sm),
            FilledButton.tonalIcon(
              key: const ValueKey('invoice-add-line'),
              onPressed: enabled ? onAdd : null,
              icon: const Icon(Icons.add),
              label: Text(addLabel),
            ),
          ],
        ),
      ),
    );
  }
}
