import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/form_sheet.dart';
import '../../../../shared/widgets/records_table.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../accounting/presentation/screens/journal_entries_screen.dart';
import '../../../dashboard/presentation/providers/dashboard_providers.dart';
import '../../../operations/ops_auto_create.dart';
import '../providers/stock_providers.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/providers/resource_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../../../../core/text/search_text.dart';

/// Goods destroyed, spoiled, stolen or expired - a loss with its own number.
///
/// A write-off is not a separate table: it is a stock document of kind
/// WRITE_OFF, moving through the same document engine as every other stock
/// document - created, approved by somebody other than its creator, then
/// posted. This screen shows that one kind and the two steps that finish it;
/// the rest of the engine is left exactly as it is.
///
/// The list is narrowed server-side by branch and by warehouse grant, so the
/// filter below can only hide rows, never reveal them.
final writeOffsProvider = AsyncNotifierProvider<WriteOffsController, List<Json>>(
  WriteOffsController.new,
);

class WriteOffsController extends JsonListController {
  @override
  String get resourcePath => '/inventory/stock-documents';

  /// `kind` is the server's own filter, so the list cannot drift from what the
  /// detail screen says the document is.
  @override
  Map<String, dynamic> get resourceQuery => const {'kind': 'WRITE_OFF'};
}

class WriteOffsScreen extends ConsumerStatefulWidget {
  const WriteOffsScreen({super.key});

  @override
  ConsumerState<WriteOffsScreen> createState() => _WriteOffsScreenState();
}

class _WriteOffsScreenState extends ConsumerState<WriteOffsScreen> {
  String _query = '';

  @override
  void initState() {
    super.initState();
    opsRunAutoCreate(this, _create);
  }

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';

  /// The server lowercases both, so the labels map from lowercase.
  String _statusLabel(String status) {
    final arabic = _arabic;
    return switch (status) {
      'draft' => arabic ? 'مسودة' : 'Draft',
      'posted' => arabic ? 'مُرحَّل' : 'Posted',
      'reversed' => arabic ? 'معكوس' : 'Reversed',
      _ => status,
    };
  }

  AppTone _statusTone(String status) {
    return switch (status) {
      'posted' => AppTone.success,
      'reversed' => AppTone.danger,
      _ => AppTone.neutral,
    };
  }

  String _warehouseName(Json row) {
    // The server stores a write-off's warehouse in toWarehouse (fromWarehouse stays empty).
    final warehouse = row['toWarehouse'] ?? row['fromWarehouse'];
    if (warehouse is! Map) return '';
    final json = Map<String, dynamic>.from(warehouse);
    return localizedRecordName(json, arabic: _arabic);
  }

  /// A draft that somebody has signed is waiting only for posting. The summary
  /// carries the approval stamp, so the two states are told apart here rather
  /// than assumed from the status alone.
  bool _isApprovedDraft(Json row) =>
      text(row, 'status') == 'draft' && row['approvedAt'] != null;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final async = ref.watch(writeOffsProvider);
    final user = ref.watch(currentUserProvider);
    final canApprove = user?.can('inventory.writeoff.approve') ?? false;
    final canPost = user?.can('inventory.writeoff.post') ?? false;
    // The server records a write-off under inventory.writeoff.create and
    // refuses a warehouse the caller may not issue from.
    final canCreate = user?.can('inventory.writeoff.create') ?? false;

