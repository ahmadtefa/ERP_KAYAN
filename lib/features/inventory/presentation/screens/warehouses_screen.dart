import 'package:flutter/material.dart';

import '../../../operations/ops_auto_create.dart';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/router/draft_exit_guard.dart';
import '../../../../app/theme/design_tokens.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/widgets/data_dialog.dart';
import '../widgets/warehouse_balance_dialog.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/form_sheet.dart';
import '../../../../shared/widgets/records_table.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/providers/resource_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../../../../core/text/search_text.dart';

/// Where goods are kept: the warehouses of the company, one row each.
///
/// The list is narrowed by the server to the branches the caller is assigned
/// to, so this screen never has to decide what a person may see. A warehouse
/// is never deleted - documents name it forever - it is switched off and can be
/// switched back on, which is why the row action is a toggle and not a delete.
///
/// Reading needs `inventory.warehouses.read`, changing needs
/// `inventory.warehouses.manage`; both are checked again on the server.
class WarehousesController extends JsonListController {
  @override
  String get resourcePath => '/inventory/warehouses';

  /// Inactive warehouses are listed too: a screen that hid them would make a
  /// switched-off warehouse impossible to switch back on.
  @override
  Map<String, dynamic> get resourceQuery => const {'includeInactive': 'true'};
}

/// Shared by this screen and by every picker that has to name a warehouse.
final warehousesListProvider =
    AsyncNotifierProvider<WarehousesController, List<Json>>(
      WarehousesController.new,
    );

class WarehousesScreen extends ConsumerStatefulWidget {
  const WarehousesScreen({super.key, this.navigationKey});

  final ValueKey<String>? navigationKey;

  @override
  ConsumerState<WarehousesScreen> createState() => _WarehousesScreenState();
}

class _WarehousesScreenState extends ConsumerState<WarehousesScreen> {
  String _query = '';
  bool _busy = false;
  final _exitRelay = DraftExitRelay();
  late final DraftExitGuard _exitGuard;

  @override
  void initState() {
    super.initState();
    opsRunAutoCreate(this, _save);
    _exitGuard = ref.read(draftExitGuardProvider);
    final key = widget.navigationKey;
    if (key != null) _exitGuard.register(key, _exitRelay.canLeave);
  }

  @override
  void dispose() {
    final key = widget.navigationKey;
    if (key != null) _exitGuard.unregister(key, _exitRelay.canLeave);
    super.dispose();
  }

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';

  /// The backend carries both names; the screen shows the one belonging to the
  /// interface language, in the same way items and stock already do.
  String _name(Json row) => _arabic
      ? text(row, 'nameAr', fallback: text(row, 'nameEn'))
      : text(row, 'nameEn', fallback: text(row, 'nameAr'));

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final async = ref.watch(warehousesListProvider);
    // The menu already hides the entry without the read grant; the buttons
    // need the manage grant, exactly like budgets and cost centres.
    final canManage =
        ref.watch(currentUserProvider)?.can('inventory.warehouses.manage') ??
        false;

