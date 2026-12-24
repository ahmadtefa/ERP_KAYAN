import 'dart:math' as math;

import 'package:decimal/decimal.dart';
import 'package:flutter/material.dart';

import '../../../../shared/utils/today.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/error/failure.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../../core/text/western_digits.dart';

/// The four things that move a lot, exactly as the server models them.
///
/// Each one is a separate endpoint with its own permission, so the dialog does
/// not decide what an operation means - `BatchesService` does, including FEFO
/// picking, the negative-stock guard and the duplicate-movement guard. The form
/// only collects the values the endpoint requires and shows what came back.
enum BatchOperation {
  receive,
  issue,
  transfer,
  writeOff;

  /// The path segment, and the key the permission is built from.
  String get slug => switch (this) {
    BatchOperation.receive => 'receive',
    BatchOperation.issue => 'issue',
    BatchOperation.transfer => 'transfer',
    BatchOperation.writeOff => 'write-off',
  };

  /// `inventory.batches.writeoff` has no separator in the permission name, so
  /// it cannot simply be derived from [slug].
  String get permission => switch (this) {
    BatchOperation.receive => 'inventory.batches.receive',
    BatchOperation.issue => 'inventory.batches.issue',
    BatchOperation.transfer => 'inventory.batches.transfer',
    BatchOperation.writeOff => 'inventory.batches.writeoff',
  };

  /// Writing off and transferring move a named lot. Receiving creates one, and
  /// issuing may either name a lot or let FEFO choose.
  bool get needsBatch =>
      this == BatchOperation.transfer || this == BatchOperation.writeOff;

  /// Receiving is the only operation that asks for a cost: every other one
  /// consumes a lot whose cost was frozen when it arrived.
  bool get needsCost => this == BatchOperation.receive;
}

/// Issues expired stock only for someone who may.
///
/// The server decides this from the token and overwrites whatever the body
/// says, so this is only used to decide whether the reason box is shown and
/// whether the warning is a warning or an error. The gate itself is server-side.
const expiredIssuePermission = 'inventory.batches.expired.issue';

/// What the operator typed, in the shape the endpoint expects.
///
/// Kept separate from the widget so the mapping can be checked without a
/// rendering pass: the numeric fields arrive as strings from the form, and the
/// server validates them with `@IsNumber`, which rejects a numeric string.
Map<String, dynamic> batchOperationBody({
  required BatchOperation operation,
  required String branchId,
  required String warehouseId,
  required String itemId,
  String? batchId,
  String? toWarehouseId,
  required String quantity,
  String? unitCost,
  String? reason,
  String? batchNumber,
  String? productionDate,
  String? expiryDate,
  String? storageLocationId,
  String? toStorageLocationId,
  List<Json>? locationAllocations,
  String? documentDate,
}) {
  final body = <String, dynamic>{
    'branchId': branchId,
    'itemId': itemId,
    'quantity': num.parse(quantity.trim()),
  };
  switch (operation) {
    case BatchOperation.receive:
      body['warehouseId'] = warehouseId;
      body['unitCost'] = num.parse((unitCost ?? '').trim());
    case BatchOperation.issue:
      body['warehouseId'] = warehouseId;
      if (batchId != null) body['batchId'] = batchId;
    case BatchOperation.transfer:
      body['fromWarehouseId'] = warehouseId;
      body['toWarehouseId'] = toWarehouseId;
      body['batchId'] = batchId;
      if ((storageLocationId ?? '').isNotEmpty) {
        body['fromStorageLocationId'] = storageLocationId;
      }
      if ((toStorageLocationId ?? '').isNotEmpty) {
        body['toStorageLocationId'] = toStorageLocationId;
      }
    case BatchOperation.writeOff:
      body['warehouseId'] = warehouseId;
      body['batchId'] = batchId;
      // The endpoint requires a reason and stores it on the movement, so an
      // empty string is not the same as omitting it.
      body['reason'] = (reason ?? '').trim();
  }
  if (reason != null &&
      (operation == BatchOperation.issue ||
          operation == BatchOperation.transfer)) {
    final trimmed = reason.trim();
    if (trimmed.isNotEmpty) body['reason'] = trimmed;
  }
  if (operation == BatchOperation.receive) {
    if (batchNumber != null && batchNumber.trim().isNotEmpty) {
      body['batchNumber'] = batchNumber.trim();
    }
    if (productionDate != null && productionDate.trim().isNotEmpty) {
      body['productionDate'] = productionDate.trim();
    }
    if (expiryDate != null && expiryDate.trim().isNotEmpty) {
      body['expiryDate'] = expiryDate.trim();
    }
    if (storageLocationId != null && storageLocationId.isNotEmpty) {
      body['storageLocationId'] = storageLocationId;
    }
  }
  if ((operation == BatchOperation.issue ||
          operation == BatchOperation.writeOff) &&
      storageLocationId != null &&
      storageLocationId.isNotEmpty) {
    body['storageLocationId'] = storageLocationId;
  }
  if (operation == BatchOperation.issue &&
      locationAllocations != null &&
      locationAllocations.isNotEmpty) {
    body.remove('storageLocationId');
    body['locationAllocations'] = locationAllocations;
  }
  if (documentDate != null && documentDate.trim().isNotEmpty) {
    body['documentDate'] = documentDate.trim();
  }
  return body;
}

