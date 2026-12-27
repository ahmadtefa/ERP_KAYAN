import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/json/json_utils.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/platform/download_request.dart';
import '../../../../shared/widgets/download_feedback.dart';
import '../../../../shared/widgets/load_more_bar.dart';
import '../../../../shared/widgets/item_picker_dialog.dart';
import '../../../../shared/widgets/records_table.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';

/// The reports the inventory module can answer.
///
/// The list is read from the server rather than written down here: the
/// catalogue endpoint returns each report with the filters it understands, so
/// a report added to the backend appears here without a second list to keep in
/// step - and a report removed stops being offered instead of failing when
/// pressed.
final _warehouseOptionsProvider = FutureProvider<List<Json>>((ref) async {
  try {
    return await ref.read(apiClientProvider).getList('/inventory/warehouses');
  } catch (_) {
    // The API still applies all assigned grants automatically when the caller
    // is not permitted to browse the warehouse catalogue.
    return const [];
  }
});

/// The catalogue answer itself, so the report list and what this installation
/// can export come from one request instead of two.
final _catalogueResponseProvider = FutureProvider<Json>((ref) async {
  return ref.read(apiClientProvider).get('/inventory/reports');
});

final _catalogueProvider = FutureProvider<List<Json>>((ref) async {
  final response = await ref.watch(_catalogueResponseProvider.future);
  final reports = response['reports'];
  if (reports is! List) return const [];
  return reports
      .whereType<Map>()
      .map((row) => Map<String, dynamic>.from(row))
      .toList(growable: false);
});

/// How many rows one page of a report carries.
///
/// A shop has thousands of items, and a report that sends all of them makes the
/// screen build every row at once: measured on this table, fifty rows take about
/// half a second to show and two thousand take seven. The server sends a page
/// and says how many rows exist in all.
const _pageSize = 50;

/// One report's first page, keyed by slug so switching reports does not show the
/// previous report's rows while the new one loads.
final _reportProvider =
    FutureProvider.family<Json, ({String slug, String? itemId})>((ref, key) async {
  final filter = ref.watch(_reportFilterProvider);
  return ref.read(apiClientProvider).get(
    '/inventory/reports/${key.slug}',
    query: {
      ...filter,
      // A card opened from the item itself carries that item until the person
      // chooses another one here.
      'itemId': filter['itemId'] ?? key.itemId,
      'page': 1,
      'pageSize': _pageSize,
    }..removeWhere((_, value) => value == null),
  );
});

/// What this installation can hand back as a file, from the same catalogue
/// request the screen already makes.
final _capabilitiesProvider = FutureProvider<Json>((ref) async {
  final response = await ref.watch(_catalogueResponseProvider.future);
  final capabilities = response['capabilities'];
  return capabilities is Map
      ? Map<String, dynamic>.from(capabilities)
      : <String, dynamic>{};
});

/// The filter the whole screen shares. Only the keys a report declares are
/// read from it, so one set of controls serves twenty reports.
/// Riverpod 3 removed `StateProvider`; a `Notifier` is the supported way to
/// hold a value a widget both reads and writes.
class _ReportFilter extends Notifier<Map<String, dynamic>> {
  @override
  Map<String, dynamic> build() => const {};

  void set(String key, dynamic value) {
    final next = {...state};
    if (value == null) {
      next.remove(key);
    } else {
      next[key] = value;
    }
    state = next;
  }

  void clear() => state = const {};
}

final _reportFilterProvider =
    NotifierProvider<_ReportFilter, Map<String, dynamic>>(_ReportFilter.new);

class _SelectedReport extends Notifier<String?> {
  @override
  String? build() => null;

  void select(String? id) => state = id;
}

final _selectedReportProvider =
    NotifierProvider<_SelectedReport, String?>(_SelectedReport.new);

/// The route an item's own card and movement report live at.
///
/// The item screen opens the report on the item it was pressed on, so the
/// person never has to find that item again in a picker.
String itemReportRoute(String slug, String itemId, {String? label}) {
  final name = label == null || label.isEmpty
      ? ''
      : '&itemName=${Uri.encodeQueryComponent(label)}';
  return '/inventory/reports?report=$slug&itemId=${Uri.encodeQueryComponent(itemId)}$name';
}

