import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';
import 'package:decimal/decimal.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/error/failure.dart';
import '../../../../core/error/module_refusals.dart';
import '../../../../shared/validation/quantity_scale.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../core/network/api_client.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/barcode/barcode_scan.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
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
import '../../../../core/text/western_digits.dart';
import '../../../../shared/widgets/search_picker_dialog.dart';

/// Counting a warehouse, and the approval that turns a difference into a loss.
///
/// The backend models this as a session: it is opened, counted, approved by
/// somebody other than the person who opened it, and only then posted - which
/// is when stock and the ledger actually move. Each of those steps is a
/// different permission, so this screen shows only the step the caller is
/// allowed to take, and greys out the rest rather than offering a button that
/// can only fail.
final stockTakesProvider =
    AsyncNotifierProvider<StockTakesController, List<Json>>(
      StockTakesController.new,
    );

/// The Arabic or English name of a stock-take status; an unknown status is shown as is.
String stockTakeStatusLabel(bool arabic, String status) {
  return switch (status.toUpperCase()) {
    'DRAFT' => arabic ? 'مسودة' : 'Draft',
    'COUNTING' => arabic ? 'جارٍ العد' : 'Counting',
    'REVIEW' => arabic ? 'قيد المراجعة' : 'In review',
    'APPROVED' => arabic ? 'معتمد' : 'Approved',
    'POSTED' => arabic ? 'مُرحَّل' : 'Posted',
    'CANCELLED' => arabic ? 'ملغى' : 'Cancelled',
    _ => status,
  };
}


class StockTakesController extends JsonListController {
  @override
  String get resourcePath => '/inventory/stock-takes';
}

class StockTakesScreen extends ConsumerStatefulWidget {
  const StockTakesScreen({super.key});

  @override
  ConsumerState<StockTakesScreen> createState() => _StockTakesScreenState();
}

class _StockTakesScreenState extends ConsumerState<StockTakesScreen> {
  String _query = '';
  bool _starting = false;

  @override
  void initState() {
    super.initState();
    opsRunAutoCreate(this, _start);
  }

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';

  /// The day a session was opened in the user's own time zone. A plain date is shown as it is.
  String _openedDate(String? raw) {
    if (raw == null || raw.isEmpty) return '—';
    if (raw.length <= 10) return raw;
    final parsed = DateTime.tryParse(raw);
    if (parsed == null) return raw.split('T').first;
    final t = parsed.toLocal();
    String two(int n) => n.toString().padLeft(2, '0');
    return '${t.year}-${two(t.month)}-${two(t.day)}';
  }

  String _statusLabel(String status) => stockTakeStatusLabel(_arabic, status);

  AppTone _statusTone(String status) {
    return switch (status.toUpperCase()) {
      'APPROVED' => AppTone.success,
      'POSTED' => AppTone.info,
      'CANCELLED' => AppTone.neutral,
      'REVIEW' => AppTone.warning,
      _ => AppTone.neutral,
    };
  }