/// Asks for the values one operation needs and posts them.
///
/// Returns true when the server accepted the call, so the caller can refresh.
/// Every failure is shown as the server described it: a permission error, an
/// insufficient balance and a duplicate request must not all read the same.
Future<bool> showBatchOperationDialog(
  BuildContext context, {
  required BatchOperation operation,
  required Json? batch,
  List<Json> items = const [],
  List<Json> warehouses = const [],
  List<Json> locations = const [],
}) async {
  final accepted = await showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (_) => _BatchOperationDialog(
      operation: operation,
      batch: batch,
      items: items,
      warehouses: warehouses,
      locations: locations,
    ),
  );
  return accepted ?? false;
}

class _BatchOperationDialog extends ConsumerStatefulWidget {
  const _BatchOperationDialog({
    required this.operation,
    required this.batch,
    required this.items,
    required this.warehouses,
    required this.locations,
  });

  final BatchOperation operation;
  final Json? batch;
  final List<Json> items;
  final List<Json> warehouses;
  final List<Json> locations;

  @override
  ConsumerState<_BatchOperationDialog> createState() =>
      _BatchOperationDialogState();
}

class _BatchOperationDialogState extends ConsumerState<_BatchOperationDialog> {
  final _form = GlobalKey<FormState>();
  /// One key for this one receipt action. A retry of the same dialog (a dropped connection, a slow
  /// network, more than the short in-memory window) sends the same key, so the server books the
  /// goods once and returns the first answer.
  final String _requestKey =
      'lot-${DateTime.now().microsecondsSinceEpoch}-${math.Random.secure().nextInt(1 << 31)}';
  final _batchNumber = TextEditingController();
  final _quantity = TextEditingController();
  final _unitCost = TextEditingController();
  final _reason = TextEditingController();
  final _productionDate = TextEditingController();
  final _expiryDate = TextEditingController();

  String? _itemId;
  String? _warehouseId;
  String? _toWarehouseId;
  String? _locationId;
  String? _toLocationId;
  bool _busy = false;
  bool _uncertain = false;
  bool _splitSources = false;
  final _sourceAmounts = <String, TextEditingController>{};
  String? _sourceError;
  final _fieldErrors = <String, String>{};
  void _clearField(String key) {
    if (_fieldErrors.remove(key) != null) setState(() {});
  }

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';
  String _label(String ar, String en) => _arabic ? ar : en;

  @override
  void initState() {
    super.initState();
    final batch = widget.batch;
    if (batch != null) {
      // The lot already answers three of the questions, so the operator is not
      // asked to retype an id that is visible on the row.
      _itemId = text(batch, 'itemId');
      _warehouseId = text(batch, 'warehouseId');
      _locationId = asString(batch['storageLocationId']);
      final remaining = asNum(batch['remainingQuantity']);
      if (remaining != null && remaining > 0) {
        _quantity.text = _trimZeros(remaining.toString());
      }
    } else {
      _itemId = widget.items.isEmpty ? null : text(widget.items.first, 'id');
      _warehouseId = widget.warehouses.isEmpty
          ? null
          : text(widget.warehouses.first, 'id');
    }
    if (widget.items.length == 1) _itemId = text(widget.items.first, 'id');
  }

  @override
  void dispose() {
    for (final controller in _sourceAmounts.values) {
      controller.dispose();
    }
    _batchNumber.dispose();
    _quantity.dispose();
    _unitCost.dispose();
    _reason.dispose();
    _productionDate.dispose();
    _expiryDate.dispose();
    super.dispose();
  }

  static String _trimZeros(String value) {
    if (!value.contains('.')) return value;
    final trimmed = value.replaceFirst(RegExp(r'0+$'), '');
    return trimmed.endsWith('.')
        ? trimmed.substring(0, trimmed.length - 1)
        : trimmed;
  }

