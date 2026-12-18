import 'receipt_location_picker.dart';
import 'line_location_picker.dart';

import 'dart:convert';

import 'package:decimal/decimal.dart';

import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../cash/presentation/providers/cash_providers.dart';
import '../../../../core/json/discount_math.dart';
import '../../../../core/error/failure.dart';
import '../../../../l10n/generated/app_localizations.dart';
import '../../../../shared/barcode/barcode_scan.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/discount_kind_label.dart';
import '../../../../shared/widgets/item_picker_dialog.dart';
import '../../../../shared/widgets/item_choice_label.dart';
import '../../../../shared/widgets/table_stripes.dart';
import '../../../../app/theme/design_tokens.dart';
import '../../../inventory/data/item_image_data_source.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../accounting/presentation/providers/cost_center_providers.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/providers/resource_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../providers/invoice_providers.dart';

part 'invoice_editor/editor_drafts.dart';
part 'invoice_editor/editor_widgets.dart';

/// An automatic price may follow a changed unit; a price typed by the user
/// (including an explicit zero) must not be silently replaced.
bool maySuggestUnitPrice(String current, {required bool automatic, required bool edited}) =>
    automatic || (!edited && (current.trim().isEmpty || current.trim() == '0'));

Json? itemForInvoiceLine(List<Json> items, String? itemId) {
  for (final item in items) {
    if (text(item, 'id') == itemId) return item;
  }
  return null;
}

final _salesTaxPricingProvider = FutureProvider.autoDispose<bool>((ref) async {
  final pricing = await ref.read(apiClientProvider).getObject('/sales/invoices/tax-pricing');
  return pricing['pricesIncludeTax'] == true;
});


class InvoiceEditorScreen extends ConsumerStatefulWidget {
  const InvoiceEditorScreen({super.key, required this.kind, this.invoiceId, this.exitRelay});

  final InvoiceKind kind;
  final String? invoiceId;
  final InvoiceDraftExitRelay? exitRelay;

  @override
  ConsumerState<InvoiceEditorScreen> createState() => _InvoiceEditorScreenState();
}

class _InvoiceEditorScreenState extends ConsumerState<InvoiceEditorScreen> {
  final _lines = <_LineDraft>[];

  /// The pinned add bar's box: focus comes back here after every add, so a
  /// scanner can fire again without anyone clicking.
  final _barcodeFocus = FocusNode();

  /// Small pictures for the items this invoice can name, so a line shows the
  /// same picture as the catalogue. Absent means "no picture".
  Map<String, Uint8List> _itemPictures = const {};
  String _itemPicturesKey = '';

  String? _warehouseId;

  /// Set once this screen has saved the document. Without it, a "save and
  /// post" whose posting was refused would leave a draft behind and the next
  /// press would create a second one instead of retrying that draft.
  String? _createdInvoiceId;

  /// The document being edited: the one that was opened, or the one this
  /// screen has just saved.
  String? get _invoiceId => _createdInvoiceId ?? widget.invoiceId;
  String? _partyId;
  String? _supplierReference;
  String? _notes;

  /// Paid into a box or bank as the invoice is issued. Posting then writes the
  /// settlement into the invoice's own entry - the box debited and the customer
  /// credited, or the supplier debited and the box credited - so nobody has to
  /// write a receipt or payment voucher afterwards.
  bool _isCash = false;
  String? _cashAccountId;

  /// The `updatedAt` this draft had when it was opened. Sent back on save so a draft that someone
  /// else saved in the meantime is refused instead of overwritten.
  String? _loadedUpdatedAt;
  late String _invoiceDate;

  /// When the goods were delivered or received (sales only, optional): the
  /// customer's delivery-date payment term counts from it.
  String? _deliveryDate;
  final _landedCosts = <_LandedCostDraft>[];
  final _documentDiscount = TextEditingController();
  DiscountKind _documentDiscountKind = DiscountKind.none;
  bool _saving = false;
  bool _loadingExisting = false;
  bool _loadFailed = false;
  bool _confirmingExit = false;
  late String _savedSnapshot;

  /// The invoice-level scan box, and what the last accepted scan was.
  ///
  /// The guard lives on the document rather than on a line because a scan adds
  /// a line: there is no line to hold the state until the scan has succeeded.
  final _barcode = TextEditingController();
  String? _lastScanCode;
  DateTime? _lastScanAt;
  bool _scanInFlight = false;

  String _snapshot() => jsonEncode({
    'party': _partyId,
    'reference': _supplierReference,
    'notes': _notes,
    'date': _invoiceDate,
    'delivery': _deliveryDate,
    'discountKind': _documentDiscountKind.name,
    'discount': _documentDiscount.text,
    'costs': [
      for (final cost in _landedCosts) [cost.description.text, cost.amount.text, cost.taxRate.text],
    ],
    'warehouseId': _warehouseId,
    'cash': _isCash,
    'cashAccountId': _cashAccountId,
    'lines': [
      for (final line in _lines)
        [
          line.itemId,
          line.locationAllocations,
          line.storageLocationId,
          line.batchNumber,
          line.batchProductionDate,
          line.batchExpiryDate,
          line.unitName,
          line.costCenterId,
          line.quantity.text,
          line.unitPrice.text,
          line.taxRate.text,
          line.taxRateEdited,
          line.discountKind.name,
          line.discountValue.text,
        ],
    ],
  });