  String _warehouseName(Json row) {
    return _arabic
        ? (asString(row['warehouseNameAr']) ?? '')
        : (asString(row['warehouseNameEn']) ?? '');
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final async = ref.watch(stockTakesProvider);
    final user = ref.watch(currentUserProvider);
    final canApprove = user?.can('inventory.stocktake.approve') ?? false;
    final canPost = user?.can('inventory.stocktake.post') ?? false;
    final canCreate = user?.can('inventory.stocktake.create') ?? false;

    return ModuleScaffold(
      title: _arabic ? 'الجرد' : 'Stock takes',
      eyebrow: _arabic ? 'المخزون' : 'Inventory',
      trailing: Wrap(
        spacing: 8,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          SearchField(
            hint: _arabic ? 'بحث في الجرد' : 'Search counts',
            onChanged: (value) => setState(() => _query = value.trim()),
          ),
          IconButton(
            tooltip: _arabic ? 'تحديث' : 'Refresh',
            onPressed: () => ref.read(stockTakesProvider.notifier).reload(),
            icon: const Icon(Icons.refresh),
          ),
          if (canCreate)
            FilledButton.icon(
              key: const ValueKey('stock-take-new'),
              onPressed: _starting ? null : _start,
              icon: const Icon(Icons.playlist_add_check),
              label: Text(_arabic ? 'جرد جديد' : 'New count'),
            ),
        ],
      ),
      body: AsyncStateView<List<Json>>(
        value: async,
        onRetry: () => ref.read(stockTakesProvider.notifier).reload(),
        isEmpty: (rows) => _visible(rows).isEmpty,
        emptyMessage: _arabic
            ? 'لا توجد عمليات جرد بعد. اضغط «جرد جديد» لتسجيل أول جرد.'
            : 'No stock takes yet. Use "New count" to record the first one.',
        data: (rows) => RecordsTable(
          rows: _visible(rows),
          columns: [
            ColumnSpec(
              _arabic ? 'الكود' : 'Code',
              value: (r) => text(r, 'code'),
              emphasise: true,
            ),
            ColumnSpec(
              _arabic ? 'المخزن' : 'Warehouse',
              value: _warehouseName,
            ),
            ColumnSpec(
              _arabic ? 'النطاق' : 'Scope',
              value: (r) => text(r, 'scope') == 'FULL'
                  ? (_arabic ? 'كامل' : 'Full')
                  : (_arabic ? 'جزئي' : 'Partial'),
            ),
            ColumnSpec(
              _arabic ? 'البنود' : 'Lines',
              numeric: true,
              value: (r) =>
                  r['lineCount'] == null ? '—' : asString(r['lineCount'])!,
            ),
            ColumnSpec(
              _arabic ? 'تاريخ الفتح' : 'Opened',
              value: (r) => _openedDate(asString(r['createdAt'])),
            ),
            ColumnSpec(
              l10n.status,
              value: (r) => _statusLabel(text(r, 'status')),
              tone: (r) => _statusTone(text(r, 'status')),
            ),
          ],
          onTap: (row) => _openSession(row),
          actions: (row) => _actions(row, canApprove, canPost),
        ),
      ),
    );
  }

  Future<void> _start() async {
    if (_starting) return;
    setState(() => _starting = true);
    try {
      final client = ref.read(apiClientProvider);
      final warehouses = await client.getList('/inventory/warehouses');
      if (!mounted) return;
      if (warehouses.isEmpty) {
        showMessage(
          context,
          _arabic
              ? 'لا توجد مخازن نشطة.'
              : 'No active warehouses are available.',
          error: true,
        );
        return;
      }
      List<Json> items = const [];
      try {
        final loaded = <Json>[];
        var page = 1;
        while (true) {
          final batch = await client.getList(
            '/inventory/items',
            query: {'pageSize': 200, 'page': page},
          );
          loaded.addAll(batch);
          if (batch.length < 200) break;
          page++;
        }
        items = loaded;
      } catch (_) {
        // Full counts do not need the item catalogue.
      }
      if (!mounted) return;
      final user = ref.read(currentUserProvider);
      final recoveryScope =
          'count-create:${ref.read(appConfigProvider).apiBaseUrl}:${user?.id}:${user?.companyId}';
      final preferences = await SharedPreferences.getInstance();
      final stored = preferences.getString(recoveryScope);
      Json? pending = stored == null ? null : jsonDecode(stored) as Json;
      if (pending != null) {
        try {
          final outcome = await client.getObject(
            '/inventory/stock-takes/by-key/${Uri.encodeComponent(pending['key'] as String)}',
          );
          final session = outcome['session'];
          if (outcome['key'] == pending['key'] &&
              outcome['state'] == 'COMPLETED' &&
              session is Map &&
              session['id'] is String &&
              session['warehouseId'] ==
                  (pending['body'] as Map)['warehouseId']) {
            if (!await preferences.remove(recoveryScope)) {
              throw StateError('تعذّر مسح سجل الاسترجاع');
            }
            await ref.read(stockTakesProvider.notifier).refreshQuietly();
            if (mounted) await _openSession({'id': session['id']});
            return;
          }
        } catch (_) {
          /* Unverifiable proof must not enable another create. */
        }
      }
      final savedBody = pending?['body'] as Map?;
      var warehouseId =
          savedBody?['warehouseId'] as String? ?? text(warehouses.first, 'id');
      var scope = savedBody?['scope'] as String? ?? 'FULL';
      final selected = (savedBody?['itemIds'] as List? ?? const [])
          .cast<String>()
          .toSet();
      var notes = savedBody?['notes'] as String? ?? '';
      final notesController = TextEditingController(text: notes);
      var sending = false;
      var blocked = pending != null;
      final requestKey =
          pending?['key'] as String? ??
          'count-${DateTime.now().microsecondsSinceEpoch}';
      if (!mounted) {
        notesController.dispose();
        return;
      }
      final createRoute = DialogRoute<Map<String, dynamic>>(
        context: context,
        barrierDismissible: false,
        builder: (dialogContext) => StatefulBuilder(
          builder: (dialogContext, setDialogState) => AlertDialog(
            title: Text(_arabic ? 'فتح جرد جديد' : 'Open a new stock take'),
            content: SizedBox(
              width: 560,
              // The dialog always fits its contents. The item picker of a
              // partial count grows with the list and scrolls past 260 px.
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (blocked)
                    Text(
                      _arabic
                          ? 'لم تتأكد نتيجة فتح الجرد السابق. بياناتك محفوظة والإرسال محظور حتى التحقق من الطلب الأصلي. أغلق النافذة وأعد فتحها للتحقق.'
                          : 'The earlier count creation is not confirmed. Your entries are saved and submission is blocked until the original request is verified. Close and reopen to check.',
                    ),
                  IgnorePointer(
                    ignoring: sending || blocked,
                    child: SearchPickerFormField(
                      key: const ValueKey('stock-take-warehouse'),
                      initialValue: warehouseId,
                      enabled: !(sending || blocked),
                      label: _arabic ? 'المخزن' : 'Warehouse',
                      hint: _arabic ? 'ابحث بالكود أو الاسم' : 'Search by code or name',
                      options: [
                        if (!warehouses.any(
                          (w) => text(w, 'id') == warehouseId,
                        ))
                          SearchPickerOption(
                            value: warehouseId,
                            label: _arabic
                                ? 'المخزن المحفوظ غير متاح'
                                : 'Saved warehouse unavailable',
                          ),
                        for (final warehouse in warehouses)
                          SearchPickerOption(
                            value: text(warehouse, 'id'),
                            label:
                                '${text(warehouse, 'code')} — ${_arabic ? text(warehouse, 'nameAr', fallback: text(warehouse, 'nameEn')) : text(warehouse, 'nameEn', fallback: text(warehouse, 'nameAr'))}',
                          ),
                      ],
                      onChanged: (value) => setDialogState(
                        () => warehouseId = value ?? warehouseId,
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),
                  SegmentedButton<String>(
                    segments: [
                      ButtonSegment(
                        value: 'FULL',
                        label: Text(_arabic ? 'كامل' : 'Full'),
                      ),
                      ButtonSegment(
                        value: 'PARTIAL',
                        label: Text(_arabic ? 'جزئي' : 'Partial'),
                      ),
                    ],
                    selected: {scope},
                    onSelectionChanged: sending || blocked
                        ? null
                        : (values) =>
                              setDialogState(() => scope = values.first),
                  ),
                  const SizedBox(height: 8),
                  if (scope == 'PARTIAL')
                    ConstrainedBox(
                      constraints: const BoxConstraints(maxHeight: 260),
                      child: items.isEmpty
                          ? Padding(
                              padding: const EdgeInsets.symmetric(vertical: 16),
                              child: Center(
                              child: Text(
                                _arabic
                                    ? 'تعذر تحميل الأصناف.'
                                    : 'No items could be loaded.',
                              ),
                            ),
                            )
                          : ListView.builder(
                              shrinkWrap: true,
                              itemCount: items.length,
                              itemBuilder: (context, index) {
                                final item = items[index];
                                final id = text(item, 'id');
                                return CheckboxListTile(
                                  dense: true,
                                  value: selected.contains(id),
                                  title: Text(
                                    '${text(item, 'code')} — ${_arabic ? text(item, 'nameAr', fallback: text(item, 'nameEn')) : text(item, 'nameEn', fallback: text(item, 'nameAr'))}',
                                  ),
                                  onChanged: sending || blocked
                                      ? null
                                      : (value) => setDialogState(() {
                                          if (value == true) {
                                            selected.add(id);
                                          } else {
                                            selected.remove(id);
                                          }
                                        }),
                                );
                              },
                            ),
                    )
                  else
                    const SizedBox(height: 4),
                  TextField(
                    controller: notesController,
                    enabled: !sending && !blocked,
                    onChanged: (value) => notes = value,
                    decoration: InputDecoration(
                      labelText: _arabic ? 'ملاحظات' : 'Notes',
                    ),
                  ),
                ],
              ),
            ),
            actions: [
              TextButton(
                onPressed: sending ? null : () => Navigator.pop(dialogContext),
                child: Text(_arabic ? 'إلغاء' : 'Cancel'),
              ),
              FilledButton(
                onPressed:
                    sending ||
                        blocked ||
                        (scope == 'PARTIAL' && selected.isEmpty)
                    ? null
                    : () async {
                        final body = <String, dynamic>{
                          'warehouseId': warehouseId,
                          'scope': scope,
                          if (scope == 'PARTIAL') 'itemIds': selected.toList(),
                          if (notes.trim().isNotEmpty) 'notes': notes.trim(),
                        };
                        setDialogState(() => sending = true);
                        try {
                          final ok = await preferences.setString(
                            recoveryScope,
                            jsonEncode({'key': requestKey, 'body': body}),
                          );
                          if (!ok) {
                            throw ValidationFailure(
                              _arabic
                                  ? 'تعذّر حفظ سجل الاسترداد، ولم يُرسل الطلب. حاول مرة أخرى.'
                                  : 'The recovery record could not be saved. No request was sent.',
                            );
                          }
                          pending = {'key': requestKey, 'body': body};
                          final result = await client.post(
                            '/inventory/stock-takes',
                            body: body,
                            idempotencyKey: requestKey,
                          );
                          if (!await preferences.remove(recoveryScope)) {
                            throw ValidationFailure(
                              _arabic
                                  ? 'قد يكون الجرد قد فُتح. أبقِ هذه المحاولة للتحقق قبل أي محاولة جديدة.'
                                  : 'The count may have opened. Keep this request for verification.',
                            );
                          }
                          if (dialogContext.mounted) {
                            Navigator.pop(dialogContext, result);
                          }
                        } catch (error) {
                          // A coded refusal (bad request, forbidden, missing,
                          // conflict, unprocessable) means the server did not
                          // open the count: there is nothing to verify, and
                          // keeping the record would block this person's open
                          // button forever. An unknown outcome (network, 5xx,
                          // timeout) keeps the record and the block.
                          final refused = error is ApiFailure &&
                              const {400, 403, 404, 409, 422}
                                  .contains(error.statusCode);
                          if (refused) {
                            await preferences.remove(recoveryScope);
                            pending = null;
                          }
                          if (dialogContext.mounted) {
                            setDialogState(() => blocked = pending != null);
                            await showAppError(dialogContext, error);
                          }
                        } finally {
                          if (dialogContext.mounted) {
                            setDialogState(() => sending = false);
                          }
                        }
                      },
                child: Text(_arabic ? 'فتح الجرد' : 'Open count'),
              ),
            ],
          ),
        ),
      );
      final created = await Navigator.of(context).push(createRoute);
      await createRoute.completed;
      notesController.dispose();
      if (created == null || !mounted) return;
      await ref.read(stockTakesProvider.notifier).refreshQuietly();
      if (!mounted) return;
      showMessage(
        context,
        _arabic
            ? 'تم فتح الجرد وتجميد أرصدة النظام.'
            : 'Count opened; system quantities are frozen.',
      );
      if (created['id'] is String) await _openSession({'id': created['id']});
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  Future<void> _openSession(Json row) async {
    final id = text(row, 'id');
    if (id.isEmpty) return;
    try {
      final session = await ref
          .read(apiClientProvider)
          .getObject('/inventory/stock-takes/$id');
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (dialogContext) => _StockTakeDetailDialog(
          session: session,
          arabic: _arabic,
          userId: ref.read(currentUserProvider)?.id ?? '',
          canCount:
              ref.read(currentUserProvider)?.can('inventory.stocktake.count') ??
              false,
          canApprove:
              ref
                  .read(currentUserProvider)
                  ?.can('inventory.stocktake.approve') ??
              false,
          canPost:
              ref.read(currentUserProvider)?.can('inventory.stocktake.post') ??
              false,
          canCancel:
              ref
                  .read(currentUserProvider)
                  ?.can('inventory.stocktake.create') ??
              false,
          api: ref.read(apiClientProvider),
          onChanged: _refreshAfterAction,
        ),
      );
      if (mounted) await ref.read(stockTakesProvider.notifier).refreshQuietly();
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
    }
  }

  /// Only the steps the backend would accept, and only for the caller's grant.
  ///
  /// Approving is refused server-side when the same person opened the count,
  /// so the button is offered disabled with the reason on it instead of letting
  /// someone click through to an error.
  List<Widget> _actions(Json row, bool canApprove, bool canPost) {
    final status = text(row, 'status').toUpperCase();
    final openedByMe =
        text(row, 'createdBy') == ref.read(currentUserProvider)?.id;
    final actions = <Widget>[];

    if (canApprove && status == 'REVIEW') {
      if (openedByMe) {
        actions.add(
          Tooltip(
            message: _arabic
                ? 'فتحت هذا الجرد، فلا يمكنك اعتماده'
                : 'You opened this count, so you cannot approve it',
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

    if (canPost && status == 'APPROVED') {
      actions.add(
        IconButton(
          tooltip: _arabic ? 'ترحيل' : 'Post',
          icon: const Icon(Icons.play_arrow_outlined),
          onPressed: () => _post(row),
        ),
      );
    }

    return actions;
  }

  bool _acting = false;

  Future<void> _approve(Json row) async {
    if (_acting) return;
    final confirmed = await confirmAction(
      context,
      title: _arabic ? 'اعتماد الجرد' : 'Approve the count',
      message: _arabic
          ? 'سيُعتمد الفرق في الجرد «${text(row, 'code')}». الاعتماد لا يحرّك الأرصدة بعد؛ الترحيل هو الذي يحرّكها.'
          : 'The differences in "${text(row, 'code')}" will be approved. '
                'Approving does not move stock yet; posting does.',
      confirmLabel: _arabic ? 'اعتماد' : 'Approve',
    );
    if (!confirmed || !mounted) return;
    await _send('/inventory/stock-takes/${text(row, 'id')}/approve');
  }

  Future<void> _post(Json row) async {
    if (_acting) return;
    final confirmed = await confirmAction(
      context,
      title: _arabic ? 'ترحيل الجرد' : 'Post the count',
      message: _arabic
          ? 'سيُرحَّل الجرد «${text(row, 'code')}» وتتحرك الأرصدة والقيود. لا يمكن التراجع.'
          : 'The count "${text(row, 'code')}" will be posted and stock and the '
                'ledger will move. This cannot be undone.',
      confirmLabel: _arabic ? 'ترحيل' : 'Post',
      destructive: true,
    );
    if (!confirmed || !mounted) return;
    await _send('/inventory/stock-takes/${text(row, 'id')}/post');
  }

  Future<void> _refreshAfterAction(String action) async {
    if (!mounted) return;
    if (action == 'post') {
      ref.invalidate(stockListProvider);
      ref.invalidate(journalEntriesProvider);
      invalidateDashboardAndReports(ref);
    }
    await ref.read(stockTakesProvider.notifier).refreshQuietly();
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
        await _refreshAfterAction(path.endsWith('/post') ? 'post' : 'approve');
      }
    }
  }

  List<Json> _visible(List<Json> rows) {
    if (_query.isEmpty) return rows;
    final needle = _query.toLowerCase();
    return rows
        .where(
          (row) =>
              text(row, 'code').containsSearch(needle) ||
              _warehouseName(row).containsSearch(needle),
        )
        .toList(growable: false);
  }
}

class _StockTakeDetailDialog extends StatefulWidget {
  const _StockTakeDetailDialog({
    required this.session,
    required this.arabic,
    required this.userId,
    required this.canCount,
    required this.canApprove,
    required this.canPost,
    required this.canCancel,
    required this.api,
    required this.onChanged,
  });

  final Json session;
  final bool arabic;
  final String userId;
  final bool canCount;
  final bool canApprove;
  final bool canPost;
  final bool canCancel;
  final ApiClient api;
  final Future<void> Function(String action) onChanged;

  @override
  State<_StockTakeDetailDialog> createState() => _StockTakeDetailDialogState();
}

class _StockTakeDetailDialogState extends State<_StockTakeDetailDialog> {
  late Json _session;
  final Map<String, String> _counts = {};

  /// Why a counted quantity was refused, by line id. Shown under that line's
  /// field; the typed figures are never cleared by a refusal.
  final Map<String, String> _lineErrors = {};
  List<String> _payloadLineIds = const [];
  bool _busy = false;

  /// The scan box, plus which line the last accepted scan found and in which
  /// unit. A scan does not add a line to a count - every line was frozen when
  /// the session opened - it finds the line and puts a number in it.
  final _barcode = TextEditingController();
  String? _lastScanCode;
  DateTime? _lastScanAt;
  bool _scanInFlight = false;

  /// Which unit each line was last counted in, so a repeat scan of a carton
  /// line adds another carton rather than jumping back to pieces. Absent means
  /// "as counted when the session opened", which the server explains as base
  /// units.
  final Map<String, String> _scanUnits = {};

  /// The line the last scan touched, highlighted so the counter sees which
  /// shelf the label belonged to.
  String? _lastScannedLineId;

  /// The conversion factor of the unit each line was scanned in, so the count
  /// can show what the figure means in the base unit the difference is booked
  /// in.
  final Map<String, Decimal> _scanFactors = {};

  /// "2 كرتونة = 48 علبة", or empty when the line was counted in base units.
  String _baseEquivalentFor(Json line, String quantityText) {
    final id = text(line, 'id');
    final unit = _scanUnits[id];
    final factor = _scanFactors[id];
    final quantity = Decimal.tryParse(quantityText.trim());
    if (unit == null || factor == null || quantity == null) return '';
    if (factor == Decimal.one || quantity <= Decimal.zero) return '';
    final base = plainQuantity(quantity * factor);
    final baseUnit = text(line, 'unit', fallback: _t('وحدة', 'unit'));
    return '= $base $baseUnit';
  }

  bool get _ar => widget.arabic;
  String _t(String ar, String en) => _ar ? ar : en;

  String _locationLabel(Json line) {
    final id = text(line, 'storageLocationId');
    if (id.isEmpty) return _t('بدون موقع محدد', 'Unlocated stock');
    final code = text(line, 'storageLocationCode', fallback: id);
    final name = _ar
        ? text(
            line,
            'storageLocationNameAr',
            fallback: text(line, 'storageLocationNameEn'),
          )
        : text(
            line,
            'storageLocationNameEn',
            fallback: text(line, 'storageLocationNameAr'),
          );
    return name.isEmpty ? code : '$code - $name';
  }

  @override
  void initState() {
    super.initState();
    _session = widget.session;
    for (final line in listOf(_session['lines'])) {
      final value = text(line, 'countedQuantity');
      if (value.isNotEmpty) _counts[text(line, 'id')] = value;
    }
  }

  @override
  void dispose() {
    _barcode.dispose();
    super.dispose();
  }

  /// Puts one scanned label into the count.
  ///
  /// A stock take is not an invoice: its lines were frozen when the session
  /// opened, one per item and lot, so a scan must never add a line. It locates
  /// the line for the scanned item and raises its counted figure by one of the
  /// unit the label names.
  ///
  /// The figure written into the box is in that unit, not in pieces: scanning a
  /// carton of 24 must count ONE carton, and the server multiplies by 24 when
  /// the count is recorded. Multiplying here as well would count 576 pieces
  /// against a system figure of, say, 48 - a variance of 528 that nobody made.
  ///
  /// The variance itself is untouched by this: the server recomputes it from
  /// the frozen system quantity when the count is saved, so scanning can never
  /// rewrite what the difference will be reported as.
  Future<void> _scanCountBarcode(String rawCode) async {
    final code = rawCode.trim();
    if (code.isEmpty || _busy) return;
    final editable =
        widget.canCount && text(_session, 'status').toUpperCase() == 'COUNTING';
    if (!editable) {
      _barcode.clear();
      return;
    }
    if (isRepeatScan(
      lastCode: _lastScanCode,
      lastAt: _lastScanAt,
      code: code,
      inFlight: _scanInFlight,
    )) {
      _barcode.clear();
      return;
    }
    _scanInFlight = true;
    try {
      final scanner = BarcodeScanner(
        lookup: (value) => widget.api.getObject(
          '/inventory/items/by-barcode/${Uri.encodeComponent(value)}',
        ),
      );
      var counted = false;
      final match = await scanner.scan(
        code,
        arabic: _ar,
        onMatch: (match) async {
          if (!mounted) return;
          final candidates = _countLinesFor(match.itemId);
          // The item has several lots, so the operator decides which one is
          // being counted. Guessing the first would book the figure against a
          // batch nobody looked at.
          final Json? line;
          if (candidates.length > 1) {
            line = await _chooseCountLine(match, candidates);
            if (line == null || !mounted) {
              // Backing out changes nothing: the count stays as it was.
              return;
            }
          } else {
            line = candidates.isEmpty ? null : candidates.first;
          }
          if (line == null) {
            // The item is not part of this count at all - a shelf label for
            // something this session does not cover, or an item that is not
            // stock-tracked. Saying so is the only honest answer: adding a line
            // is not this screen's decision to make.
            await showAppPlainError(
              context,
              _t(
                'الصنف ${match.itemCode} ليس ضمن بنود هذا الجرد. ابدأ جردًا يشمله أو ابحث عنه في قائمة الجرد.',
                'Item ${match.itemCode} is not part of this count. Start a count that covers it, or look for it in the count list.',
              ),
            );
            return;
          }
          // A unit label names the unit it counts, so scanning a carton code
          // counts cartons. An item label names no unit at all, and a count
          // is compared against a figure frozen in the item's BASE unit - so
          // the figure the counter sees next to it stays in that same unit
          // instead of silently switching to a selling or purchasing default.
          final target = line;
          final lineUnit = text(target, 'unit');
          final unit = match.matched == 'unit' && match.unit.isNotEmpty
              ? match.unit
              : lineUnit;
          final nextCount = await _quantityAfterCountScan(target, unit, lineUnit);
          if (!mounted) return;
          if (nextCount == null) {
            // The counter declined to replace a figure they typed: the scan
            // changes nothing.
            _barcode.clear();
            return;
          }
          setState(() {
            _scanUnits[text(target, 'id')] = unit;
            _scanFactors[text(target, 'id')] = match.factor;
            _counts[text(target, 'id')] = plainQuantity(nextCount);
            _lastScannedLineId = text(target, 'id');
            counted = true;
            _barcode.clear();
          });
        },
        onFailure: (message) async {
          if (!mounted) return;
          _barcode.clear();
          await showAppPlainError(context, message);
        },
      );
      // The duplicate-scan window arms only when a count actually changed; a refused or backed-out scan
      // must not make the next real scan vanish.
      if (match == null || !counted) return;
      _lastScanCode = code;
      _lastScanAt = DateTime.now();
    } finally {
      _scanInFlight = false;
    }
  }

  /// Every line this item is counted on, in the order the session lists them.
  ///
  /// A lot-controlled item has one line per lot. Zero lines means the session
  /// does not cover the item; more than one means the label alone cannot say
  /// which of them the counter is holding.
  List<Json> _countLinesFor(String itemId) {
    if (itemId.isEmpty) return const [];
    return [
      for (final line in listOf(_session['lines']))
        if (text(line, 'itemId') == itemId) line,
    ];
  }

  /// Ask which lot the counter is actually holding.
  ///
  /// Only called when the item has more than one line. A single line needs no
  /// question, and this is deliberately NOT wrapped in a "return the first one"
  /// helper: that helper is what caused the original defect, and leaving one in
  /// place invites the next caller to use it and reintroduce the silent choice.
  ///
  /// Returns null when the operator backs out, which must leave the count
  /// untouched - a cancelled question is not an answer.
  Future<Json?> _chooseCountLine(BarcodeMatch match, List<Json> lines) async {
    final chosen = await showDialog<Json>(
      context: context,
      builder: (dialogContext) {
        return AlertDialog(
          title: Text(_t('أي دفعة تعدّها؟', 'Which batch are you counting?')),
          content: SizedBox(
            width: 420,
            child: ListView(
              shrinkWrap: true,
              children: [
                Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Text(
                    _t(
                      'باركود ${match.itemCode} يتبع أكثر من موقع أو دفعة. اختر الموقع والدفعة الموجودين أمامك.',
                      'Barcode ${match.itemCode} covers more than one location or batch. Choose the location and batch in front of you.',
                    ),
                  ),
                ),
                for (final line in lines)
                  ListTile(
                    dense: true,
                    leading: const Icon(Icons.qr_code_2),
                    title: Text(
                      '${_t('الدفعة', 'Batch')}: ${text(line, 'batchNumber', fallback: '—')}',
                    ),
                    subtitle: Text(
                      line.containsKey('systemQuantity')
                          ? '${_locationLabel(line)} | ${_t('كمية النظام', 'System')}: ${text(line, 'systemQuantity', fallback: '0')}'
                          : _locationLabel(line),
                    ),
                    onTap: () => Navigator.of(dialogContext).pop(line),
                  ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: Text(_t('إلغاء', 'Cancel')),
            ),
          ],
        );
      },
    );
    return chosen;
  }

  /// What the box must read after a scan: the previous count plus one of the
  /// scanned unit, or null when the counter backed out and nothing may change.
  ///
  /// A line last counted in a *different* unit cannot add one of the scanned
  /// unit on top: mixing 6 pieces and 2 cartons in one figure would silently
  /// mean 6 pieces + 2 cartons only by accident of a factor nobody typed. When
  /// the box still holds a figure the counter typed or scanned in the other
  /// unit, the scan asks before replacing it, because overwriting a hand count
  /// without a word loses work nobody can recover. A line counted in this unit
  /// and then typed over by hand keeps the hand-typed figure and gains one on
  /// top of it, which is what a counter correcting a shelf expects.
  Future<Decimal?> _quantityAfterCountScan(
    Json line,
    String unit,
    String baseUnit,
  ) async {
    final id = text(line, 'id');
    final previous = Decimal.tryParse((_counts[id] ?? '').trim());
    final countedUnit = _scanUnits[id] ?? baseUnit;
    if (previous == null) return Decimal.one;
    if (countedUnit == unit) {
      return quantityAfterScan(current: previous, sameSelection: true);
    }
    final replace = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(_t('استبدال العدّ المكتوب؟', 'Replace the typed count?')),
        content: SizedBox(
          width: 420,
          child: Text(
            _t(
              'هذا السطر فيه عدّ بالفعل: ${plainQuantity(previous)} $countedUnit. الملصق الممسوح يعدّ بالوحدة $unit، والاستبدال يبدأ العدّ من 1 بهذه الوحدة ويحذف الرقم السابق.',
              'This line already has a count: ${plainQuantity(previous)} $countedUnit. The scanned label counts in $unit, and replacing starts the count from 1 in that unit and removes the previous figure.',
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(_t('إبقاء العدّ السابق', 'Keep the previous count')),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(_t('استبدال', 'Replace')),
          ),
        ],
      ),
    );
    // A dismissed dialog is not an answer either: the count stays untouched.
    if (replace != true) return null;
    return Decimal.one;
  }

  Future<void> _addLocation() async {
    if (_busy) return;
    List<Json> locations;
    try {
      locations =
          (await widget.api.getList(
                '/inventory/locations',
                query: {'warehouseId': text(_session, 'warehouseId')},
              ))
              .where(
                (r) =>
                    text(r, 'warehouseId') == text(_session, 'warehouseId') &&
                    r['isActive'] == true &&
                    r['deletedAt'] == null,
              )
              .toList();
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
      return;
    }
    if (!mounted) return;
    final choices = <String, Json>{};
    for (final line in listOf(_session['lines'])) {
      choices['${text(line, 'itemId')}|${text(line, 'batchId')}'] = line;
    }
    String? selected;
    String? locationId;
    String? error;
    var saving = false;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialog) => AlertDialog(
          title: Text(_t('إضافة موقع للجرد', 'Add count location')),
          content: SizedBox(
            width: 480,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    _t(
                      'يبدأ الموقع بكمية نظام صفر. عند توزيع رصيد بلا موقع، قلّل سطره بنفس الكمية حتى لا تزيد إجمالي المخزون.',
                      'The new location starts at zero system quantity. When assigning unlocated stock, lower its old row by the same quantity to avoid adding stock.',
                    ),
                  ),
                  const SizedBox(height: 12),
                  // The count can hold hundreds of item and batch rows, so the
                  // row is typed into a search window.
                  SearchPickerFormField(
                    key: const ValueKey('stock-take-item-batch'),
                    label: _t('الصنف والدفعة', 'Item and batch'),
                    hint: _t('ابحث بالكود أو رقم الدفعة', 'Search by code or lot'),
                    enabled: !saving,
                    options: [
                      for (final entry in choices.entries)
                        SearchPickerOption(
                          value: entry.key,
                          label:
                              '${text(entry.value, 'itemCode')} | ${text(entry.value, 'batchNumber', fallback: _t('بدون دفعة', 'No lot'))}',
                        ),
                    ],
                    onChanged: saving
                        ? null
                        : (value) => setDialog(() => selected = value),
                  ),
                  const SizedBox(height: 12),
                  SearchPickerFormField(
                    key: const ValueKey('stock-take-location'),
                    label: _t('الموقع', 'Location'),
                    hint: _t('ابحث بالكود أو الاسم', 'Search by code or name'),
                    enabled: !saving,
                    options: [
                      for (final row in locations)
                        SearchPickerOption(
                          value: text(row, 'id'),
                          label:
                              '${text(row, 'code')} - ${_ar ? text(row, 'nameAr', fallback: text(row, 'nameEn')) : text(row, 'nameEn', fallback: text(row, 'nameAr'))}',
                        ),
                    ],
                    onChanged: saving
                        ? null
                        : (value) => setDialog(() => locationId = value),
                  ),
                  if (locations.isEmpty)
                    Text(
                      _t(
                        'لا توجد مواقع نشطة. أضف موقعًا في مخزن الجرد ثم أعد المحاولة.',
                        'No active locations. Add a location in this warehouse and try again.',
                      ),
                    ),
                  if (error != null)
                    Padding(
                      padding: const EdgeInsets.only(top: 12),
                      child: Text(
                        error!,
                        style: TextStyle(
                          color: Theme.of(context).colorScheme.error,
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: saving ? null : () => Navigator.pop(dialogContext),
              child: Text(_t('إلغاء', 'Cancel')),
            ),
            FilledButton(
              onPressed: saving || selected == null || locationId == null
                  ? null
                  : () async {
                      setDialog(() => saving = true);
                      try {
                        final line = choices[selected]!;
                        final result = await widget.api.post(
                          '/inventory/stock-takes/${text(_session, 'id')}/locations',
                          body: {
                            'itemId': text(line, 'itemId'),
                            'batchId': line['batchId'],
                            'storageLocationId': locationId,
                          },
                        );
                        if (!mounted || !dialogContext.mounted) return;
                        setState(() => _session = result);
                        Navigator.pop(dialogContext);
                        await widget.onChanged('locations');
                      } catch (e) {
                        if (dialogContext.mounted) {
                          // The server names the reason (lot required,
                          // location inactive, wrong warehouse, count not
                          // open). Show that sentence when it is a reviewed
                          // one, and the generic line only when it is not.
                          final code = e is ApiFailure ? e.code : null;
                          final refusal = code == null ? null : moduleRefusals[code];
                          setDialog(() {
                            error = refusal != null
                                ? refusal[_ar ? 0 : 1]
                                : _t(
                                    'تعذرت إضافة الموقع. راجع الصنف والدفعة والموقع وحالة الجرد؛ إدخالاتك محفوظة.',
                                    'Location was not added. Check the item, batch, location and count status; your input is kept.',
                                  );
                            saving = false;
                          });
                        }
                      }
                    },
              child: Text(_t('إضافة موقع', 'Add location')),
            ),
          ],
        ),
      ),
    );
  }

  bool _recountAsked = false;

  Future<void> _act(String suffix, {Object? body, String? success}) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      final result = await widget.api.post(
        '/inventory/stock-takes/${text(_session, 'id')}/$suffix',
        body: body,
      );
      if (result.isNotEmpty && result.containsKey('lines')) {
        _session = result;
      } else {
        _session = await widget.api.getObject(
          '/inventory/stock-takes/${text(_session, 'id')}',
        );
      }
      await widget.onChanged(suffix);
      if (mounted) {
        setState(() {});
        if (success != null) showMessage(context, success);
      }
    } catch (error) {
      if (mounted && suffix == 'count' && error is ApiFailure && error.code == 'STOCKTAKE_LINE_RECOUNT_NEEDED' && body is Map<String, dynamic> && !_recountAsked) {
        // Another counter already recorded a different figure: replacing it needs an explicit yes.
        final confirmed = await confirmAction(
          context,
          title: _t('إعادة عدّ بند معدود', 'Recount a counted line'),
          message: _t(
            'سجّل عدّاد آخر رقمًا مختلفًا لأحد البنود. إن تابعت فسيُستبدل رقمه برقمك. هل هذه إعادة عدّ؟',
            'Another counter recorded a different figure on a line. Continuing replaces their figure with yours. Is this a recount?',
          ),
          confirmLabel: _t('نعم، إعادة عدّ', 'Yes, recount'),
        );
        if (confirmed && mounted) {
          _recountAsked = true;
          final lines = [
            for (final l in (body['lines'] as List))
              {...(l as Map<String, dynamic>), 'confirmOverwrite': true},
          ];
          setState(() => _busy = false);
          try {
            await _act(suffix, body: {...body, 'lines': lines}, success: success);
          } finally {
            _recountAsked = false;
          }
          return;
        }
      }
      if (mounted) {
        if (suffix == 'post') await widget.onChanged(suffix);
        if (mounted) {
          final left = suffix == 'count' ? _placeServerErrors(error) : error;
          if (left != null) showMessage(context, left, error: true);
        }
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Puts a 400/422 refusal's per-line reasons under the counted-quantity
  /// fields. Returns what could not be placed (null when everything was).
  Object? _placeServerErrors(Object error) {
    if (error is! ApiFailure || error.fieldErrors.isEmpty) return error;
    final rest = <String, String>{};
    setState(() {
      error.fieldErrors.forEach((key, reason) {
        final m = RegExp(r'^lines\.(\d+)\.').firstMatch(key);
        final index = m == null ? -1 : int.parse(m.group(1)!);
        if (index >= 0 && index < _payloadLineIds.length) {
          _lineErrors[_payloadLineIds[index]] = reason;
        } else {
          rest[key] = reason;
        }
      });
    });
    if (rest.isEmpty) return null;
    return ApiFailure(
      error.message,
      statusCode: error.statusCode,
      code: error.code,
      fieldErrors: rest,
      userAction: error.userAction,
      requestId: error.requestId,
      cause: error.cause,
    );
  }

  Future<void> _approveWithConfirmation() async {
    final confirmed = await confirmAction(
      context,
      title: _t('اعتماد الجرد', 'Approve stock take'),
      message: _t(
        'سيعتمد شخص آخر الفروق المسجلة. لن تتحرك الأرصدة إلا بعد الترحيل.',
        'This approves the recorded differences. Stock will not move until posting.',
      ),
      confirmLabel: _t('اعتماد', 'Approve'),
    );
    if (confirmed && mounted) {
      await _act('approve', success: _t('تم اعتماد الجرد.', 'Count approved.'));
    }
  }

  Future<void> _postWithConfirmation() async {
    final confirmed = await confirmAction(
      context,
      title: _t('ترحيل الجرد', 'Post stock take'),
      message: _t(
        'سيتم إنشاء مستند تسوية وترحيل أثره على المخزون والحسابات. لا يمكن التراجع عن الترحيل.',
        'An adjustment document and its accounting impact will be posted. This cannot be undone.',
      ),
      confirmLabel: _t('ترحيل', 'Post'),
      destructive: true,
    );
    if (confirmed && mounted) {
      await _act('post', success: _t('تم ترحيل الجرد.', 'Count posted.'));
    }
  }

  Future<void> _rejectWithReason() async {
    var reason = '';
    final value = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(_t('إرجاع الجرد إلى العد', 'Send count back to counting')),
        content: TextField(
          onChanged: (value) => reason = value,
          decoration: InputDecoration(
            labelText: _t('سبب الإرجاع', 'Reason for sending back'),
          ),
          maxLines: 2,
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: Text(_t('رجوع', 'Back')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, reason.trim()),
            child: Text(_t('تأكيد الإرجاع', 'Confirm send back')),
          ),
        ],
      ),
    );
    if (value == null || !mounted) return;
    await _act(
      'reject',
      body: {'reason': value},
      success: _t('أُرجع الجرد إلى العد ويمكن تصحيح الأرقام الآن.', 'Count sent back to counting; figures can be corrected now.'),
    );
  }

  Future<void> _cancelWithReason() async {
    var reason = '';
    final value = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(_t('إلغاء الجرد', 'Cancel stock take')),
        content: TextField(
          onChanged: (value) => reason = value,
          decoration: InputDecoration(
            labelText: _t('سبب الإلغاء', 'Cancellation reason'),
          ),
          maxLines: 2,
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: Text(_t('رجوع', 'Back')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, reason.trim()),
            child: Text(_t('تأكيد الإلغاء', 'Confirm cancellation')),
          ),
        ],
      ),
    );
    if (value == null || !mounted) return;
    await _act(
      'cancel',
      body: {'reason': value},
      success: _t('تم إلغاء الجرد.', 'Count cancelled.'),
    );
  }

  Future<void> _save({required bool finish}) async {
    final payload = <Map<String, dynamic>>[];
    final ids = <String>[];
    final errors = <String, String>{};
    for (final line in listOf(_session['lines'])) {
      final id = text(line, 'id');
      final raw = _counts[id] ?? text(line, 'countedQuantity');
      if (raw.trim().isEmpty) {
        // A partial count is allowed: a line nobody counted keeps the quantity
        // it had and posts no difference. It is counted below, and the person
        // is told how many before the sheet goes for review.
        continue;
      }
      // One rule for every quantity in the app: at most four decimal places,
      // refused here with the same sentence the server uses, never rounded.
      final scaleProblem = quantityScaleProblem(raw, arabic: _ar);
      if (scaleProblem != null) {
        errors[id] = scaleProblem;
        continue;
      }
      final value = double.tryParse(raw.trim());
      if (value == null || !value.isFinite || value < 0) {
        errors[id] = _t(
          'أدخل رقمًا صحيحًا لا يقل عن صفر.',
          'Enter a number that is zero or more.',
        );
        continue;
      }
      // The figure and the unit it was counted in travel together. Without
      // the unit the server must read 1 carton as 1 piece, and the frozen
      // system figure it is compared with is in pieces.
      final unit = _scanUnits[id];
      ids.add(id);
      payload.add({
        'lineId': id,
        'countedQuantity': value,
        if (unit != null && unit.isNotEmpty) 'unitName': unit,
      });
    }
    setState(() {
      _lineErrors
        ..clear()
        ..addAll(errors);
    });
    if (errors.isNotEmpty) return;
    if (payload.isEmpty) {
      showMessage(
        context,
        _t(
          'أدخل كمية معدودة واحدة على الأقل.',
          'Enter at least one counted quantity.',
        ),
        error: true,
      );
      return;
    }
    _payloadLineIds = ids;
    var confirmUncounted = false;
    if (finish) {
      final uncounted = listOf(_session['lines']).where((line) {
        final id = text(line, 'id');
        final typed = _counts[id];
        if (typed != null && typed.trim().isNotEmpty) return false;
        return text(line, 'countedQuantity').trim().isEmpty;
      }).length;
      if (uncounted > 0) {
        final agreed = await showDialog<bool>(
          context: context,
          builder: (dialogContext) => AlertDialog(
            title: Text(_t('إنهاء جرد جزئي', 'Finish a partial count')),
            content: Text(
              _t(
                'فيه $uncounted صنف/سطر ما اتعدّوش. لو كمّلت، الأصناف دي تفضل بكمياتها زي ما هي وما تظهرش كفروق، وبتتكتب في قسم «أصناف لم تُعدّ» في المراجعة وفي المستند المطبوع. تكمّل للمراجعة؟',
                '$uncounted line(s) were not counted. If you finish, those items keep their quantity, are not shown as differences, and are listed under "Items not counted" in the review and on the printed sheet. Send it for review?',
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(dialogContext, false),
                child: Text(_t('رجوع للعد', 'Back to counting')),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(dialogContext, true),
                child: Text(_t('إنهاء وإرسال', 'Finish and send')),
              ),
            ],
          ),
        );
        if (agreed != true) return;
        confirmUncounted = true;
      }
    }
    await _act(
      'count',
      body: {
        'lines': payload,
        'finish': finish,
        if (confirmUncounted) 'confirmUncounted': true,
      },
      success: finish
          ? _t(
              'تم إنهاء العد وإرساله للمراجعة.',
              'Count finished and sent for review.',
            )
          : _t('تم حفظ العد.', 'Count saved.'),
    );
  }

  /// The lines nobody counted. A partial count is allowed, so these keep the
  /// quantity they had and post no difference; the reviewer has to see which
  /// ones they are, and the printed sheet carries the same list.
  Widget _uncountedSection() {
    final rows = listOf(_session['uncountedLines']);
    final count =
        int.tryParse(text(_session, 'uncountedCount', fallback: '0')) ??
        rows.length;
    final style = Theme.of(context).textTheme.bodySmall;
    Widget cell(String value, int flex, {bool header = false}) => Expanded(
      flex: flex,
      child: Text(
        value,
        style: header
            ? style?.copyWith(fontWeight: FontWeight.bold)
            : style,
      ),
    );
    String name(Json row) => _ar
        ? text(row, 'itemNameAr', fallback: text(row, 'itemNameEn'))
        : text(row, 'itemNameEn', fallback: text(row, 'itemNameAr'));
    return Card(
      key: const ValueKey('stock-take-uncounted'),
      child: ExpansionTile(
        initiallyExpanded: text(_session, 'status').toUpperCase() == 'REVIEW',
        title: Text(_t('أصناف لم تُعدّ ($count)', 'Items not counted ($count)')),
        subtitle: Text(
          _t(
            'تفضل بكمياتها كما هي، ولا تُحسب فروقًا.',
            'They keep their quantity and are not counted as differences.',
          ),
        ),
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: Row(
              children: [
                cell(_t('كود الصنف', 'Item code'), 2, header: true),
                cell(_t('الصنف', 'Item'), 5, header: true),
                cell(_t('الوحدة', 'Unit'), 2, header: true),
                cell(_t('الكمية النظامية', 'System quantity'), 2, header: true),
              ],
            ),
          ),
          for (final row in rows)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
              child: Row(
                children: [
                  cell(text(row, 'itemCode'), 2),
                  cell(name(row), 5),
                  cell(text(row, 'unit'), 2),
                  cell(text(row, 'systemQuantity', fallback: '—'), 2),
                ],
              ),
            ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final status = text(_session, 'status').toUpperCase();
    final lines = listOf(_session['lines']);
    final openedByMe = text(_session, 'createdBy') == widget.userId;
    final editable = widget.canCount && status == 'COUNTING';
    return AlertDialog(
      title: Text(
        '${text(_session, 'code')} — ${_t('تفاصيل الجرد', 'Stock take details')}',
      ),
      content: SizedBox(
        width: 1000,
        height: 560,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                Chip(
                  label: Text(
                    "${_t('المخزن', 'Warehouse')}: "
                    "${_ar ? text(_session, 'warehouseNameAr', fallback: text(_session, 'warehouseNameEn')) : text(_session, 'warehouseNameEn', fallback: text(_session, 'warehouseNameAr'))}",
                  ),
                ),
                Chip(
                  label: Text(
                    "${_t('الحالة', 'Status')}: ${stockTakeStatusLabel(_ar, text(_session, 'status'))}",
                  ),
                ),
                Chip(label: Text("${_t('البنود', 'Lines')}: ${lines.length}")),
                Chip(
                  label: Text(
                    "${_t('الفروق', 'Variances')}: ${text(_session, 'varianceCount', fallback: '0')}",
                  ),
                ),
                if (_session.containsKey('assignedQuantity'))
                  Chip(
                    label: Text(
                      '${_t('توزيع دون زيادة مخزون', 'Assigned, no added stock')}: ${text(_session, 'assignedQuantity')}',
                    ),
                  ),
                if (_session.containsKey('realVarianceValue'))
                  Chip(
                    label: Text(
                      '${_t('قيمة الفرق الفعلي', 'Real variance value')}: ${text(_session, 'realVarianceValue')}',
                    ),
                  ),
              ],
            ),
            if ((int.tryParse(text(_session, 'uncountedCount', fallback: '0')) ?? 0) > 0)
              _uncountedSection(),
            const SizedBox(height: 8),
            // Scanning a shelf label finds the line it belongs to and raises
            // its count by one, so the counter never hunts for a row in a long
            // list while holding a scanner.
            SizedBox(
              width: 420,
              child: BarcodeScanField(
                key: const ValueKey('stock-take-barcode'),
                controller: _barcode,
                arabic: _ar,
                label: _t(
                  'امسح باركود الصنف للعد',
                  'Scan an item barcode to count it',
                ),
                enabled: editable && !_busy,
                onSubmitted: _scanCountBarcode,
              ),
            ),
            if (editable)
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: TextButton.icon(
                  onPressed: _busy ? null : _addLocation,
                  icon: const Icon(Icons.add_location_alt_outlined),
                  label: Text(_t('إضافة موقع للجرد', 'Add count location')),
                ),
              ),
            const SizedBox(height: 8),
            Expanded(
              child: lines.isEmpty
                  ? Center(child: Text(_t('لا توجد بنود.', 'No lines.')))
                  : ListView.builder(
                      // Named so a test can scroll this list to a row that is
                      // below the built area instead of guessing at scrollables.
                      key: const ValueKey('stock-take-count-rows'),
                      itemCount: lines.length,
                      itemBuilder: (context, index) {
                        final line = lines[index];
                        final id = text(line, 'id');
                        // A blind count: the server does not send the system
                        // quantity or the difference to the counter, so there
                        // is nothing to show and nothing to leak.
                        final blind = !line.containsKey('systemQuantity');
                        return Card(
                          child: Padding(
                            padding: const EdgeInsets.all(8),
                            child: Row(
                              children: [
                                Expanded(
                                  flex: 4,
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        '${text(line, 'itemCode')} — ${_ar ? text(line, 'itemNameAr', fallback: text(line, 'itemNameEn')) : text(line, 'itemNameEn', fallback: text(line, 'itemNameAr'))}',
                                        style: Theme.of(context)
                                            .textTheme
                                            .titleSmall,
                                      ),
                                      Text(
                                        blind
                                            ? '${_t('الدفعة', 'Batch')}: ${text(line, 'batchNumber', fallback: '—')}'
                                            : '${_t('كمية النظام', 'System')}: ${text(line, 'systemQuantity')}  •  ${_t('الدفعة', 'Batch')}: ${text(line, 'batchNumber', fallback: '—')}',
                                      ),
                                      Text(
                                        '${_t('الموقع', 'Location')}: ${_locationLabel(line)}',
                                        key: ValueKey('count-location-$id'),
                                      ),
                                      if (!blind)
                                        Text(
                                          '${_t('الفرق', 'Variance')}: ${text(line, 'varianceQuantity')}  •  ${_t('القيمة', 'Value')}: ${text(line, 'varianceValue')}',
                                        ),
                                      if (line.containsKey(
                                        'assignmentQuantity',
                                      ))
                                        Text(
                                          '${_t('توزيع موقع', 'Location assignment')}: ${text(line, 'assignmentQuantity')} | ${_t('الفرق الفعلي', 'Real variance')}: ${text(line, 'realVarianceQuantity')}',
                                        ),
                                    ],
                                  ),
                                ),
                                // The key carries the current figure, so a scan (or
                                // a save that answers with a new one) recreates the
                                // field with that value instead of leaving the old
                                // text in the box.
                                SizedBox(
                                  width: 150,
                                  child: TextFormField(
                                    key: ValueKey(
                                      'count-$id-${_counts[id] ?? text(line, 'countedQuantity')}',
                                    ),
                                    initialValue:
                                        _counts[id] ??
                                        text(line, 'countedQuantity'),
                                    enabled: editable && !_busy,
                                    inputFormatters: const [WesternDigitsFormatter()],
                                    keyboardType:
                                        const TextInputType.numberWithOptions(
                                          decimal: true,
                                        ),
                                    decoration: InputDecoration(
                                      labelText: _t(
                                        'الكمية المعدودة',
                                        'Counted qty',
                                      ),
                                      isDense: true,
                                      // The unit the figure is counted in, so "1"
                                      // next to "قطعة" is not mistaken for a carton.
                                      suffixText: _scanUnits[id],
                                      filled: _lastScannedLineId == id,
                                      errorText: _lineErrors[id],
                                    ),
                                    onChanged: (value) {
                                      _counts[id] = value;
                                      if (_lineErrors.containsKey(id)) {
                                        setState(() => _lineErrors.remove(id));
                                      }
                                    },
                                  ),
                                ),
                                // What the counted figure means in base units: the
                                // exact number the frozen system figure is compared
                                // with. Shown, never posted - the server converts
                                // once, from the unit sent with the count.
                                if (_scanUnits[id] != null)
                                  Padding(
                                    padding: const EdgeInsetsDirectional.only(
                                      start: 8,
                                    ),
                                    child: SizedBox(
                                      width: 140,
                                      child: Text(
                                        _baseEquivalentFor(
                                          line,
                                          _counts[id] ??
                                              text(line, 'countedQuantity'),
                                        ),
                                        style: Theme.of(context)
                                            .textTheme
                                            .bodySmall,
                                      ),
                                    ),
                                  ),
                              ],
                            ),
                          ),
                        );
                      },
                    ),
            ),
          ],
        ),
      ),
      actions: [
        if (editable)
          OutlinedButton(
            onPressed: _busy ? null : () => _save(finish: false),
            child: Text(_t('حفظ العد', 'Save count')),
          ),
        if (editable)
          FilledButton(
            onPressed: _busy ? null : () => _save(finish: true),
            child: Text(_t('إنهاء وإرسال للمراجعة', 'Finish & review')),
          ),
        if (widget.canApprove && !openedByMe && status == 'REVIEW')
          FilledButton.tonal(
            onPressed: _busy ? null : _approveWithConfirmation,
            child: Text(_t('اعتماد', 'Approve')),
          ),
        if (widget.canApprove && status == 'REVIEW')
          OutlinedButton(
            onPressed: _busy ? null : _rejectWithReason,
            child: Text(_t('إرجاع للتصحيح', 'Send back')),
          ),
        if (widget.canPost && status == 'APPROVED')
          FilledButton(
            onPressed: _busy ? null : _postWithConfirmation,
            child: Text(_t('ترحيل', 'Post')),
          ),
        if (widget.canCancel && (status == 'COUNTING' || status == 'REVIEW'))
          OutlinedButton(
            onPressed: _busy ? null : _cancelWithReason,
            child: Text(_t('إلغاء الجرد', 'Cancel count')),
          ),
        if (_busy)
          const SizedBox(
            width: 20,
            height: 20,
            child: CircularProgressIndicator(strokeWidth: 2),
          ),
        TextButton(
          onPressed: _busy ? null : () => Navigator.pop(context),
          child: Text(_t('إغلاق', 'Close')),
        ),
      ],
    );
  }
}
