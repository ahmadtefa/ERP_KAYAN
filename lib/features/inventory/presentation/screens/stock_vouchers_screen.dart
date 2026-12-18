import 'package:decimal/decimal.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../../app/router/draft_exit_guard.dart';
import '../../../../core/error/failure.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../dashboard/presentation/providers/dashboard_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../../../orders/presentation/order_retry_store.dart';
import '../../../../shared/barcode/barcode_scan.dart' show lineUnitsOf;
import '../../../data/presentation/widgets/document_export_actions.dart';
import '../providers/stock_providers.dart';
import '../../../accounting/presentation/screens/journal_entries_screen.dart';
import '../../../../core/text/western_digits.dart';

const _base = '/inventory/stock-documents';
String _label(BuildContext context, String ar, String en) =>
    Localizations.localeOf(context).languageCode == 'ar' ? ar : en;

/// Plain wording for the codes the server sends, so no raw code reaches the screen.
String _kindName(BuildContext c, String kind) => switch (kind.toUpperCase()) {
  'RECEIPT' => _label(c, 'إذن إضافة', 'Receipt'),
  'ISSUE' => _label(c, 'إذن صرف', 'Issue'),
  _ => kind,
};
String _statusName(BuildContext c, String status) => switch (status.toLowerCase()) {
  'draft' => _label(c, 'مسودة', 'Draft'),
  'reviewed' => _label(c, 'تمت المراجعة', 'Reviewed'),
  'approved' => _label(c, 'معتمد', 'Approved'),
  'posted' => _label(c, 'مرحّل', 'Posted'),
  'reversed' => _label(c, 'معكوس', 'Reversed'),
  'cancelled' || 'canceled' => _label(c, 'ملغى', 'Cancelled'),
  _ => status,
};
String _actionName(BuildContext c, String action) => switch (action.toUpperCase()) {
  'CREATE' => _label(c, 'إنشاء', 'Created'),
  'UPDATE' || 'EDIT' => _label(c, 'تعديل', 'Edited'),
  'REVIEW' => _label(c, 'مراجعة', 'Reviewed'),
  'APPROVE' => _label(c, 'اعتماد', 'Approved'),
  'POST' => _label(c, 'ترحيل', 'Posted'),
  'REVERSE' => _label(c, 'عكس', 'Reversed'),
  'CANCEL' => _label(c, 'إلغاء', 'Cancelled'),
  _ => action,
};
/// Date and time as "2026-11-29 14:05" in the user's own time zone. A plain
/// date (no time part) is shown as it is, and an unparseable value is shown unchanged.
String _when(String raw) {
  if (raw.length <= 10) return raw;
  final parsed = DateTime.tryParse(raw);
  if (parsed == null) return raw;
  final t = parsed.toLocal();
  String two(int n) => n.toString().padLeft(2, '0');
  return '${t.year}-${two(t.month)}-${two(t.day)} ${two(t.hour)}:${two(t.minute)}';
}
/// A "when" that may be missing: the dash is kept outside the formatter.
String _whenOrDash(String? raw) => raw == null || raw.isEmpty ? '—' : _when(raw);
/// A short heading that groups the fields under it, so a long form reads in two parts.
Widget _sectionHeading(BuildContext context, String title) => Align(
  alignment: AlignmentDirectional.centerStart,
  child: Padding(
    padding: const EdgeInsets.only(top: 4, bottom: 4),
    child: Text(title, style: Theme.of(context).textTheme.titleSmall),
  ),
);

String _localizedName(
  BuildContext context,
  Json row, {
  String ar = 'nameAr',
  String en = 'nameEn',
}) {
  final arabic = Localizations.localeOf(context).languageCode == 'ar';
  return text(row, arabic ? ar : en, fallback: text(row, arabic ? en : ar));
}

/// Show the required acknowledgement once per failed load, without exposing
/// transport diagnostics. Retrying fetches the original source again.
class _VoucherLoadError extends StatefulWidget {
  const _VoucherLoadError({required this.error, required this.onRetry});
  final Object error;
  final VoidCallback onRetry;
  @override
  State<_VoucherLoadError> createState() => _VoucherLoadErrorState();
}

class _VoucherLoadErrorState extends State<_VoucherLoadError> {
  @override
  void initState() {
    super.initState();
    _report();
  }

  @override
  void didUpdateWidget(covariant _VoucherLoadError oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.error != widget.error) _report();
  }

  void _report() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) showAppError(context, widget.error);
    });
  }

  @override
  Widget build(BuildContext context) =>
      ErrorView(message: widget.error, onRetry: widget.onRetry);
}

/// The list is sourced from the server after every action, not an optimistic
/// local status. Pagination prevents old vouchers from silently disappearing.
class StockVouchersScreen extends ConsumerStatefulWidget {
  const StockVouchersScreen({super.key, this.exitRelay, this.initialKind});
  final DraftExitRelay? exitRelay;
  final String? initialKind;
  @override
  ConsumerState<StockVouchersScreen> createState() =>
      _StockVouchersScreenState();
}