  Future<void> _pickLocations(_LineDraft line) async {
    if (line.itemId == null) return;
    if (!widget.kind.isSales) {
      try {
        final result = await pickReceiptLocation(
          context,
          ref.read(apiClientProvider),
          warehouseId: _warehouseId,
          storageLocationId: line.storageLocationId,
        );
        if (result == null || !mounted) return;
        final warehouse = asString(result['warehouseId']);
        if (_warehouseId != null &&
            warehouse != _warehouseId &&
            _lines.any((other) => !identical(other, line) && other.storageLocationId != null)) {
          showMessage(
            context,
            Localizations.localeOf(context).languageCode == 'ar'
                ? 'الفاتورة تستلم في مخزن واحد. احذف مواقع السطور الأخرى قبل تغيير المخزن.'
                : 'An invoice receives into one warehouse. Clear other lines destinations before changing the warehouse.',
            error: true,
          );
          return;
        }
        setState(() {
          _warehouseId = warehouse;
          line.storageLocationId = asString(result['storageLocationId']);
        });
      } catch (error) {
        if (mounted) showMessage(context, error, error: true);
      }
      return;
    }
    try {
      final result = await pickLineLocations(
        context,
        ref.read(apiClientProvider),
        itemId: line.itemId!,
        lineQuantity: line.quantity.text.trim(),
        unitName: line.unitName,
        unitFactor: asString(
          lineUnitsOf(
            itemForInvoiceLine(ref.read(activeItemsProvider).value ?? const [], line.itemId),
          ).where((u) => text(u, 'unit') == line.unitName).firstOrNull?['factor'],
        ),
        warehouseId: _warehouseId,
        initial: line.locationAllocations,
      );
      if (result == null || !mounted) return;
      final warehouse = asString(result['warehouseId']);
      if (_warehouseId != null &&
          warehouse != _warehouseId &&
          _lines.any((other) => !identical(other, line) && other.locationAllocations.isNotEmpty)) {
        showMessage(
          context,
          Localizations.localeOf(context).languageCode == 'ar'
              ? 'الفاتورة تصرف من مخزن واحد. احذف توزيع المواقع من السطور الأخرى قبل تغيير المخزن.'
              : "An invoice issues from one warehouse. Clear other lines' allocations before changing the warehouse.",
          error: true,
        );
        return;
      }
      setState(() {
        _warehouseId = warehouse;
        line.locationAllocations = listOf(result['locationAllocations']);
      });
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
    }
  }

  Future<bool> _confirmExit() async {
    if (_saving || _loadingExisting || _confirmingExit) return false;
    if (_snapshot() == _savedSnapshot) return true;
    _confirmingExit = true;
    try {
      final ar = Localizations.localeOf(context).languageCode == 'ar';
      final leave = await confirmAction(
        context,
        title: ar ? 'تغييرات غير محفوظة' : 'Unsaved changes',
        message: ar ? 'الخروج دون حفظ الفاتورة؟' : 'Leave without saving the invoice?',
        confirmLabel: ar ? 'خروج' : 'Discard',
        destructive: true,
      );
      return leave && mounted;
    } finally {
      _confirmingExit = false;
    }
  }

  Future<void> _close() async {
    if (await _confirmExit() && mounted) Navigator.of(context).pop();
  }

  @override
  void initState() {
    super.initState();
    final now = DateTime.now();
    _invoiceDate =
        '${now.year.toString().padLeft(4, '0')}-'
        '${now.month.toString().padLeft(2, '0')}-'
        '${now.day.toString().padLeft(2, '0')}';
    _lines.add(_LineDraft());
    _savedSnapshot = _snapshot();
    widget.exitRelay?.attach(_confirmExit);
    if (widget.invoiceId != null) {
      _loadingExisting = true;
      _loadExisting();
    }
  }

  Future<void> _loadExisting() async {
    try {
      final invoice = await ref
          .read(apiClientProvider)
          .getObject('${widget.kind.basePath}/${widget.invoiceId}');
      if (!mounted) return;
      if (text(invoice, 'status').toLowerCase() != 'draft') {
        await showAppError(context, context.l10n.onlyDraftInvoiceCanBeEdited);
        if (mounted) Navigator.of(context).pop();
        return;
      }
      _loadedUpdatedAt = asString(invoice['updatedAt']);
      _warehouseId = asString(invoice['warehouseId']);
      _isCash = invoice['isCash'] == true;
      _cashAccountId = asString(invoice['cashAccountId']);
      for (final line in _lines) {
        line.dispose();
      }
      _lines.clear();
      for (final charge in _landedCosts) {
        charge.dispose();
      }
      _landedCosts.clear();
      for (final row in listOf(invoice['landedCostCharges'])) {
        _landedCosts.add(
          _LandedCostDraft(
            description: text(row, 'description'),
            amount: text(row, 'amount', fallback: '0'),
            taxRate: text(row, 'taxRate'),
          ),
        );
      }
      final legacyLandedCost = Decimal.tryParse(text(invoice, 'landedCostAmount')) ?? Decimal.zero;
      if (_landedCosts.isEmpty && legacyLandedCost > Decimal.zero) {
        _landedCosts.add(
          _LandedCostDraft(
            description: context.l10n.otherLandedCosts,
            amount: legacyLandedCost.toString(),
          ),
        );
      }
      for (final row in listOf(invoice['lines'])) {
        if (widget.kind.isSales && row['isAdditionalCharge'] == true) {
          _landedCosts.add(
            _LandedCostDraft(
              description: text(row, 'description'),
              amount: text(row, 'unitPrice'),
              taxRate: text(row, 'taxRate'),
            ),
          );
          continue;
        }
        // Reopen shows exactly what the user entered. A multi-unit line keeps
        // the entered quantity and its unit; a legacy row has no snapshot, so
        // it falls back to the stored base quantity with no unit selected.
        final line =
            _LineDraft(
                quantity: text(row, 'unitQuantity', fallback: text(row, 'quantity', fallback: '1')),
                unitPrice: text(row, 'unitPrice', fallback: '0'),
                taxRate: text(row, 'taxRate', fallback: ''),
              )
              ..itemId = text(row, 'itemId').isEmpty ? null : text(row, 'itemId')
              ..unitName = text(row, 'unitName').isEmpty ? null : text(row, 'unitName')
              ..locationAllocations = listOf(row['locationAllocations'])
              ..storageLocationId = asString(row['storageLocationId'])
              ..batchNumber = text(row, 'batchNumber')
              ..batchProductionDate = text(row, 'batchProductionDate')
              ..batchExpiryDate = text(row, 'batchExpiryDate')
              ..description = text(row, 'description')
              ..unitPriceEdited = true
              ..costCenterId = text(row, 'costCenterId').isEmpty ? null : text(row, 'costCenterId');
        final discountKind = discountKindOf(text(row, 'discountType'));
        if (discountKind == DiscountKind.percent) {
          line.discountValue.text = text(row, 'discountPercent', fallback: '');
          if (line.discountValue.text == '0.0000') line.discountValue.text = '';
        } else if (discountKind == DiscountKind.amount) {
          line.discountValue.text = text(row, 'discountAmount', fallback: '');
          if (line.discountValue.text == '0.0000') line.discountValue.text = '';
        }
        line.discountKind = discountKind;
        _lines.add(line);
      }
      if (_lines.isEmpty) _lines.add(_LineDraft());
      _documentDiscountKind = discountKindOf(text(invoice, 'discountType'));
      _documentDiscount.text = _documentDiscountKind == DiscountKind.percent
          ? text(invoice, 'discountPercent', fallback: '')
          : text(invoice, 'discountAmount', fallback: '');
      if (_documentDiscount.text == '0.0000') _documentDiscount.text = '';
      if (_documentDiscountKind == DiscountKind.none) _documentDiscount.clear();
      setState(() {
        _partyId = text(invoice, widget.kind.partyKey).isNotEmpty
            ? text(Map<String, dynamic>.from(invoice[widget.kind.partyKey] as Map), 'id')
            : null;
        _supplierReference = text(invoice, 'supplierReference').isEmpty
            ? null
            : text(invoice, 'supplierReference');
        _notes = text(invoice, 'notes').isEmpty ? null : text(invoice, 'notes');
        _invoiceDate = text(invoice, 'invoiceDate', fallback: _invoiceDate);
        _deliveryDate = text(invoice, 'deliveryDate').isEmpty
            ? null
            : text(invoice, 'deliveryDate').split('T').first;
        _loadingExisting = false;
      });
      _savedSnapshot = _snapshot();
    } catch (error) {
      if (mounted) {
        setState(() {
          _loadingExisting = false;
          _loadFailed = true;
        });
        showAppError(context, error);
      }
    }
  }