  String? _required(String? value) {
    if ((value ?? '').trim().isEmpty) return _label('مطلوب', 'Required');
    return null;
  }

  String? _number(String? raw, {bool allowZero = false}) {
    final value = (raw ?? '').trim();
    if (!RegExp(r'^\d+(?:\.\d{1,4})?$').hasMatch(value)) {
      return _label('رقم غير صالح', 'Invalid number');
    }
    final parsed = num.tryParse(value);
    if (parsed == null) return _label('رقم غير صالح', 'Invalid number');
    if (!allowZero && parsed <= 0) {
      return _label('يجب أن يكون أكبر من صفر', 'Must be greater than zero');
    }
    return null;
  }

  /// A date the server accepts: it stores `@db.Date`, so a full timestamp is
  /// not what it expects and a mistyped month must be caught here rather than
  /// returned as a 400 after the operator has filled the whole form.
  String? _date(String? value, {bool required = false}) {
    final raw = (value ?? '').trim();
    if (raw.isEmpty) return required ? _label('مطلوب', 'Required') : null;
    if (!RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(raw)) {
      return _label('الصيغة YYYY-MM-DD', 'Format YYYY-MM-DD');
    }
    final parsed = DateTime.tryParse(raw);
    if (parsed == null || parsed.toIso8601String().substring(0, 10) != raw) {
      return _label('تاريخ غير صالح', 'Invalid date');
    }
    return null;
  }

  Future<void> _submit() async {
    if (_busy || _uncertain || !(_form.currentState?.validate() ?? false)) {
      return;
    }
    final user = ref.read(currentUserProvider);
    final branchId =
        user?.branchId ?? text(widget.batch ?? const {}, 'branchId');
    if (branchId.isEmpty) {
      _fail(_label('لا يوجد فرع للمستخدم', 'The user has no branch'));
      return;
    }
    final operation = widget.operation;
    if (operation.needsBatch && (widget.batch == null || _itemId == null)) {
      _fail(_label('اختر دفعة أولًا', 'Choose a lot first'));
      return;
    }
    // A lot always names its item and warehouse; a form opened without either
    // would otherwise post empty strings that the endpoint rejects as a 400.
    if ((_itemId ?? '').isEmpty || (_warehouseId ?? '').isEmpty) {
      _fail(_label('اختر الصنف والمخزن', 'Choose the item and warehouse'));
      return;
    }
    if (operation == BatchOperation.transfer &&
        (_toWarehouseId == null || _toWarehouseId == _warehouseId)) {
      setState(
        () => _fieldErrors['toWarehouseId'] = _label(
          'اختر مخزنًا مختلفًا للتحويل',
          'Choose a different destination warehouse',
        ),
      );
      return;
    }
    List<Json>? allocations;
    if (operation == BatchOperation.issue && _splitSources) {
      allocations = [];
      var sum = Decimal.zero;
      for (final entry in _sourceAmounts.entries) {
        final raw = entry.value.text.trim();
        if (raw.isEmpty) continue;
        if (_number(raw) != null) {
          setState(
            () => _sourceError = _label(
              'أدخل كمية أكبر من صفر حتى ٤ أرقام عشرية لكل موقع أو اتركه فارغًا.',
              'Enter a positive quantity with up to 4 decimals for each source, or leave it blank.',
            ),
          );
          return;
        }
        sum += Decimal.parse(raw);
        allocations.add({
          'storageLocationId': entry.key,
          'quantity': num.parse(raw),
        });
      }
      if (allocations.isEmpty || sum != Decimal.parse(_quantity.text.trim())) {
        setState(
          () => _sourceError = _label(
            'مجموع كميات المواقع يجب أن يساوي كمية الصرف. عدّل التوزيع ثم أعد المحاولة؛ بياناتك محفوظة.',
            'Source quantities must add up to the issued quantity. Adjust the split and retry; your entries are kept.',
          ),
        );
        return;
      }
    }
    final Map<String, dynamic> body;
    try {
      body = batchOperationBody(
        operation: operation,
        branchId: branchId,
        warehouseId: _warehouseId ?? '',
        itemId: _itemId ?? '',
        batchId: operation == BatchOperation.issue
            ? (widget.batch == null ? null : text(widget.batch!, 'id'))
            : text(widget.batch ?? const {}, 'id').isEmpty
            ? null
            : text(widget.batch!, 'id'),
        toWarehouseId: _toWarehouseId,
        toStorageLocationId: _toLocationId,
        quantity: _quantity.text,
        unitCost: _unitCost.text,
        reason: _reason.text,
        batchNumber: _batchNumber.text,
        productionDate: _productionDate.text,
        expiryDate: _expiryDate.text,
        storageLocationId: _splitSources ? null : _locationId,
        locationAllocations: allocations,
      );
    } on FormatException {
      _fail(_label('رقم غير صالح', 'Invalid number'));
      return;
    }
    if (operation == BatchOperation.receive) body['requestKey'] = _requestKey;
    setState(() => _busy = true);
    try {
      await ref
          .read(apiClientProvider)
          .post('/inventory/batches/${operation.slug}', body: body);
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      if ((operation == BatchOperation.issue ||
              operation == BatchOperation.writeOff ||
              operation == BatchOperation.transfer) &&
          !(error is ApiFailure &&
              error.statusCode != null &&
              error.statusCode! >= 400 &&
              error.statusCode! < 500) &&
          error is! PermissionFailure &&
          error is! AuthFailure &&
          error is! SessionExpiredFailure) {
        setState(() => _uncertain = true);
        _fail(
          _label(
            'تعذر التأكد هل تمت الحركة. بياناتك محفوظة ولن نرسلها مرة ثانية. أغلق النافذة وحدّث الأرصدة وراجع الحركة قبل أي محاولة جديدة.',
            'Could not confirm whether the stock movement completed. Your entries are kept and will not be submitted again. Close this form, refresh balances and check movements before any new attempt.',
          ),
        );
        return;
      }
      if (error is ApiFailure &&
          const {400, 422}.contains(error.statusCode) &&
          error.fieldErrors.isNotEmpty) {
        final rest = <String>[];
        setState(() {
          _fieldErrors.clear();
          error.fieldErrors.forEach((key, message) {
            final field = key == 'fromWarehouseId' ? 'warehouseId' : key;
            if (const {
              'itemId',
              'warehouseId',
              'toWarehouseId',
              'quantity',
              'unitCost',
              'productionDate',
              'expiryDate',
              'storageLocationId',
              'reason',
            }.contains(field)) {
              _fieldErrors[field] = message;
            } else {
              rest.add(message);
            }
          });
        });
        if (rest.isNotEmpty) _fail(rest.join('\n'));
        return;
      }
      // Refusals go through the reviewed templates (what happened and how to fix
      // it, in the user's language) like every other screen; the server's raw
      // bilingual sentence is never shown.
      if (!mounted) return;
      showAppError(context, error);
    }
  }

