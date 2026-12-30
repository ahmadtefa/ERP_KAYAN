import 'item_locations_screen.dart';

import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../../operations/ops_auto_create.dart';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/router/draft_exit_guard.dart';
import '../../../../app/theme/design_tokens.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../core/error/failure.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/form_sheet.dart';
import '../../../../shared/widgets/load_more_bar.dart';
import '../../../../shared/widgets/records_table.dart';
import 'inventory_reports_screen.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../accounting/presentation/screens/journal_entries_screen.dart';
import '../../../dashboard/presentation/providers/dashboard_providers.dart';
import '../../../common/presentation/providers/resource_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../../../data/presentation/widgets/list_export_actions.dart';
import '../../../data/presentation/widgets/master_data_backup_actions.dart';
import '../../data/item_image_data_source.dart';
import '../../domain/item_create_refusal.dart';
import '../widgets/barcode_labels_dialog.dart';
import '../widgets/bulk_reprice_dialog.dart';
import '../widgets/item_picture.dart';
import 'stock_screen.dart' show stockListProvider;
import '../../../../core/text/search_text.dart';

class ItemsController extends JsonListController {
  @override
  String get resourcePath => '/inventory/items';

  /// The catalogue is read one page at a time. A shop with a few thousand
  /// items used to wait for every one of them, in sixteen requests, before the
  /// first row appeared.
  @override
  bool get paged => true;

  @override
  int get pageSize => 100;

  @override
  Map<String, dynamic> get resourceQuery => const {'includeInactive': 'true'};
}

final itemsListProvider = AsyncNotifierProvider<JsonListController, List<Json>>(
  ItemsController.new,
);

/// The small pictures for a page of the catalogue, in one request.
///
/// Keyed by the ids on screen, so paging or filtering asks exactly for what is
/// drawn and nothing more. Items without a picture are simply absent from the
/// answer and get the placeholder, which is why this is a map and not a list.
/// The key is the ids joined, not the list: two lists with the same ids are
/// not equal in Dart, so a list key would re-request the same page on every
/// rebuild. Sorting first means the same rows always produce the same key.
final itemThumbnailsProvider =
    FutureProvider.family<Map<String, Uint8List>, String>((ref, key) async {
      if (key.isEmpty) return const {};
      try {
        return await ItemImageDataSource(ref.watch(apiClientProvider))
            .thumbnails(key.split(','));
      } on Object {
        // A picture is decoration. If the endpoint is unreachable - an older
        // server, a restricted account, a dropped connection - the catalogue
        // still lists every item, just without thumbnails. Letting this escape
        // would take the whole screen down over a 32-pixel square.
        return const {};
      }
    });

/// The provider key for a page of ids.
String _thumbnailKey(Iterable<String> ids) => (ids.toList()..sort()).join(',');

class ItemsScreen extends ConsumerStatefulWidget {
  const ItemsScreen({super.key, this.navigationKey});

  final ValueKey<String>? navigationKey;

  @override
  ConsumerState<ItemsScreen> createState() => _ItemsScreenState();
}

class _ItemsScreenState extends ConsumerState<ItemsScreen> {
  String _query = '';

