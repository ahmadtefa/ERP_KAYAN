import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/error/failure.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/form_sheet.dart';
import '../../../../shared/widgets/records_table.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/providers/resource_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';

/// The warehouses offered in the picker, including retired ones so a person
/// can still see where old stock sits.
final _warehouseOptionsProvider = FutureProvider<List<Json>>((ref) async {
  return ref
      .read(apiClientProvider)
      .getList(
        '/inventory/warehouses',
        query: const {'includeInactive': 'true'},
      );
});

/// Which warehouse the tree is showing. Null means "the first one", which is
/// resolved by the screen so a single-warehouse company never sees a choice.
class _SelectedWarehouse extends Notifier<String?> {
  @override
  String? build() => null;

  void select(String? id) => state = id;
}

final _selectedWarehouseProvider =
    NotifierProvider<_SelectedWarehouse, String?>(_SelectedWarehouse.new);

/// The locations inside the selected warehouse.
///
/// `GET /inventory/locations` filters by the caller's branch scope on the
/// server, so the picker cannot be used to read another branch's shelves.
final storageLocationsProvider =
    AsyncNotifierProvider<StorageLocationsController, List<Json>>(
      StorageLocationsController.new,
    );

class StorageLocationsController extends JsonListController {
  @override
  String get resourcePath => '/inventory/locations';

  /// The warehouse whose shelves are shown.
  ///
  /// A person who has not chosen gets the first warehouse they can see, so a
  /// single-warehouse company never meets an empty picker. There is no state to
  /// fall out of step here: both the dropdown and the request derive the id the
  /// same way, and the controller re-runs when either input changes.
  String? _warehouseId() {
    final chosen = ref.watch(_selectedWarehouseProvider);
    if (chosen != null) return chosen;
    final warehouses = ref.watch(_warehouseOptionsProvider).value;
    if (warehouses == null || warehouses.isEmpty) return null;
    return text(warehouses.first, 'id');
  }

  @override
  Future<List<Json>> build() {
    // `watch`, not `read`: choosing another warehouse must re-run the request.
    // An unfiltered request while nothing has been chosen would list the
    // shelves of every warehouse in the company under one picker entry.
    final warehouseId = _warehouseId();
    if (warehouseId == null) return Future.value(const <Json>[]);
    return super.build();
  }

  @override
  Map<String, dynamic> get resourceQuery => {
    'warehouseId': ?_warehouseId(),
  };
}

/// The five kinds a location may be, in the order they nest.
const _kinds = ['ZONE', 'AISLE', 'RACK', 'SHELF', 'BIN'];

class StorageLocationsScreen extends ConsumerWidget {
  const StorageLocationsScreen({super.key});

  bool _arabic(BuildContext context) =>
      Localizations.localeOf(context).languageCode == 'ar';