  void _fail(String message) {
    if (!mounted) return;
    showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        content: Text(message),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: Text(context.l10n.okAction),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final operation = widget.operation;
    final user = ref.watch(currentUserProvider);
    final mayIssueExpired = user?.can(expiredIssuePermission) ?? false;
    final expiry = asString(widget.batch?['expiryDate']);
    final days = asNum(widget.batch?['daysToExpiry']);
    final expired = days != null && days < 0;

    return AlertDialog(
      title: Text(switch (operation) {
        BatchOperation.receive => _label('استلام دفعة', 'Receive a batch'),
        BatchOperation.issue => _label('صرف من دفعة', 'Issue from a batch'),
        BatchOperation.transfer => _label('تحويل دفعة', 'Transfer a batch'),
        BatchOperation.writeOff => _label('شطب دفعة', 'Write off a batch'),
      }),
      content: SizedBox(
        width: 460,
        child: Form(
          key: _form,
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (widget.batch != null)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Align(
                      alignment: AlignmentDirectional.centerStart,
                      child: Text(
                        '${text(widget.batch!, 'batchNumber')} • '
                        '${formatQuantity(asString(widget.batch!['remainingQuantity']))}'
                        '${expiry != null && expiry.isNotEmpty ? ' • ${expiry.split('T').first}' : ''}',
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ),
                  ),
                if (expired && operation == BatchOperation.issue)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Text(
                      mayIssueExpired
                          ? _label(
                              'هذه الدفعة منتهية. الصرف مسموح بصلاحيتك، وسيُسجَّل السبب.',
                              'This lot has expired. Your permission allows the '
                                  'issue and the reason will be recorded.',
                            )
                          : _label(
                              'هذه الدفعة منتهية ولا تملك صلاحية صرف المنتهي.',
                              'This lot has expired and you may not issue '
                                  'expired stock.',
                            ),
                      style: Theme.of(context).textTheme.bodySmall?.copyWith(
                        // Both branches are a warning colour, but they are not
                        // the same message: one says the issue is allowed and
                        // the reason will be recorded, the other says it is
                        // not. Keeping the error tone on both is deliberate -
                        // an expired lot is never ordinary stock.
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ),
                if (operation == BatchOperation.receive)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: TextFormField(
                      controller: _batchNumber,
                      forceErrorText: _fieldErrors['batchNumber'],
                      onChanged: (_) => _clearField('batchNumber'),
                      decoration: InputDecoration(
                        labelText: _label('رقم الدفعة', 'Batch number'),
                      ),
                      validator: (value) {
                        final item = widget.items
                            .where((row) => text(row, 'id') == _itemId)
                            .firstOrNull;
                        return item?['requiresBatch'] == true
                            ? _required(value)
                            : null;
                      },
                    ),
                  ),
                // The item is fixed whenever the dialog was opened from a row,
                // because a lot belongs to exactly one item.
                if (widget.batch == null)
                  DropdownButtonFormField<String>(
                    initialValue: _itemId,
                    isExpanded: true,
                    decoration: InputDecoration(
                      labelText: _label('الصنف', 'Item'),
                      errorText: _fieldErrors['itemId'],
                    ),
                    items: [
                      for (final row in widget.items)
                        DropdownMenuItem(
                          value: text(row, 'id'),
                          child: Text(
                            '${text(row, 'code')} • ${_itemName(row)}',
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                    ],
                    onChanged: (value) => setState(() {
                      _fieldErrors.remove('itemId');
                      _itemId = value;
                    }),
                    validator: _required,
                  ),
                if (widget.batch == null &&
                    operation != BatchOperation.transfer)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: _warehouseField(
                      label: _label('المخزن', 'Warehouse'),
                      value: _warehouseId,
                      fieldKey: 'warehouseId',
                      // Switching warehouse must drop the shelf: the one that
                      // was chosen belongs to the old warehouse and the server
                      // would refuse it.
                      onChanged: (value) => setState(() {
                        _warehouseId = value;
                        _locationId = null;
                        for (final c in _sourceAmounts.values) {
                          c.clear();
                        }
                      }),
                    ),
                  ),
                if (operation == BatchOperation.transfer) ...[
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: _warehouseField(
                      enabled: false,
                      label: _label('من مخزن', 'From warehouse'),
                      value: _warehouseId,
                      fieldKey: 'warehouseId',
                      onChanged: (value) => setState(() {
                        _warehouseId = value;
                        _locationId = null;
                      }),
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: _warehouseField(
                      label: _label('إلى مخزن', 'To warehouse'),
                      value: _toWarehouseId,
                      fieldKey: 'toWarehouseId',
                      onChanged: (value) => setState(() {
                        _toWarehouseId = value;
                        _toLocationId = null;
                      }),
                    ),
                  ),
                ],
                Padding(
                  padding: const EdgeInsets.only(top: 12),
                  child: TextFormField(
                    controller: _quantity,
                    forceErrorText: _fieldErrors['quantity'],
                    onChanged: (_) => _clearField('quantity'),
                    decoration: InputDecoration(
                      labelText: _label('الكمية', 'Quantity'),
                    ),
                    inputFormatters: const [WesternDigitsFormatter()],
                    keyboardType: const TextInputType.numberWithOptions(
                      decimal: true,
                    ),
                    validator: _number,
                  ),
                ),
                if (operation.needsCost)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: TextFormField(
                      controller: _unitCost,
                      forceErrorText: _fieldErrors['unitCost'],
                      onChanged: (_) => _clearField('unitCost'),
                      decoration: InputDecoration(
                        labelText: _label('تكلفة الوحدة', 'Unit cost'),
                      ),
                      inputFormatters: const [WesternDigitsFormatter()],
                      keyboardType: const TextInputType.numberWithOptions(
                        decimal: true,
                      ),
                      // A zero cost is legitimate (a free sample, a donated
                      // pallet), so this one accepts zero.
                      validator: (value) => _number(value, allowZero: true),
                    ),
                  ),
                if (operation == BatchOperation.receive) ...[
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: TextFormField(
                      controller: _productionDate,
                      forceErrorText: _fieldErrors['productionDate'],
                      onChanged: (_) => _clearField('productionDate'),
                      decoration: InputDecoration(
                        labelText: _label(
                          'تاريخ الإنتاج (اختياري)',
                          'Production date (optional)',
                        ),
                        hintText: 'YYYY-MM-DD',
                        suffixIcon: IconButton(
                          tooltip: _label('اختر من التقويم', 'Pick from the calendar'),
                          icon: const Icon(Icons.event_outlined, size: 18),
                          onPressed: () async {
                            final picked = await pickIsoDate(context, current: _productionDate.text);
                            if (picked == null) return;
                            setState(() => _productionDate.text = picked);
                            _clearField('productionDate');
                          },
                        ),
                      ),
                      keyboardType: TextInputType.datetime,
                      validator: _date,
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: TextFormField(
                      controller: _expiryDate,
                      forceErrorText: _fieldErrors['expiryDate'],
                      onChanged: (_) => _clearField('expiryDate'),
                      decoration: InputDecoration(
                        labelText: _label(
                          'تاريخ الانتهاء (اختياري)',
                          'Expiry date (optional)',
                        ),
                        hintText: 'YYYY-MM-DD',
                        suffixIcon: IconButton(
                          tooltip: _label('اختر من التقويم', 'Pick from the calendar'),
                          icon: const Icon(Icons.event_outlined, size: 18),
                          onPressed: () async {
                            final picked = await pickIsoDate(context, current: _expiryDate.text);
                            if (picked == null) return;
                            setState(() => _expiryDate.text = picked);
                            _clearField('expiryDate');
                          },
                        ),
                      ),
                      keyboardType: TextInputType.datetime,
                      validator: _date,
                    ),
                  ),
                ],
                if (operation == BatchOperation.transfer &&
                    _toWarehouseId != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: _transferTargetField(_toWarehouseId!),
                  ),
                if ((operation == BatchOperation.receive ||
                        (operation == BatchOperation.issue ||
                            operation == BatchOperation.writeOff ||
                            operation == BatchOperation.transfer)) &&
                    _warehouseId != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: _shelfField(_warehouseId!),
                  ),
                if (operation == BatchOperation.writeOff ||
                    operation == BatchOperation.transfer ||
                    operation == BatchOperation.issue)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: TextFormField(
                      controller: _reason,
                      forceErrorText: _fieldErrors['reason'],
                      onChanged: (_) => _clearField('reason'),
                      decoration: InputDecoration(
                        labelText: operation == BatchOperation.writeOff
                            ? _label('السبب', 'Reason')
                            : _label('السبب (اختياري)', 'Reason (optional)'),
                      ),
                      maxLines: 2,
                      validator: operation == BatchOperation.writeOff
                          ? _required
                          : null,
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: _busy ? null : () => Navigator.of(context).pop(false),
          child: Text(context.l10n.cancel),
        ),
        FilledButton(
          onPressed: _busy || _uncertain ? null : _submit,
          child: _busy
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              : Text(switch (operation) {
                  BatchOperation.receive => _label('استلام', 'Receive'),
                  BatchOperation.issue => _label('صرف', 'Issue'),
                  BatchOperation.transfer => _label('تحويل', 'Transfer'),
                  BatchOperation.writeOff => _label('شطب', 'Write off'),
                }),
        ),
      ],
    );
  }

  /// The shelves of the selected warehouse, read from the server.
  ///
  /// A shelf from another warehouse would be refused on receipt, so the list is
  /// narrowed to the one the goods go into. The prefetched `widget.locations`
  /// is used as the first answer and the narrowed query replaces it.
  Widget _shelfField(String warehouseId) {
    final prefetched = widget.locations
        .where(
          (row) =>
              asString(row['warehouseId']) == null ||
              asString(row['warehouseId']) == warehouseId,
        )
        .toList(growable: false);
    return Consumer(
      builder: (context, ref, _) {
        final shelves = ref.watch(batchShelvesOfProvider(warehouseId));
        final rows = (shelves.value ?? prefetched)
            .where(
              (row) =>
                  (widget.operation != BatchOperation.receive &&
                      widget.operation != BatchOperation.transfer) ||
                  row['isActive'] != false,
            )
            .toList(growable: false);
        final sourceRequired =
            (widget.operation == BatchOperation.issue ||
                widget.operation == BatchOperation.writeOff ||
                widget.operation == BatchOperation.transfer) &&
            (listOf(widget.batch?['locations']).isNotEmpty ||
                asString(widget.batch?['storageLocationId']) != null);
        final dropdown = DropdownButtonFormField<String>(
          key: ValueKey('source-$warehouseId-${_locationId ?? "none"}'),
          initialValue: rows.any((row) => text(row, 'id') == _locationId)
              ? _locationId
              : null,
          isExpanded: true,
          decoration: InputDecoration(
            labelText: sourceRequired
                ? _label('موقع الصرف', 'Source location')
                : _label(
                    'موقع التخزين (اختياري)',
                    'Storage location (optional)',
                  ),
            errorText: _fieldErrors['storageLocationId'],
            errorMaxLines: 3,
            helperText: shelves.isLoading
                ? _label('جارٍ تحميل المواقع...', 'Loading locations...')
                : shelves.hasError
                ? _label(
                    'تعذر تحميل المواقع. اضغط لإعادة المحاولة.',
                    'Could not load locations. Tap refresh to retry.',
                  )
                : rows.isEmpty
                ? _label(
                    'لا توجد مواقع في هذا المخزن. أنشئ موقعًا ثم حدّث القائمة.',
                    'No locations in this warehouse. Create one, then refresh.',
                  )
                : null,
            helperMaxLines: 2,
            suffixIcon: IconButton(
              tooltip: _label(
                'تحديث مواقع التخزين',
                'Refresh storage locations',
              ),
              onPressed: () =>
                  ref.invalidate(batchShelvesOfProvider(warehouseId)),
              icon: const Icon(Icons.refresh),
            ),
          ),
          validator: (value) => sourceRequired && (value ?? '').isEmpty
              ? _label(
                  'اختر الموقع الفعلي الذي تخرج منه البضاعة. التحويل والشطب من موقع واحد في كل عملية.',
                  'Choose the physical source location. Transfer and write-off use one source per operation.',
                )
              : null,
          items: [
            for (final row in rows)
              DropdownMenuItem(
                value: text(row, 'id'),
                child: Text(
                  '${text(row, 'code')} • ${_locationName(row)}',
                  overflow: TextOverflow.ellipsis,
                ),
              ),
          ],
          onChanged: (value) => setState(() {
            _fieldErrors.remove('storageLocationId');
            _locationId = value;
          }),
        );
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (widget.operation == BatchOperation.issue)
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(
                  _label(
                    'توزيع الكمية على مواقع',
                    'Split quantity across locations',
                  ),
                ),
                value: _splitSources,
                onChanged: _busy
                    ? null
                    : (v) => setState(() {
                        _splitSources = v;
                        _sourceError = null;
                      }),
              ),
            if (!_splitSources) dropdown,
            if (_splitSources) ...[
              Text(
                _label(
                  'أدخل كمية الصرف من كل موقع بوحدة الصنف الأساسية. يتم صرف التوزيع كله معًا أو لا شيء.',
                  'Enter the issue quantity from each source in base units. All sources commit together or none do.',
                ),
              ),
              for (final row in rows)
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: TextFormField(
                    key: ValueKey('issue-source-${text(row, 'id')}'),
                    controller: _sourceAmounts.putIfAbsent(
                      text(row, 'id'),
                      () => TextEditingController(),
                    ),
                    inputFormatters: const [WesternDigitsFormatter()],
                    keyboardType: const TextInputType.numberWithOptions(
                      decimal: true,
                    ),
                    decoration: InputDecoration(
                      labelText: '${text(row, 'code')} • ${_locationName(row)}',
                      helperText: _label(
                        'كمية الصرف من هذا الموقع',
                        'Quantity to issue from this source',
                      ),
                    ),
                    onChanged: (_) => setState(() => _sourceError = null),
                  ),
                ),
              if (shelves.hasError || rows.isEmpty)
                TextButton.icon(
                  onPressed: () =>
                      ref.invalidate(batchShelvesOfProvider(warehouseId)),
                  icon: const Icon(Icons.refresh),
                  label: Text(
                    _label('حدّث مواقع التخزين', 'Refresh storage locations'),
                  ),
                ),
              if (_sourceError != null)
                Text(
                  _sourceError!,
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
            ],
            if (widget.operation == BatchOperation.writeOff)
              Text(
                _label(
                  'الشطب من موقع واحد في كل عملية. الشطب الموزع دفعة واحدة غير متاح بعد.',
                  'Write-off uses one source per operation. Atomic split write-off is not available yet.',
                ),
              ),
          ],
        );
      },
    );
  }

  Widget _transferTargetField(String warehouseId) {
    final shelves = ref.watch(batchShelvesOfProvider(warehouseId));
    final rows = (shelves.value ?? widget.locations)
        .where(
          (row) =>
              text(row, 'warehouseId') == warehouseId &&
              row['isActive'] != false,
        )
        .toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        DropdownButtonFormField<String>(
          key: ValueKey('target-$warehouseId-${_toLocationId ?? "none"}'),
          initialValue: rows.any((row) => text(row, 'id') == _toLocationId)
              ? _toLocationId
              : null,
          isExpanded: true,
          decoration: InputDecoration(
            labelText: _label(
              'موقع الاستلام (اختياري)',
              'Destination location (optional)',
            ),
            helperText: shelves.hasError
                ? _label(
                    'تعذر تحميل المواقع. حدّث القائمة.',
                    'Could not load locations. Refresh to retry.',
                  )
                : _label(
                    'اتركه فارغًا للاستلام بدون موقع محدد.',
                    'Leave empty to receive as unlocated stock.',
                  ),
            helperMaxLines: 2,
            suffixIcon: IconButton(
              tooltip: _label(
                'تحديث مواقع التخزين',
                'Refresh storage locations',
              ),
              onPressed: () =>
                  ref.invalidate(batchShelvesOfProvider(warehouseId)),
              icon: const Icon(Icons.refresh),
            ),
          ),
          items: [
            for (final row in rows)
              DropdownMenuItem(
                value: text(row, 'id'),
                child: Text(
                  '${text(row, 'code')} • ${_locationName(row)}',
                  overflow: TextOverflow.ellipsis,
                ),
              ),
          ],
          onChanged: (value) => setState(() => _toLocationId = value),
        ),
        if (_toLocationId != null)
          TextButton(
            onPressed: () => setState(() => _toLocationId = null),
            child: Text(
              _label('مسح موقع الاستلام', 'Clear destination location'),
            ),
          ),
        Text(
          _label(
            'التحويل من موقع واحد في كل عملية. كرر العملية لنقل كميات من مواقع أخرى.',
            'Transfer uses one source per operation. Repeat to move quantities from other sources.',
          ),
        ),
      ],
    );
  }

  Widget _warehouseField({
    bool enabled = true,
    required String label,
    required String? value,
    required String fieldKey,
    required ValueChanged<String?> onChanged,
  }) {
    return DropdownButtonFormField<String>(
      initialValue: widget.warehouses.any((row) => text(row, 'id') == value)
          ? value
          : null,
      isExpanded: true,
      decoration: InputDecoration(
        labelText: label,
        errorText: _fieldErrors[fieldKey],
      ),
      items: [
        for (final row in widget.warehouses)
          DropdownMenuItem(
            value: text(row, 'id'),
            child: Text(
              '${text(row, 'code')} • ${_arabic ? text(row, 'nameAr') : text(row, 'nameEn')}',
              overflow: TextOverflow.ellipsis,
            ),
          ),
      ],
      onChanged: !enabled
          ? null
          : (value) {
              _clearField(fieldKey);
              if (fieldKey == 'warehouseId') _clearField('toWarehouseId');
              onChanged(value);
            },
      validator: _required,
    );
  }

  String _itemName(Json row) =>
      _arabic ? text(row, 'nameAr') : text(row, 'nameEn');
  String _locationName(Json row) =>
      _arabic ? text(row, 'nameAr') : text(row, 'nameEn');
}