    return ModuleScaffold(
      title: _arabic ? 'إعدام المخزون التالف' : 'Stock write-offs',
      eyebrow: _arabic ? 'المخزون' : 'Inventory',
      trailing: Wrap(
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          if (canCreate)
            FilledButton.icon(
              onPressed: _create,
              icon: const Icon(Icons.add, size: 18),
              label: Text(_arabic ? 'إعدام جديد' : 'New write-off'),
            ),
          SearchField(
            hint: _arabic ? 'بحث في الإعدام' : 'Search write-offs',
            onChanged: (value) => setState(() => _query = value.trim()),
          ),
          IconButton(
            tooltip: _arabic ? 'تحديث' : 'Refresh',
            icon: const Icon(Icons.refresh),
            onPressed: async.isLoading ? null : () => ref.read(writeOffsProvider.notifier).reload(),
          ),
        ],
      ),
      body: AsyncStateView<List<Json>>(
        value: async,
        onRetry: () => ref.read(writeOffsProvider.notifier).reload(),
        isEmpty: (rows) => _visible(rows).isEmpty,
        emptyMessage: _arabic
            ? (canCreate
                  ? 'لا توجد عمليات إعدام. اضغط «إعدام جديد» لتسجيل واحدة.'
                  : 'لا توجد عمليات إعدام.')
            : (canCreate
                  ? 'No write-offs yet. Use "New write-off" to record one.'
                  : 'No write-offs.'),
        data: (rows) => RecordsTable(
          rows: _visible(rows),
          columns: [
            ColumnSpec(
              _arabic ? 'الرقم' : 'Number',
              value: (r) => text(r, 'documentNumber'),
              emphasise: true,
            ),
            ColumnSpec(
              _arabic ? 'التاريخ' : 'Date',
              value: (r) => text(r, 'documentDate'),
            ),
            ColumnSpec(
              _arabic ? 'المخزن' : 'Warehouse',
              value: _warehouseName,
            ),
            ColumnSpec(
              _arabic ? 'الكمية' : 'Quantity',
              numeric: true,
              value: (r) => formatQuantity(asString(r['totalQuantity'])),
            ),
            ColumnSpec(
              _arabic ? 'السبب' : 'Reason',
              value: (r) => text(r, 'reason'),
            ),
            ColumnSpec(
              _arabic ? 'أنشأه' : 'Raised by',
              value: (r) => text(r, 'createdByName'),
            ),
            ColumnSpec(
              _arabic ? 'اعتمده' : 'Approved by',
              value: (r) => text(r, 'approvedByName'),
            ),
            ColumnSpec(
              l10n.status,
              value: (r) => _isApprovedDraft(r)
                  ? (_arabic ? 'بانتظار الترحيل' : 'Awaiting posting')
                  : _statusLabel(text(r, 'status')),
              tone: (r) => _isApprovedDraft(r)
                  ? AppTone.warning
                  : _statusTone(text(r, 'status')),
            ),
          ],
          actions: (row) => _actions(row, canApprove, canPost),
        ),
      ),
    );
  }

  /// Approving and posting are separate grants, and the engine refuses both
  /// for the person who raised the document.
  List<Widget> _actions(Json row, bool canApprove, bool canPost) {
    final status = text(row, 'status');
    final raisedByMe =
        text(row, 'createdById') == ref.read(currentUserProvider)?.id;
    final actions = <Widget>[];

    if (canApprove && status == 'draft' && !_isApprovedDraft(row)) {
      if (raisedByMe) {
        actions.add(
          Tooltip(
            message: _arabic
                ? 'رفعت هذا المستند، فلا يمكنك اعتماده'
                : 'You raised this document, so you cannot approve it',
            child: const IconButton(
              icon: Icon(Icons.verified_outlined),
              onPressed: null,
            ),
          ),
        );
      } else {
        actions.add(
          IconButton(
            tooltip: _arabic ? 'اعتماد' : 'Approve',
            icon: const Icon(Icons.verified_outlined),
            onPressed: () => _approve(row),
          ),
        );
      }
    }

    if (canPost && _isApprovedDraft(row) && raisedByMe) {
      actions.add(
        Tooltip(
          message: _arabic
              ? 'رفعت هذا المستند، فلا يمكنك ترحيله'
              : 'You raised this document, so you cannot post it',
          child: const IconButton(
            icon: Icon(Icons.play_arrow_outlined),
            onPressed: null,
          ),
        ),
      );
    } else if (canPost && _isApprovedDraft(row)) {
      actions.add(
        IconButton(
          tooltip: _arabic ? 'ترحيل' : 'Post',
          icon: const Icon(Icons.play_arrow_outlined),
          onPressed: () => _post(row),
        ),
      );
    }

    // A draft that was recorded by mistake can be dropped by its author or an approver.
    if (status == 'draft' && (raisedByMe || canApprove)) {
      actions.add(
        IconButton(
          tooltip: _arabic ? 'حذف المسودة' : 'Discard draft',
          icon: const Icon(Icons.delete_outline),
          onPressed: () => _discard(row),
        ),
      );
    }

    return actions;
  }

  bool _acting = false;

  Future<void> _discard(Json row) async {
    if (_acting) return;
    final confirmed = await confirmAction(
      context,
      title: _arabic ? 'حذف مسودة الإعدام' : 'Discard the draft',
      message: _arabic
          ? 'ستُحذف مسودة «${text(row, 'documentNumber')}» ولا تتحرك الأرصدة. يبقى رقمها مستخدمًا في السجل.'
          : 'Draft "${text(row, 'documentNumber')}" will be discarded and no stock moves. Its number stays used in the audit trail.',
      confirmLabel: _arabic ? 'حذف' : 'Discard',
    );
    if (!confirmed || !mounted) return;
    _acting = true;
    try {
      // The version this screen loaded: the server refuses the delete if someone edited the draft
      // since, and says so, instead of deleting their work.
      final version = row['editVersion']?.toString();
      final query = version != null && RegExp(r'^\d+$').hasMatch(version)
          ? '?expectedVersion=$version'
          : '';
      await ref
          .read(apiClientProvider)
          .delete('/inventory/stock-documents/${text(row, 'id')}/draft$query');
      if (mounted) showMessage(context, _arabic ? 'تم' : 'Done');
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
    } finally {
      _acting = false;
      if (mounted) await ref.read(writeOffsProvider.notifier).refreshQuietly();
    }
  }

  Future<void> _approve(Json row) async {
    if (_acting) return;
    final confirmed = await confirmAction(
      context,
      title: _arabic ? 'اعتماد الإعدام' : 'Approve the write-off',
      message: _arabic
          ? 'سيُعتمد إعدام «${text(row, 'documentNumber')}». الأرصدة لا تتحرك إلا بالترحيل.'
          : 'Write-off "${text(row, 'documentNumber')}" will be approved. '
                'Stock does not move until it is posted.',
      confirmLabel: _arabic ? 'اعتماد' : 'Approve',
    );
    if (!confirmed || !mounted) return;
    await _send('/inventory/stock-documents/${text(row, 'id')}/write-off/approve');
  }

  String? _lastBody;
  String _lastKey = '';

  /// Raises a write-off draft: one item, a quantity that leaves stock, and the
  /// reason an approver and an auditor will read. It is only a draft: somebody
  /// else approves it and it is posted afterwards, as the list explains.
  ///
  /// Two steps: the first form fixes the warehouse and the item, then the
  /// shelves that actually hold the item are read, so the second form can name
  /// the shelf and lot the goods leave from. The server refuses to post a
  /// write-off over located stock when no shelf is named, and a storekeeper
  /// cannot repair the draft afterwards, so the choice happens here, before
  /// the draft exists.
  Future<void> _create() async {
    final api = ref.read(apiClientProvider);
    List<Json> warehouses;
    List<Json> items;
    try {
      warehouses = await api.getList('/inventory/warehouses');
      // Every page, not only the first 200: the picker is searchable, so a long catalogue
      // must be complete in it. The loop is capped so a broken server cannot spin forever.
      items = [];
      for (var page = 1; page <= 50; page++) {
        final batch = await api.getList(
          '/inventory/items',
          query: {'pageSize': 200, 'page': page},
        );
        items.addAll(batch);
        if (batch.length < 200) break;
      }
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
      return;
    }
    if (!mounted) return;
    String name(Json r) => _arabic
        ? text(r, 'nameAr', fallback: text(r, 'nameEn'))
        : text(r, 'nameEn', fallback: text(r, 'nameAr'));
    final warehouseOptions = [
      for (final w in warehouses)
        if (w['isActive'] != false && w['deletedAt'] == null)
          FieldOption(text(w, 'id'), '${text(w, 'code')} - ${name(w)}'),
    ];
    final itemOptions = [
      for (final i in items)
        if (i['isActive'] != false && i['isStockTracked'] != false)
          FieldOption(text(i, 'id'), '${text(i, 'code')} - ${name(i)}'),
    ];
    if (warehouseOptions.isEmpty || itemOptions.isEmpty) {
      showMessage(
        context,
        _arabic
            ? 'لا يوجد مخزن أو صنف مخزني متاح لتسجيل إعدام.'
            : 'There is no warehouse or stock item available for a write-off.',
        error: true,
      );
      return;
    }
    // Step one: the warehouse and the item, so the shelves holding this item
    // in this warehouse can be read before the quantity form opens.
    final picked = await showFormSheet(
      context,
      title: _arabic ? 'إعدام جديد' : 'New write-off',
      submitLabel: _arabic ? 'التالي' : 'Next',
      fields: [
        FieldSpec(
          'warehouseId',
          _arabic ? 'المخزن' : 'Warehouse',
          kind: FieldKind.select,
          required: true,
          options: warehouseOptions,
        ),
        FieldSpec(
          'itemId',
          _arabic ? 'الصنف' : 'Item',
          kind: FieldKind.select,
          required: true,
          searchable: true,
          options: itemOptions,
        ),
      ],
    );
    if (picked == null || !mounted) return;
    final warehouseId = text(picked, 'warehouseId');
    final itemId = text(picked, 'itemId');
    // The shelves and lots this item sits on in the chosen warehouse, with the
    // quantity on each.
    Json stock;
    try {
      stock = await api.getObject(
        '/inventory/locations/item/$itemId',
        query: {'warehouseId': warehouseId},
      );
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
      return;
    }
    if (!mounted) return;
    final warehouseRows = (stock['warehouses'] as List? ?? const [])
        .whereType<Map>()
        .map((row) => Map<String, dynamic>.from(row))
        .where((row) => text(row, 'warehouseId') == warehouseId)
        .toList();
    final locations = warehouseRows.isEmpty
        ? const <Json>[]
        : (warehouseRows.first['locations'] as List? ?? const [])
              .whereType<Map>()
              .map((row) => Map<String, dynamic>.from(row))
              .toList();
    // One option per shelf-and-lot pair that holds stock, so what leaves is
    // exactly what the picker says: this shelf, this lot, this many units.
    final shelfOptions = <FieldOption>[];
    final shelfTargets = <String, (String, String?)>{};
    for (final location in locations) {
      final locationId = text(location, 'locationId');
      final code = text(location, 'code');
      final label = code.isEmpty ? name(location) : '$code - ${name(location)}';
      final lots = (location['lots'] as List? ?? const [])
          .whereType<Map>()
          .map((row) => Map<String, dynamic>.from(row))
          .where((row) => (double.tryParse('${row['quantity']}') ?? 0) > 0);
      for (final lot in lots) {
        final batchId = lot['batchId']?.toString();
        final batchNumber = lot['batchNumber']?.toString() ?? '';
        final value = batchId == null ? locationId : '$locationId|$batchId';
        shelfTargets[value] = (locationId, batchId);
        shelfOptions.add(
          FieldOption(
            value,
            batchNumber.isEmpty
                ? '$label (${lot['quantity']})'
                : '$label · ${_arabic ? 'دفعة' : 'lot'} $batchNumber (${lot['quantity']})',
          ),
        );
      }
    }
    final saved = await showFormSheet(
      context,
      title: _arabic ? 'إعدام جديد' : 'New write-off',
      submitLabel: _arabic ? 'حفظ كمسودة' : 'Save as draft',
      fields: [
        FieldSpec(
          'quantity',
          _arabic ? 'الكمية المعدومة' : 'Quantity to write off',
          kind: FieldKind.decimal,
          required: true,
          section: _arabic ? 'الصنف والكمية' : 'Item and quantity',
          validator: (value) {
            final n = double.tryParse(value.trim());
            if (n == null || n <= 0) {
              return _arabic
                  ? 'اكتب كمية أكبر من صفر.'
                  : 'Enter a quantity above zero.';
            }
            return null;
          },
          helper: _arabic
              ? 'اكتب الكمية موجبة؛ تخرج من المخزن عند الترحيل.'
              : 'Enter a positive quantity; it leaves stock when posted.',
        ),
        if (shelfOptions.isNotEmpty)
          FieldSpec(
            'shelf',
            _arabic ? 'الموقع والدفعة' : 'Location and lot',
            kind: FieldKind.select,
            required: true,
            options: shelfOptions,
            helper: _arabic
                ? 'الصنف موزع على مواقع في هذا المخزن؛ اختر الموقع (والدفعة) الذي تخرج منه الكمية.'
                : 'The item sits on locations in this warehouse; choose the location (and lot) the quantity leaves from.',
          ),
        FieldSpec(
          'reason',
          _arabic ? 'السبب' : 'Reason',
          required: true,
          kind: FieldKind.multiline,
          maxLines: 3,
          maxLength: 500,
          section: _arabic ? 'السبب' : 'Reason',
          helper: _arabic
              ? 'اكتب سببًا يقرأه المعتمد: تلف، انتهاء صلاحية، أو فرق جرد.'
              : 'Write a reason the approver can read: damage, expiry, or a count difference.',
        ),
      ],
      onSubmit: (values) async {
        final quantity = text(values, 'quantity').trim();
        final target = shelfTargets[text(values, 'shelf')];
        final line = <String, dynamic>{
          'itemId': itemId,
          'quantity': '-$quantity',
        };
        if (target != null) {
          line['storageLocationId'] = target.$1;
          final batchId = target.$2;
          if (batchId != null) line['batchId'] = batchId;
        }
        final body = <String, dynamic>{
          'kind': 'WRITE_OFF',
          'documentDate': DateTime.now().toIso8601String().substring(0, 10),
          'toWarehouseId': warehouseId,
          'reason': text(values, 'reason').trim(),
          'lines': [line],
        };
        // The same body keeps the same key, so a retry after an uncertain
        // answer cannot raise a second loss; a changed body gets a new key.
        final encoded = jsonEncode(body);
        if (encoded != _lastBody) {
          _lastBody = encoded;
          _lastKey = 'writeoff-${DateTime.now().microsecondsSinceEpoch}';
        }
        await api.post(
          '/inventory/stock-documents',
          body: body,
          idempotencyKey: _lastKey,
        );
        // The answer is certain now: the next identical write-off is a new
        // one and must get its own key, not be swallowed as a repeat.
        _lastBody = '';
      },
    );
    if (saved != null && mounted) {
      showMessage(
        context,
        _arabic
            ? 'تم حفظ الإعدام كمسودة. يعتمده شخص آخر ثم يُرحَّل.'
            : 'The write-off was saved as a draft. Someone else approves it, then it is posted.',
      );
      ref.invalidate(writeOffsProvider);
    }
  }

  Future<void> _post(Json row) async {
    if (_acting) return;
    final confirmed = await confirmAction(
      context,
      title: _arabic ? 'ترحيل الإعدام' : 'Post the write-off',
      message: _arabic
          ? 'ستُنقص الكمية من المخزون ويُسجَّل القيد. لا يمكن التراجع.'
          : 'The quantity will leave stock and the journal entry will be '
                'written. This cannot be undone.',
      confirmLabel: _arabic ? 'ترحيل' : 'Post',
      destructive: true,
    );
    if (!confirmed || !mounted) return;
    await _send('/inventory/stock-documents/${text(row, 'id')}/write-off/post');
  }

  Future<void> _send(String path) async {
    if (_acting) return;
    _acting = true;
    try {
      await ref.read(apiClientProvider).post(path);
      if (mounted) showMessage(context, _arabic ? 'تم' : 'Done');
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
    } finally {
      _acting = false;
      if (mounted) {
        if (path.endsWith('/post')) {
          ref.invalidate(stockListProvider);
          ref.invalidate(journalEntriesProvider);
          invalidateDashboardAndReports(ref);
        }
        await ref.read(writeOffsProvider.notifier).refreshQuietly();
      }
    }
  }

  List<Json> _visible(List<Json> rows) {
    if (_query.isEmpty) return rows;
    final needle = _query.toLowerCase();
    return rows
        .where(
          (row) =>
              text(row, 'documentNumber').containsSearch(needle) ||
              text(row, 'reason').containsSearch(needle) ||
              _warehouseName(row).containsSearch(needle),
        )
        .toList(growable: false);
  }
}