  /// The order the catalogue is asked for in. The balance is a sum over the
  /// warehouses, so only the server can order by it: the screen sends the
  /// choice with the search instead of sorting the page it already holds,
  /// which would order one page of a catalogue and call it sorted.
  String? _sort;
  String _dir = 'asc';
  Timer? _searchTimer;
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
    _searchTimer?.cancel();
    final key = widget.navigationKey;
    if (key != null) _exitGuard.unregister(key, _exitRelay.canLeave);
    super.dispose();
  }

  Future<void> _save({Json? existing}) async {
    final l10n = context.l10n;
    final isEdit = existing != null;
    final user = ref.read(currentUserProvider);
    final canManageSalePrice = user?.canManageSalePrice ?? false;
    final canManagePurchasePrice = user?.canManagePurchasePrice ?? false;
    // What the shop's own margin would put on the shelf, read beside the price
    // the item carries now. It is only a reading: the field still holds the
    // real price, and applying the suggestion is a separate, audited act.
    Json? suggestion;
    if (isEdit) {
      try {
        suggestion = await ref
            .read(apiClientProvider)
            .getObject('/inventory/items/${existing['id']}/price-suggestion');
      } catch (_) {
        suggestion = null;
      }
    }
    final suggested = suggestion != null && text(suggestion, 'status') == 'OK'
        ? suggestion
        : null;
    if (!mounted) return;
    final canManageInventoryCost = user?.canManageInventoryCost ?? false;
    // Every warehouse the caller may receive into, and each one's shelves.
    final openingWarehouses = <FieldOption>[];
    final openingLocationsBy = <String, List<FieldOption>>{};
    final openingArabic = Localizations.localeOf(context).languageCode == 'ar';
    // Where opening stock lands: the branch default warehouse, shown to the user.
    String openingWhere = openingArabic
        ? 'حسابك غير مرتبط بفرع، فلا يمكن حفظ كمية افتتاحية.'
        : 'Your login has no branch, so opening stock cannot be saved.';
    String? openingWarehouseId;
    var openingAvailable = true;
    if (!isEdit && canManageInventoryCost && user?.branchId != null) {
      try {
        final client = ref.read(apiClientProvider);
        // The server answers with the warehouse it WILL write to for this
        // login (active, within the user's warehouse grants), through the same
        // resolver the save uses. The form never guesses it from a filtered list.
        final target = await client.get('/inventory/items/opening-target');
        final state = text(target, 'state');
        final branchRow = target['branch'];
        final branchName = branchRow is Map
            ? (openingArabic
                  ? text(
                      Map<String, dynamic>.from(branchRow),
                      'nameAr',
                      fallback: text(
                        Map<String, dynamic>.from(branchRow),
                        'nameEn',
                      ),
                    )
                  : text(
                      Map<String, dynamic>.from(branchRow),
                      'nameEn',
                      fallback: text(
                        Map<String, dynamic>.from(branchRow),
                        'nameAr',
                      ),
                    ))
            : '';
        if (state == 'ready' && target['warehouse'] is Map) {
          final first = Map<String, dynamic>.from(target['warehouse'] as Map);
          final warehouseName = openingArabic
              ? text(first, 'nameAr', fallback: text(first, 'nameEn'))
              : text(first, 'nameEn', fallback: text(first, 'nameAr'));
          final shownWarehouse = warehouseName.isEmpty
              ? text(first, 'code')
              : warehouseName;
          openingWhere = openingArabic
              ? 'الرصيد يُضاف على فرع: ${branchName.isEmpty ? 'فرعك' : branchName}. اختر المخزن من القائمة (المقترح: $shownWarehouse).'
              : 'Opening stock goes to branch: ${branchName.isEmpty ? 'your branch' : branchName}. Choose the warehouse below (suggested: $shownWarehouse).';
          final warehouseId = text(first, 'id');
          openingWarehouseId = warehouseId;
          // The server lists every permitted active warehouse of the branch;
          // an older answer with only the default still works.
          final offered = target['warehouses'] is List
              ? [
                  for (final w in target['warehouses'] as List)
                    if (w is Map) Map<String, dynamic>.from(w),
                ]
              : [first];
          for (final w in offered) {
            final id = text(w, 'id');
            final name = openingArabic
                ? text(w, 'nameAr', fallback: text(w, 'nameEn'))
                : text(w, 'nameEn', fallback: text(w, 'nameAr'));
            openingWarehouses.add(
              FieldOption(id, '${text(w, 'code')} - $name'),
            );
            final rows = await client.getList(
              '/inventory/locations',
              query: {'warehouseId': id},
            );
            final shelves = <FieldOption>[];
            for (final row in rows) {
              if (text(row, 'warehouseId') != id ||
                  row['isActive'] != true ||
                  row['deletedAt'] != null) {
                continue;
              }
              shelves.add(
                FieldOption(
                  text(row, 'id'),
                  '${text(row, 'code')} - ${openingArabic ? text(row, 'nameAr', fallback: text(row, 'nameEn')) : text(row, 'nameEn', fallback: text(row, 'nameAr'))}',
                ),
              );
            }
            openingLocationsBy[id] = shelves;
          }
        } else if (state == 'create') {
          openingWhere = openingArabic
              ? 'لا يوجد مخزن لفرعك حاليًا؛ سيُنشأ مخزن للفرع تلقائيًا عند الحفظ ويُسجَّل الرصيد عليه.'
              : 'Your branch has no warehouse yet; one is created for the branch on save and the stock is recorded on it.';
        } else if (state == 'inactive') {
          openingWhere = openingArabic
              ? 'كل مخازن فرعك غير مفعّلة، فلن يُحفظ رصيد افتتاحي حتى تفعّل مخزنًا.'
              : 'All warehouses of your branch are inactive, so opening stock will be refused until one is activated.';
        } else if (state == 'forbidden') {
          openingWhere = openingArabic
              ? 'لا تملك صلاحية استلام مخزون في مخازن فرعك، فلن يُحفظ رصيد افتتاحي. احفظ الصنف بدون كمية افتتاحية أو اطلب الصلاحية.'
              : 'You are not allowed to receive stock into your branch warehouses, so opening stock will be refused. Save without opening stock or ask for access.';
        } else {
          openingWhere = openingArabic
              ? 'تعذّر تحديد المخزن المستهدف للرصيد الافتتاحي.'
              : 'The opening stock warehouse could not be determined.';
        }
      } on Object {
        // The target could not be named, so the form offers no opening stock at
        // all (it must never write stock to an unnamed warehouse). Creating the
        // item itself is unaffected.
        openingAvailable = false;
        openingWarehouses.clear();
        openingLocationsBy.clear();
        openingWarehouseId = null;
        if (mounted) {
          showMessage(
            context,
            openingArabic
                ? 'تعذّر تحديد المخزن المستهدف، فلن يظهر الرصيد الافتتاحي في هذا النموذج. يمكنك حفظ الصنف بدونه.'
                : 'The opening stock warehouse could not be determined, so opening stock is not offered in this form. You can still save the item without it.',
            error: true,
          );
        }
      }
    }
    if (!mounted) return;
    // What an empty price means depends on the screen. A new item has no price
    // yet, so empty is saved as "no price", not as zero. On an existing item the
    // field is left out of the request entirely, so the price already on the
    // item stays untouched - the helper has to say which of the two happens,
    // because "empty = no price" would be a false promise there.
    final emptyPrice = isEdit
        ? (openingArabic
              ? 'فارغة = السعر الحالي بيفضل زي ما هو'
              : 'Empty = the current price stays as it is')
        : (openingArabic
              ? 'فارغة = بدون سعر (مش صفر)'
              : 'Empty = no price (not zero)');
    final values = await showFormSheet(
      context,
      exitRelay: _exitRelay,
      title: isEdit ? l10n.editItem : l10n.newItem,
      fields: [
        if (!isEdit)
          FieldSpec(
            'code',
            l10n.accountCode,
            maxLength: 30,
            required: true,
            section: openingArabic ? 'بيانات الصنف' : 'Item details',
          ),
        FieldSpec(
          'nameEn',
          openingArabic ? 'الاسم (إنجليزي)' : 'Name (English)',
          maxLength: 200,
          section: isEdit
              ? (openingArabic ? 'بيانات الصنف' : 'Item details')
              : null,
        ),
        FieldSpec('nameAr', 'الاسم (عربي)', maxLength: 200),
        FieldSpec('unit', l10n.unit, maxLength: 20),
        FieldSpec(
          'barcode',
          openingArabic ? 'الباركود' : 'Barcode',
          maxLength: 60,
          nullWhenEmpty: isEdit,
        ),
        // The description describes the item, so it sits with the item's own
        // details instead of below the stock block, where it read as a note
        // about the balance.
        FieldSpec(
          'notes',
          l10n.description,
          nullWhenEmpty: isEdit,
          maxLength: 1000,
          kind: FieldKind.multiline,
          maxLines: 2,
        ),
        if (canManageSalePrice)
          FieldSpec(
            'salePrice',
            l10n.salePrice,
            kind: FieldKind.decimal,
            helper: [
              emptyPrice,
              if (suggested != null)
                '${openingArabic ? 'السعر المقترح' : 'Suggested'}: '
                    '${formatAmount(asString(suggested['suggestedPrice']))}'
                    ' · ${openingArabic ? 'الفرق' : 'Difference'}: '
                    '${formatAmount(asString(suggested['difference']))}'
                    ' · ${openingArabic ? 'الهامش الفعلي' : 'Actual margin'}: '
                    '${asString(suggested['actualMarginPercent']) ?? '—'}%',
            ].join(' · '),
            section: openingArabic ? 'الأسعار والضريبة' : 'Prices and tax',
          ),
        if (canManagePurchasePrice)
          FieldSpec(
            'purchasePrice',
            l10n.unitsBarcodesFieldPurchasePrice,
            kind: FieldKind.decimal,
            helper: emptyPrice,
            section: canManageSalePrice
                ? null
                : (openingArabic ? 'الأسعار والضريبة' : 'Prices and tax'),
          ),
        FieldSpec(
          'taxRate',
          l10n.taxRate,
          kind: FieldKind.decimal,
          emptyValue: '0',
          helper: '0 - 100',
          section: (canManageSalePrice || canManagePurchasePrice)
              ? null
              : (openingArabic ? 'الأسعار والضريبة' : 'Prices and tax'),
        ),
        FieldSpec(
          'isStockTracked',
          l10n.isStockTracked,
          kind: FieldKind.toggle,
          section: openingArabic ? 'المخزون' : 'Stock',
          helper: openingArabic
              ? 'تتبّع المخزون لا يضيف كمية. الرصيد الافتتاحي أدناه يُرحّل عند الحفظ.'
              : 'Tracking adds no stock. Opening stock below posts when you save.',
        ),
        FieldSpec(
          'requiresBatch',
          openingArabic ? 'تتبع اللوط/الدفعات' : 'Lot / batch tracked',
          kind: FieldKind.toggle,
          // No section of its own: it belongs under the stock heading the field
          // above it opened, so the form keeps one stock section.
          helper: openingArabic
              ? 'كل حركة على الصنف لازم تسمّي اللوط اللي جت منه. يحتاج الصنف يكون متتبع في المخزون.'
              : 'Every movement must name the lot it came from. Needs the item to be stock-tracked.',
        ),
        if (!isEdit && canManageInventoryCost && openingAvailable) ...[
          FieldSpec(
            'openingQuantity',
            l10n.openingQuantity,
            kind: FieldKind.decimal,
            helper: openingArabic
                ? '$openingWhere الحفظ يضيف الكمية ويُرحّل قيد المخزون وحقوق الملكية فورًا.'
                : '$openingWhere Save immediately posts this stock and its inventory/equity entry.',
          ),
          if (openingWarehouses.isNotEmpty)
            FieldSpec(
              'openingWarehouseId',
              openingArabic
                  ? 'المخزن (للرصيد الافتتاحي)'
                  : 'Warehouse (opening stock)',
              kind: FieldKind.select,
              options: openingWarehouses,
              helper: openingArabic
                  ? 'المخزن الذي تُضاف إليه الكمية الافتتاحية.'
                  : 'The warehouse that receives the opening quantity.',
            ),
          FieldSpec(
            'openingStorageLocationId',
            openingArabic
                ? 'موقع الرصيد الافتتاحي (اختياري)'
                : 'Opening stock location (optional)',
            kind: FieldKind.select,
            dependsOn: openingWarehouses.isEmpty ? null : 'openingWarehouseId',
            options: const [],
            optionsBy: openingLocationsBy,
            helper: openingArabic
                ? 'اختياري: رف أو ممر داخل المخزن المختار أعلاه. إن تركته فارغًا يُسجَّل الرصيد على المخزن نفسه.'
                : 'Optional: a shelf or aisle inside the warehouse chosen above. If left empty the stock is recorded on the warehouse itself.',
          ),
          if (canManageInventoryCost)
            FieldSpec(
              'openingUnitCost',
              l10n.openingUnitCost,
              kind: FieldKind.decimal,
            ),
        ],
        // How long the supplier takes is a stock question - it feeds the
        // reorder suggestion - so it sits inside the stock block instead of
        // hanging below it with no heading of its own.
        FieldSpec(
          'leadTimeDays',
          openingArabic ? 'مدة التوريد (أيام)' : 'Lead time (days)',
          kind: FieldKind.integer,
          nullWhenEmpty: isEdit,
          helper: openingArabic
              ? 'كام يوم بياخد المورد لحد ما الصنف يوصل، من 1 لـ 180. سيبها فاضية لو مش عارف: اقتراح إعادة الطلب هيستخدم مدة المورد، وبعدها الافتراضي من الإعدادات.'
              : 'How many days the supplier takes to deliver, 1 to 180. Leave it empty if you do not know: the reorder suggestion uses the supplier lead time, then the company default.',
        ),
      ],
      initial:
          existing ??
          (openingWarehouseId != null
              ? {'openingWarehouseId': openingWarehouseId}
              : null),
      onSubmit: (draft) async {
        final client = ref.read(apiClientProvider);
        final payload = Map<String, dynamic>.from(draft);
        // Empty optional prices mean “no price supplied”, not a zero price and
        // not “clear the saved value”. Clearing remains an explicit workflow.
        // The warehouse the form named. The server refuses (nothing written) if it
        // is no longer the target; without it a stale form could write elsewhere.
        final wantsOpening =
            payload['openingQuantity']?.toString().trim().isNotEmpty ?? false;
        // The warehouse is mandatory whenever an opening quantity is entered;
        // the shelf or aisle stays optional.
        if (!isEdit &&
            wantsOpening &&
            openingWarehouses.isNotEmpty &&
            (payload['openingWarehouseId']?.toString().isEmpty ?? true)) {
          if (mounted) {
            showMessage(
              context,
              openingArabic
                  ? 'اختر المخزن الذي تُضاف إليه الكمية الافتتاحية.'
                  : 'Choose the warehouse that receives the opening quantity.',
              error: true,
            );
          }
          throw const FormSubmissionCancelled();
        }
        if (isEdit || !wantsOpening) {
          payload.remove('openingWarehouseId');
          payload.remove('openingStorageLocationId');
        }
        for (final key in ['salePrice', 'purchasePrice', 'openingUnitCost']) {
          final value = payload[key];
          if (value == null || value.toString().trim().isEmpty) {
            payload.remove(key);
          }
        }
        try {
          if (isEdit) {
            // The updatedAt the editor loaded: the server refuses the save if
            // someone else saved this item in between, instead of silently
            // overwriting their work.
            // A role that may edit items but not barcodes must still be able to correct a name: the
            // form carries the barcode field, and the server refuses any barcode key without the
            // barcode permission, so the key is left out of the save for that role.
            if (!(ref
                    .read(currentUserProvider)
                    ?.can('inventory.barcodes.manage') ??
                false)) {
              payload.remove('barcode');
            }
            final loadedAt = existing['updatedAt']?.toString();
            if (loadedAt != null && loadedAt.isNotEmpty) {
              payload['expectedUpdatedAt'] = loadedAt;
            }
            await client.patch(
              '/inventory/items/${existing['id']}',
              body: payload,
            );
          } else {
            await client.post('/inventory/items', body: payload);
          }
        } catch (error) {
          // A known refusal of a NEW item is rolled back by the server, so
          // nothing was created: show it and leave the form editable. Edits
          // and every other failure keep the "may have completed" lock.
          if (!isEdit && isKnownItemCreateRefusal(error)) rethrow;
          // The server may have committed before a transport error. Reload
          // the source instead of leaving dependent screens confidently stale.
          if (mounted) {
            ref.invalidate(itemsListProvider);
            ref.invalidate(itemsProvider);
            ref.invalidate(stockListProvider);
            ref.invalidate(journalEntriesProvider);
            invalidateDashboardAndReports(ref);
          }
          throw UncertainFormSubmission(error);
        }
      },
    );
    if (values == null || !mounted) return;

    setState(() => _busy = true);
    try {
      await ref.read(itemsListProvider.notifier).reload();
      ref.invalidate(itemsProvider);
      // Opening stock is written in the same transaction as the item, so the
      // cached stock table must be refreshed as well.
      ref.invalidate(stockListProvider);
      ref.invalidate(journalEntriesProvider);
      invalidateDashboardAndReports(ref);
      if (mounted) showMessage(context, l10n.createdSuccessfully);
    } on Failure catch (e) {
      if (mounted) showMessage(context, e, error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// The item's picture, on its own screen: an upload is not a form field.
  Future<void> _openPicture(Json row) async {
    // asString answers null for a missing or non-string value, so the empty
    // test has to come after the null one.
    final id = asString(row['id']) ?? '';
    if (id.isEmpty) return;
    final name = asString(row['nameEn']) ?? '';
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => Scaffold(
          appBar: AppBar(title: Text(context.l10n.itemPicture)),
          body: SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(name, style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 12),
                ItemPictureEditor(itemId: id),
              ],
            ),
          ),
        ),
      ),
    );
    // The row now shows a different picture (or none), so both the list and
    // the thumbnails it draws are dropped. Invalidating the list alone would
    // leave the old thumbnail, because it is cached under the page's key.
    if (mounted) {
      ref.invalidate(itemThumbnailsProvider);
      ref.read(itemsListProvider.notifier).reload();
    }
  }

  /// Units, packs and cartons for one item, each with its own code.
  ///
  /// The item's base unit is what stock is counted in; every other unit is a
  /// saved conversion factor. A barcode can belong to the item or to one unit,
  /// and a scan of a carton must mean a carton - which is why the unit's own
  /// factor is shown next to it instead of being assumed.
  Future<void> _manageUnits(Json row) async {
    final l10n = context.l10n;
    final itemId = text(row, 'id');
    final itemName = text(row, 'nameEn');
    final client = ref.read(apiClientProvider);
    final canManageBarcodes =
        ref.read(currentUserProvider)?.can('inventory.barcodes.manage') ??
        false;
    final currentUser = ref.read(currentUserProvider);
    final canSeePurchasePrice = currentUser?.canReadPurchasePrice ?? false;
    final canManagePurchasePrice = currentUser?.canManagePurchasePrice ?? false;
    final canManageSalePrice = currentUser?.canManageSalePrice ?? false;
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';

    Future<List<Map<String, dynamic>>> loadUnits() async {
      final response = await client.raw.get<Map<String, dynamic>>(
        '/inventory/items/$itemId/units',
      );
      final values = response.data?['items'] as List<dynamic>? ?? const [];
      return values
          .whereType<Map>()
          .map((value) => Map<String, dynamic>.from(value))
          .toList(growable: false);
    }

    Future<void> reload() async {
      ref.invalidate(itemsProvider);
      await ref.read(itemsListProvider.notifier).reload();
    }

    Future<void> submitUnit(Future<void> Function() action) async {
      try {
        await action();
      } catch (error) {
        if (mounted) {
          ref.invalidate(itemsListProvider);
          ref.invalidate(itemsProvider);
        }
        throw UncertainFormSubmission(error);
      }
    }

    while (mounted) {
      List<Map<String, dynamic>> units;
      try {
        units = await loadUnits();
      } catch (error) {
        if (mounted) await showAppError(context, error);
        return;
      }
      if (!mounted) return;

      final action = await showDialog<String>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: Text(l10n.unitsBarcodesTitle(itemName)),
          content: SizedBox(
            width: 560,
            child: units.isEmpty
                ? Text(l10n.unitsBarcodesEmpty)
                : ListView.separated(
                    shrinkWrap: true,
                    itemCount: units.length,
                    separatorBuilder: (_, _) => const Divider(height: 1),
                    itemBuilder: (context, index) {
                      final unit = units[index];
                      final isBase = unit['isBase'] == true;
                      final isActive = unit['isActive'] != false;
                      final unitId = '${unit['id'] ?? ''}';
                      return ListTile(
                        dense: true,
                        title: Text(
                          isActive
                              ? '${unit['unit'] ?? ''}'
                              : l10n.unitsBarcodesInactiveUnit(
                                  '${unit['unit'] ?? ''}',
                                ),
                          style: isActive
                              ? null
                              : const TextStyle(color: Colors.grey),
                        ),
                        subtitle: Text(
                          l10n.unitsBarcodesFactorBarcode(
                                '${unit['factor'] ?? ''}',
                                '${unit['barcode'] ?? '—'}',
                              ) +
                              (isActive
                                  ? ''
                                  : '  •  ${l10n.unitsBarcodesHidden}'),
                        ),
                        trailing: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              isBase
                                  ? l10n.unitsBarcodesBaseUnit
                                  : '× ${unit['factor'] ?? ''}',
                            ),
                            if (canManageBarcodes)
                              IconButton(
                                tooltip: l10n.unitsBarcodesGenerateTooltip,
                                icon: const Icon(Icons.qr_code_2, size: 20),
                                onPressed: () =>
                                    Navigator.of(dialogContext)
                                        .pop('code:$unitId'),
                              ),
                            IconButton(
                              tooltip: l10n.unitsBarcodesEditTooltip,
                              icon: const Icon(Icons.edit_outlined, size: 20),
                              onPressed: () =>
                                  Navigator.of(dialogContext)
                                      .pop('edit:$unitId'),
                            ),
                            if (!isBase && !isActive)
                              IconButton(
                                tooltip: l10n.unitsBarcodesReactivateTooltip,
                                icon: const Icon(
                                  Icons.check_circle_outline,
                                  size: 20,
                                ),
                                onPressed: () =>
                                    Navigator.of(dialogContext)
                                        .pop('reactivate:$unitId'),
                              ),
                            if (isBase || isActive)
                              IconButton(
                                tooltip: isBase
                                    ? l10n.unitsBarcodesBaseCannotRemove
                                    : l10n.unitsBarcodesRemoveTooltip,
                                icon: const Icon(
                                  Icons.delete_outline,
                                  size: 20,
                                ),
                                onPressed: isBase
                                    ? null
                                    : () =>
                                          Navigator.of(dialogContext)
                                              .pop('delete:$unitId'),
                              ),
                          ],
                        ),
                      );
                    },
                  ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: Text(
                MaterialLocalizations.of(dialogContext).closeButtonLabel,
              ),
            ),
            OutlinedButton.icon(
              onPressed:
                  units.any(
                    (unit) => '${unit['barcode'] ?? ''}'.trim().isNotEmpty,
                  )
                  ? () => Navigator.of(dialogContext).pop('labels')
                  : null,
              icon: const Icon(Icons.print_outlined, size: 18),
              label: Text(l10n.unitsBarcodesPrintLabels),
            ),
            FilledButton.icon(
              onPressed: () => Navigator.of(dialogContext).pop('add'),
              icon: const Icon(Icons.add),
              label: Text(l10n.unitsBarcodesAdd),
            ),
          ],
        ),
      );
      if (action == null || !mounted) return;

      if (action == 'add') {
        final values = await showFormSheet(
          context,
          exitRelay: _exitRelay,
          title: l10n.unitsBarcodesAdd,
          fields: [
            FieldSpec(
              'unit',
              l10n.unitsBarcodesFieldUnit,
              maxLength: 40,
              required: true,
            ),
            FieldSpec(
              'factor',
              l10n.unitsBarcodesFieldFactor,
              kind: FieldKind.decimal,
              required: true,
              helper: l10n.unitsBarcodesFactorHelper,
            ),
            if (canManageBarcodes)
              FieldSpec(
                'barcode',
                l10n.unitsBarcodesFieldBarcode,
                maxLength: 60,
              ),
            if (canManageSalePrice)
              FieldSpec(
                'salePrice',
                l10n.unitsBarcodesFieldSalePrice,
                kind: FieldKind.decimal,
              ),
            if (canManagePurchasePrice)
              FieldSpec(
                'purchasePrice',
                l10n.unitsBarcodesFieldPurchasePrice,
                kind: FieldKind.decimal,
              ),
          ],
          onSubmit: (draft) => submitUnit(() async {
            await client.post('/inventory/items/$itemId/units', body: draft);
          }),
        );
        if (values == null || !mounted) return;
        await reload();
        if (mounted) showMessage(context, l10n.unitsBarcodesAdded);
        continue;
      }

      if (action == 'labels') {
        if (!mounted) return;
        await showDialog<void>(
          context: context,
          builder: (_) => BarcodeLabelsDialog(
            itemId: itemId,
            itemName: itemName,
            units: units
                .map(
                  (unit) => LabelUnitSelection(
                    unitId: '${unit['id'] ?? ''}',
                    unitName: '${unit['unit'] ?? ''}',
                    barcode: '${unit['barcode'] ?? ''}'.trim().isEmpty
                        ? null
                        : '${unit['barcode']}',
                    isActive: unit['isActive'] != false,
                  ),
                )
                .toList(growable: false),
          ),
        );
        continue;
      }

      final parts = action.split(':');
      final verb = parts.first;
      final unitId = parts.length > 1 ? parts.sublist(1).join(':') : '';
      final unit = units.firstWhere(
        (value) => '${value['id'] ?? ''}' == unitId,
        orElse: () => const <String, dynamic>{},
      );
      final isBase = unit['isBase'] == true;

      if (verb == 'code') {
        try {
          await client.post(
            '/inventory/items/$itemId/units/$unitId/barcode',
            body: const {},
          );
          await reload();
          if (mounted) showMessage(context, l10n.unitsBarcodesBarcodeGenerated);
        } catch (error) {
          if (mounted) {
            ref.invalidate(itemsListProvider);
            ref.invalidate(itemsProvider);
            await showAppError(context, error);
          }
        }
        continue;
      }

      if (verb == 'reactivate') {
        try {
          await client.post(
            '/inventory/items/$itemId/units/$unitId/reactivate',
          );
          await reload();
          if (mounted) showMessage(context, l10n.unitsBarcodesReactivated);
        } catch (error) {
          if (mounted) {
            ref.invalidate(itemsListProvider);
            ref.invalidate(itemsProvider);
            await showAppError(context, error);
          }
        }
        continue;
      }

      if (verb == 'delete') {
        final ok = await confirmAction(
          context,
          title: l10n.unitsBarcodesRemoveTitle,
          // The server deletes only a unit no document ever used; a used unit
          // is deactivated instead, so past documents keep their unit label.
          message: l10n.unitsBarcodesRemoveConfirm('${unit['unit'] ?? ''}'),
          confirmLabel: l10n.removeLine,
          destructive: true,
        );
        if (!ok || !mounted) return;
        try {
          final response = await client.delete(
            '/inventory/items/$itemId/units/$unitId',
          );
          await reload();
          if (mounted) {
            final deactivated = response['deactivated'] == true;
            showMessage(
              context,
              deactivated
                  ? l10n.unitsBarcodesDeactivated
                  : l10n.unitsBarcodesRemoved,
            );
          }
        } catch (error) {
          if (mounted) {
            ref.invalidate(itemsListProvider);
            ref.invalidate(itemsProvider);
            await showAppError(context, error);
          }
        }
        continue;
      }

      if (verb == 'edit') {
        final values = await showFormSheet(
          context,
          exitRelay: _exitRelay,
          title: l10n.unitsBarcodesEditTitle,
          initial: {
            'unit': unit['unit'],
            'factor': unit['factor'],
            if (canManageBarcodes) 'barcode': unit['barcode'],
            if (canManageSalePrice && (currentUser?.canReadSalePrice ?? false))
              'salePrice': unit['salePrice'],
            if (canManagePurchasePrice && canSeePurchasePrice)
              'purchasePrice': unit['purchasePrice'],
            'isDefaultSale': unit['isDefaultSale'] == true,
            'isDefaultPurchase': unit['isDefaultPurchase'] == true,
          },
          fields: [
            FieldSpec(
              'unit',
              l10n.unitsBarcodesFieldUnit,
              maxLength: 40,
              required: true,
              helper: isBase ? l10n.unitsBarcodesBaseCannotRenameHelper : null,
            ),
            FieldSpec(
              'factor',
              l10n.unitsBarcodesFieldFactor,
              kind: FieldKind.decimal,
              required: true,
              helper: isBase
                  ? l10n.unitsBarcodesBaseFactorHelper
                  : l10n.unitsBarcodesFactorEditHelper,
            ),
            if (canManageBarcodes)
              FieldSpec(
                'barcode',
                l10n.unitsBarcodesFieldBarcode,
                maxLength: 60,
              ),
            if (canManageSalePrice)
              FieldSpec(
                'salePrice',
                l10n.unitsBarcodesFieldSalePrice,
                kind: FieldKind.decimal,
              ),
            if (canManagePurchasePrice)
              FieldSpec(
                'purchasePrice',
                l10n.unitsBarcodesFieldPurchasePrice,
                kind: FieldKind.decimal,
              ),
            FieldSpec(
              'isDefaultSale',
              isArabic ? 'وحدة البيع الافتراضية' : 'Default sales unit',
              kind: FieldKind.toggle,
            ),
            FieldSpec(
              'isDefaultPurchase',
              isArabic ? 'وحدة الشراء الافتراضية' : 'Default purchase unit',
              kind: FieldKind.toggle,
            ),
          ],
          onSubmit: (draft) => submitUnit(() async {
            await client.patch(
              '/inventory/items/$itemId/units/$unitId',
              body: draft,
            );
          }),
        );
        if (values == null || !mounted) return;
        await reload();
        if (mounted) showMessage(context, l10n.unitsBarcodesUpdated);
      }
    }
  }

  /// The price the shop's margin would put on this item, beside the price it
  /// carries, and the one button that puts it there. Applying needs the
  /// pricing permission, and the server writes the change to the audit log.
  Future<void> _showSuggestion(Json row) async {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    Json suggestion;
    try {
      suggestion = await ref
          .read(apiClientProvider)
          .getObject('/inventory/items/${row['id']}/price-suggestion');
    } catch (error) {
      if (mounted) await showAppError(context, error);
      return;
    }
    if (!mounted) return;
    final status = text(suggestion, 'status');
    final ready = status == 'OK';
    String line(String label, String value) => '$label: $value';
    final applied = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(arabic ? 'السعر المقترح' : 'Suggested price'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '${text(row, 'code')} — '
              '${arabic ? text(row, 'nameAr') : text(row, 'nameEn')}',
            ),
            const SizedBox(height: 8),
            if (!ready)
              Text(switch (status) {
                'NO_COST' =>
                  arabic ? 'متوسط تكلفة الوحدة غير محدد، فمفيش اقتراح.' : 'The average unit cost is not known, so there is no suggestion.',
                'NO_MARGIN' =>
                  arabic
                      ? 'الهامش المستهدف غير محدد. حدده من إعدادات اقتراح سعر البيع.'
                      : 'No target margin is set. Set it in the sale price settings.',
                _ =>
                  arabic
                      ? 'اقتراح سعر البيع متوقف من الإعدادات.'
                      : 'Sale price suggestions are switched off.',
              })
            else ...[
              Text(
                line(
                  arabic ? 'متوسط تكلفة الوحدة' : 'Average unit cost',
                  formatAmount(asString(suggestion['averageCost'])),
                ),
              ),
              Text(
                line(
                  arabic ? 'الهامش المستهدف' : 'Target margin',
                  '${asString(suggestion['targetMarginPercent']) ?? '—'}%',
                ),
              ),
              Text(
                line(
                  arabic ? 'السعر المقترح' : 'Suggested price',
                  formatAmount(asString(suggestion['suggestedPrice'])),
                ),
              ),
              Text(
                line(
                  arabic ? 'السعر الحالي' : 'Current price',
                  formatAmount(asString(suggestion['currentPrice'])),
                ),
              ),
              Text(
                line(
                  arabic ? 'الفرق' : 'Difference',
                  formatAmount(asString(suggestion['difference'])),
                ),
              ),
              Text(
                line(
                  arabic
                      ? 'الهامش الفعلي عند السعر الحالي'
                      : 'Actual margin at the current price',
                  '${asString(suggestion['actualMarginPercent']) ?? '—'}%',
                ),
              ),
            ],
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(arabic ? 'إلغاء' : 'Cancel'),
          ),
          if (ready)
            FilledButton(
              onPressed: () => Navigator.of(context).pop(true),
              child: Text(
                arabic ? 'تطبيق السعر المقترح' : 'Apply the suggested price',
              ),
            ),
        ],
      ),
    );
    if (applied != true || !mounted) return;
    setState(() => _busy = true);
    try {
      await ref
          .read(apiClientProvider)
          .post('/inventory/items/${row['id']}/apply-suggested-price');
      await ref.read(itemsListProvider.notifier).reload();
      if (mounted) {
        showMessage(
          context,
          arabic
              ? 'تم تطبيق السعر المقترح.'
              : 'The suggested price was applied.',
        );
      }
    } catch (error) {
      if (mounted) await showAppError(context, error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _toggleActive(Json row) async {
    // Asking first, acting second. The row is not busy while the question is
    // on screen: the button only becomes busy once the person answers, so the
    // confirmation is never blocked by an earlier action.
    if (_busy) return;
    final l10n = context.l10n;
    final isActive = flag(row, 'isActive', fallback: true);
    if (isActive) {
      final ok = await confirmAction(
        context,
        title: l10n.deactivate,
        message: Localizations.localeOf(context).languageCode == 'ar'
            ? 'سيصبح الصنف غير نشط ولن يظهر عند إنشاء مستندات جديدة، وتبقى المستندات السابقة كما هي. يمكنك إعادة تفعيله لاحقًا.'
            : 'The item will become inactive and will not appear when new documents are created. Past documents stay as they are. You can activate it again later.',
        confirmLabel: l10n.deactivate,
        destructive: true,
      );
      if (!ok || !mounted) return;
    }
    setState(() => _busy = true);
    try {
      final client = ref.read(apiClientProvider);
      if (isActive) {
        await client.post('/inventory/items/${row['id']}/deactivate');
      } else {
        await client.patch(
          '/inventory/items/${row['id']}',
          body: {'isActive': true},
        );
      }
      await ref.read(itemsListProvider.notifier).reload();
      ref.invalidate(itemsProvider);
      // Opening stock is written in the same transaction as the item, so the
      // cached stock table must be refreshed as well.
      ref.invalidate(stockListProvider);
      if (mounted) {
        showMessage(
          context,
          isActive
              ? ((Localizations.localeOf(context).languageCode == 'ar')
                    ? 'تم إيقاف الصنف.'
                    : 'The item was deactivated.')
              : ((Localizations.localeOf(context).languageCode == 'ar')
                    ? 'تم تفعيل الصنف.'
                    : 'The item was activated.'),
        );
      }
    } catch (error) {
      if (mounted) {
        ref.invalidate(itemsListProvider);
        ref.invalidate(itemsProvider);
        ref.invalidate(stockListProvider);
        await showAppError(context, error);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Loads a ready catalogue for one activity. The server adds only the items
  /// the company does not already have, so pressing it again is harmless and a
  /// price the shop changed stays changed.
  Future<void> _loadCatalogue() async {
    final activity = await showDialog<String>(
      context: context,
      builder: (_) => const _CatalogueActivityDialog(),
    );
    if (activity == null || !mounted) return;
    setState(() => _busy = true);
    try {
      final result = await ref
          .read(apiClientProvider)
          .post('/inventory/items/catalogue', body: {'activity': activity});
      if (!mounted) return;
      ref.invalidate(itemsListProvider);
      ref.invalidate(stockListProvider);
      final created = result['created'] ?? 0;
      final skipped = result['skipped'] ?? 0;
      final arabic = Localizations.localeOf(context).languageCode == 'ar';
      showMessage(
        context,
        arabic
            ? 'تم تحميل $created صنف. $skipped صنف كان موجودًا قبل كده ولم يتغيّر.'
            : 'Loaded $created items. $skipped were already there and were left alone.',
      );
    } catch (error) {
      if (mounted) await showAppError(context, error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final canSeeSalePrice =
        ref.watch(currentUserProvider)?.canReadSalePrice ?? false;
    final canReadLocations =
        ref.watch(currentUserProvider)?.can('inventory.warehouses.read') ??
        false;
    final canManageSalePrice =
        ref.watch(currentUserProvider)?.canManageSalePrice ?? false;
    final canCreateItems =
        ref.watch(currentUserProvider)?.can('inventory.items.create') ?? false;
    final async = ref.watch(itemsListProvider);

    return ModuleScaffold(
      title: l10n.items,
      // The export control sits with the other controls rather than in the
      // header's far corner, so the row reads search, sort, export, new, more -
      // the same order on every list that carries the group.
      actions: const [],
      // The header actions live in an AppBar, which measures them with an
      // unbounded width. A Row there reported "RenderFlex overflowed" on a
      // narrow window instead of moving the button below the search box; a
      // Wrap gives each child its own width and wraps the rest.
      trailing: Wrap(
        spacing: 12,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          SearchField(
            hint: l10n.searchItems,
            onChanged: (value) {
              final typed = value.trim();
              setState(() => _query = typed);
              // The search is answered by the server, so typing asks the
              // catalogue for a page of matches instead of filtering a copy of
              // the whole catalogue held in memory.
              _searchTimer?.cancel();
              _searchTimer = Timer(const Duration(milliseconds: 300), () {
                if (!mounted) return;
                _applyFilters();
              });
            },
          ),
          // Ordering by the balance: the figure is a sum over every warehouse,
          // so the server does the ordering. Two choices only - highest first,
          // lowest first - and the third entry goes back to the catalogue's
          // own order by code.
          PopupMenuButton<String>(
            key: const ValueKey('items-sort'),
            tooltip: Localizations.localeOf(context).languageCode == 'ar'
                ? 'ترتيب'
                : 'Sort',
            initialValue: _sort == null ? 'code' : 'balance-$_dir',
            onSelected: (value) {
              setState(() {
                if (value == 'code') {
                  _sort = null;
                  _dir = 'asc';
                } else {
                  _sort = 'balance';
                  _dir = value == 'balance-desc' ? 'desc' : 'asc';
                }
              });
              _applyFilters();
            },
            itemBuilder: (context) => [
              PopupMenuItem(
                value: 'code',
                child: Text(
                  Localizations.localeOf(context).languageCode == 'ar'
                      ? 'الكود'
                      : 'Code',
                ),
              ),
              PopupMenuItem(
                value: 'balance-desc',
                child: Text(
                  Localizations.localeOf(context).languageCode == 'ar'
                      ? 'الرصيد: الأعلى أولًا'
                      : 'Balance: highest first',
                ),
              ),
              PopupMenuItem(
                value: 'balance-asc',
                child: Text(
                  Localizations.localeOf(context).languageCode == 'ar'
                      ? 'الرصيد: الأقل أولًا'
                      : 'Balance: lowest first',
                ),
              ),
            ],
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 10),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.sort_outlined, size: 18),
                  const SizedBox(width: 6),
                  Text(
                    _sort == 'balance'
                        ? (Localizations.localeOf(context).languageCode == 'ar'
                              ? 'الرصيد ${_dir == 'desc' ? '↓' : '↑'}'
                              : 'Balance ${_dir == 'desc' ? '↓' : '↑'}')
                        : (Localizations.localeOf(context).languageCode == 'ar'
                              ? 'ترتيب'
                              : 'Sort'),
                  ),
                ],
              ),
            ),
          ),
          ListExportActions(
            list: 'items',
            filters: {if (_query.isNotEmpty) 'q': _query},
          ),
          // A shop starts with a shelf. One press loads the activity's items;
          // the server adds only what is missing, so a second press is
          // harmless and an edited price stays edited.
          if (canCreateItems)
            OutlinedButton.icon(
              onPressed: _busy ? null : _loadCatalogue,
              icon: const Icon(Icons.playlist_add_outlined),
              label: Text(
                Localizations.localeOf(context).languageCode == 'ar'
                    ? 'تحميل قائمة أصناف جاهزة'
                    : 'Load a ready item catalogue',
              ),
            ),
          FilledButton.icon(
            onPressed: _busy ? null : () => _save(),
            icon: const Icon(Icons.add),
            label: Text(l10n.newItem),
          ),
          // Backup, restore and the bulk reprice behind one button: six
          // controls in a daily header read as clutter, and none of these
          // three is daily work. Nothing was removed - one click each.
          MasterDataBackupActions(
            kind: 'items',
            compact: true,
            extras: [
              if (canManageSalePrice)
                ListMenuExtra(
                  label: l10n.bulkRepriceButton,
                  icon: Icons.price_change_outlined,
                  onSelected: () async {
                    final changed = await showBulkRepriceDialog(
                      context,
                      canSeeCost: canSeeSalePrice,
                    );
                    if (changed && mounted) {
                      await ref.read(itemsListProvider.notifier).reload();
                    }
                  },
                ),
            ],
            onRestored: () {
              ref.invalidate(itemsListProvider);
              ref.invalidate(itemsProvider);
            },
          ),
        ],
      ),
      body: AsyncStateView<List<Json>>(
        value: async,
        onRetry: () => ref.read(itemsListProvider.notifier).reload(),
        isEmpty: (rows) => _filter(rows).isEmpty,
        emptyMessage: l10n.noItems,
        data: (rows) {
          final visible = _filter(rows);
          // Only the rows on screen are asked about, and only once: a filtered
          // catalogue does not fetch pictures for items it is not drawing.
          final ids = [
            for (final row in visible)
              if (text(row, 'id').isNotEmpty) text(row, 'id'),
          ];
          // A thumbnail is decoration. Watching this provider rethrows the
          // error it caught into the screen build, which took the whole
          // catalogue down - no rows, no row actions - for a 32-pixel square.
          // Reading the current value and ignoring a pending or failed future
          // keeps the list itself independent of the picture endpoint.
          Map<String, Uint8List> pictures = const {};
          if (ids.isNotEmpty) {
            final thumbnails = ref.watch(
              itemThumbnailsProvider(_thumbnailKey(ids)),
            );
            if (thumbnails.hasValue) {
              pictures = thumbnails.value ?? const {};
            }
          }
          return _withMore(
            visible,
            RecordsTable(
              rows: visible,
              columns: [
                ColumnSpec(
                  l10n.accountCode,
                  value: (r) => text(r, 'code'),
                  emphasise: true,
                  // The item's own picture sits with its code rather than in a
                  // column of its own: on a phone the first column is the card's
                  // headline, and a headline of nothing but a picture would lose
                  // the code the rest of the app refers to.
                  leading: (row) =>
                      ItemThumbnail(bytes: pictures[text(row, 'id')]),
                ),
                // One name column in the language of the screen (the other name is
                // the fallback), so an Arabic screen has no English column header.
                ColumnSpec(
                  Localizations.localeOf(context).languageCode == 'ar'
                      ? 'الاسم'
                      : 'Name',
                  value: (r) =>
                      Localizations.localeOf(context).languageCode == 'ar'
                      ? text(r, 'nameAr', fallback: text(r, 'nameEn'))
                      : text(r, 'nameEn', fallback: text(r, 'nameAr')),
                ),
                ColumnSpec(l10n.unit, value: (r) => text(r, 'unit')),
                // The balance: the item's on-hand total over EVERY warehouse of
                // the company, added up by the server in one grouped read for the
                // page. It is a quantity, so it is drawn like the other quantities
                // (42.5, not 42.5000), and an item with no stock shows 0 rather
                // than an empty cell.
                ColumnSpec(
                  Localizations.localeOf(context).languageCode == 'ar'
                      ? 'الرصيد'
                      : 'Balance',
                  numeric: true,
                  value: (r) => formatQuantity(asString(r['stockBalance'])),
                ),
                if (canSeeSalePrice)
                  ColumnSpec(
                    l10n.salePrice,
                    numeric: true,
                    value: (r) => formatAmount(asString(r['salePrice'])),
                  ),
                ColumnSpec(
                  l10n.taxRate,
                  numeric: true,
                  value: (r) => formatQuantity(asString(r['taxRate'])),
                ),
                ColumnSpec(
                  l10n.isStockTracked,
                  value: (r) => flag(r, 'isStockTracked')
                      ? l10n.stockTracked
                      : l10n.stockNotTracked,
                ),
                ColumnSpec(
                  Localizations.localeOf(context).languageCode == 'ar'
                      ? 'اللوط'
                      : 'Lot',
                  value: (r) => flag(r, 'requiresBatch')
                      ? (Localizations.localeOf(context).languageCode == 'ar'
                            ? 'متتبَّع'
                            : 'Tracked')
                      : '—',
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
                // The item's own report, on the item that was pressed. Reading a
                // card is the question a person asks while looking at the item,
                // not a separate trip to the reports screen to find it again.
                IconButton(
                  tooltip: Localizations.localeOf(context).languageCode == 'ar'
                      ? 'بطاقة الصنف'
                      : 'Item card',
                  icon: const Icon(Icons.receipt_long_outlined, size: 20),
                  onPressed: () => context.push(
                    itemReportRoute(
                      'item-card',
                      text(row, 'id'),
                      label: _itemLabel(row),
                    ),
                  ),
                ),
                IconButton(
                  tooltip: Localizations.localeOf(context).languageCode == 'ar'
                      ? 'حركة الصنف'
                      : 'Item movement',
                  icon: const Icon(Icons.timeline_outlined, size: 20),
                  onPressed: () => context.push(
                    itemReportRoute(
                      'item-movement',
                      text(row, 'id'),
                      label: _itemLabel(row),
                    ),
                  ),
                ),
                if (canReadLocations)
                  IconButton(
                    tooltip:
                        Localizations.localeOf(context).languageCode == 'ar'
                        ? 'مواقع الصنف والكميات'
                        : 'Item locations and quantities',
                    icon: const Icon(Icons.location_on_outlined, size: 20),
                    onPressed: () => Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => ItemLocationsScreen(
                          itemId: text(row, 'id'),
                          itemName: text(
                            row,
                            Localizations.localeOf(context).languageCode == 'ar'
                                ? 'nameAr'
                                : 'nameEn',
                          ),
                        ),
                      ),
                    ),
                  ),
                IconButton(
                  // The picture is edited on its own screen because changing it
                  // uploads a file, which the plain field sheet cannot do.
                  tooltip: l10n.itemPicture,
                  icon: const Icon(Icons.image_outlined, size: 20),
                  onPressed: _busy ? null : () => _openPicture(row),
                ),
                if (canManageSalePrice)
                  IconButton(
                    tooltip:
                        Localizations.localeOf(context).languageCode == 'ar'
                        ? 'السعر المقترح'
                        : 'Suggested price',
                    icon: const Icon(Icons.price_change_outlined, size: 20),
                    onPressed: _busy ? null : () => _showSuggestion(row),
                  ),
                IconButton(
                  tooltip: l10n.edit,
                  icon: const Icon(Icons.edit_outlined, size: 20),
                  onPressed: _busy ? null : () => _save(existing: row),
                ),
                IconButton(
                  tooltip: l10n.unitsBarcodesTooltip,
                  icon: const Icon(Icons.qr_code_2_outlined, size: 20),
                  onPressed: _busy ? null : () => _manageUnits(row),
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
            ),
          );
        },
      ),
    );
  }

  /// The item as the shop names it: its code and its name.
  String _itemLabel(Json row) {
    final code = text(row, 'code');
    final ar = Localizations.localeOf(context).languageCode == 'ar';
    final name = ar
        ? (text(row, 'nameAr').isNotEmpty
              ? text(row, 'nameAr')
              : text(row, 'nameEn'))
        : (text(row, 'nameEn').isNotEmpty
              ? text(row, 'nameEn')
              : text(row, 'nameAr'));
    return name.isEmpty ? code : '$code - $name';
  }

  /// The table, with the "show more" line under it when the server holds more
  /// rows than the page on screen.
  Widget _withMore(List<Json> rows, Widget table) {
    final notifier = ref.read(itemsListProvider.notifier);
    if (!notifier.hasMore) return table;
    return Column(
      children: [
        Expanded(child: table),
        LoadMoreBar(
          shown: rows.length,
          total: notifier.total,
          arabic: Localizations.localeOf(context).languageCode == 'ar',
          onLoadMore: notifier.loadMore,
        ),
      ],
    );
  }

  /// Reads the catalogue again with the current search AND the current order.
  /// Both are the server's, so a sort never disagrees with what was searched.
  void _applyFilters() {
    ref.read(itemsListProvider.notifier).applyFilters({
      if (_query.isNotEmpty) 'q': _query,
      if (_sort case final sort?) ...{'sort': sort, 'dir': _dir},
    });
  }

  List<Json> _filter(List<Json> rows) {
    if (_query.isEmpty) return rows;
    final needle = _query.toLowerCase();
    return rows
        .where(
          (r) =>
              text(r, 'code').containsSearch(needle) ||
              text(r, 'nameEn').containsSearch(needle) ||
              text(r, 'nameAr').contains(_query),
        )
        .toList(growable: false);
  }
}

/// The activities a shop can start with. The codes and names are the server's
/// own catalogue keys; the sheet only names them.
class _CatalogueActivityDialog extends StatelessWidget {
  const _CatalogueActivityDialog();

  static const activities = <(String, String, String)>[
    ('GROCERY', 'بقالة', 'Grocery'),
    ('CLOTHING', 'ملابس وأحذية', 'Clothing and shoes'),
    ('AUTO_PARTS', 'قطع غيار سيارات', 'Car spare parts'),
    ('HOUSEHOLD', 'أدوات منزلية', 'Household goods'),
    ('BUILDING', 'مواد بناء', 'Building materials'),
    ('PHARMACY', 'صيدلية', 'Pharmacy'),
    ('OFFICE', 'مستلزمات مكتبية', 'Office supplies'),
    ('ELECTRICAL', 'أجهزة كهربائية', 'Electrical appliances'),
  ];

  @override
  Widget build(BuildContext context) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return AlertDialog(
      title: Text(
        arabic ? 'تحميل قائمة أصناف جاهزة' : 'Load a ready item catalogue',
      ),
      content: SizedBox(
        width: 420,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 460),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  arabic
                      ? 'اختار نشاط المحل، والأصناف الجاهزة بتضاف مرة واحدة. اللي موجود بالفعل مش بيتكرر ولا بيتغيّر سعره.'
                      : 'Choose the shop’s activity. The catalogue is added once; anything already there is left alone, price included.',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: 12),
                for (final (id, nameAr, nameEn) in activities)
                  ListTile(
                    dense: true,
                    leading: const Icon(Icons.playlist_add_outlined),
                    title: Text(arabic ? nameAr : nameEn),
                    onTap: () => Navigator.of(context).pop(id),
                  ),
              ],
            ),
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(arabic ? 'إلغاء' : 'Cancel'),
        ),
      ],
    );
  }
}