  String _label(BuildContext context, String kind) {
    final arabic = _arabic(context);
    return switch (kind) {
      'ZONE' => arabic ? 'منطقة' : 'Zone',
      'AISLE' => arabic ? 'ممر' : 'Aisle',
      'RACK' => arabic ? 'رف' : 'Rack',
      'SHELF' => arabic ? 'طبقة' : 'Shelf',
      _ => arabic ? 'خانة' : 'Bin',
    };
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final arabic = _arabic(context);
    final warehouses = ref.watch(_warehouseOptionsProvider);
    final canManage =
        ref.watch(currentUserProvider)?.can('inventory.warehouses.manage') ??
        false;
    final selected = ref.watch(_selectedWarehouseProvider);

    return ModuleScaffold(
      title: arabic ? 'مواقع التخزين' : 'Storage locations',
      eyebrow: arabic ? 'المخزون' : 'Inventory',
      // A location belongs to a warehouse, so offering to create one before
      // any warehouse exists leads straight into a form that cannot be saved.
      // The empty body already says to create a warehouse first.
      trailing: canManage && (warehouses.value?.isNotEmpty ?? false)
          ? FilledButton.icon(
              onPressed: () => _openForm(context, ref, null),
              icon: const Icon(Icons.add_rounded, size: 18),
              label: Text(arabic ? 'موقع جديد' : 'New location'),
            )
          : null,
      body: AsyncStateView<List<Json>>(
        value: warehouses,
        onRetry: () => ref.invalidate(_warehouseOptionsProvider),
        isEmpty: (rows) => rows.isEmpty,
        emptyMessage: arabic
            ? 'لا توجد مخازن بعد. أنشئ مخزنًا أولًا.'
            : 'No warehouses yet. Create a warehouse first.',
        data: (rows) {
          final active = selected ?? text(rows.first, 'id');
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 0, 24, 12),
                child: Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: DropdownButton<String>(
                    value: rows.any((r) => text(r, 'id') == active)
                        ? active
                        : text(rows.first, 'id'),
                    isDense: true,
                    items: [
                      for (final row in rows)
                        DropdownMenuItem(
                          value: text(row, 'id'),
                          child: Text(
                            '${text(row, 'code')} — '
                            '${arabic ? text(row, 'nameAr') : text(row, 'nameEn')}',
                          ),
                        ),
                    ],
                    onChanged: (value) {
                      if (value == null) return;
                      ref
                          .read(_selectedWarehouseProvider.notifier)
                          .select(value);
                      ref.invalidate(storageLocationsProvider);
                    },
                  ),
                ),
              ),
              Expanded(
                child: Consumer(
                  builder: (context, ref, _) {
                    final locations = ref.watch(storageLocationsProvider);
                    return AsyncStateView<List<Json>>(
                      value: locations,
                      onRetry: () =>
                          ref.read(storageLocationsProvider.notifier).reload(),
                      isEmpty: (list) => list.isEmpty,
                      emptyMessage: arabic
                          ? 'لا توجد مواقع في هذا المخزن.'
                          : 'No locations in this warehouse.',
                      data: (list) => RecordsTable(
                        rows: list,
                        columns: [
                          ColumnSpec(
                            arabic ? 'الكود' : 'Code',
                            value: (r) => text(r, 'code'),
                            emphasise: true,
                          ),
                          ColumnSpec(
                            arabic ? 'الاسم' : 'Name',
                            value: (r) => localizedRecordName(r, arabic: arabic),
                          ),
                          ColumnSpec(
                            arabic ? 'النوع' : 'Kind',
                            value: (r) => _label(context, text(r, 'kind')),
                          ),
                          ColumnSpec(
                            arabic ? 'الأصناف' : 'Items',
                            numeric: true,
                            value: (r) {
                              final stock = r['stock'];
                              if (stock is! Map) return '0';
                              return asString(
                                    Map<String, dynamic>.from(stock)['items'],
                                  ) ??
                                  '0';
                            },
                          ),
                          ColumnSpec(
                            arabic ? 'الكمية' : 'Quantity',
                            numeric: true,
                            value: (r) {
                              final stock = r['stock'];
                              if (stock is! Map) return formatQuantity('0');
                              return formatQuantity(
                                asString(
                                  Map<String, dynamic>.from(stock)['quantity'],
                                ),
                              );
                            },
                          ),
                          ColumnSpec(
                            l10n.status,
                            value: (r) => flag(r, 'isActive', fallback: true)
                                ? (arabic ? 'نشط' : 'Active')
                                : (arabic ? 'موقوف' : 'Inactive'),
                          ),
                        ],
                        actions: canManage
                            ? (row) => [
                                IconButton(
                                  tooltip: l10n.edit,
                                  icon: const Icon(Icons.edit_outlined),
                                  onPressed: () =>
                                      _openForm(context, ref, row),
                                ),
                                IconButton(
                                  tooltip: arabic ? 'حذف' : 'Delete',
                                  icon: const Icon(Icons.delete_outline),
                                  onPressed: () => _remove(context, ref, row),
                                ),
                              ]
                            : null,
                      ),
                    );
                  },
                ),
              ),
            ],
          );
        },
      ),
    );
  }

  Future<void> _openForm(
    BuildContext context,
    WidgetRef ref,
    Json? row,
  ) async {
    final arabic = _arabic(context);
    // The screen always resolves a warehouse before the form can be opened,
    // so the fallback here is the same first row the dropdown shows.
    final options = ref.read(_warehouseOptionsProvider).value;
    final warehouseId =
        ref.read(_selectedWarehouseProvider) ??
        (options == null || options.isEmpty ? null : text(options.first, 'id'));
    if (warehouseId == null) return;

    final existingLocations =
        ref.read(storageLocationsProvider).value ?? const <Json>[];
    const allowedParents = <String, Set<String>>{
      'ZONE': <String>{},
      'AISLE': <String>{'ZONE'},
      'RACK': <String>{'ZONE', 'AISLE'},
      'SHELF': <String>{'AISLE', 'RACK'},
      'BIN': <String>{'RACK', 'SHELF'},
    };
    final locationOptions = [
      for (final location in existingLocations)
        if (flag(location, 'isActive', fallback: true) ||
            text(location, 'id') == text(row ?? const {}, 'parentId'))
          FieldOption(
            text(location, 'id'),
            '${_label(context, text(location, 'kind'))} · '
            '${text(location, 'code')} · '
            '${arabic ? text(location, 'nameAr') : text(location, 'nameEn')}',
          ),
    ];
    final submitted = await showFormSheet(
      context,
      title: row == null
          ? (arabic ? 'موقع جديد' : 'New location')
          : (arabic ? 'تعديل الموقع' : 'Edit location'),
      submitLabel: arabic ? 'حفظ' : 'Save',
      initial: row ?? {'warehouseId': warehouseId, 'kind': 'ZONE'},
      fields: [
        if (row != null)
          FieldSpec(
            'code',
            arabic ? 'الكود' : 'Code',
            section: arabic ? 'بيانات الموقع' : 'Location details',
          ),
        FieldSpec(
          'nameEn',
          arabic ? 'الاسم بالإنجليزية' : 'Name (English)',
          required: true,
          section: row == null
              ? (arabic ? 'بيانات الموقع' : 'Location details')
              : null,
        ),
        FieldSpec(
          'nameAr',
          arabic ? 'الاسم بالعربية' : 'Name (Arabic)',
          required: true,
        ),
        FieldSpec(
          'kind',
          arabic ? 'النوع' : 'Kind',
          kind: FieldKind.select,
          required: true,
          section: arabic ? 'النوع والموقع الأب' : 'Kind and parent',
          helper: row == null
              ? (arabic
                  ? 'النوع يحدد الأعلى منه والأدنى منه في المخزن.'
                  : 'The kind decides what may sit above and below it in the warehouse.')
              : (arabic
                  ? 'النوع ثابت بعد الإنشاء؛ أنشئ موقعًا جديدًا إن احتجت نوعًا آخر.'
                  : 'The type is fixed after creation; create a new location if you need another one.'),
          // Pinned on an edit: the server refuses a type change, and offering a
          // choice that cannot be saved was a false success.
          options: row == null
              ? [
                  for (final kind in _kinds)
                    FieldOption(kind, _label(context, kind)),
                ]
              : [
                  FieldOption(
                    text(row, 'kind'),
                    _label(context, text(row, 'kind')),
                  ),
                ],
        ),
        FieldSpec(
          'parentId',
          arabic ? 'الموقع الأب' : 'Parent location',
          kind: FieldKind.select,
          searchable: true,
          helper: arabic
              ? 'المنطقة جذرية؛ الأنواع الأخرى تحتاج موقعًا أبًا مناسبًا.'
              : 'Zones are roots; other kinds require a compatible parent.',
          options: locationOptions,
        ),
      ],
      onSubmit: (values) async {
        final kind = asString(values['kind']) ?? 'ZONE';
        final parentId = asString(values['parentId']);
        final parent = existingLocations
            .where((location) => text(location, 'id') == parentId)
            .firstOrNull;
        final validParentKinds = allowedParents[kind] ?? const <String>{};
        if ((kind == 'ZONE' && parentId != null) ||
            (kind != 'ZONE' &&
                (parentId == null ||
                    parent == null ||
                    !validParentKinds.contains(text(parent, 'kind'))))) {
          throw ApiFailure(
            arabic
                ? 'اختر موقعًا أبًا مناسبًا لهذا النوع قبل الحفظ.'
                : 'Choose a compatible parent location before saving.',
            statusCode: 400,
            fieldErrors: {
              'parentId': arabic
                  ? 'المنطقة لا تحتاج موقعًا أبًا، ويجب اختيار أب مناسب لبقية الأنواع.'
                  : 'Zones have no parent; choose a compatible parent for other kinds.',
            },
          );
        }
        final api = ref.read(apiClientProvider);
        if (row == null) {
          final payload = <String, dynamic>{
            ...values,
            'warehouseId': warehouseId,
          };
          if (parentId == null) payload.remove('parentId');
          await api.post('/inventory/locations', body: payload);
        } else {
          await api.patch('/inventory/locations/${text(row, 'id')}', body: values);
        }
        await ref.read(storageLocationsProvider.notifier).refreshQuietly();
      },
    );
    if (submitted == null || !context.mounted) return;
    showMessage(context, arabic ? 'تم الحفظ' : 'Saved');
  }

  Future<void> _remove(BuildContext context, WidgetRef ref, Json row) async {
    final arabic = _arabic(context);
    final confirmed = await confirmAction(
      context,
      title: arabic ? 'حذف الموقع' : 'Delete location',
      // The server refuses to delete a location that holds stock or has
      // locations under it, so the dialog must not promise otherwise.
      message: arabic
          ? 'سيُحذف الموقع «${text(row, 'code')}» من القائمة. الرصيد المسجل عليه لا يُمسّ: لا يقبل البرنامج حذف موقع عليه رصيد أو تحته مواقع؛ انقل الرصيد أو احذف المواقع الفرعية أولًا.'
          : 'The location "${text(row, 'code')}" will be deleted from the list. '
                'Stock recorded against it is not touched: the program refuses to '
                'delete a location that holds stock or has locations under it; '
                'move the stock or delete the sub-locations first.',
      confirmLabel: arabic ? 'حذف' : 'Delete',
      destructive: true,
    );
    if (!confirmed || !context.mounted) return;
    try {
      await ref
          .read(apiClientProvider)
          .delete('/inventory/locations/${text(row, 'id')}');
      await ref.read(storageLocationsProvider.notifier).refreshQuietly();
      if (!context.mounted) return;
      showMessage(context, arabic ? 'تم الحذف' : 'Deleted');
    } catch (error) {
      if (!context.mounted) return;
      showMessage(context, error, error: true);
    }
  }
}