class _StockVouchersScreenState extends ConsumerState<StockVouchersScreen> {
  int _page = 1;
  final _search = TextEditingController();
  String _query = '';
  late Future<Json> _future;
  /// What the last read returned, so the line above the list can say it without
  /// the list having to be rebuilt first.
  int? _shown;
  int? _total;
  @override
  void initState() {
    super.initState();
    _future = _load();
    final initialKind = widget.initialKind;
    if (initialKind != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _create(initialKind);
      });
    }
  }

  Future<Json> _load() async {
    final branchId = ref.read(currentUserProvider)?.branchId;
    if (branchId == null) throw StateError('No user branch');
    final data = await ref
        .read(apiClientProvider)
        .getObject(
          _base,
          query: {
            'page': _page,
            'pageSize': 50,
            'branchId': branchId,
            'voucherOnly': 'true',
            if (_query.isNotEmpty) 'q': _query,
          },
        );
    _shown = _voucherRows(data).length;
    _total = (data['total'] as num?)?.toInt() ?? 0;
    // The line above the list prints these two, and it lives outside the
    // FutureBuilder, so it has to be told the read came back.
    if (mounted) setState(() {});
    return data;
  }

  /// The rows this list shows: the page the server returned, with anything that
  /// is not a stock voucher dropped. One definition, used by the list and by the
  /// count on the line above it, so the two can never disagree.
  static List<Json> _voucherRows(Json data) => listOf(data['items'])
      .where((row) => text(row, 'voucherKind').isNotEmpty)
      .toList();

  void _refresh() => setState(() {
    _future = _load();
  });
  void _submitSearch() {
    _query = _search.text.trim();
    _page = 1;
    _refresh();
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _create(String kind) async {
    await Navigator.of(context).push<String>(
      MaterialPageRoute(
        builder: (_) =>
            StockVoucherCreateScreen(kind: kind, exitRelay: widget.exitRelay),
      ),
    );
    if (mounted) _refresh();
  }

  Future<void> _detail(String id) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) =>
            StockVoucherDetailScreen(id: id, exitRelay: widget.exitRelay),
      ),
    );
    if (mounted) _refresh();
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(currentUserProvider);
    final canCreate =
        user?.can('inventory.stock.voucher.create') == true ||
        user?.can('inventory.stock.adjust') == true;
    final canPrepare =
        canCreate &&
        (user?.can('inventory.stock.read') ?? false) &&
        (user?.can('inventory.items.read') ?? false) &&
        (user?.can('inventory.warehouses.read') ?? false);
    final canAssignCostCenter =
        user?.can('accounting.costcenters.read') ?? false;
    final canIssue = canPrepare && canAssignCostCenter;
    return Scaffold(
      appBar: AppBar(
        title: Text(_label(context, 'أذون المخزون', 'Stock vouchers')),
      ),
      body: Column(
        children: [
          // One thin line above the list: what you can do with a voucher on one
          // side, the search and what the read returned on the other. It used to
          // be two stacked rows that pushed the list down the screen.
          Container(
            padding: const EdgeInsets.fromLTRB(16, 6, 16, 6),
            decoration: BoxDecoration(
              border: Border(
                bottom: BorderSide(
                  color: Theme.of(context).colorScheme.outlineVariant,
                ),
              ),
            ),
            child: LayoutBuilder(
              builder: (context, constraints) {
                final actions = <Widget>[
                  if (canPrepare)
                    FilledButton(
                      onPressed: () => _create('RECEIPT'),
                      child: Text(_label(context, 'إذن إضافة', 'New receipt')),
                    ),
                  if (canIssue)
                    FilledButton(
                      onPressed: () => _create('ISSUE'),
                      child: Text(_label(context, 'إذن صرف', 'New issue')),
                    ),
                  IconButton(
                    onPressed: _refresh,
                    icon: const Icon(Icons.refresh),
                    tooltip: _label(context, 'تحديث', 'Refresh'),
                  ),
                  if (canPrepare && !canAssignCostCenter)
                    Text(
                      _label(
                        context,
                        'يلزم صلاحية قراءة مراكز التكلفة لإنشاء إذن صرف',
                        'Cost-centre read permission is required to issue stock',
                      ),
                    ),
                  if (canCreate && !canPrepare)
                    Text(
                      _label(
                        context,
                        'يلزم صلاحية قراءة الأصناف والمخازن لإنشاء إذن',
                        'Item and warehouse read permissions are required to create a voucher',
                      ),
                    ),
                ];
                final search = <Widget>[
                  SizedBox(
                    width: 320,
                    child: TextField(
                      controller: _search,
                      maxLength: 120,
                      onSubmitted: (_) => _submitSearch(),
                      decoration: InputDecoration(
                        isDense: true,
                        labelText: _label(
                          context,
                          'البحث بالرقم أو الجهة أو السبب',
                          'Search by number, counterparty or reason',
                        ),
                        counterText: '',
                      ),
                    ),
                  ),
                  IconButton(
                    tooltip: _label(context, 'بحث', 'Search'),
                    onPressed: _submitSearch,
                    icon: const Icon(Icons.search),
                  ),
                  Padding(
                    padding: const EdgeInsetsDirectional.only(start: 8),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          _label(
                            context,
                            'المعروض: ${_shown ?? '—'}',
                            'Shown: ${_shown ?? '—'}',
                          ),
                          style: Theme.of(context).textTheme.labelMedium
                              ?.copyWith(
                                color: Theme.of(
                                  context,
                                ).colorScheme.onSurfaceVariant,
                              ),
                        ),
                        const SizedBox(width: 12),
                        Text(
                          _label(
                            context,
                            'الإجمالي: ${_total ?? '—'}',
                            'Total: ${_total ?? '—'}',
                          ),
                          style: Theme.of(context).textTheme.labelMedium
                              ?.copyWith(
                                color: Theme.of(
                                  context,
                                ).colorScheme.onSurfaceVariant,
                              ),
                        ),
                      ],
                    ),
                  ),
                ];
                // A desk screen gets the buttons at one end and the search and
                // the counts at the other. A narrow one reflows instead of
                // squeezing the search box.
                if (constraints.maxWidth >= 1000) {
                  return Row(
                    children: [
                      Expanded(
                        child: Wrap(
                          spacing: 8,
                          runSpacing: 6,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: actions,
                        ),
                      ),
                      const SizedBox(width: 8),
                      ...search,
                    ],
                  );
                }
                return Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [...actions, ...search],
                );
              },
            ),
          ),
          Expanded(
            child: FutureBuilder<Json>(
              future: _future,
              builder: (context, snapshot) {
                if (snapshot.connectionState != ConnectionState.done) {
                  return const Center(child: CircularProgressIndicator());
                }
                if (snapshot.hasError) {
                  return _VoucherLoadError(
                    error: snapshot.error!,
                    onRetry: _refresh,
                  );
                }
                if (!snapshot.hasData) {
                  return const Center(child: CircularProgressIndicator());
                }
                final data = snapshot.data!;
                final rows = _voucherRows(data);
                final total = (data['total'] as num?)?.toInt() ?? 0;
                return Column(
                  children: [
                    Expanded(
                      child: rows.isEmpty
                          ? Center(
                              child: Text(
                                _label(
                                  context,
                                  'لا توجد أذون لعرضها. غيّر التصفية أو التاريخ، أو سجّل إذنًا جديدًا من قائمة المخزون.',
                                  'No vouchers to show. Change the filter or the dates, or record a new voucher from the Stock menu.',
                                ),
                              ),
                            )
                          : ListView(
                              children: [
                                for (final row in rows)
                                  ListTile(
                                    title: Text(
                                      '${text(row, 'documentNumber')} • ${_kindName(context, text(row, 'voucherKind'))}',
                                    ),
                                    subtitle: Text(
                                      '${text(row, 'documentDate').split('T').first} • ${_statusName(context, text(row, 'status'))} • ${text(row, 'counterpartyName')}',
                                    ),
                                    onTap: () => _detail(text(row, 'id')),
                                  ),
                              ],
                            ),
                    ),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        TextButton(
                          onPressed: _page > 1
                              ? () {
                                  _page--;
                                  _refresh();
                                }
                              : null,
                          child: Text(_label(context, 'السابق', 'Previous')),
                        ),
                        Text('$_page'),
                        TextButton(
                          onPressed: _page * 50 < total
                              ? () {
                                  _page++;
                                  _refresh();
                                }
                              : null,
                          child: Text(_label(context, 'التالي', 'Next')),
                        ),
                      ],
                    ),
                  ],
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

class StockVoucherDetailScreen extends ConsumerStatefulWidget {
  const StockVoucherDetailScreen({super.key, required this.id, this.exitRelay});
  final String id;
  final DraftExitRelay? exitRelay;
  @override
  ConsumerState<StockVoucherDetailScreen> createState() =>
      _StockVoucherDetailScreenState();
}

class _StockVoucherDetailScreenState
    extends ConsumerState<StockVoucherDetailScreen> {
  late Future<Json> _future;
  bool _busy = false, _confirming = false;
  @override
  void initState() {
    super.initState();
    widget.exitRelay?.attach(_canLeave);
    _future = _load();
  }

  @override
  void dispose() {
    widget.exitRelay?.detach(_canLeave);
    super.dispose();
  }

  Future<bool> _canLeave() async => !_busy && !_confirming;
  Future<Json> _load() =>
      ref.read(apiClientProvider).getObject('$_base/${widget.id}');
  void _refresh() => setState(() {
    _future = _load();
  });
  Future<void> _edit(Json doc) async {
    await Navigator.of(context).push<String>(
      MaterialPageRoute(
        builder: (_) => StockVoucherCreateScreen(
          kind: text(doc, 'voucherKind'),
          initialDocument: doc,
          exitRelay: widget.exitRelay,
        ),
      ),
    );
    if (mounted) _refresh();
  }

  /// What each step does, from the stock document service: review and approve
  /// only change the voucher's status. Posting moves the balance of the
  /// warehouse and makes a journal entry when the stock value changes.
  /// Reversing cancels both.
  String _effect(String action, String? voucherKind, {bool periodClosed = false}) {
    final receipt = voucherKind == 'RECEIPT';
    switch (action) {
      case 'review':
        return _label(
          context,
          'تُسجَّل المراجعة. رصيد المخزن لا يتغير.',
          'The review is recorded. The warehouse balance does not change.',
        );
      case 'approve':
        return _label(
          context,
          'يُعتمد الإذن. رصيد المخزن لا يتغير إلا عند الترحيل.',
          'The voucher is approved. The warehouse balance changes only when it is posted.',
        );
      case 'post':
        return receipt
            ? _label(
                context,
                'ستُضاف الكميات إلى رصيد المخزن، ويُنشأ قيد محاسبي عند تغيّر القيمة.',
                'The quantities are added to the warehouse balance, and a journal entry is made when the value changes.',
              )
            : _label(
                context,
                'ستُخصم الكميات من رصيد المخزن، ويُنشأ قيد محاسبي عند تغيّر القيمة.',
                'The quantities are taken from the warehouse balance, and a journal entry is made when the value changes.',
              );
      case 'reverse':
        final base = _label(
          context,
          'يلغي العكس أثر الإذن على الرصيد وعلى قيده المحاسبي إن وُجد.',
          'Reversing cancels the voucher\'s effect on the balance and on its journal entry, if it has one.',
        );
        // A voucher in a finished year is reversed into today's open period:
        // say so before the user confirms, so the entry's date is no surprise.
        if (periodClosed) {
          return _label(
            context,
            '$base الإذن في فترة مالية مقفلة؛ سيُقيَّد العكس في الفترة الحالية المفتوحة ولن يتغير شيء في الفترة المقفلة.',
            '$base The voucher sits in a closed period; the reversal is posted in the current open period and the closed period is not rewritten.',
          );
        }
        return base;
      default:
        return _label(context, 'هل تريد تنفيذ العملية؟', 'Proceed with this action?');
    }
  }

  Future<void> _action(String action, int? version, [String? voucherKind, bool periodClosed = false]) async {
    if (_busy || _confirming) return;
    setState(() => _confirming = true);
    final ok = await confirmAction(
      context,
      title: _label(context, 'تأكيد العملية', 'Confirm action'),
      message: _effect(action, voucherKind, periodClosed: periodClosed),
      confirmLabel: _label(context, 'تأكيد', 'Confirm'),
      destructive: action == 'reverse',
    );
    if (!mounted) return;
    setState(() => _confirming = false);
    if (!ok) return;
    setState(() => _busy = true);
    try {
      // The server holds vouchers to the dedicated keys on every route now,
      // so the call always goes to the voucher endpoint: a user without the
      // key gets the coded refusal, not a quieter path that succeeds.
      await ref
          .read(apiClientProvider)
          .post(
            (action == 'post' || action == 'reverse')
                ? '$_base/vouchers/${widget.id}/$action'
                : '$_base/${widget.id}/$action',
            body: {'expectedVersion': version},
          );
      if (mounted) {
        _refresh();
        showMessage(
          context,
          switch (action) {
            'review' => _label(context, 'تمت مراجعة الإذن.', 'Voucher reviewed.'),
            'approve' => _label(context, 'تم اعتماد الإذن.', 'Voucher approved.'),
            'post' => _label(context, 'تم ترحيل الإذن.', 'Voucher posted.'),
            'reverse' => _label(context, 'تم عكس الإذن.', 'Voucher reversed.'),
            _ => _label(context, 'تم تحديث الإذن', 'Voucher refreshed'),
          },
        );
      }
    } catch (error) {
      if (mounted) {
        _refresh();
        showAppError(context, error);
      }
    } finally {
      if (mounted) {
        if (action == 'post' || action == 'reverse') {
          // A failed network response can still follow a committed transaction.
          ref.invalidate(stockListProvider);
          ref.invalidate(journalEntriesProvider);
          invalidateDashboardAndReports(ref);
        }
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(currentUserProvider);
    bool can(String permission) => user?.can(permission) ?? false;
    return PopScope(
      canPop: !_busy && !_confirming,
      child: Scaffold(
        appBar: AppBar(
          title: Text(_label(context, 'تفاصيل الإذن', 'Voucher details')),
        ),
        body: FutureBuilder<Json>(
          future: _future,
          builder: (context, snapshot) {
            if (snapshot.connectionState != ConnectionState.done) {
              return const Center(child: CircularProgressIndicator());
            }
            if (snapshot.hasError) {
              return _VoucherLoadError(
                error: snapshot.error!,
                onRetry: _refresh,
              );
            }
            if (!snapshot.hasData) {
              return const Center(child: CircularProgressIndicator());
            }
            final doc = snapshot.data!;
            final status = text(doc, 'status').toLowerCase();
            final version = doc['editVersion'] is int
                ? doc['editVersion'] as int
                : null;
            final reviewed = asString(doc['reviewedAt']) != null,
                approved = asString(doc['approvedAt']) != null;
            return ListView(
              padding: const EdgeInsets.all(20),
              children: [
                Text(
                  '${text(doc, 'documentNumber')} • ${_kindName(context, text(doc, 'voucherKind'))} • ${_statusName(context, status)}',
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                Text(
                  '${_label(context, 'التاريخ', 'Date')}: ${text(doc, 'documentDate').split('T').first}',
                ),
                Text(
                  '${_label(context, 'الجهة', 'Counterparty')}: ${text(doc, 'counterpartyName')}',
                ),
                Text(
                  '${_label(context, 'السبب', 'Reason')}: ${text(doc, 'reason')}',
                ),
                Text(
                  '${_label(context, 'المخزن', 'Warehouse')}: ${doc['toWarehouse'] is Map ? _localizedName(context, Map<String, dynamic>.from(doc['toWarehouse'] as Map)) : text(doc, 'toWarehouseId')}',
                ),
                Text(
                  '${_label(context, 'مركز التكلفة', 'Cost center')}: ${doc['costCenter'] is Map ? _localizedName(context, Map<String, dynamic>.from(doc['costCenter'] as Map)) : '—'}',
                ),
                Text(
                  '${_label(context, 'ملاحظات', 'Notes')}: ${text(doc, 'notes', fallback: '—')}',
                ),
                Text(
                  '${_label(context, 'القيد المحاسبي', 'Journal entry')}: ${asString(doc['journalEntryId']) != null ? _label(context, 'تم إنشاؤه عند الترحيل', 'Created when posted') : (status == 'cancelled' || status == 'canceled') ? '—' : _label(context, 'لم يُرحَّل بعد', 'Not posted yet')}',
                ),
                Text(
                  '${_label(context, 'المراجعة', 'Reviewed')}: ${_whenOrDash(asString(doc['reviewedAt']))}',
                ),
                Text(
                  '${_label(context, 'الاعتماد', 'Approved')}: ${_whenOrDash(asString(doc['approvedAt']))}',
                ),
                for (final line in listOf(doc['lines']))
                  ListTile(
                    title: Text(
                      '${text(line, 'itemCode')} • ${_localizedName(context, line, ar: 'itemNameAr', en: 'itemNameEn')}',
                    ),
                    subtitle: Text(
                      '${_label(context, 'الكمية', 'Quantity')}: ${text(line, 'unitQuantity', fallback: text(line, 'quantity'))} • ${text(line, 'unit')}${text(line, 'notes').isEmpty ? '' : ' • ${text(line, 'notes')}'}',
                    ),
                    trailing:
                        (ref.watch(currentUserProvider)?.canReadCost ??
                                false)
                            ? Text(
                            '${_label(context, 'تكلفة الوحدة', 'Unit cost')}: '
                            '${text(line, 'unitCostEntered', fallback: text(line, 'unitCost'))}'
                            '${text(line, 'unitName').isEmpty ? '' : ' • ${text(line, 'unitName')}'}',
                          )
                        : null,
                  ),
                if (can('admin.audit.read'))
                  _VoucherHistory(
                    key: ValueKey('${widget.id}:$status:$reviewed:$approved'),
                    id: widget.id,
                  ),
                if (can('inventory.export'))
                  DocumentExportActions(kind: 'stock-voucher', id: widget.id),
                Wrap(
                  spacing: 8,
                  children: [
                    if (status == 'draft' &&
                        (can('inventory.stock.voucher.create') ||
                            can('inventory.stock.adjust')) &&
                        can('inventory.items.read') &&
                        can('inventory.warehouses.read') &&
                        (text(doc, 'voucherKind') != 'ISSUE' ||
                            can('accounting.costcenters.read')) &&
                        doc['editVersion'] is int)
                      OutlinedButton(
                        onPressed: _busy || _confirming
                            ? null
                            : () => _edit(doc),
                        child: Text(
                          _label(context, 'تعديل المسودة', 'Edit draft'),
                        ),
                      ),
                    if (status == 'draft' &&
                        version != null &&
                        !reviewed &&
                        can('inventory.stock.review'))
                      OutlinedButton(
                        onPressed: _busy || _confirming
                            ? null
                            : () => _action('review', version, text(doc, 'voucherKind')),
                        child: Text(_label(context, 'مراجعة', 'Review')),
                      ),
                    if (status == 'draft' &&
                        version != null &&
                        reviewed &&
                        !approved &&
                        can('inventory.stock.approve'))
                      OutlinedButton(
                        onPressed: _busy || _confirming
                            ? null
                            : () => _action('approve', version, text(doc, 'voucherKind')),
                        child: Text(_label(context, 'اعتماد', 'Approve')),
                      ),
                    if (status == 'draft' &&
                        version != null &&
                        approved &&
                        can('inventory.stock.voucher.post'))
                      FilledButton(
                        onPressed: _busy || _confirming
                            ? null
                            : () => _action('post', version, text(doc, 'voucherKind')),
                        child: Text(_label(context, 'ترحيل', 'Post')),
                      ),
                    // Reversing a posted voucher is an approver-level act on
                    // the server now, so the button follows the same keys.
                    if (status == 'posted' && can('inventory.stock.review'))
                      OutlinedButton(
                        onPressed: _busy || _confirming
                            ? null
                            : () => _action('reverse', version, text(doc, 'voucherKind'), doc['periodClosed'] == true),
                        child: Text(_label(context, 'عكس', 'Reverse')),
                      ),
                  ],
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}

class _VoucherHistory extends ConsumerStatefulWidget {
  const _VoucherHistory({super.key, required this.id});
  final String id;
  @override
  ConsumerState<_VoucherHistory> createState() => _VoucherHistoryState();
}

class _VoucherHistoryState extends ConsumerState<_VoucherHistory> {
  Future<List<Json>>? _future;
  Future<List<Json>> _load() {
    final future = Future<List<Json>>.sync(
      () => ref
          .read(apiClientProvider)
          .getList(
            '/admin/audit-logs',
            query: {
              'entity': 'stock_documents',
              'entityId': widget.id,
              'pageSize': 200,
            },
          ),
    );
    // The result is still delivered to FutureBuilder. This listener prevents
    // a fast failure escaping before the expansion has mounted that builder.
    future.ignore();
    return future;
  }

  @override
  Widget build(BuildContext context) => ExpansionTile(
    title: Text(_label(context, 'السجل', 'History')),
    // The child FutureBuilder is not mounted while the tile is collapsed.
    // Start the request only when expanding so an early failure is observed.
    onExpansionChanged: (expanded) {
      if (expanded && _future == null) {
        setState(() {
          _future = _load();
        });
      }
    },
    children: [
      if (_future != null)
        FutureBuilder<List<Json>>(
          future: _future,
          builder: (context, snapshot) {
            if (snapshot.connectionState != ConnectionState.done) {
              return const CircularProgressIndicator();
            }
            if (snapshot.hasError) {
              return _VoucherLoadError(
                error: snapshot.error!,
                onRetry: () => setState(() {
                  _future = _load();
                }),
              );
            }
            if (!snapshot.hasData) return const CircularProgressIndicator();
            return Column(
              children: [
                for (final event in snapshot.data!)
                  ListTile(
                    title: Text(_actionName(context, text(event, 'action'))),
                    subtitle: Text(
                      [
                        _when(text(event, 'createdAt')).trim(),
                        text(event, 'username').trim(),
                      ].where((part) => part.isNotEmpty).join(' • ').replaceFirst(RegExp(r'^$'), '—'),
                    ),
                  ),
              ],
            );
          },
        ),
    ],
  );
}

class _VoucherLine {
  String? id, originalItemId, originalUnitName, notes;
  String? itemId;
  String? unitName;
  final barcode = TextEditingController();

  /// Scanning state belongs to the line, not to the screen: two lines in the
  /// same document may legitimately hold different items, and a repeat guard
  /// shared between them would swallow the second line's first scan.
  String? lastScanCode;
  DateTime? lastScanAt;
  bool scanInFlight = false;
  final quantity = TextEditingController();
  final cost = TextEditingController();
  void dispose() {
    barcode.dispose();
    quantity.dispose();
    cost.dispose();
  }
}

/// A retained request always keeps the original body/key until a successful
/// replay. Ambiguous failures, including conflicts, are never discarded.
class StockVoucherCreateScreen extends ConsumerStatefulWidget {
  const StockVoucherCreateScreen({
    super.key,
    required this.kind,
    this.exitRelay,
    this.initialDocument,
  });
  final String kind;
  final Json? initialDocument;
  final DraftExitRelay? exitRelay;
  @override
  ConsumerState<StockVoucherCreateScreen> createState() =>
      _StockVoucherCreateScreenState();
}

class _StockVoucherCreateScreenState
    extends ConsumerState<StockVoucherCreateScreen> {
  final _form = GlobalKey<FormState>();
  final _date = TextEditingController(),
      _reason = TextEditingController(),
      _party = TextEditingController(),
      _notes = TextEditingController();
  final _lines = <_VoucherLine>[_VoucherLine()];
  String? _warehouse, _center, _scope;

  /// The contract a new voucher is issued to, so its cost lands in the station's
  /// «أعمال تحت التنفيذ». It is the add-on's own link, written after the
  /// voucher itself is saved.
  String? _contract;
  List<Json> _contracts = const [];
  bool get _mayLinkContract =>
      ref.read(currentUserProvider)?.can('contracting.manage') ?? false;
  int? _editVersion;
  bool get _mayEnterCost =>
      ref.read(currentUserProvider)?.can('inventory.cost.read') ?? false;
  bool get _editing => widget.initialDocument != null;
  bool get _useDedicatedVoucherPermission =>
      ref.read(currentUserProvider)?.can('inventory.stock.voucher.create') == true;
  String get _path {
    if (_useDedicatedVoucherPermission) {
      return _editing
          ? '$_base/vouchers/${text(widget.initialDocument!, 'id')}/draft'
          : '$_base/vouchers';
    }
    return _editing
        ? '$_base/${text(widget.initialDocument!, 'id')}/voucher-draft'
        : _base;
  }
  OrderRetryStore? _store;
  Map<String, dynamic>? _pending;
  late Future<List<List<Json>>> _options;
  bool _busy = false, _dirty = false, _confirming = false, _loadingMore = false;
  bool _moreItems = false, _moreCenters = false;
  int _itemPage = 1, _centerPage = 1;
  @override
  void initState() {
    super.initState();
    final now = DateTime.now();
    _date.text =
        '${now.year.toString().padLeft(4, '0')}-${now.month.toString().padLeft(2, '0')}-${now.day.toString().padLeft(2, '0')}';
    if (_editing) _restoreDocument(widget.initialDocument!);
    widget.exitRelay?.attach(_confirmExit);
    _options = _loadOptions();
    _loadPending();
    _loadContracts();
  }

  /// The open contracts, for the picker. A build without the contracting
  /// add-on simply answers nothing, and then there is no picker to show.
  Future<void> _loadContracts() async {
    if (_editing || !_mayLinkContract) return;
    try {
      final body = await ref
          .read(apiClientProvider)
          .getObject('/contracting/contracts');
      final items = (body['items'] as List? ?? const [])
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
      if (mounted) setState(() => _contracts = items);
    } catch (_) {
      // No add-on, or no permission to read it: the voucher is written without
      // a contract, exactly as it was before.
    }
  }

  Future<List<List<Json>>> _loadOptions() async {
    final user = ref.read(currentUserProvider);
    final api = ref.read(apiClientProvider);
    if (user?.branchId == null) throw StateError('No user branch');
    final centers = (user?.can('accounting.costcenters.read') ?? false)
        ? api
              .getList(
                '/accounting/cost-centers',
                query: {'pageSize': 100, 'page': 1},
              )
              // The warehouse-only edition closes the accounting routes: a refused list means "no
              // centres to choose from" (the server picks the company's default), never a voucher
              // screen that cannot open.
              .catchError((Object _) => <Json>[])
        : Future.value(<Json>[]);
    final options = await Future.wait([
      api.getList('/inventory/items', query: {'pageSize': 200, 'page': 1}),
      api.getList('/inventory/warehouses', query: {'branchId': user!.branchId}),
      centers,
    ]);
    _moreItems = options[0].length == 200;
    _moreCenters = options[2].length == 100;
    // One cost centre to choose from: there is nothing to decide, so it is chosen.
    if (widget.kind == 'ISSUE' && _center == null && options[2].length == 1) {
      _center = asString(options[2].first['id']);
    }
    return options;
  }

  Future<void> _loadMore(
    List<List<Json>> options, {
    required bool items,
  }) async {
    if (_loadingMore) return;
    setState(() => _loadingMore = true);
    try {
      final page = (items ? _itemPage : _centerPage) + 1;
      final rows = await ref
          .read(apiClientProvider)
          .getList(
            items ? '/inventory/items' : '/accounting/cost-centers',
            query: {'pageSize': items ? 200 : 100, 'page': page},
          );
      if (!mounted) return;
      setState(() {
        if (items) {
          _itemPage = page;
          _moreItems = rows.length == 200;
        } else {
          _centerPage = page;
          _moreCenters = rows.length == 100;
        }
        final index = items ? 0 : 2;
        final ids = options[index].map((row) => text(row, 'id')).toSet();
        final additions = rows.where((row) => ids.add(text(row, 'id')));
        final updated = [...options];
        updated[index] = [...options[index], ...additions];
        _options = Future.value(updated);
      });
    } catch (error) {
      if (mounted) showAppError(context, error);
    } finally {
      if (mounted) setState(() => _loadingMore = false);
    }
  }

  /// A scanner is a keyboard: it types the code and presses Enter. Some models
  /// send Enter twice, and a slow network lets an impatient operator press it
  /// again while the first request is still out. Either one must not put the
  /// same item on the document twice, so a line refuses a repeat of the code it
  /// just accepted, and refuses any scan while one is already in flight.
  bool _isRepeatScan(_VoucherLine line, String code) {
    if (line.scanInFlight) return true;
    return line.lastScanCode == code &&
        line.lastScanAt != null &&
        DateTime.now().difference(line.lastScanAt!) <
            const Duration(milliseconds: 800);
  }

  Future<void> _scanBarcode(
    _VoucherLine line,
    String rawCode,
    List<Json> items,
  ) async {
    final code = rawCode.trim();
    if (code.isEmpty || _busy) return;
    if (_isRepeatScan(line, code)) {
      // Clear the field so the next scan starts clean, but do not send the
      // request a second time or touch the line.
      line.barcode.clear();
      return;
    }
    line.scanInFlight = true;
    try {
      final payload = await ref
          .read(apiClientProvider)
          .getObject(
            '/inventory/items/by-barcode/${Uri.encodeComponent(code)}',
          );
      final rawItem = payload['item'];
      if (rawItem is! Map) {
        throw const FormatException('Barcode result has no item');
      }
      final item = Map<String, dynamic>.from(rawItem);
      final id = text(item, 'id');
      if (id.isEmpty) {
        throw const FormatException('Barcode result has no item id');
      }
      final unit = text(payload, 'unit', fallback: text(item, 'unit'));
      if (!mounted) return;
      // The quantity box always holds a number in the *selected* unit, never
      // the base units the barcode endpoint reports. A carton label whose
      // factor is 24 means one carton, so the box reads 1; the server
      // multiplies by that factor when the document is created. Writing 24
      // here would be multiplied a second time and store 576 pieces.
      //
      // A repeat scan of the unit already on the line adds one more of it, so
      // scanning a carton twice gives 2 cartons. A scan that selects a
      // different unit or item starts again at one - it is a new thing being
      // scanned, not another copy of the old one.
      // The line that takes the scan: one that already holds this item in this unit gets one more;
      // an empty line takes it; a line holding something else is left alone and a new line is added,
      // so scanning ten different items keeps all ten instead of keeping only the last.
      _VoucherLine target = line;
      final sameLine = _lines
          .where((row) => row.itemId == id && row.unitName == unit)
          .toList();
      var createdLine = false;
      if (sameLine.isNotEmpty) {
        target = sameLine.first;
      } else if (line.itemId != null && line.itemId!.isNotEmpty) {
        target = _VoucherLine();
        createdLine = true;
      }
      final previous = Decimal.tryParse(target.quantity.text.trim());
      final current = previous != null && previous > Decimal.zero
          ? previous
          : Decimal.zero;
      final next = current + Decimal.one;
      setState(() {
        if (createdLine) _lines.add(target);
        target.itemId = id;
        target.unitName = unit;
        target.quantity.text = _plainDecimal(next);
        line.barcode.clear();
        final updatedItems = [...items];
        final index = updatedItems.indexWhere((row) => text(row, 'id') == id);
        if (index < 0) {
          updatedItems.add(item);
        } else {
          updatedItems[index] = item;
        }
        _options = _options.then(
          (options) => [updatedItems, options[1], options[2]],
        );
      });
      // Remember the code as accepted only now: a failed lookup must be
      // retryable by scanning the same label again straight away.
      line.lastScanCode = code;
      line.lastScanAt = DateTime.now();
      _changed();
    } catch (error) {
      // A 404 here means one specific thing: the code is not an item of this
      // company and not one of its units. The generic "record not found" the
      // error resolver produces would leave the operator unsure whether the
      // scanner read the label at all, so say what was scanned and what to do.
      line.barcode.clear();
      if (mounted) {
        final missing = _barcodeFailureMessage(error, code);
        // A message this screen composed itself is shown as written; the
        // resolver would classify an English sentence it did not produce as
        // untrusted and replace it with a generic sentence that does not name
        // the barcode the operator just scanned. Anything else is a real
        // diagnostic - a permission or network error - and still goes through
        // the resolver.
        if (missing != null) {
          await showAppPlainError(context, missing);
        } else {
          await showAppError(context, error);
        }
      }
    } finally {
      line.scanInFlight = false;
    }
  }

  /// Turns a barcode lookup failure into something an operator can act on.
  /// Anything that is not "no such barcode" is passed through untouched: a
  /// permission or network problem must not be reported as a bad label.
  /// Null when the failure is not "no such barcode": a permission or network
  /// problem must be reported as itself, not as a bad label.
  String? _barcodeFailureMessage(Object error, String code) {
    final isMissing = error is ApiFailure
        ? error.statusCode == 404
        : error.toString().contains('404');
    if (!isMissing) return null;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return arabic
        ? 'لا يوجد صنف أو وحدة بهذا الباركود: $code. تحقق من الملصق أو ابحث عن الصنف يدويًا.'
        : 'No item or unit carries the barcode $code. Check the label or search for the item by name.';
  }

  Future<void> _loadPending() async {
    try {
      final user = ref.read(currentUserProvider);
      if (user?.branchId == null) throw StateError('No user branch');
      final config = ref.read(appConfigProvider);
      final scope = orderRetryScope(
        apiBaseUrl: config.apiBaseUrl,
        embeddedLocalServer: config.embeddedLocalServer,
        companyId: user!.companyId,
        branchId: user.branchId!,
        userId: user.id,
        kind: _editing ? 'stock-voucher-edit' : 'stock-voucher',
        orderId: _editing ? text(widget.initialDocument!, 'id') : widget.kind,
      );
      final store = OrderRetryStore(await SharedPreferences.getInstance());
      final pending = store.read(scope);
      if (!mounted) return;
      if (pending != null) _restore(pending);
      setState(() {
        _store = store;
        _scope = scope;
        _pending = pending;
      });
    } catch (error) {
      if (mounted) showAppError(context, error);
    }
  }

  void _restoreDocument(Json doc) {
    if (text(doc, 'id').isEmpty ||
        text(doc, 'voucherKind') != widget.kind ||
        doc['editVersion'] is! int) {
      throw const FormatException('Invalid voucher draft');
    }
    _editVersion = doc['editVersion'] as int;
    final raw = listOf(doc['lines']);
    if (raw.isEmpty) throw const FormatException('Invalid voucher lines');
    final old = List<_VoucherLine>.from(_lines);
    _lines.clear();
    for (final row in raw) {
      final line = _VoucherLine()
        ..id = asString(row['id'])
        ..itemId = asString(row['itemId'])
        ..unitName = asString(row['unitName'])
        ..notes = asString(row['notes']);
      line.originalItemId = line.itemId;
      line.originalUnitName = line.unitName;
      line.quantity.text = text(
        row,
        'unitQuantity',
        fallback: text(row, 'quantity'),
      ).replaceFirst(RegExp(r'^-'), '');
      // The saved cost is per base unit; the field asks for the cost of the
      // unit the person entered, so an edit reopens on the figure they wrote.
      line.cost.text = text(
        row,
        'unitCostEntered',
        fallback: text(row, 'unitCost'),
      );
      _lines.add(line);
    }
    _warehouse = asString(doc['toWarehouseId']);
    _center = asString(doc['costCenterId']);
    _date.text = text(doc, 'documentDate');
    _reason.text = text(doc, 'reason');
    _party.text = text(doc, 'counterpartyName');
    _notes.text = text(doc, 'notes');
    for (final line in old) {
      line.dispose();
    }
  }

  void _restore(Map<String, dynamic> request) {
    if (request['method'] != (_editing ? 'PUT' : 'POST') ||
        request['path'] != _path ||
        request['body'] is! Map) {
      throw const FormatException('Invalid pending voucher');
    }
    final body = Map<String, dynamic>.from(request['body'] as Map);
    if (!_editing && body['voucherKind'] != widget.kind) {
      throw const FormatException('Invalid pending voucher kind');
    }
    if (_editing && body['expectedVersion'] is! int) {
      throw const FormatException('Invalid voucher version');
    }
    if (_editing) _editVersion = body['expectedVersion'] as int;
    final raw = listOf(body['lines']);
    if (raw.isEmpty) {
      throw const FormatException('Invalid pending voucher lines');
    }
    final old = List<_VoucherLine>.from(_lines);
    _lines.clear();
    for (final row in raw) {
      final line = _VoucherLine()
        ..id = asString(row['id'])
        ..itemId = asString(row['itemId'])
        ..unitName = asString(row['unitName'])
        ..notes = asString(row['notes']);
      if (_editing) {
        final original = listOf(widget.initialDocument!['lines'])
            .where((entry) => text(entry, 'id') == line.id)
            .firstOrNull;
        line.originalItemId = original == null
            ? null
            : asString(original['itemId']);
        line.originalUnitName = original == null
            ? null
            : asString(original['unitName']);
      }
      line.quantity.text = text(
        row,
        'quantity',
      ).replaceFirst(RegExp(r'^-'), '');
      line.cost.text = text(row, 'unitCost');
      _lines.add(line);
    }
    _warehouse = asString(body['toWarehouseId']);
    _center = asString(body['costCenterId']);
    _date.text = text(body, 'documentDate');
    _reason.text = text(body, 'reason');
    _party.text = text(body, 'counterpartyName');
    _notes.text = text(body, 'notes');
    _dirty = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      for (final line in old) {
        line.dispose();
      }
    });
  }

  @override
  void dispose() {
    widget.exitRelay?.detach(_confirmExit);
    _date.dispose();
    _reason.dispose();
    _party.dispose();
    _notes.dispose();
    for (final line in _lines) {
      line.dispose();
    }
    super.dispose();
  }

  /// The number a `Decimal` should be written back as: plain digits, with the
  /// trailing zeros a parsed `1.000000` carries removed.
  ///
  /// `Decimal.toString()` keeps the scale it was built with, so writing it
  /// straight into the quantity box would show `1.000000` as if the operator
  /// had typed it.
  static String _plainDecimal(Decimal value) {
    final rounded = value.round(scale: 4);
    var text = rounded.toString();
    if (!text.contains('.')) return text;
    text = text.replaceFirst(RegExp(r'0+$'), '');
    return text.endsWith('.')
        ? text.substring(0, text.length - 1)
        : text;
  }

  /// The conversion factor of [unitName] on [item], or null when the item does
  /// not describe that unit.
  ///
  /// This is only ever used to *show* an equivalent; it is never applied to the
  /// quantity that is posted. The server owns the conversion.
  static Decimal? _factorOfUnit(Json? item, String? unitName) {
    if (item == null || unitName == null || unitName.isEmpty) return null;
    final raw = item['units'];
    if (raw is! List) return unitName == text(item, 'unit') ? Decimal.one : null;
    for (final row in raw) {
      if (row is! Map) continue;
      // A list decoded from JSON is a List<dynamic>, so each entry is a
      // Map<dynamic, dynamic>. `text` reads a Json (Map<String, dynamic>), so
      // the entry is converted the way the rest of this file converts a decoded
      // map rather than cast.
      final unit = Map<String, dynamic>.from(row);
      if (text(unit, 'unit') != unitName) continue;
      final factor = Decimal.tryParse(text(unit, 'factor').trim());
      if (factor != null && factor > Decimal.zero) return factor;
    }
    // A legacy item without a units array behaves as its own base unit.
    return unitName == text(item, 'unit') ? Decimal.one : null;
  }

  /// "1 carton = 24 pieces", or null when the line selects the base unit (there
  /// the quantity already *is* the base quantity) or when the factor is
  /// unknown.
  ///
  /// Shown, never used as the posted quantity.
  String? _baseEquivalent(_VoucherLine line, Json? item) {
    final quantity = Decimal.tryParse(line.quantity.text.trim());
    final factor = _factorOfUnit(item, line.unitName);
    if (quantity == null || quantity <= Decimal.zero) return null;
    if (factor == null || factor == Decimal.one) return null;
    // The factor arrives as `24.000000`; shown as it came, the equivalent would
    // read "= 24.000000", which looks like a different number from the 24 the
    // operator knows.
    final base = _plainDecimal(quantity * factor);
    // Both languages read the same way here: the unit names come from the
    // catalogue and are not translated, so a translated frame would only
    // half-translate the sentence.
    final baseUnit = text(item!, 'unit', fallback: 'piece');
    return '${line.quantity.text.trim()} ${line.unitName} = '
        '$base $baseUnit';
  }

  /// The value of the line as the person typed it: the quantity in the unit
  /// they entered times the cost of that unit. 25 cartons at 24 is 600, and the
  /// figure sits under the cost field so the effect of the unit is visible
  /// before saving. The server keeps the base-unit cost and computes the same
  /// value, so the printed line and the ledger agree with it.
  String? _lineValue(_VoucherLine line) {
    final quantity = Decimal.tryParse(line.quantity.text.trim());
    final cost = Decimal.tryParse(line.cost.text.trim());
    if (quantity == null || cost == null) return null;
    if (quantity <= Decimal.zero || cost < Decimal.zero) return null;
    final unit = line.unitName;
    final figures = unit == null || unit.isEmpty
        ? '${_plainDecimal(quantity)} × ${_plainDecimal(cost)}'
        : '${_plainDecimal(quantity)} $unit × ${_plainDecimal(cost)}';
    return '${_label(context, 'قيمة السطر', 'Line value')}: '
        '$figures = ${_plainDecimal(quantity * cost)}';
  }

  /// Keeps the typed cost meaning the same money when the unit changes, using
  /// the catalogue factors. A blank or unreadable figure is left alone.
  void _rescaleCost(_VoucherLine line, Json? item, String? from, String? to) {
    if (from == to) return;
    final cost = Decimal.tryParse(line.cost.text.trim());
    if (cost == null) return;
    final fromFactor = _factorOfUnit(item, from) ?? Decimal.one;
    final toFactor = _factorOfUnit(item, to) ?? Decimal.one;
    if (fromFactor == toFactor) return;
    line.cost.text = _plainDecimal(
      (cost * fromFactor / toFactor).toDecimal(scaleOnInfinitePrecision: 10),
    );
  }

  void _changed() {
    if (!_dirty) setState(() => _dirty = true);
  }

  /// Reasons the server gave per field (`reason`, `lines.0.quantity`, ...),
  /// shown under the field until that field is edited.
  final _serverErrors = <String, String>{};
  String? _srv(String key) => _serverErrors[key];
  void _edited(String key) {
    _changed();
    if (_serverErrors.remove(key) != null) setState(() {});
  }

  /// Returns true when every reason was placed on a field or shown, so the
  /// caller does not also open the generic dialog.
  bool _placeServerErrors(Object error) {
    if (error is! ApiFailure ||
        error.fieldErrors.isEmpty ||
        !const {400, 422}.contains(error.statusCode)) {
      return false;
    }
    final known = <String>{
      'toWarehouseId',
      'documentDate',
      'counterpartyName',
      'reason',
      'costCenterId',
      'notes',
      for (var i = 0; i < _lines.length; i++)
        for (final f in const ['itemId', 'unitName', 'quantity', 'unitCost'])
          'lines.$i.$f',
    };
    final rest = <String, String>{};
    setState(() {
      _serverErrors.clear();
      for (final entry in error.fieldErrors.entries) {
        if (known.contains(entry.key)) {
          _serverErrors[entry.key] = entry.value;
        } else {
          rest[entry.key] = entry.value;
        }
      }
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _form.currentState?.validate();
    });
    if (rest.isNotEmpty) {
      showAppError(
        context,
        ApiFailure(
          error.message,
          statusCode: error.statusCode,
          fieldErrors: rest,
        ),
      );
    }
    return true;
  }

  Future<bool> _confirmExit() async {
    if (_busy || _confirming) return false;
    if (!_dirty || _pending != null) return true;
    _confirming = true;
    try {
      final leave = await confirmAction(
        context,
        title: _label(context, 'تغييرات غير محفوظة', 'Unsaved changes'),
        message: _label(context, 'الخروج دون حفظ؟', 'Leave without saving?'),
        confirmLabel: _label(context, 'خروج', 'Discard'),
        destructive: true,
      );
      return leave && mounted;
    } finally {
      _confirming = false;
    }
  }

  Future<void> _close() async {
    if (await _confirmExit() && mounted) Navigator.of(context).pop();
  }

  String? _number(String? raw, {bool positive = false}) {
    final value = (raw ?? '').trim();
    final parsed = Decimal.tryParse(value);
    if (!RegExp(r'^\d+(?:\.\d{1,4})?$').hasMatch(value) ||
        parsed == null ||
        (positive && parsed <= Decimal.zero)) {
      return _label(context, 'رقم غير صالح', 'Invalid number');
    }
    return null;
  }

  Future<void> _save() async {
    if (_busy ||
        _pending != null ||
        _store == null ||
        _scope == null ||
        !(_form.currentState?.validate() ?? false)) {
      return;
    }
    final body = <String, dynamic>{
      if (!_editing) ...{'kind': 'ADJUSTMENT', 'voucherKind': widget.kind},
      if (_editing) 'expectedVersion': _editVersion,
      'documentDate': _date.text.trim(),
      'toWarehouseId': _warehouse,
      'counterpartyName': _party.text.trim(),
      'reason': _reason.text.trim(),
      if (_center != null) 'costCenterId': _center,
      if (_notes.text.trim().isNotEmpty) 'notes': _notes.text.trim(),
      'lines': [
        for (final line in _lines)
          {
            'itemId': line.itemId,
            if (_editing && line.id != null) 'id': line.id,
            if (line.notes != null && line.notes!.trim().isNotEmpty)
              'notes': line.notes!.trim(),
            if (line.unitName != null) 'unitName': line.unitName,
            'quantity': widget.kind == 'ISSUE'
                ? '-${line.quantity.text.trim()}'
                : line.quantity.text.trim(),
            if (widget.kind == 'RECEIPT' && _mayEnterCost)
              'unitCost': line.cost.text.trim(),
          },
      ],
    };
    setState(() => _busy = true);
    try {
      final request = await _store!.begin(
        _scope!,
        method: _editing ? 'PUT' : 'POST',
        path: _path,
        body: body,
      );
      if (mounted) await _send(request);
    } catch (error) {
      if (mounted) showAppError(context, error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _send(Map<String, dynamic> request) async {
    setState(() {
      _busy = true;
      _pending = request;
    });
    try {
      if (request['method'] != (_editing ? 'PUT' : 'POST') ||
          request['path'] != _path ||
          request['body'] is! Map) {
        throw const FormatException('Invalid pending voucher');
      }
      final body = Map<String, dynamic>.from(request['body'] as Map);
      if (!_editing && body['voucherKind'] != widget.kind) {
        throw const FormatException('Invalid pending voucher kind');
      }
      final api = ref.read(apiClientProvider);
      final result = _editing
          ? await api.put(_path, body: body)
          : await api.post(_path, body: body);
      final id = text(result, 'id');
      if (_editing && id != text(widget.initialDocument!, 'id')) {
        throw const FormatException('Unexpected voucher response');
      }
      if (id.isEmpty) throw const FormatException('Voucher response has no id');
      if (!_editing && _contract != null && _contract!.isNotEmpty) {
        // The voucher is saved; the contract link is the add-on's own record of
        // it. If it cannot be written the voucher still stands, and the person
        // is told so rather than left thinking the station was charged.
        try {
          await api.post(
            '/contracting/links',
            body: {'stockDocumentId': id, 'contractId': _contract},
          );
        } catch (error) {
          if (mounted) showAppError(context, error);
        }
      }
      await _store!.complete(_scope!);
      if (mounted) {
        _dirty = false;
        Navigator.of(context).pop(id);
      }
    } catch (error) {
      if (error is ApiFailure && const {400, 422}.contains(error.statusCode)) {
        // The server refused the content: the request is final, not uncertain.
        await _store?.complete(_scope!);
        if (mounted) setState(() => _pending = null);
      }
      if (mounted && !_placeServerErrors(error)) showAppError(context, error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _discardPendingAndReload() async {
    if (!_editing ||
        _busy ||
        _confirming ||
        _pending == null ||
        _store == null ||
        _scope == null) {
      return;
    }
    setState(() => _confirming = true);
    final ok = await confirmAction(
      context,
      title: _label(context, 'طلب غير محسوم', 'Unresolved request'),
      message: _label(
        context,
        'قد يكون التعديل تم حفظه. سيتم تجاهل إعادة المحاولة وإعادة تحميل الإذن من الخادم. متابعة؟',
        'The edit may have been saved. Discard the retry and reload the voucher from the server?',
      ),
      confirmLabel: _label(context, 'إعادة التحميل', 'Reload'),
      destructive: true,
    );
    if (!mounted) return;
    setState(() => _confirming = false);
    if (!ok) return;
    setState(() => _busy = true);
    try {
      await _store!.complete(_scope!);
      if (mounted) {
        _dirty = false;
        Navigator.of(context).pop();
      }
    } catch (error) {
      if (mounted) showAppError(context, error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final disabled = _busy || _confirming || _pending != null || _store == null;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _close();
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(
            widget.kind == 'RECEIPT'
                ? _label(context, 'إذن إضافة', 'Receipt voucher')
                : _label(context, 'إذن صرف', 'Issue voucher'),
          ),
        ),
        body: FutureBuilder<List<List<Json>>>(
          future: _options,
          builder: (context, snapshot) {
            if (snapshot.connectionState != ConnectionState.done) {
              return const Center(child: CircularProgressIndicator());
            }
            if (snapshot.hasError) {
              return ListView(
                padding: const EdgeInsets.all(20),
                children: [
                  _VoucherLoadError(
                    error: snapshot.error!,
                    onRetry: () => setState(() {
                      _options = _loadOptions();
                    }),
                  ),
                  if (_pending != null)
                    FilledButton(
                      onPressed: _busy ? null : () => _send(_pending!),
                      child: Text(_label(context, 'إعادة المحاولة', 'Retry')),
                    ),
                ],
              );
            }
            if (!snapshot.hasData) {
              return const Center(child: CircularProgressIndicator());
            }
            final items = snapshot.data![0],
                warehouses = snapshot.data![1],
                centers = snapshot.data![2];
            return ListView(
              padding: const EdgeInsets.all(20),
              children: [
                if (_editing &&
                    (widget.initialDocument!['reviewedAt'] != null ||
                        widget.initialDocument!['approvedAt'] != null))
                  Text(
                    _label(
                      context,
                      'حفظ التعديلات يلغي المراجعة والاعتماد ويتطلب إعادة تنفيذهما.',
                      'Saving changes clears review and approval; both must be repeated.',
                    ),
                  ),
                if (_pending != null)
                  Card(
                    child: ListTile(
                      title: Text(
                        _label(
                          context,
                          'طلب الإذن غير محسوم؛ أعد المحاولة بنفس الطلب',
                          'Voucher request is unresolved; retry the same request',
                        ),
                      ),
                      trailing: Wrap(
                        spacing: 8,
                        children: [
                          FilledButton(
                            onPressed: _busy ? null : () => _send(_pending!),
                            child: Text(
                              _label(context, 'إعادة المحاولة', 'Retry'),
                            ),
                          ),
                          if (_editing)
                            TextButton(
                              onPressed: _busy
                                  ? null
                                  : _discardPendingAndReload,
                              child: Text(
                                _label(context, 'إعادة التحميل', 'Reload'),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                Form(
                  key: _form,
                  autovalidateMode: AutovalidateMode.onUserInteraction,
                  child: IgnorePointer(
                    ignoring: disabled,
                    child: Column(
                      children: [
                        _sectionHeading(
                          context,
                          _label(context, 'بيانات السند', 'Voucher details'),
                        ),
                        DropdownButtonFormField<String>(
                          initialValue:
                              warehouses.any((x) => text(x, 'id') == _warehouse)
                              ? _warehouse
                              : null,
                          decoration: InputDecoration(
                            labelText: _label(context, 'المخزن', 'Warehouse'),
                          ),
                          items: [
                            for (final row in warehouses)
                              DropdownMenuItem(
                                value: text(row, 'id'),
                                child: Text(
                                  '${text(row, 'code')} • ${_localizedName(context, row)}',
                                ),
                              ),
                          ],
                          onChanged: (v) {
                            setState(() => _warehouse = v);
                            _edited('toWarehouseId');
                          },
                          validator: (v) => v == null
                              ? _label(context, 'مطلوب', 'Required')
                              : _srv('toWarehouseId'),
                        ),
                        TextFormField(
                          controller: _date,
                          readOnly: true,
                          onTap: () async {
                            final today = DateUtils.dateOnly(DateTime.now());
                            final current = DateTime.tryParse(_date.text.trim()) ?? today;
                            final picked = await showDatePicker(
                              context: context,
                              initialDate: current.isAfter(today)
                                  ? today
                                  : (current.isBefore(DateTime(2000)) ? DateTime(2000) : current),
                              firstDate: DateTime(2000),
                              lastDate: DateTime(today.year, today.month, today.day),
                            );
                            if (picked == null) return;
                            _date.text =
                                '${picked.year.toString().padLeft(4, '0')}-${picked.month.toString().padLeft(2, '0')}-${picked.day.toString().padLeft(2, '0')}';
                            _edited('documentDate');
                          },
                          decoration: InputDecoration(
                            labelText: _label(
                              context,
                              'التاريخ (اضغط للاختيار)',
                              'Date (tap to choose)',
                            ),
                            suffixIcon: const Icon(Icons.calendar_today_outlined),
                          ),
                          validator: (value) {
                            final raw = (value ?? '').trim();
                            final date = DateTime.tryParse(raw);
                            return RegExp(r'^\d{4}-\d{2}-\d{2}$')
                                        .hasMatch(raw) &&
                                    date != null &&
                                    date.toIso8601String().startsWith(raw)
                                ? _srv('documentDate')
                                : _label(
                                    context,
                                    'تاريخ غير صالح',
                                    'Invalid date',
                                  );
                          },
                        ),
                        TextFormField(
                          controller: _party,
                          onChanged: (_) => _edited('counterpartyName'),
                          decoration: InputDecoration(
                            labelText: _label(context, 'الجهة', 'Counterparty'),
                          ),
                          validator: (v) =>
                              (v ?? '').trim().isEmpty ||
                                  (v ?? '').trim().length > 200
                              ? _label(
                                  context,
                                  'مطلوب (حتى 200 حرف)',
                                  'Required (up to 200 characters)',
                                )
                              : _srv('counterpartyName'),
                        ),
                        TextFormField(
                          controller: _reason,
                          onChanged: (_) => _edited('reason'),
                          decoration: InputDecoration(
                            labelText: _label(context, 'السبب', 'Reason'),
                          ),
                          validator: (v) => (v ?? '').trim().isEmpty
                              ? _label(context, 'مطلوب', 'Required')
                              : _srv('reason'),
                        ),
                        if (widget.kind == 'ISSUE' || centers.isNotEmpty)
                          DropdownButtonFormField<String>(
                            initialValue: _center,
                            decoration: InputDecoration(
                              labelText: widget.kind == 'ISSUE'
                                  ? _label(
                                      context,
                                      'مركز التكلفة (مطلوب)',
                                      'Cost center (required)',
                                    )
                                  : _label(
                                      context,
                                      'مركز التكلفة (اختياري)',
                                      'Cost center (optional)',
                                    ),
                            ),
                            items: [
                              if (_center != null &&
                                  !centers.any((x) => text(x, 'id') == _center))
                                DropdownMenuItem(
                                  value: _center,
                                  child: Text(
                                    _label(
                                      context,
                                      'مركز التكلفة المحفوظ',
                                      'Saved cost center',
                                    ),
                                  ),
                                ),
                              for (final row in centers)
                                DropdownMenuItem(
                                  value: text(row, 'id'),
                                  child: Text(
                                    '${text(row, 'code')} • ${_localizedName(context, row)}',
                                  ),
                                ),
                            ],
                            onChanged: (v) {
                              setState(() => _center = v);
                              _edited('costCenterId');
                            },
                            validator: (_) =>
                                widget.kind == 'ISSUE' &&
                                        _center == null &&
                                        centers.isNotEmpty
                                ? _label(context, 'مطلوب', 'Required')
                                : _srv('costCenterId'),
                          ),
                        if (!_editing && _mayLinkContract && _contracts.isNotEmpty)
                          DropdownButtonFormField<String?>(
                            key: const ValueKey('voucher-contract'),
                            initialValue: _contract,
                            decoration: InputDecoration(
                              labelText: _label(
                                context,
                                'العقد (اختياري) - يروح الصرف على أعمال تحت التنفيذ',
                                'Contract (optional) - the cost goes to work in progress',
                              ),
                            ),
                            items: [
                              DropdownMenuItem<String?>(
                                value: null,
                                child: Text(_label(context, 'بدون عقد', 'No contract')),
                              ),
                              for (final row in _contracts)
                                DropdownMenuItem<String?>(
                                  value: text(row, 'id'),
                                  child: Text(
                                    '${text(row, 'code')} • ${text(row, 'titleAr')}',
                                  ),
                                ),
                            ],
                            onChanged: (v) => setState(() => _contract = v),
                          ),
                        if (widget.kind == 'ISSUE' &&
                            centers.isEmpty &&
                            _center == null)
                          Padding(
                            padding: const EdgeInsets.only(top: 8),
                            child: Text(
                              // An empty list means the screen could not load
                              // the centres (the warehouse-only edition closes
                              // the route), not that none exist: the server
                              // fills the company's centre on save and refuses
                              // with its own message when it cannot.
                              _label(
                                context,
                                'سيختار البرنامج مركز التكلفة المعتمد عند الحفظ.',
                                'The program will pick the company cost centre on save.',
                              ),
                            ),
                          ),
                        if (_moreCenters)
                          TextButton(
                            onPressed: _loadingMore
                                ? null
                                : () => _loadMore(snapshot.data!, items: false),
                            child: Text(
                              _label(
                                context,
                                'تحميل المزيد من مراكز التكلفة',
                                'Load more cost centers',
                              ),
                            ),
                          ),
                        TextFormField(
                          controller: _notes,
                          onChanged: (_) => _edited('notes'),
                          validator: (_) => _srv('notes'),
                          decoration: InputDecoration(
                            labelText: _label(context, 'ملاحظات', 'Notes'),
                          ),
                        ),
                        _sectionHeading(
                          context,
                          _label(context, 'أصناف السند', 'Voucher items'),
                        ),
                        for (final line in _lines)
                          Builder(
                            key: ObjectKey(line),
                            builder: (context) {
                              final at = 'lines.${_lines.indexOf(line)}';
                              final item = items
                                  .where(
                                    (row) => text(row, 'id') == line.itemId,
                                  )
                                  .firstOrNull;
                              final rawUnits = item?['units'];
                              final units =
                                  (rawUnits is List && rawUnits.isNotEmpty
                                          ? rawUnits.cast<Json>().where(
                                              (unit) => flag(
                                                unit,
                                                'isActive',
                                                fallback: true,
                                              ),
                                            )
                                          : lineUnitsOf(item))
                                      .where(
                                        (unit) => text(unit, 'unit').isNotEmpty,
                                      )
                                      .toList();
                              // An unchanged saved line retains its frozen unit, even if the
                              // catalogue later disabled it. New selections remain active-only.
                              if (line.id != null &&
                                  line.itemId == line.originalItemId &&
                                  line.unitName != null &&
                                  line.unitName == line.originalUnitName &&
                                  !units.any(
                                    (unit) =>
                                        text(unit, 'unit') == line.unitName,
                                  )) {
                                units.add({'unit': line.unitName});
                              }
                              return Card(
                                child: Padding(
                                  padding: const EdgeInsets.all(12),
                                  child: Column(
                                    children: [
                                      TextFormField(
                                        controller: line.barcode,
                                        decoration: InputDecoration(
                                          labelText: _label(
                                            context,
                                            'مسح باركود الصنف أو الوحدة',
                                            'Scan item or unit barcode',
                                          ),
                                        ),
                                        onFieldSubmitted: (value) =>
                                            _scanBarcode(
                                              line,
                                              value,
                                              snapshot.data![0],
                                            ),
                                      ),
                                      DropdownButtonFormField<String>(
                                        initialValue:
                                            items.any(
                                              (x) =>
                                                  text(x, 'id') == line.itemId,
                                            )
                                            ? line.itemId
                                            : null,
                                        decoration: InputDecoration(
                                          labelText: _label(
                                            context,
                                            'الصنف',
                                            'Item',
                                          ),
                                        ),
                                        items: [
                                          for (final row in items)
                                            DropdownMenuItem(
                                              value: text(row, 'id'),
                                              child: Text(
                                                '${text(row, 'code')} • ${_localizedName(context, row)}',
                                              ),
                                            ),
                                        ],
                                        onChanged: (v) {
                                          setState(() {
                                            line.itemId = v;
                                            line.unitName = null;
                                          });
                                          _edited('$at.itemId');
                                        },
                                        validator: (v) => v == null
                                            ? _label(
                                                context,
                                                'مطلوب',
                                                'Required',
                                              )
                                            : _srv('$at.itemId'),
                                      ),
                                      if (item != null &&
                                          (units.isNotEmpty ||
                                              line.unitName != null))
                                        DropdownButtonFormField<String>(
                                          key: ValueKey(
                                            'voucher-unit-${line.itemId}-${line.unitName}',
                                          ),
                                          initialValue:
                                              units.any(
                                                (unit) =>
                                                    text(unit, 'unit') ==
                                                    line.unitName,
                                              )
                                              ? line.unitName
                                              : null,
                                          decoration: InputDecoration(
                                            labelText: _label(
                                              context,
                                              'الوحدة (الأساسية افتراضيًا)',
                                              'Unit (base by default)',
                                            ),
                                          ),
                                          items: [
                                            for (final unit in units)
                                              DropdownMenuItem(
                                                value: text(unit, 'unit'),
                                                child: Text(text(unit, 'unit')),
                                              ),
                                          ],
                                          onChanged: (v) {
                                            setState(() {
                                              final from = line.unitName;
                                              line.unitName = v;
                                              // The cost box holds the price of ONE chosen
                                              // unit, so it moves with the unit: 24.00 a
                                              // carton is 1.00 a piece.
                                              _rescaleCost(line, item, from, v);
                                            });
                                            _edited('$at.unitName');
                                          },
                                          validator: (_) =>
                                              line.unitName != null &&
                                                  !units.any(
                                                    (unit) =>
                                                        text(unit, 'unit') ==
                                                        line.unitName,
                                                  )
                                              ? _label(
                                                  context,
                                                  'اختر وحدة صالحة',
                                                  'Select an active unit',
                                                )
                                              : _srv('$at.unitName'),
                                        ),
                                      TextFormField(
                                        controller: line.quantity,
                                        onChanged: (_) =>
                                            _edited('$at.quantity'),
                                        inputFormatters: const [WesternDigitsFormatter()],
                                        keyboardType: const TextInputType.numberWithOptions(decimal: true),
                                        decoration: InputDecoration(
                                          labelText: line.unitName == null
                                              ? _label(
                                                  context,
                                                  'الكمية بالوحدة الأساسية',
                                                  'Quantity in base units',
                                                )
                                              : _label(
                                                  context,
                                                  'الكمية بالوحدة المختارة',
                                                  'Quantity in selected unit',
                                                ),
                                        ),
                                        validator: (v) =>
                                            _number(v, positive: true) ??
                                            _srv('$at.quantity'),
                                      ),
                                      if (_baseEquivalent(line, item)
                                          case final equivalent?)
                                        Padding(
                                          padding: const EdgeInsets.only(
                                            top: 4,
                                            left: 12,
                                            right: 12,
                                          ),
                                          child: Align(
                                            alignment: AlignmentDirectional
                                                .centerStart,
                                            child: Text(
                                              equivalent,
                                              style: Theme.of(context)
                                                  .textTheme
                                                  .bodySmall
                                                  ?.copyWith(
                                                    color: Theme.of(context)
                                                        .colorScheme
                                                        .onSurfaceVariant,
                                                  ),
                                            ),
                                          ),
                                        ),
                                      if (widget.kind == 'RECEIPT' && _mayEnterCost) ...[
                                        TextFormField(
                                          controller: line.cost,
                                          onChanged: (_) {
                                            _edited('$at.unitCost');
                                            // The line value below the field follows what is typed.
                                            setState(() {});
                                          },
                                          inputFormatters: const [WesternDigitsFormatter()],
                                          keyboardType: const TextInputType.numberWithOptions(decimal: true),
                                          decoration: InputDecoration(
                                            labelText: _label(
                                              context,
                                              'تكلفة الوحدة المُدخلة',
                                              'Cost per entered unit',
                                            ),
                                          ),
                                          validator: (v) =>
                                              _number(v) ?? _srv('$at.unitCost'),
                                        ),
                                        if (_lineValue(line) case final value?)
                                          Padding(
                                            padding: const EdgeInsets.only(
                                              top: 4,
                                              left: 12,
                                              right: 12,
                                            ),
                                            child: Align(
                                              alignment: AlignmentDirectional
                                                  .centerStart,
                                              child: Text(
                                                value,
                                                style: Theme.of(context)
                                                    .textTheme
                                                    .bodySmall
                                                    ?.copyWith(
                                                      color: Theme.of(context)
                                                          .colorScheme
                                                          .onSurfaceVariant,
                                                    ),
                                              ),
                                            ),
                                          ),
                                      ],
                                      TextFormField(
                                        initialValue: line.notes,
                                        onChanged: (value) {
                                          line.notes = value;
                                          _changed();
                                        },
                                        decoration: InputDecoration(
                                          labelText: _label(
                                            context,
                                            'ملاحظات السطر',
                                            'Line notes',
                                          ),
                                        ),
                                      ),
                                      if (_lines.length > 1)
                                        TextButton(
                                          onPressed: () {
                                            setState(() => _lines.remove(line));
                                            _changed();
                                            WidgetsBinding.instance
                                                .addPostFrameCallback(
                                                  (_) => line.dispose(),
                                                );
                                          },
                                          child: Text(
                                            _label(
                                              context,
                                              'حذف السطر',
                                              'Remove line',
                                            ),
                                          ),
                                        ),
                                    ],
                                  ),
                                ),
                              );
                            },
                          ),
                        TextButton.icon(
                          onPressed: () {
                            setState(() => _lines.add(_VoucherLine()));
                            _changed();
                          },
                          icon: const Icon(Icons.add),
                          label: Text(_label(context, 'إضافة صنف', 'Add item')),
                        ),
                        if (_moreItems)
                          TextButton(
                            onPressed: _loadingMore
                                ? null
                                : () => _loadMore(snapshot.data!, items: true),
                            child: Text(
                              _label(
                                context,
                                'تحميل المزيد من الأصناف',
                                'Load more items',
                              ),
                            ),
                          ),
                        FilledButton(
                          onPressed: disabled ? null : _save,
                          child: Text(
                            _label(context, 'حفظ المسودة', 'Save draft'),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}