  @override
  void dispose() {
    widget.exitRelay?.detach(_confirmExit);
    for (final line in _lines) {
      line.dispose();
    }
    for (final charge in _landedCosts) {
      charge.dispose();
    }
    _documentDiscount.dispose();
    _barcode.dispose();
    _barcodeFocus.dispose();
    super.dispose();
  }

  /// Totals computed with [Decimal], the same arithmetic the server uses, so
  /// what is previewed here is what will be stored. The document discount is
  /// spread over the net line values with the same largest-remainder method.
  ({
    Decimal gross,
    Decimal lineDiscount,
    Decimal invoiceDiscount,
    Decimal subTotal,
    Decimal tax,
    Decimal landedCost,
    Decimal total,
  })
  _totals({required bool pricesIncludeTax}) {
    final nets = <Decimal>[];
    final rates = <Decimal>[];
    var gross = Decimal.zero;
    var lineDiscount = Decimal.zero;
    for (final line in _lines) {
      final pricing = line.pricing(pricesIncludeTax: pricesIncludeTax);
      if (line.quantity.text.trim().isEmpty || line.unitPrice.text.trim().isEmpty) {
        continue;
      }
      gross += pricing.gross;
      lineDiscount += pricing.discount.amount;
      nets.add(pricing.discount.net);
      rates.add(Decimal.tryParse(line.taxRate.text.trim()) ?? Decimal.zero);
    }
    final netBeforeDocument = nets.fold(Decimal.zero, (sum, value) => sum + value);
    final document = resolveDiscount(
      netBeforeDocument,
      _documentDiscountKind,
      Decimal.tryParse(_documentDiscount.text.trim()),
    );
    final shares = allocateByWeight(nets, document.amount);
    var subTotal = Decimal.zero;
    var tax = Decimal.zero;
    for (var index = 0; index < nets.length; index++) {
      final net = nets[index] - shares[index];
      subTotal += net;
      tax += (net * rates[index] / Decimal.fromInt(100))
          .toDecimal(scaleOnInfinitePrecision: 12)
          .round(scale: moneyScale);
    }
    var landedCost = Decimal.zero;
    for (final charge in _landedCosts) {
      final amount = (Decimal.tryParse(charge.amount.text.trim()) ?? Decimal.zero).round(
        scale: moneyScale,
      );
      final rate = (Decimal.tryParse(charge.taxRate.text.trim()) ?? Decimal.zero).round(
        scale: moneyScale,
      );
      landedCost += amount;
      tax += (amount * rate / Decimal.fromInt(100))
          .toDecimal(scaleOnInfinitePrecision: 12)
          .round(scale: moneyScale);
    }
    return (
      gross: gross,
      lineDiscount: lineDiscount,
      invoiceDiscount: document.amount,
      subTotal: subTotal,
      tax: tax,
      landedCost: landedCost,
      total: subTotal + tax + landedCost,
    );
  }

  /// Fetches the pictures for the items this invoice can name, once.
  ///
  /// The key is the sorted ids, so a rebuild, a keystroke or a row edit does
  /// not re-request them. A failure leaves the pictures empty: an invoice must
  /// still be written when a thumbnail cannot be fetched.
  void _loadItemPictures(List<Json> items) {
    final ids = [
      for (final item in items)
        if (text(item, 'id').isNotEmpty) text(item, 'id'),
    ]..sort();
    final key = ids.join(',');
    if (key == _itemPicturesKey) return;
    _itemPicturesKey = key;
    if (ids.isEmpty) return;
    ItemImageDataSource(ref.read(apiClientProvider))
        .thumbnails(ids)
        .then<void>(
          (pictures) {
            if (!mounted || _itemPicturesKey != key) return;
            setState(() => _itemPictures = pictures);
          },
          onError: (Object _) {
            // A thumbnail that cannot be fetched is not worth a dialog: the
            // picker still lists every item, just without pictures.
          },
        );
  }

