import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/json/json_utils.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/platform/download_request.dart';
import '../../../../shared/widgets/download_feedback.dart';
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

final _catalogueProvider = FutureProvider<List<Json>>((ref) async {
  final response = await ref
      .read(apiClientProvider)
      .get('/inventory/reports');
  final reports = response['reports'];
  if (reports is! List) return const [];
  return reports
      .whereType<Map>()
      .map((row) => Map<String, dynamic>.from(row))
      .toList(growable: false);
});

/// One report's answer, keyed by slug so switching reports does not show the
/// previous report's rows while the new one loads.
final _reportProvider = FutureProvider.family<Json, String>((ref, slug) async {
  final query = ref.watch(_reportFilterProvider);
  return ref.read(apiClientProvider).get(
    '/inventory/reports/$slug',
    query: query.isEmpty ? null : query,
  );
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

class InventoryReportsScreen extends ConsumerStatefulWidget {
  const InventoryReportsScreen({super.key, this.initialReportSlug});

  final String? initialReportSlug;

  @override
  ConsumerState<InventoryReportsScreen> createState() =>
      _InventoryReportsScreenState();
}

class _InventoryReportsScreenState
    extends ConsumerState<InventoryReportsScreen> {
  bool _exporting = false;

  @override
  void initState() {
    super.initState();
    final initial = widget.initialReportSlug;
    if (initial != null && initial.isNotEmpty) {
      ref.read(_selectedReportProvider.notifier).select(initial);
    }
  }

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';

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

    return ModuleScaffold(
      title: _arabic ? 'تقارير المخزون' : 'Inventory reports',
      eyebrow: _arabic ? 'المخزون' : 'Inventory',
      trailing: IconButton(
        tooltip: _arabic ? 'تحديث' : 'Refresh',
        onPressed: () {
          ref.invalidate(_catalogueProvider);
          ref.invalidate(_reportProvider);
          ref.invalidate(_warehouseOptionsProvider);
        },
        icon: const Icon(Icons.refresh),
      ),
      body: AsyncStateView<List<Json>>(
        value: catalogue,
        onRetry: () => ref.invalidate(_catalogueProvider),
        isEmpty: (reports) => reports.isEmpty,
        emptyMessage: _arabic
            ? 'لا توجد تقارير متاحة. اضغط تحديث؛ إن بقيت القائمة فارغة فالخادم لم يرسل قائمة التقارير.'
            : 'No reports are available. Refresh once; if the list stays empty the server sent no report catalogue.',
        data: (reports) {
          final selected = ref.watch(_selectedReportProvider) ??
              text(reports.first, 'slug');
          final report = reports.firstWhere(
            (row) => text(row, 'slug') == selected,
            orElse: () => reports.first,
          );
          return Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SizedBox(
                width: 280,
                child: ListView(
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  children: [
                    for (final row in reports)
                      ListTile(
                        dense: true,
                        selected: text(row, 'slug') == selected,
                        title: Text(_title(row)),
                        onTap: () => ref
                            .read(_selectedReportProvider.notifier)
                            .select(text(row, 'slug')),
                      ),
                  ],
                ),
              ),
              const VerticalDivider(width: 1),
              Expanded(child: _result(report)),
            ],
          );
        },
      ),
    );
  }

  Widget _result(Json report) {
    final slug = text(report, 'slug');
    final async = ref.watch(_reportProvider(slug));
    final mayExport =
        ref.watch(currentUserProvider)?.can('inventory.export') ?? false;

    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(_reportProvider(slug)),
      data: (data) {
        final rows = (data['rows'] is List)
            ? (data['rows'] as List)
                  .whereType<Map>()
                  .map((row) => Map<String, dynamic>.from(row))
                  .toList(growable: false)
            : const <Json>[];
        final totals = data['totals'];
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 8, 24, 12),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      _title(report),
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                  ),
                  Text(
                    _arabic ? '${rows.length} سجل' : '${rows.length} rows',
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                  if ((report['filters'] as List? ?? const []).contains('warehouseId')) ...[
                    const SizedBox(width: 8),
                    _warehouseFilter(),
                  ],
                  if (mayExport) ...[
                    const SizedBox(width: 12),
                    FilledButton.tonalIcon(
                      onPressed: _exporting ? null : () => _export(slug),
                      icon: const Icon(Icons.download_outlined, size: 18),
                      label: Text(_arabic ? 'تصدير CSV' : 'Export CSV'),
                    ),
                  ],
                ],
              ),
            ),
            if (totals is Map) _totals(Map<String, dynamic>.from(totals)),
            Expanded(
              child: rows.isEmpty
                  ? Center(
                      child: Text(
                        _arabic ? 'لا توجد بيانات.' : 'No data.',
                      ),
                    )
                  : RecordsTable(
                      rows: rows,
                      columns: _columnsFor(rows.first),
                    ),
            ),
          ],
        );
      },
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
    return [
      for (final key in row.keys)
        ColumnSpec(
          _heading(key),
          value: (r) => _shown(key, asString(r[key])),
          numeric: _looksNumeric(row, key),
        ),
    ];
  }

  static const _headings = <String, List<String>>{
    'warehouseCode': ['كود المخزن', 'Warehouse code'],
    'warehouseName': ['المخزن', 'Warehouse'],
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
  };

  /// A flag the report sends as true/false, named in the reader's language.
  /// An estimated cost is a catalogue price standing in for a cost the books do
  /// not know, and the reader has to see that - a bare "true" says nothing.
  static const _flags = <String, List<String>>{
    'costEstimated': ['تقديرية', 'Estimated'],
  };

  /// The data quality report sends a machine value per row so the same answer
  /// serves both languages; the screen is what names it.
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

  /// Money keeps two decimals; quantities keep what they need but never
  /// fewer than two, so 125.5000 reads 125.50.
  String _shown(String key, String? raw) {
    final flag = _flags[key];
    if (flag != null) {
      return raw == 'true' ? flag[_arabic ? 0 : 1] : '';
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
  Future<void> _export(String slug) async {
    setState(() => _exporting = true);
    try {
      // The base the API client is already pointed at; the ticket and the
      // request must travel to the same origin or the server will not
      // recognise them as the same session.
      final base = ref.read(appConfigProvider).apiBaseUrl;
      final filter = ref.read(_reportFilterProvider);
      final query = <String, String>{
        for (final entry in filter.entries)
          if (entry.value != null) entry.key: '${entry.value}',
      };
      final url = Uri.parse('$base/inventory/reports/$slug/export')
          .replace(queryParameters: query.isEmpty ? null : query);
      await runDownload(
        context,
        Future.value(DownloadRequest(url: url.toString())),
      );
    } finally {
      if (mounted) setState(() => _exporting = false);
    }
  }
}