/// The warehouses and shelves the forms offer.
///
/// Both are read through the resources the rest of the app already uses, so a
/// grant decision made on the server is not second-guessed here.
final batchOperationWarehousesProvider = FutureProvider<List<Json>>((
  ref,
) async {
  final user = ref.watch(currentUserProvider);
  if (user?.branchId == null) return const [];
  return ref
      .read(apiClientProvider)
      .getList('/inventory/warehouses', query: {'branchId': user!.branchId});
});

/// A first guess at the shelves, before a warehouse is known.
///
/// The dialog does not trust this list for receiving: `_shelfField` narrows it
/// to the chosen warehouse through [batchShelvesOfProvider], because a shelf
/// from another warehouse is refused on receipt. This one only fills the list
/// until that answer arrives, and for issuing out of a lot that already names
/// its shelf.
final batchOperationLocationsProvider = FutureProvider<List<Json>>((ref) async {
  return ref.read(apiClientProvider).getList('/inventory/locations');
});

/// The shelves of one warehouse.
///
/// Receiving validates that the shelf belongs to the warehouse it is put into,
/// so offering every shelf in the company would let the operator pick one the
/// server then rejects - after they have filled the form. Asking the server for
/// that warehouse's shelves means the list cannot offer an invalid choice.
final batchShelvesOfProvider = FutureProvider.family<List<Json>, String>((
  ref,
  warehouseId,
) async {
  if (warehouseId.isEmpty) return const [];
  return ref
      .read(apiClientProvider)
      .getList('/inventory/locations', query: {'warehouseId': warehouseId});
});