  /// Adds what a scanned label stands for to the invoice.
  ///
  /// The rules, in the order they matter:
  ///   * one scan is ONE of the unit the label identifies - never its factor.
  ///     A carton label whose factor is 24 adds one carton, and the quantity
  ///     box reads 1; the server multiplies by 24 exactly once when the
  ///     invoice is saved. Writing 24 here would store 576 pieces.
  ///   * scanning the same item and unit again adds one more of it, so two
  ///     scans of a carton give 2 cartons.
  ///   * scanning a different item - or the same item in a different unit -
  ///     starts a new line at 1 instead of overwriting the line above.
  ///   * the unit the label names wins over the default sale/purchase unit,
  ///     because the label is more specific than the catalogue default; when
  ///     the label is the item's own barcode the default unit for this
  ///     document decides.
  ///   * a failed lookup changes nothing: no line is added, no quantity is
  ///     touched, and the operator's other input stays exactly as typed.
  Future<void> _scanInvoiceBarcode(String rawCode) async {
    final code = rawCode.trim();
    if (code.isEmpty || _saving || _loadingExisting) return;
    if (isRepeatScan(
      lastCode: _lastScanCode,
      lastAt: _lastScanAt,
      code: code,
      inFlight: _scanInFlight,
    )) {
      // The scanner fired again for the same physical press. Clear the box so
      // the next scan starts clean, but do not add a second carton.
      _barcode.clear();
      return;
    }
    _scanInFlight = true;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    try {
      final scanner = BarcodeScanner(
        lookup: (value) => ref
            .read(apiClientProvider)
            .getObject('/inventory/items/by-barcode/${Uri.encodeComponent(value)}'),
      );
      final match = await scanner.scan(
        code,
        arabic: arabic,
        onMatch: (match) async {
          if (!mounted) return;
          setState(() {
            _addScannedLine(match, isSales: widget.kind.isSales);
            _barcode.clear();
          });
        },
        // The wording of both failure sentences lives in the shared helper, so
        // every screen says the same thing about the same label. It is shown
        // as written because this screen composed it on purpose.
        onFailure: (message) async {
          if (!mounted) return;
          await showAppPlainError(context, message);
        },
      );
      if (match == null) return;
      // Remembered only now: a failed lookup must stay retryable by scanning
      // the same label again immediately.
      _lastScanCode = code;
      _lastScanAt = DateTime.now();
    } finally {
      _scanInFlight = false;
      // The next scan goes into the same box, whatever this one did - and an
      // empty box, so a refused label does not sit in front of the next one.
      if (mounted) {
        _barcode.clear();
        _barcodeFocus.requestFocus();
      }
    }
  }

  /// Puts one scanned [match] on the invoice: an existing line for the same
  /// item and unit gains one, otherwise the empty line (or a new one) is used.
  void _addScannedLine(BarcodeMatch match, {required bool isSales}) {
    // Which unit this scan adds, decided once for every screen that scans.
    final unit = defaultScannedUnit(match, isSales: isSales);
    // A line the operator has not touched is reused rather than left behind as
    // an empty first row: the invoice would otherwise start with a gap every
    // time the first thing that happens is a scan.
    var index = _lines.indexWhere((line) => line.itemId == match.itemId && line.unitName == unit);
    // A line that already names this item in another unit is a scan of a
    // different thing (six pieces on one line, two cartons on the next), so it
    // is left alone. Only a line carrying nothing at all is reused.
    if (index < 0) {
      final blank = _lines.indexWhere((line) => _lineIsEmpty(line));
      if (blank >= 0) {
        index = blank;
      } else {
        _lines.add(_LineDraft());
        index = _lines.length - 1;
      }
    }
    final line = _lines[index];
    final sameSelection = line.itemId == match.itemId && line.unitName == unit;
    final current = sameSelection ? Decimal.tryParse(line.quantity.text.trim()) : null;
    // The item and unit are assigned before the quantity, so the price helper
    // below prices the chosen unit rather than whatever the line held a moment
    // ago. The box itself holds the CHOSEN unit: `quantityAfterScan` adds one
    // to the number already there, and never multiplies by the factor.
    if (!sameSelection) {
      line.locationAllocations = [];
      line.batchNumber = '';
      line.batchProductionDate = '';
      line.batchExpiryDate = '';
    }
    line.itemId = match.itemId;
    line.unitName = unit;
    line.quantity.text = plainQuantity(
      quantityAfterScan(current: current, sameSelection: sameSelection),
    );
    // The price follows the unit that was just selected, through the same
    // helper the manual path uses: a scanned carton and a hand-typed carton
    // must cost the same, and a price the operator typed themselves is never
    // replaced. The unit is passed in already set, so the helper prices the
    // scanned unit rather than falling back to the document default.
    _applyItemDefaults(line, match.item);
    // `_applyItemDefaults` honours a unit already on the line, so the scan's
    // choice survives it. This restores it anyway if a future change there
    // starts preferring the catalogue default: the scanned unit is the truth.
    line.unitName = unit;
  }

  /// True when a line is still the untouched draft `_LineDraft()` builds: no
  /// item, the default quantity of 1, no price of its own and no discount.
  ///
  /// A scan reuses such a line instead of leaving an empty row above the one it
  /// just filled. Anything an operator typed disqualifies it, so a scan can
  /// never take over a line somebody was working on.
  bool _lineIsEmpty(_LineDraft line) {
    if (line.itemId != null ||
        line.unitPriceEdited ||
        line.taxRateEdited ||
        line.discountKind != DiscountKind.none ||
        line.costCenterId != null) {
      return false;
    }
    final quantity = line.quantity.text.trim();
    final price = line.unitPrice.text.trim();
    return (quantity.isEmpty || quantity == '1') && (price.isEmpty || price == '0');
  }

  void _applyItemDefaults(_LineDraft line, Json item) {
    // The visible blank rate means zero, not an omitted server default.
    // Never replace the entered or blank rate when selecting an item.
    final units = lineUnitsOf(item);
    final scannedUnit = text(item, '_scannedUnitName');
    if (scannedUnit.isNotEmpty && units.any((unit) => text(unit, 'unit') == scannedUnit)) {
      line.unitName = scannedUnit;
    } else if ((line.unitName == null || line.unitName!.isEmpty) && units.isNotEmpty) {
      line.unitName = defaultLineUnit(item, isSales: widget.kind.isSales);
    }
    if (maySuggestUnitPrice(
      line.unitPrice.text,
      automatic: line.unitPriceAutomatic,
      edited: line.unitPriceEdited,
    )) {
      final price = unitListPrice(
        item,
        line.unitName ?? text(item, 'unit'),
        isSales: widget.kind.isSales,
      );
      line.unitPrice.text = formatQuantity(price, decimals: 4);
      line.unitPriceAutomatic = true;
    }
  }