    return ModuleScaffold(
      title: _arabic ? 'المخازن' : 'Warehouses',
      eyebrow: _arabic ? 'المخزون' : 'Inventory',
      // MainAxisSize.min and a flexible search keep this toolbar inside the
      // header's Flexible: a plain Row there overflowed once a third button
      // joined it. A Flexible inside that Row did not help either - the AppBar
      // hands its actions an unbounded width, so the search box was squeezed to
      // zero. A Wrap lets each action take the width it asks for and moves the
      // rest onto a second line when the window is narrow.
      trailing: Wrap(
        spacing: 12,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          IconButton(
            tooltip: _arabic ? 'تحديث' : 'Refresh',
            onPressed: () => ref.read(warehousesListProvider.notifier).reload(),
            icon: const Icon(Icons.refresh),
          ),
          SearchField(
            hint: _arabic ? 'بحث في المخازن' : 'Search warehouses',
            onChanged: (value) => setState(() => _query = value.trim()),
          ),
          // Reading what is on the shelves is a read grant, not a manage one:
          // the same person who may look at a warehouse may look inside it.
          // This opens the default warehouse, which is the one the rest of the
          // screen treats as current; a specific shelf is reachable from its
          // own row action. Taking the first visible row opened whichever
          // warehouse happened to sort first, which is not the default one as
          // soon as the operator sorts or filters the table.
          OutlinedButton.icon(
            onPressed: () {
              final rows = _filter(async.value ?? const <Json>[]);
              if (rows.isEmpty) return;
              final preferred = rows.firstWhere(
                (row) => flag(row, 'isDefault'),
                orElse: () => rows.first,
              );
              _openBalances(preferred);
            },
            icon: const Icon(Icons.inventory_2_outlined, size: 18),
            label: Text(_arabic ? 'الأرصدة' : 'Balances'),
          ),
          if (canManage)
            FilledButton.icon(
              onPressed: _busy ? null : () => _save(),
              icon: const Icon(Icons.add),
              label: Text(_arabic ? 'مخزن جديد' : 'New warehouse'),
            ),
        ],
      ),
      body: AsyncStateView<List<Json>>(
        value: async,
        onRetry: () => ref.read(warehousesListProvider.notifier).reload(),
        isEmpty: (rows) => _filter(rows).isEmpty,
        emptyMessage: _arabic
            ? 'لا توجد مخازن لعرضها. اضغط «مخزن جديد» لإضافة مخزن، أو امسح البحث.'
            : 'No warehouses to show. Choose "New warehouse" to add one, or clear the search.',
        data: (rows) => Column(
          children: [
            if (_allGeneral(rows)) _purposeNotice(),
            Expanded(
              child: RecordsTable(
          rows: _filter(rows),
          columns: [
            ColumnSpec(l10n.warehouse, value: (r) => _name(r), emphasise: true),
            ColumnSpec(
              _arabic ? 'الكود' : 'Code',
              value: (r) => text(r, 'code'),
            ),
            // What the store is for. Without it on the row, the person who set
            // it cannot see that every store is still "general" - the one state
            // where no list can tell a raw store from a finished-goods one.
            ColumnSpec(
              _arabic ? 'الغرض' : 'Purpose',
              value: (r) => _purposeLabel(r),
              tone: (r) => text(r, 'purpose') == 'GENERAL' || text(r, 'purpose').isEmpty
                  ? AppTone.neutral
                  : AppTone.success,
            ),
            ColumnSpec(
              _arabic ? 'الفرع' : 'Branch',
              value: (r) =>
                  _arabic ? text(r, 'branchNameAr') : text(r, 'branchNameEn'),
            ),
            ColumnSpec(
              _arabic ? 'العنوان' : 'Address',
              value: (r) => text(r, 'address'),
            ),
            ColumnSpec(
              _arabic ? 'افتراضي' : 'Default',
              value: (r) => flag(r, 'isDefault')
                  ? (_arabic ? 'نعم' : 'Yes')
                  : (_arabic ? 'لا' : 'No'),
            ),
            ColumnSpec(
              l10n.status,
              value: (r) => flag(r, 'isActive', fallback: true)
                  ? l10n.active
                  : l10n.inactive,
              tone: (r) => flag(r, 'isActive', fallback: true)
                  ? AppTone.success
                  : AppTone.neutral,
            ),
          ],
          actions: (row) => [
            IconButton(
              tooltip: _arabic ? 'أرصدة المخزن' : 'Warehouse balances',
              icon: const Icon(Icons.account_balance_wallet_outlined, size: 20),
              onPressed: () => _openBalances(row),
            ),
            if (canManage) ...[
              IconButton(
                tooltip: l10n.edit,
                icon: const Icon(Icons.edit_outlined, size: 20),
                onPressed: _busy ? null : () => _save(existing: row),
              ),
              IconButton(
                tooltip: flag(row, 'isActive', fallback: true)
                    ? l10n.deactivate
                    : l10n.activate,
                icon: Icon(
                  flag(row, 'isActive', fallback: true)
                      ? Icons.block_outlined
                      : Icons.check_circle_outline,
                  size: 20,
                ),
                onPressed: _busy ? null : () => _toggleActive(row),
              ),
            ],
          ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// What the store is for, in the words the person chose it by.
  String _purposeLabel(Json row) {
    switch (text(row, 'purpose')) {
      case 'RAW':
        return _arabic ? 'مواد خام' : 'Raw materials';
      case 'FINISHED':
        return _arabic ? 'منتج تام' : 'Finished goods';
      default:
        return _arabic ? 'عام' : 'General';
    }
  }

  /// Every store still "general": nothing tells the add-ons which store holds
  /// raw materials and which holds finished goods, so every list offers every
  /// store - the storekeeper is offered the store the goods are waiting in.
  bool _allGeneral(List<Json> rows) {
    final active = rows
        .where((row) => flag(row, 'isActive', fallback: true))
        .toList(growable: false);
    if (active.isEmpty) return false;
    return active.every((row) {
      final purpose = text(row, 'purpose');
      return purpose.isEmpty || purpose == 'GENERAL';
    });
  }

  /// The notice that says so, on the screen where it is fixed.
  Widget _purposeNotice() {
    const accent = AppColors.warning;
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: AppColors.warningSoft,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: accent.withValues(alpha: 0.35)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(Icons.info_outline, size: 18, color: accent),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              _arabic
                  ? 'كل المخازن معمولة «عام»، فمفيش تفرقة بين مخزن مواد خام ومخزن منتج تام: '
                        'شاشات الصرف هتعرض كل المخازن، وشاشات الإنتاج كذلك. '
                        'حدّد غرض كل مخزن من تعديل المخزن عشان القوايم تتفلتر.'
                  : 'Every warehouse is still "general", so raw materials and finished goods '
                        'cannot be told apart: issue and production screens offer every store. '
                        'Set each store\'s purpose by editing it, and the lists follow.',
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
        ],
      ),
    );
  }

  List<Json> _filter(List<Json> rows) {
    if (_query.isEmpty) return rows;
    final needle = _query.toLowerCase();
    return rows
        .where(
          (r) =>
              text(r, 'code').containsSearch(needle) ||
              text(r, 'nameEn').containsSearch(needle) ||
              text(r, 'nameAr').contains(_query) ||
              text(r, 'address').containsSearch(needle),
        )
        .toList(growable: false);
  }

  void _openBalances(Json row) {
    final id = text(row, 'id');
    if (id.isEmpty) return;
    showDataDialog<void>(
      context,
      storageKey: 'warehouse-balances-$id',
      title: _arabic ? 'أرصدة ${_name(row)}' : '${_name(row)} balances',
      icon: Icons.account_balance_wallet_outlined,
      initialSize: const Size(1000, 640),
      child: WarehouseBalanceDialog(warehouseId: id),
    );
  }

  Future<void> _save({Json? existing}) async {
    final isEdit = existing != null;
    final arabic = _arabic;
    List<Json> branchRows;
    try {
      branchRows = await ref
          .read(apiClientProvider)
          .getList('/company/branches');
    } catch (error) {
      if (mounted) showAppError(context, error);
      return;
    }
    if (!mounted) return;
    final branchIds = [for (final branch in branchRows) text(branch, 'id')];
    if (branchIds.any((id) => id.isEmpty) ||
        branchIds.toSet().length != branchIds.length) {
      if (mounted) showAppError(context, const FormatException());
      return;
    }
    final branchOptions = [
      for (final branch in branchRows)
        FieldOption(
          text(branch, 'id'),
          '${text(branch, 'code')} — '
          '${arabic ? text(branch, 'nameAr', fallback: text(branch, 'nameEn')) : text(branch, 'nameEn', fallback: text(branch, 'nameAr'))}',
        ),
    ];
    final currentWarehouse = existing ?? const <String, dynamic>{};
    final currentBranchId = text(currentWarehouse, 'branchId');
    if (currentBranchId.isNotEmpty &&
        !branchOptions.any((option) => option.value == currentBranchId)) {
      branchOptions.add(
        FieldOption(
          currentBranchId,
          '${text(currentWarehouse, 'branchCode')} — '
          '${arabic ? text(currentWarehouse, 'branchNameAr', fallback: text(currentWarehouse, 'branchNameEn')) : text(currentWarehouse, 'branchNameEn', fallback: text(currentWarehouse, 'branchNameAr'))} '
          '${arabic ? '(غير متاح)' : '(unavailable)'}',
          enabled: false,
        ),
      );
    }
    final fields = [
      if (!isEdit)
        FieldSpec(
          'code',
          arabic ? 'الكود' : 'Code',
          required: true,
          section: arabic ? 'بيانات المخزن' : 'Warehouse details',
        ),
      FieldSpec(
        'nameEn',
        arabic ? 'الاسم (إنجليزي)' : 'Name (English)',
        section: isEdit ? (arabic ? 'بيانات المخزن' : 'Warehouse details') : null,
      ),
      FieldSpec('nameAr', 'الاسم (عربي)'),
      FieldSpec(
        'branchId',
        arabic ? 'الفرع' : 'Branch',
        kind: FieldKind.select,
        required: true,
        searchable: true,
        section: arabic ? 'الفرع' : 'Branch',
        helper: arabic
            ? 'المخزون والصلاحيات تُحسب داخل هذا الفرع.'
            : 'Stock and access are counted inside this branch.',
        options: branchOptions,
      ),
      FieldSpec(
        'address',
        arabic ? 'العنوان' : 'Address',
        nullWhenEmpty: isEdit,
        maxLines: 2,
        section: arabic ? 'العنوان' : 'Address',
      ),
      // What the store is for. The add-on lists filter on it: an issue of
      // materials must not offer the store the crop lands in, and a sale must
      // not leave from the store the materials are kept in.
      FieldSpec(
        'purpose',
        arabic ? 'غرض المخزن' : 'What the store is for',
        kind: FieldKind.select,
        section: arabic ? 'الإعداد' : 'Setting',
        helper: arabic
            ? 'مواد خام: بيظهر في قوايم الصرف والاستهلاك. منتج تام: بيظهر في الإنتاج والبيع. عام: بيظهر في الكل.'
            : 'Raw materials appear where materials are issued; finished goods where production and sales pick a store; general appears everywhere.',
        options: [
          FieldOption('GENERAL', arabic ? 'عام' : 'General'),
          FieldOption('RAW', arabic ? 'مواد خام' : 'Raw materials'),
          FieldOption('FINISHED', arabic ? 'منتج تام' : 'Finished goods'),
        ],
      ),
      FieldSpec(
        'isDefault',
        arabic ? 'المخزن الافتراضي للفرع' : 'Default for the branch',
        kind: FieldKind.toggle,
        section: arabic ? 'الإعداد' : 'Setting',
        helper: arabic
            ? 'أول مخزن في الفرع يصبح افتراضيًا تلقائيًا.'
            : 'The first warehouse of a branch becomes the default.',
      ),
    ];

    final values = await showFormSheet(
      context,
      title: isEdit
          ? (arabic ? 'تعديل مخزن' : 'Edit warehouse')
          : (arabic ? 'مخزن جديد' : 'New warehouse'),
      fields: fields,
      initial: existing ?? const {},
      exitRelay: _exitRelay,
      onSubmit: (entered) async {
        await _submit(entered, existing: existing);
      },
    );
    if (values == null || !mounted) return;
    await ref.read(warehousesListProvider.notifier).reload();
  }

  /// Sends the form. A failure is thrown back into the sheet so it stays open
  /// with the typed values, which is how every other form in the program
  /// behaves.
  Future<void> _submit(Json entered, {Json? existing}) async {
    final client = ref.read(apiClientProvider);
    if (existing == null) {
      await client.post('/inventory/warehouses', body: entered);
    } else {
      await client.patch(
        '/inventory/warehouses/${existing['id']}',
        body: entered,
      );
    }
  }

  Future<void> _toggleActive(Json row) async {
    final l10n = context.l10n;
    final isActive = flag(row, 'isActive', fallback: true);
    if (isActive) {
      final ok = await confirmAction(
        context,
        title: l10n.deactivate,
        message: _arabic
            ? 'المخزن لا يُحذف، بل يُوقف. المستندات القديمة تظل تشير إليه.'
            : 'A warehouse is not deleted, it is switched off. Old documents keep naming it.',
        confirmLabel: l10n.deactivate,
        destructive: true,
      );
      if (!ok || !mounted) return;
    }
    setState(() => _busy = true);
    try {
      final client = ref.read(apiClientProvider);
      final id = row['id'];
      await client.post(
        isActive
            ? '/inventory/warehouses/$id/deactivate'
            : '/inventory/warehouses/$id/reactivate',
      );
      await ref.read(warehousesListProvider.notifier).reload();
      if (mounted) {
        showMessage(
          context,
          isActive
              ? (_arabic ? 'تم إيقاف المخزن.' : 'The warehouse was deactivated.')
              : (_arabic ? 'تمت إعادة تفعيل المخزن.' : 'The warehouse was reactivated.'),
        );
      }
    } catch (error) {
      if (mounted) {
        ref.invalidate(warehousesListProvider);
        await showAppError(context, error);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}