class InventoryReportsScreen extends ConsumerStatefulWidget {
  const InventoryReportsScreen({
    super.key,
    this.initialReportSlug,
    this.initialItemId,
    this.initialItemLabel,
  });

  final String? initialReportSlug;

  /// The item the report was opened on, when it was opened from the item
  /// itself. Null leaves the report to the screen's own picker.
  final String? initialItemId;

  /// That item's code and name, so the filter reads as the item and not as the
  /// identifier the route carries.
  final String? initialItemLabel;

  @override
  ConsumerState<InventoryReportsScreen> createState() =>
      _InventoryReportsScreenState();
}

class _InventoryReportsScreenState
    extends ConsumerState<InventoryReportsScreen> {
  bool _exporting = false;

  /// The rows read after the first page, per report, and how many pages are on
  /// screen. A page never outlives the report or the filters it answered.
  final Map<String, List<Json>> _more = {};
  final Map<String, int> _pages = {};
  /// The filters the extra pages answered. A page read for one question is
  /// never appended to another question's rows.
  final Map<String, String> _moreFor = {};
  bool _loadingMore = false;

  String get _filterKey {
    final filter = ref.read(_reportFilterProvider);
    final keys = filter.keys.toList()..sort();
    return keys.map((key) => '$key=${filter[key]}').join('&');
  }

  Future<void> _loadMore(String slug) async {
    if (_loadingMore) return;
    setState(() => _loadingMore = true);
    try {
      final next = (_pages[slug] ?? 1) + 1;
      final filter = ref.read(_reportFilterProvider);
      final key = _filterKey;
      final page = await ref.read(apiClientProvider).get(
        '/inventory/reports/$slug',
        query: {
          ...filter,
          'itemId': filter['itemId'] ?? widget.initialItemId,
          'page': next,
          'pageSize': _pageSize,
        }..removeWhere((_, value) => value == null),
      );
      final rows = (page['rows'] is List)
          ? (page['rows'] as List)
                .whereType<Map>()
                .map((row) => Map<String, dynamic>.from(row))
                .toList(growable: false)
          : const <Json>[];
      if (!mounted) return;
      setState(() {
        _pages[slug] = next;
        _moreFor[slug] = key;
        _more[slug] = [...?_more[slug], ...rows];
      });
    } finally {
      if (mounted) setState(() => _loadingMore = false);
    }
  }

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';

  /// Whether this installation can build a PDF, read with the catalogue so the
  /// PDF button knows the answer before it is pressed rather than asking and
  /// guessing while the person waits.
  bool get _canBuildPdf =>
      ref.read(_capabilitiesProvider).asData?.value['pdf'] == true;

  String _title(Json report) => _arabic
      ? text(report, 'titleAr')
      : text(report, 'titleEn');

  // The catalogue reports the filters each report understands, but this screen
  // has no filter controls yet: it renders the rows the server returns for the
  // whole company. A helper that read those keys and was never called would be
  // the kind of dead code that makes a missing feature look present.

  @override
  Widget build(BuildContext context) {
    final catalogue = ref.watch(_catalogueProvider);
    // Watched, not read: the same catalogue answer tells the screen whether
    // this installation can hand back a PDF or only a page to print from.
    ref.watch(_capabilitiesProvider);

    return ModuleScaffold(
      title: _arabic ? 'تقارير المخزون' : 'Inventory reports',
      eyebrow: _arabic ? 'المخزون' : 'Inventory',
      trailing: IconButton(
        tooltip: _arabic ? 'تحديث' : 'Refresh',
        onPressed: () {
          ref.invalidate(_catalogueResponseProvider);
          ref.invalidate(_reportProvider);
          ref.invalidate(_warehouseOptionsProvider);
        },
        icon: const Icon(Icons.refresh),
      ),
      body: AsyncStateView<List<Json>>(
        value: catalogue,
        onRetry: () => ref.invalidate(_catalogueResponseProvider),
        isEmpty: (reports) => reports.isEmpty,
        emptyMessage: _arabic
            ? 'لا توجد تقارير متاحة. اضغط تحديث؛ إن بقيت القائمة فارغة فالخادم لم يرسل قائمة التقارير.'
            : 'No reports are available. Refresh once; if the list stays empty the server sent no report catalogue.',
        data: (reports) {
          // A report that needs an item cannot answer before one is chosen, so
          // the screen opens on the first report that runs as it stands. Opening
          // on the card left the first thing a person saw spinning on a request
          // that could never succeed.
          final runnable = reports.firstWhere(
            (row) => (row['requires'] as List? ?? const []).isEmpty,
            orElse: () => reports.first,
          );
          // A report named by the route (the item screen opens one) is the
          // starting point; the list takes over as soon as one is pressed.
          final routed = widget.initialReportSlug;
          final selected =
              ref.watch(_selectedReportProvider) ??
              (routed != null && routed.isNotEmpty
                  ? routed
                  : text(runnable, 'slug'));
          final report = reports.firstWhere(
            (row) => text(row, 'slug') == selected,
            orElse: () => reports.first,
          );
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _reportPicker(reports, selected),
              Expanded(child: _result(report)),
            ],
          );
        },
      ),
    );
  }

  /// The report menu, the filters, and the report itself on what is left.
  ///
  /// The menu sits above the report request rather than inside it, so it is
  /// still there when a report fails: the way out of a report that did not
  /// answer is another report, and a retry button alone leaves the reader
  /// stuck on the one that failed.
  Widget _reportPicker(List<Json> reports, String selected) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(24, 12, 24, 0),
      child: Align(
        alignment: AlignmentDirectional.centerStart,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 420),
          child: InputDecorator(
            decoration: InputDecoration(
              labelText: _arabic ? 'التقرير' : 'Report',
              isDense: true,
              contentPadding: const EdgeInsets.fromLTRB(12, 10, 12, 8),
              border: const OutlineInputBorder(),
            ),
            child: DropdownButtonHideUnderline(
              child: DropdownButton<String>(
                key: const ValueKey('inventory-report-picker'),
                value: selected,
                isExpanded: true,
                isDense: true,
                items: [
                  for (final row in reports)
                    DropdownMenuItem<String>(
                      value: text(row, 'slug'),
                      child: Text(_title(row), overflow: TextOverflow.ellipsis),
                    ),
                ],
                onChanged: (value) {
                  if (value == null) return;
                  ref.read(_selectedReportProvider.notifier).select(value);
                },
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// The filters this report understands and the export buttons, on one line:
  /// a report is read for its figures, and control rows above them cost more
  /// room than the controls are worth.
  Widget _filterLine(Json report, String slug, bool mayExport) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(24, 10, 24, 10),
      child: Wrap(
        crossAxisAlignment: WrapCrossAlignment.center,
        spacing: 8,
        runSpacing: 8,
        children: [
          if ((report['requires'] as List? ?? const []).contains('itemId'))
            _itemFilter(slug),
          if ((report['filters'] as List? ?? const []).contains('from'))
            _periodFilter(),
          if ((report['filters'] as List? ?? const []).contains('warehouseId'))
            _warehouseFilter(),
          if (mayExport) ...[
            FilledButton.tonalIcon(
              onPressed: _exporting ? null : () => _export(slug),
              icon: const Icon(Icons.download_outlined, size: 18),
              label: Text(_arabic ? 'تصدير CSV' : 'Export CSV'),
            ),
            OutlinedButton.icon(
              onPressed: _exporting ? null : () => _export(slug, 'export.xlsx'),
              icon: const Icon(Icons.table_view_outlined, size: 18),
              label: const Text('Excel'),
            ),
            OutlinedButton.icon(
              onPressed: _exporting ? null : () => _exportPdf(slug),
              icon: const Icon(Icons.picture_as_pdf_outlined, size: 18),
              label: const Text('PDF'),
            ),
          ],
        ],
      ),
    );
  }

  Widget _result(Json report) {
    final slug = text(report, 'slug');
    final async = ref.watch(
      _reportProvider((slug: slug, itemId: widget.initialItemId)),
    );
    final mayExport =
        ref.watch(currentUserProvider)?.can('inventory.export') ?? false;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _filterLine(report, slug, mayExport),
        Expanded(
          child: AsyncStateView<Json>(
            value: async,
            onRetry: () => ref.invalidate(
              _reportProvider((slug: slug, itemId: widget.initialItemId)),
            ),
            data: (data) {
              final first = (data['rows'] is List)
                  ? (data['rows'] as List)
                        .whereType<Map>()
                        .map((row) => Map<String, dynamic>.from(row))
                        .toList(growable: false)
                  : const <Json>[];
              // Only pages read for these same filters are appended.
              final rows = [
                ...first,
                if (_moreFor[slug] == _filterKey) ...?_more[slug],
              ];
              final totals = data['totals'];
              final total = data['total'] is num
                  ? (data['total'] as num).toInt()
                  : rows.length;
              final hasMore = data['hasMore'] == true && rows.length < total;
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(24, 0, 24, 6),
                    child: Align(
                      alignment: AlignmentDirectional.centerStart,
                      child: Text(
                        _arabic
                            ? '${rows.length} من $total سجل'
                            : '${rows.length} of $total rows',
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ),
                  ),
                  if (totals is Map) _totals(Map<String, dynamic>.from(totals)),
                  _openingAndClosing(data),
                  Expanded(
                    child: rows.isEmpty
                        ? Center(
                            child: Text(
                              _arabic ? 'لا توجد بيانات.' : 'No data.',
                            ),
                          )
                        : Column(
                            children: [
                              Expanded(
                                child: RecordsTable(
                                  rows: rows,
                                  columns: _columnsFor(rows.first),
                                ),
                              ),
                              if (hasMore)
                                LoadMoreBar(
                                  shown: rows.length,
                                  total: total,
                                  arabic: _arabic,
                                  onLoadMore: () => _loadMore(slug),
                                ),
                            ],
                          ),
                  ),
                ],
              );
            },
          ),
        ),
      ],
    );
  }

  /// The item a card is about. A card without an item is not a report, so the
  /// screen asks for one instead of sending a request that cannot be answered.
  Widget _itemFilter(String slug) {
    final filter = ref.watch(_reportFilterProvider);
    final chosen =
        asString(filter['itemId']) ?? widget.initialItemId ?? '';
    final label = chosen.isEmpty
        ? (_arabic ? 'اختر صنفًا' : 'Choose an item')
        : (asString(filter['itemLabel']) ??
            widget.initialItemLabel ??
            chosen);
    return OutlinedButton.icon(
      onPressed: () async {
        final item = await showItemPicker(context);
        if (item == null) return;
        final id = asString(item['id']);
        if (id == null || id.isEmpty) return;
        final name = _arabic
            ? (asString(item['nameAr']) ?? asString(item['nameEn']) ?? id)
            : (asString(item['nameEn']) ?? asString(item['nameAr']) ?? id);
        ref.read(_reportFilterProvider.notifier)
          ..set('itemId', id)
          ..set('itemLabel', name);
        setState(() {
          _more.remove(slug);
          _pages.remove(slug);
          _moreFor.remove(slug);
        });
      },
      icon: const Icon(Icons.inventory_2_outlined, size: 18),
      label: Text(label),
    );
  }

  /// The period a movement report runs over. With none chosen the server
  /// answers over the whole history, which is the widest answer it can give.
  Widget _periodFilter() {
    final filter = ref.watch(_reportFilterProvider);
    final from = asString(filter['from']);
    final to = asString(filter['to']);
    final label = from == null && to == null
        ? (_arabic ? 'كل الفترة' : 'All dates')
        : '${from ?? '…'} ← ${to ?? '…'}';
    return OutlinedButton.icon(
      onPressed: () async {
        final picked = await showDateRangePicker(
          context: context,
          firstDate: DateTime(2000),
          lastDate: DateTime(2100),
        );
        if (picked == null) return;
        String day(DateTime value) =>
            '${value.year}-${value.month.toString().padLeft(2, '0')}-${value.day.toString().padLeft(2, '0')}';
        ref.read(_reportFilterProvider.notifier)
          ..set('from', day(picked.start))
          ..set('to', day(picked.end));
        setState(() {
          _more.clear();
          _pages.clear();
          _moreFor.clear();
        });
      },
      icon: const Icon(Icons.date_range_outlined, size: 18),
      label: Text(label),
    );
  }

  Widget _warehouseFilter() {
    final available =
        ref.watch(_warehouseOptionsProvider).asData?.value ?? const <Json>[];
    if (available.isEmpty) return const SizedBox.shrink();
    final filters = ref.watch(_reportFilterProvider);
    final selected = (asString(filters['warehouseIds']) ?? '')
        .split(',').where((id) => id.isNotEmpty).toSet();
    final label = selected.isEmpty
        ? (_arabic ? 'كل المخازن المسموحة' : 'All assigned warehouses')
        : (_arabic ? 'المخازن: ${selected.length}' : 'Warehouses: ${selected.length}');
    return OutlinedButton.icon(
      onPressed: () async {
        final chosen = await showDialog<Set<String>>(
          context: context,
          builder: (dialogContext) {
            final draft = selected.isEmpty
                ? available.map((warehouse) => text(warehouse, 'id')).toSet()
                : {...selected};
            return StatefulBuilder(builder: (context, setDialogState) => AlertDialog(
              title: Text(_arabic ? 'نطاق المخازن' : 'Warehouse scope'),
              content: SizedBox(
                width: 420,
                child: ListView(
                  shrinkWrap: true,
                  children: [
                    for (final warehouse in available)
                      CheckboxListTile(
                        value: draft.contains(text(warehouse, 'id')),
                        title: Text('${text(warehouse, 'code')} · ${_arabic ? text(warehouse, 'nameAr') : text(warehouse, 'nameEn')}'),
                        onChanged: (checked) => setDialogState(() {
                          final id = text(warehouse, 'id');
                          if (checked == true) { draft.add(id); } else { draft.remove(id); }
                        }),
                      ),
                  ],
                ),
              ),
              actions: [
                TextButton(onPressed: () => Navigator.pop(dialogContext), child: Text(_arabic ? 'إلغاء' : 'Cancel')),
                TextButton(onPressed: () => Navigator.pop(dialogContext, <String>{}), child: Text(_arabic ? 'الكل' : 'All assigned')),
                FilledButton(onPressed: () => Navigator.pop(dialogContext, draft), child: Text(_arabic ? 'تطبيق' : 'Apply')),
              ],
            ));
          },
        );
        if (chosen == null) return;
        ref.read(_reportFilterProvider.notifier).set(
          'warehouseIds', chosen.isEmpty ? null : chosen.join(','),
        );
      },
      icon: const Icon(Icons.warehouse_outlined, size: 18),
      label: Text(label),
    );
  }

  /// A report's columns are its own row keys. They are shown as the server
  /// named them rather than mapped through a per-report dictionary that would
  /// have to be kept in step with twenty reports.
  List<ColumnSpec> _columnsFor(Json row) {
    // The balance is what a card is for, so it comes before the details of each
    // movement instead of off the far edge of the table.
    const balanceFirst = ['date', 'balanceQuantity', 'balanceValue'];
    // A name the report sends in both languages becomes one column, in the
    // reader's language: an Arabic table carries no column of English names,
    // and no second column repeating what the first one says.
    final hidden = <String>{
      for (final key in row.keys)
        if (key.endsWith('En') && row.containsKey(_twin(key)))
          _arabic ? key : _twin(key),
    };
    final keys = [
      ...balanceFirst.where(row.containsKey),
      ...row.keys.where((key) => !balanceFirst.contains(key) && !hidden.contains(key)),
    ];
    return [
      for (final key in keys)
        ColumnSpec(
          _heading(key),
          value: (r) => _shown(key, asString(r[key])),
          numeric: _looksNumeric(row, key),
          textDirection: _looksNumeric(row, key) || _isDateKey(key)
              ? TextDirection.ltr
              : null,
        ),
    ];
  }

  /// The other language's copy of a name column: `itemNameEn` -> `itemNameAr`.
  static String _twin(String key) => '${key.substring(0, key.length - 2)}Ar';

  static const _headings = <String, List<String>>{
    'warehouseCode': ['كود المخزن', 'Warehouse code'],
    'warehouseName': ['المخزن', 'Warehouse'],
    'warehouseNameAr': ['المخزن', 'Warehouse'],
    'warehouseNameEn': ['المخزن', 'Warehouse'],
    'branchCode': ['كود الفرع', 'Branch code'],
    'branchName': ['الفرع', 'Branch'],
    'branchNameAr': ['الفرع', 'Branch'],
    'branchNameEn': ['الفرع', 'Branch'],
    'lastMovement': ['آخر حركة', 'Last movement'],
    'productionDate': ['تاريخ الإنتاج', 'Production date'],
    'remainingQuantity': ['الكمية المتبقية', 'Remaining quantity'],
    'countedQuantity': ['الكمية المحسوبة', 'Counted quantity'],
    'documentNumber': ['رقم المستند', 'Document number'],
    'documentDate': ['تاريخ المستند', 'Document date'],
    'reason': ['السبب', 'Reason'],
    'fromWarehouse': ['من مخزن', 'From warehouse'],
    'toWarehouse': ['إلى مخزن', 'To warehouse'],
    'approvedBy': ['اعتمده', 'Approved by'],
    'approvedAt': ['تاريخ الاعتماد', 'Approved at'],
    'journalEntryId': ['القيد المحاسبي', 'Journal entry'],
    'lines': ['السطور', 'Lines'],
    'stockValue': ['قيمة المخزون', 'Stock value'],
    'ledgerValue': ['قيمة الدفاتر', 'Ledger value'],
    'difference': ['الفرق', 'Difference'],
    'matched': ['مطابق', 'Matched'],
    'at': ['التاريخ والوقت', 'When'],
    'user': ['المستخدم', 'User'],
    'action': ['الإجراء', 'Action'],
    'entity': ['السجل', 'Record'],
    'entityId': ['رقم السجل', 'Record id'],
    'details': ['التفاصيل', 'Details'],
    'onHand': ['الرصيد المتاح', 'On hand'],
    'minimum': ['الحد الأدنى', 'Minimum'],
    'maximum': ['الحد الأقصى', 'Maximum'],
    'reorder': ['كمية إعادة الطلب', 'Reorder quantity'],
    'shortage': ['النقص', 'Shortage'],
    'itemCount': ['عدد الأصناف', 'Items'],
    'itemCode': ['كود الصنف', 'Item code'],
    'itemName': ['الصنف', 'Item'],
    'quantity': ['الكمية', 'Quantity'],
    'qty': ['الكمية', 'Quantity'],
    'unit': ['الوحدة', 'Unit'],
    'unitCost': ['تكلفة الوحدة', 'Unit cost'],
    'costEstimated': ['تكلفة تقديرية', 'Estimated cost'],
    'avgCost': ['متوسط التكلفة', 'Average cost'],
    'value': ['القيمة', 'Value'],
    'totalValue': ['إجمالي القيمة', 'Total value'],
    'lotNumber': ['رقم التشغيلة', 'Lot number'],
    'expiryDate': ['تاريخ الانتهاء', 'Expiry date'],
    'lots': ['التشغيلات', 'Lots'],
    'rows': ['الصفوف', 'Rows'],
    'date': ['التاريخ', 'Date'],
    'status': ['الحالة', 'Status'],
    'kind': ['المشكلة', 'Problem'],
    'barcode': ['الباركود', 'Barcode'],
    'copies': ['عدد الأصناف', 'Items'],
    'duplicateBarcodes': ['باركود مكرر', 'Duplicate barcodes'],
    'noSalePrice': ['بدون سعر بيع', 'No sale price'],
    'noCategory': ['بدون تصنيف', 'No category'],
    'noCost': ['بدون تكلفة معروفة', 'No known cost'],
    // The item card and the item movement report.
    'quantityIn': ['الكمية الداخلة', 'Quantity in'],
    'quantityOut': ['الكمية الخارجة', 'Quantity out'],
    'balanceQuantity': ['الرصيد الجاري', 'Running balance'],
    'balanceValue': ['قيمة الرصيد', 'Balance value'],
    'batchNumber': ['رقم الدفعة', 'Batch number'],
    'warehouse': ['المخزن', 'Warehouse'],
    'direction': ['الاتجاه', 'Direction'],
    'type': ['نوع المستند', 'Document type'],
    'reference': ['المرجع', 'Reference'],
    // One column, so both keys carry the plain name: the reader never sees the
    // language suffix that only made sense when both columns were shown.
    'itemNameEn': ['الصنف', 'Item'],
    'itemNameAr': ['الصنف', 'Item'],
    'opening': ['الرصيد الافتتاحي', 'Opening'],
    'closing': ['الرصيد الختامي', 'Closing'],
    'rowCount': ['عدد السجلات', 'Rows'],
  };

  /// A flag the report sends as true/false, named in the reader's language.
  /// An estimated cost is a catalogue price standing in for a cost the books do
  /// not know, and the reader has to see that - a bare "true" says nothing.
  static const _flags = <String, List<String>>{
    'costEstimated': ['تقديرية', 'Estimated'],
  };

  /// The data quality report sends a machine value per row so the same answer
  /// serves both languages; the screen is what names it.
  /// The directions and document types the server sends as codes.
  static const _codes = <String, List<String>>{
    'IN': ['داخل', 'In'],
    'OUT': ['خارج', 'Out'],
    'PURCHASE_INVOICE': ['فاتورة شراء', 'Purchase invoice'],
    'SALES_INVOICE': ['فاتورة بيع', 'Sales invoice'],
    'PURCHASE_RETURN': ['مرتجع شراء', 'Purchase return'],
    'SALES_RETURN': ['مرتجع بيع', 'Sales return'],
    'STOCK_DOCUMENT': ['مستند مخزون', 'Stock document'],
    'TRANSFER': ['تحويل', 'Transfer'],
    'WRITE_OFF': ['إعدام', 'Write-off'],
    'COUNT': ['جرد', 'Stock count'],
    'OPENING_BALANCE': ['رصيد افتتاحي', 'Opening balance'],
    'ADJUSTMENT': ['تسوية', 'Adjustment'],
  };

  static const _kinds = <String, List<String>>{
    'duplicateBarcode': ['باركود مكرر', 'Duplicate barcode'],
    'noSalePrice': ['بدون سعر بيع', 'No sale price'],
    'noCategory': ['بدون تصنيف', 'No category'],
    'noCost': ['بدون تكلفة معروفة', 'No known cost'],
  };

  /// A readable heading: the known ones in the chosen language, otherwise the
  /// server key split into words.
  String _heading(String key) {
    final known = _headings[key];
    if (known != null) return known[_arabic ? 0 : 1];
    final words = key
        .replaceAllMapped(RegExp(r'([a-z0-9])([A-Z])'), (m) => '${m[1]} ${m[2]}')
        .replaceAll('_', ' ')
        .trim();
    if (words.isEmpty) return key;
    return words[0].toUpperCase() + words.substring(1).toLowerCase();
  }

  static final _longDecimal = RegExp(r'^-?\d+\.\d{3,}$');

  static bool _isDateKey(String key) {
    final lower = key.toLowerCase();
    return lower == 'date' ||
        lower.endsWith('date') ||
        lower.endsWith('at') ||
        lower == 'lastmovement';
  }

  /// Money keeps two decimals; quantities keep what they need but never
  /// fewer than two, so 125.5000 reads 125.50.
  String _shown(String key, String? raw) {
    final flag = _flags[key];
    if (flag != null) {
      return raw == 'true' ? flag[_arabic ? 0 : 1] : '';
    }
    if (raw != null && _isDateKey(key)) {
      // The server sends an instant; the shop reads a day.
      final day = DateTime.tryParse(raw)?.toLocal();
      if (day != null) {
        final month = day.month.toString().padLeft(2, '0');
        final date = day.day.toString().padLeft(2, '0');
        return '${day.year}-$month-$date';
      }
    }
    if (raw != null) {
      final code = _codes[raw];
      if (code != null) return code[_arabic ? 0 : 1];
    }
    if (key == 'kind' && raw != null) {
      final known = _kinds[raw];
      if (known != null) return known[_arabic ? 0 : 1];
    }
    if (raw == null || !_longDecimal.hasMatch(raw)) return raw ?? '';
    final lower = key.toLowerCase();
    final isMoney = lower.contains('value') || lower.contains('cost') ||
        lower.contains('amount') || lower.contains('price') || lower.contains('total');
    var text = raw;
    if (isMoney) return formatAmount(raw);
    while (text.endsWith('0') && RegExp(r'\.\d{3,}$').hasMatch(text)) {
      text = text.substring(0, text.length - 1);
    }
    return text;
  }

  bool _looksNumeric(Json row, String key) {
    final value = row[key];
    if (value is num) return true;
    final asText = asString(value);
    if (asText == null) return false;
    return num.tryParse(asText) != null;
  }

  /// Where a card starts and where it ends, above its rows.
  ///
  /// A running balance is only readable against its two ends: the rows say what
  /// happened between them, not what the item stood at before the period began.
  Widget _openingAndClosing(Json data) {
    final opening = data['opening'];
    final closing = data['closing'];
    if (opening is! Map || closing is! Map) return const SizedBox.shrink();
    final openingQty = asString(opening['quantity']);
    final closingQty = asString(closing['quantity']);
    final closingValue = asString(closing['value']);
    if (openingQty == null && closingQty == null) return const SizedBox.shrink();
    // Each figure is wrapped in an isolate so a number inside an Arabic
    // sentence keeps its own direction: without it the opening figure jumped
    // to the wrong side of its label and the line read backwards.
    String ltr(String? value) => '\u2066${value ?? '0'}\u2069';
    final parts = _arabic
        ? [
            'افتتاحي: ${ltr(_shown('quantity', openingQty))}',
            'ختامي: ${ltr(_shown('quantity', closingQty))}',
            if (closingValue != null)
              'القيمة: ${ltr(_shown('value', closingValue))}',
          ]
        : [
            'Opening: ${ltr(_shown('quantity', openingQty))}',
            'Closing: ${ltr(_shown('quantity', closingQty))}',
            if (closingValue != null) 'Value: ${ltr(_shown('value', closingValue))}',
          ];
    final line = parts.join('  |  ');
    return Padding(
      padding: const EdgeInsets.fromLTRB(24, 0, 24, 12),
      child: Align(
        alignment: AlignmentDirectional.centerStart,
        child: Text(line, style: Theme.of(context).textTheme.titleSmall),
      ),
    );
  }

  Widget _totals(Json totals) {
    if (totals.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.fromLTRB(24, 0, 24, 12),
      child: Wrap(
        spacing: 16,
        runSpacing: 4,
        children: [
          for (final entry in totals.entries)
            Chip(
              label: Text('${_heading(entry.key)}: ${_shown(entry.key, asString(entry.value)) .isEmpty ? '—' : _shown(entry.key, asString(entry.value))}'),
            ),
        ],
      ),
    );
  }

  /// The CSV route the inventory module owns.
  ///
  /// `/exports/:report` does not serve these: its allow-list is the accounting
  /// and operations reports, and the inventory slugs are not in it. The
  /// inventory controller exports its own reports at
  /// `/inventory/reports/:slug/export`, behind `inventory.export`, and that is
  /// what this button asks for.
  /// The address of a report as a file, with the filters the screen is showing.
  ///
  /// The base the API client is already pointed at: the ticket and the request
  /// must travel to the same origin or the server will not recognise them as
  /// the same session.
  Uri _fileUrl(String slug, String path, {Map<String, String> extra = const {}}) {
    final base = ref.read(appConfigProvider).apiBaseUrl;
    final filter = ref.read(_reportFilterProvider);
    final query = <String, String>{
      for (final entry in filter.entries)
        if (entry.value != null) entry.key: '${entry.value}',
      ...extra,
    };
    return Uri.parse('$base/inventory/reports/$slug/$path')
        .replace(queryParameters: query.isEmpty ? null : query);
  }

  Future<void> _export(String slug, [String path = 'export']) async {
    setState(() => _exporting = true);
    try {
      await runDownload(
        context,
        Future.value(DownloadRequest(url: _fileUrl(slug, path).toString())),
      );
    } finally {
      if (mounted) setState(() => _exporting = false);
    }
  }

  /// The PDF, or the page the browser prints when this installation has no
  /// browser of its own to make one.
  ///
  /// The two produce the same file: the PDF route prints the same page. A
  /// button that quietly did nothing would be worse than the extra step.
  Future<void> _exportPdf(String slug) async {
    setState(() => _exporting = true);
    try {
      // A machine that says it can make the file may still fail to: the PDF is
      // drawn by a browser, and a locked-down or overloaded machine can refuse.
      // The page prints itself to the same file, so that is what happens next
      // rather than an error with nothing to show for it.
      if (_canBuildPdf) {
        final saved = await runDownload(
          context,
          Future.value(
            DownloadRequest(url: _fileUrl(slug, 'export.pdf').toString()),
          ),
          reportErrors: false,
        );
        if (saved || !mounted) return;
      }
      final opened = await runPrint(
        context,
        Future.value(
          _fileUrl(slug, 'export.html', extra: const {'auto': 'true'})
              .toString(),
        ),
      );
      if (opened && mounted) {
        showMessage(
          context,
          _arabic
              ? 'فتحنا صفحة التقرير للطباعة. اختر «طباعة» ثم «حفظ كـPDF» للحصول على نفس الملف.'
              : 'The report opened as a page to print. Choose Print, then Save as PDF for the same file.',
        );
      }
    } finally {
      if (mounted) setState(() => _exporting = false);
    }
  }
}