  /// Reasons the server gave for one line's field, keyed `index.field`
  /// (`lines.2.quantity` from the API becomes `2.quantity`). Shown beside the
  /// field and cleared when that field is edited.
  final _lineErrors = <String, String>{};

  /// Reasons for the document header: `party` and `date`.
  final _headerErrors = <String, String>{};
  final _headerKey = GlobalKey();
  final _lineErrorKeys = <String, GlobalKey>{};

  GlobalKey _lineKey(int index, String field) =>
      _lineErrorKeys.putIfAbsent('$index.$field', GlobalKey.new);

  void _clearLineError(int index, String field) {
    _lineErrors.remove('$index.$field');
  }

  static final _lineFieldPattern = RegExp(
    r'^lines\.(\d+)\.(quantity|unitPrice|taxRate|discountPercent|discountAmount)$',
  );

  /// Marks the line fields a validation failure names and scrolls to the
  /// first one. Returns true when something other than a line field remains
  /// to be shown in the ordinary error dialog.
  final _sentCharges = <_LandedCostDraft>[];
  int? _salesChargeStart;

  bool _flagLineErrors(ApiFailure failure, int lineCount) {
    final marked = <String, String>{};
    var others = false;
    final header = <String, String>{};
    for (final charge in _landedCosts) {
      charge.errors.clear();
    }
    for (final entry in failure.fieldErrors.entries) {
      final chargeMatch = RegExp(r'^landedCostCharges\.(\d+)\.(description|amount|taxRate)$')
          .firstMatch(entry.key);
      if (chargeMatch != null) {
        final index = int.parse(chargeMatch.group(1)!);
        if (index < _sentCharges.length) {
          _sentCharges[index].errors[chargeMatch.group(2)!] = entry.value;
          continue;
        }
      }
      if (entry.key == 'customerId' || entry.key == 'supplierId') {
        header['party'] = entry.value;
        continue;
      }
      if (entry.key == 'invoiceDate') {
        header['date'] = entry.value;
        continue;
      }
      final salesCharge = RegExp(r'^lines\.(\d+)\.(description|unitPrice|taxRate)$')
          .firstMatch(entry.key);
      if (widget.kind.isSales && _salesChargeStart != null && salesCharge != null) {
        final index = int.parse(salesCharge.group(1)!) - _salesChargeStart!;
        if (index >= 0 && index < _sentCharges.length) {
          final field = salesCharge.group(2) == 'unitPrice' ? 'amount' : salesCharge.group(2)!;
          _sentCharges[index].errors[field] = entry.value;
          continue;
        }
      }
      final match = _lineFieldPattern.firstMatch(entry.key);
      final index = match == null ? -1 : int.parse(match.group(1)!);
      if (match != null && index < lineCount) {
        final field = match.group(2)!.startsWith('discount') ? 'discount' : match.group(2)!;
        marked['$index.$field'] = entry.value;
      } else {
        others = true;
      }
    }
    setState(() {
      _lineErrors
        ..clear()
        ..addAll(marked);
      _headerErrors
        ..clear()
        ..addAll(header);
    });
    if (header.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        final target = _headerKey.currentContext;
        if (target != null && target.mounted) Scrollable.ensureVisible(target);
      });
    } else if (marked.isNotEmpty) {
      final first =
          (marked.keys.toList()..sort(
                (a, b) => int.parse(a.split('.').first).compareTo(int.parse(b.split('.').first)),
              ))
              .first;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        final target = _lineErrorKeys[first]?.currentContext;
        if (target != null && target.mounted) Scrollable.ensureVisible(target);
      });
    }
    return others;
  }

  /// Saves, then posts, in one press.
  ///
  /// The save is not undone when the posting is refused: the document stays a
  /// saved draft, the screen stays open on it, and the refusal is shown with
  /// its own reason - the same sentence the list shows when posting from there.
  Future<void> _postAfterSave() async {
    final id = _invoiceId;
    if (id == null) return;
    try {
      await ref.read(apiClientProvider).post('${widget.kind.basePath}/$id/post');
      await ref.read(invoiceListProvider(widget.kind).notifier).reload();
      if (!mounted) return;
      Navigator.of(context).pop(true);
      showMessage(context, context.l10n.invoicePosted);
    } catch (error) {
      if (!mounted) return;
      // The draft is saved and the screen stays on it, so the person can fix
      // the reason and press the same button again.
      _savedSnapshot = _snapshot();
      setState(() {});
      await showAppError(context, error);
    }
  }

  Future<void> _save({bool andPost = false}) async {
    final l10n = context.l10n;
    if (_partyId == null) {
      setState(() {
        _headerErrors['party'] = widget.kind.isSales ? l10n.partyRequired : l10n.supplierRequired;
      });
      showMessage(
        context,
        widget.kind.isSales ? l10n.partyRequired : l10n.supplierRequired,
        error: true,
      );
      return;
    }

    final landedCostCharges = <Json>[];
    _sentCharges.clear();
    _salesChargeStart = null;
    var landedCost = Decimal.zero;
    var invalidCharge = false;
    for (final charge in _landedCosts) {
      charge.errors.clear();
      final description = charge.description.text.trim();
      final rawAmount = charge.amount.text.trim();
      final amount = Decimal.tryParse(rawAmount);
      if (description.isEmpty &&
          (rawAmount.isEmpty || (amount != null && amount == Decimal.zero))) {
        continue;
      }
      if (description.isEmpty) {
        charge.errors['description'] = l10n.landedCostDescriptionRequired;
      }
      if (amount == null) {
        charge.errors['amount'] = l10n.landedCostAmountInvalid;
      } else if (amount < Decimal.zero) {
        charge.errors['amount'] = l10n.landedCostCannotBeNegative;
      }
      final rateText = charge.taxRate.text.trim();
      final rate = rateText.isEmpty ? Decimal.zero : Decimal.tryParse(rateText);
      if (rate == null || rate < Decimal.zero || rate > Decimal.fromInt(100)) {
        charge.errors['taxRate'] = Localizations.localeOf(context).languageCode == 'ar'
            ? 'نسبة ضريبة المصروف يجب أن تكون بين ٠ و١٠٠'
            : 'Charge tax rate must be between 0 and 100';
      }
      if (charge.errors.isNotEmpty) {
        invalidCharge = true;
        continue;
      }
      final roundedAmount = amount!.round(scale: moneyScale);
      landedCost += roundedAmount;
      _sentCharges.add(charge);
      landedCostCharges.add({
        'description': description,
        'amount': roundedAmount.toString(),
        if (rate != Decimal.zero) 'taxRate': rate.toString(),
      });
    }
    setState(() {});
    if (invalidCharge) return;

    final lines = <Json>[];
    for (final line in _lines) {
      final quantity = line.quantity.text.trim();
      final price = line.unitPrice.text.trim();
      if (quantity.isEmpty || price.isEmpty || _lineIsEmpty(line)) continue;
      final parsed = Decimal.tryParse(quantity);
      if (parsed == null || parsed <= Decimal.zero) {
        showMessage(context, l10n.mustBePositive, error: true);
        return;
      }
      if (!widget.kind.isSales) {
        bool validDate(String raw) {
          if (raw.trim().isEmpty) return true;
          final parsed = DateTime.tryParse(raw.trim());
          return RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(raw.trim()) &&
              parsed != null &&
              parsed.toIso8601String().substring(0, 10) == raw.trim();
        }

        if (!validDate(line.batchProductionDate) ||
            !validDate(line.batchExpiryDate) ||
            (line.batchProductionDate.isNotEmpty &&
                line.batchExpiryDate.isNotEmpty &&
                line.batchExpiryDate.compareTo(line.batchProductionDate) < 0)) {
          showMessage(
            context,
            Localizations.localeOf(context).languageCode == 'ar'
                ? 'راجع تواريخ الدفعة في السطر. استخدم YYYY-MM-DD وتاريخ انتهاء لا يسبق الإنتاج؛ بياناتك محفوظة.'
                : 'Check the line batch dates. Use YYYY-MM-DD and an expiry no earlier than production; your entries are kept.',
            error: true,
          );
          return;
        }
      }
      if (widget.kind.isSales && line.locationAllocations.isNotEmpty) {
        final sum = line.locationAllocations.fold(
          Decimal.zero,
          (total, row) => total + (Decimal.tryParse(text(row, 'quantity')) ?? Decimal.zero),
        );
        if (sum != parsed) {
          showMessage(
            context,
            Localizations.localeOf(context).languageCode == 'ar'
                ? 'تغيّرت كمية السطر. افتح مواقع الصرف وعدّل التوزيع ليطابق الكمية الجديدة.'
                : 'The line quantity changed. Open Source locations and update its allocation to match.',
            error: true,
          );
          return;
        }
      }
      final discountText = line.discountValue.text.trim();
      lines.add({
        if (line.itemId != null) 'itemId': line.itemId,
        if (line.itemId == null && line.description?.isNotEmpty == true)
          'description': line.description,
        if (line.unitName != null && line.unitName!.trim().isNotEmpty)
          'unitName': line.unitName!.trim(),
        if (widget.kind.isSales && line.locationAllocations.isNotEmpty)
          'locationAllocations': line.locationAllocations,
        if (!widget.kind.isSales && line.storageLocationId != null)
          'storageLocationId': line.storageLocationId,
        if (!widget.kind.isSales) ...{
          'batchNumber': line.batchNumber.trim().isEmpty ? null : line.batchNumber.trim(),
          'batchProductionDate': line.batchProductionDate.trim().isEmpty
              ? null
              : line.batchProductionDate.trim(),
          'batchExpiryDate': line.batchExpiryDate.trim().isEmpty
              ? null
              : line.batchExpiryDate.trim(),
        },
        'quantity': quantity,
        'unitPrice': price,
        // The form always shows a tax field: blank or whitespace is an
        // explicit zero, whereas omitting the API field has distinct meaning.
        'taxRate': line.taxRate.text.trim().isEmpty ? '0' : line.taxRate.text.trim(),
        if (line.costCenterId != null) 'costCenterId': line.costCenterId,
        if (line.discountKind != DiscountKind.none)
          'discountType': discountTypeOf(line.discountKind),
        if (line.discountKind == DiscountKind.percent && discountText.isNotEmpty)
          'discountPercent': discountText,
        if (line.discountKind == DiscountKind.amount && discountText.isNotEmpty)
          'discountAmount': discountText,
      });
    }
    if (widget.kind.isSales) {
      _salesChargeStart = lines.length;
      lines.addAll(
        landedCostCharges.map(
          (charge) => {
            'isAdditionalCharge': true,
            'description': charge['description'],
            'quantity': '1',
            'unitPrice': charge['amount'],
            'taxRate': charge['taxRate'] ?? '0',
          },
        ),
      );
    }
    if (lines.isEmpty) {
      showMessage(context, l10n.addLineFirst, error: true);
      return;
    }

    setState(() => _saving = true);
    try {
      final body = <String, dynamic>{
        if (_warehouseId != null) 'warehouseId': _warehouseId,
        'invoiceDate': _invoiceDate,
        if (widget.kind.isSales && _deliveryDate != null) 'deliveryDate': _deliveryDate,
        if (widget.kind.isSales) 'customerId': _partyId,
        if (!widget.kind.isSales) 'supplierId': _partyId,
        if (!widget.kind.isSales) 'landedCostAmount': landedCost.toString(),
        if (!widget.kind.isSales) 'landedCostCharges': landedCostCharges,
        if (!widget.kind.isSales && _supplierReference != null)
          'supplierReference': _supplierReference,
        if (_notes != null && _notes!.isNotEmpty) 'notes': _notes,
        // Both kinds settle in the same way. When no box is named the server
        // uses the company's default one, set once in the settings.
        'isCash': _isCash,
        if (_isCash && _cashAccountId != null) 'cashAccountId': _cashAccountId,
        if (_invoiceId != null && _loadedUpdatedAt != null) 'expectedUpdatedAt': _loadedUpdatedAt,
        if (_documentDiscountKind != DiscountKind.none) ...{
          'discountType': discountTypeOf(_documentDiscountKind),
          if (_documentDiscountKind == DiscountKind.percent &&
              _documentDiscount.text.trim().isNotEmpty)
            'discountPercent': _documentDiscount.text.trim(),
          if (_documentDiscountKind == DiscountKind.amount &&
              _documentDiscount.text.trim().isNotEmpty)
            'discountAmount': _documentDiscount.text.trim(),
        },
        'lines': lines,
      };
      final Json saved;
      if (_invoiceId != null) {
        saved = await ref
            .read(apiClientProvider)
            .put('${widget.kind.basePath}/$_invoiceId', body: body);
      } else {
        saved = await ref.read(apiClientProvider).post(widget.kind.basePath, body: body);
      }
      _createdInvoiceId = asString(saved['id']) ?? _invoiceId;
      await ref.read(invoiceListProvider(widget.kind).notifier).reload();
      if (andPost) {
        await _postAfterSave();
        return;
      }
      if (mounted) {
        Navigator.of(context).pop(true);
        showMessage(context, l10n.invoiceSaved);
      }
    } on Failure catch (e) {
      if (!mounted) return;
      if (e is ApiFailure && e.fieldErrors.isNotEmpty) {
        // Name the offending line fields; anything else the server said
        // about the document is listed in the ordinary dialog.
        if (_flagLineErrors(e, _lines.length)) showAppError(context, e);
      } else {
        showMessage(context, e, error: true);
      }
    } catch (error) {
      if (mounted) showAppError(context, error);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final salesTaxPricing = widget.kind.isSales
        ? ref.watch(_salesTaxPricingProvider)
        : const AsyncData(false);
    final itemsAsync = ref.watch(activeItemsProvider);
    // Fetching the thumbnails here keeps it next to the watch that supplies
    // the catalogue; the loader itself does nothing on a rebuild with the
    // same items.
    _loadItemPictures(itemsAsync.value ?? const []);
    final partiesAsync = ref.watch(
      widget.kind.isSales ? activeCustomersProvider : activeSuppliersProvider,
    );
    // Every centre, including a deactivated one, so a draft that already
    // names a centre still shows it. The server still refuses a new posting
    // to an inactive centre, and says so.
    final costCenters = ref.watch(costCentersProvider).value ?? const <Json>[];
    // Boxes and banks that can take money today. An inactive one is left out:
    // the server refuses to post into it, and offering it would be a trap.
    final cashAccounts = (ref.watch(cashAccountsProvider).value ?? const <Json>[])
        .where((box) => box['isActive'] != false)
        .toList();
    final language = Localizations.localeOf(context).languageCode;
    // Posting is its own permission. A person who may save but not post does
    // not get a button that only ends in a refusal; the server still refuses
    // the posting if it is called another way.
    final canPost =
        ref
            .watch(currentUserProvider)
            ?.can(
              widget.kind.isSales
                  ? 'sales.invoices.post'
                  : 'purchases.invoices.post',
            ) ==
        true;

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _close();
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(
            widget.invoiceId != null
                ? l10n.editDraftInvoice
                : widget.kind.isSales
                ? l10n.newSalesInvoice
                : l10n.newPurchaseInvoice,
          ),
          actions: [
            Padding(
              padding: const EdgeInsetsDirectional.only(end: 16),
              child: Row(
                children: [
                  FilledButton.icon(
                    onPressed: _saving || _loadingExisting || _loadFailed ? null : _save,
                    icon: const Icon(Icons.save_outlined),
                    label: Text(l10n.save),
                  ),
                  if (canPost) ...[
                    const SizedBox(width: 8),
                    FilledButton.tonalIcon(
                      onPressed: _saving || _loadingExisting || _loadFailed
                          ? null
                          : () => _save(andPost: true),
                      icon: const Icon(Icons.play_arrow_outlined),
                      label: Text(
                        Localizations.localeOf(context).languageCode == 'ar'
                            ? 'حفظ وترحيل'
                            : 'Save and post',
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
        body: _loadFailed
            ? Center(
                child: OutlinedButton.icon(
                  icon: const Icon(Icons.refresh),
                  label: Text(l10n.retry),
                  onPressed: () {
                    setState(() {
                      _loadFailed = false;
                      _loadingExisting = true;
                    });
                    _loadExisting();
                  },
                ),
              )
            : Column(
                children: [
                  Expanded(
                    child: IgnorePointer(
                      ignoring: _loadingExisting || _saving,
                      child: ListView(
                        // The add bar is pinned under this list; the extra
                        // bottom padding keeps the last line and the totals
                        // clear of its edge instead of running into it.
                        padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
                        children: [
                          KeyedSubtree(
                            key: _headerKey,
                            child: _Header(
                              key: ValueKey('${widget.invoiceId ?? 'new'}-$_loadingExisting'),
                              kind: widget.kind,
                              errors: _headerErrors,
                              invoiceDate: _invoiceDate,
                              onDateChanged: (value) => setState(() {
                                _headerErrors.remove('date');
                                _invoiceDate = value;
                              }),
                              deliveryDate: _deliveryDate,
                              onDeliveryDateChanged: (value) =>
                                  setState(() => _deliveryDate = value),
                              partyId: _partyId,
                              onPartyChanged: (value) => setState(() {
                                _headerErrors.remove('party');
                                _partyId = value;
                              }),
                              supplierReference: _supplierReference,
                              onSupplierReferenceChanged: (value) =>
                                  setState(() => _supplierReference = value),
                              notes: _notes,
                              onNotesChanged: (value) => setState(() => _notes = value),
                              isCash: _isCash,
                              cashAccountId: _cashAccountId,
                              cashAccounts: cashAccounts,
                              onIsCashChanged: (value) => setState(() {
                                _isCash = value;
                                if (!value) _cashAccountId = null;
                              }),
                              onCashAccountChanged: (value) =>
                                  setState(() => _cashAccountId = value),
                              discountKind: _documentDiscountKind,
                              discountController: _documentDiscount,
                              onDiscountKindChanged: (value) =>
                                  setState(() => _documentDiscountKind = value),
                              onDiscountChanged: () => setState(() {}),
                              parties: partiesAsync.value ?? const [],
                            ),
                          ),
                          ...[
                            const SizedBox(height: 12),
                            Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    widget.kind.isSales
                                        ? (language == 'ar'
                                              ? 'المصاريف الإضافية'
                                              : 'Additional charges')
                                        : l10n.landedCosts,
                                    style: Theme.of(context).textTheme.titleMedium,
                                  ),
                                ),
                                TextButton.icon(
                                  onPressed: () =>
                                      setState(() => _landedCosts.add(_LandedCostDraft())),
                                  icon: const Icon(Icons.add),
                                  label: Text(
                                    widget.kind.isSales
                                        ? (language == 'ar' ? 'إضافة مصروف' : 'Add charge')
                                        : l10n.addLandedCost,
                                  ),
                                ),
                              ],
                            ),
                            Text(
                              widget.kind.isSales
                                  ? (language == 'ar'
                                        ? 'أدخل قيمة المصروف قبل الضريبة ونسبة الضريبة لكل سطر.'
                                        : 'Enter each charge before tax and set its own tax rate.')
                                  : l10n.landedCostAllocationHint,
                              style: Theme.of(context).textTheme.bodySmall,
                            ),
                            for (var index = 0; index < _landedCosts.length; index++) ...[
                              const SizedBox(height: 8),
                              Row(
                                children: [
                                  Expanded(
                                    flex: 3,
                                    child: TextField(
                                      textInputAction: TextInputAction.next,
                                      key: ValueKey('landed-cost-description-$index'),
                                      controller: _landedCosts[index].description,
                                      decoration: InputDecoration(
                                        errorText: _landedCosts[index].errors['description'],
                                        errorMaxLines: 3,
                                        labelText: l10n.description,
                                        border: const OutlineInputBorder(),
                                        isDense: true,
                                      ),
                                      onChanged: (_) => setState(() {
                                        _landedCosts[index].errors.remove('description');
                                      }),
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    flex: 2,
                                    child: TextField(
                                      textInputAction: TextInputAction.next,
                                      key: ValueKey('landed-cost-amount-$index'),
                                      controller: _landedCosts[index].amount,
                                      keyboardType: const TextInputType.numberWithOptions(
                                        decimal: true,
                                      ),
                                      decoration: InputDecoration(
                                        errorText: _landedCosts[index].errors['amount'],
                                        errorMaxLines: 3,
                                        labelText: l10n.amount,
                                        border: const OutlineInputBorder(),
                                        isDense: true,
                                      ),
                                      onChanged: (_) => setState(() {
                                        _landedCosts[index].errors.remove('amount');
                                      }),
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    child: TextField(
                                      textInputAction: TextInputAction.next,
                                      key: ValueKey('landed-cost-tax-$index'),
                                      controller: _landedCosts[index].taxRate,
                                      keyboardType: const TextInputType.numberWithOptions(
                                        decimal: true,
                                      ),
                                      decoration: InputDecoration(
                                        errorText: _landedCosts[index].errors['taxRate'],
                                        errorMaxLines: 3,
                                        labelText:
                                            Localizations.localeOf(context).languageCode == 'ar'
                                            ? 'الضريبة %'
                                            : 'Tax %',
                                        border: const OutlineInputBorder(),
                                        isDense: true,
                                      ),
                                      onChanged: (_) => setState(() {
                                        _landedCosts[index].errors.remove('taxRate');
                                      }),
                                    ),
                                  ),
                                  IconButton(
                                    tooltip: l10n.removeLandedCost,
                                    onPressed: () =>
                                        setState(() => _landedCosts.removeAt(index).dispose()),
                                    icon: const Icon(Icons.delete_outline),
                                  ),
                                ],
                              ),
                            ],
                          ],
                          const SizedBox(height: 16),
                          Row(
                            children: [
                              Text(
                                l10n.invoiceLines,
                                style: Theme.of(context).textTheme.titleMedium,
                              ),
                              const Spacer(),
                              // The add control lives in the bar pinned under the
                              // table, where it stays reachable in a long invoice.
                            ],
                          ),
                          const SizedBox(height: 8),
                          _LinesTable(
                            kind: widget.kind,
                            pricesIncludeTax: salesTaxPricing.value ?? false,
                            lines: _lines,
                            items: itemsAsync.value ?? const [],
                            pictures: _itemPictures,
                            costCenters: costCenters,
                            language: language,
                            onChanged: () => setState(() {}),
                            onAdd: () => setState(() => _lines.add(_LineDraft())),
                            onRemove: (index) => setState(() {
                              _lineErrors.clear();
                              _lines.removeAt(index).dispose();
                            }),
                            onPickLocations: _pickLocations,
                            onItemDefaults: _applyItemDefaults,
                            lineErrors: _lineErrors,
                            lineKey: _lineKey,
                            onLineEdited: _clearLineError,
                          ),
                          const SizedBox(height: 16),
                          if (salesTaxPricing.hasValue)
                            _Totals(
                              totals: _totals(pricesIncludeTax: salesTaxPricing.requireValue),
                              isSales: widget.kind.isSales,
                            ),
                        ],
                      ),
                    ),
                  ),
                  // Pinned under the table: in an invoice of forty lines the
                  // operator no longer scrolls back to the top to add the
                  // forty-first. The box and the button stay in view, the
                  // focus returns to the box after every add, and Enter adds.
                  _AddLineBar(
                    controller: _barcode,
                    focusNode: _barcodeFocus,
                    enabled: !_saving && !_loadingExisting,
                    arabic: Localizations.localeOf(context).languageCode == 'ar',
                    addLabel: l10n.addLine,
                    onAdd: () => setState(() => _lines.add(_LineDraft())),
                    onSubmitted: _scanInvoiceBarcode,
                  ),
                ],
              ),
      ),
    );
  }
}
