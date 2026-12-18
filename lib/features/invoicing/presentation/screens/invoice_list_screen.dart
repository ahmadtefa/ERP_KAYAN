import 'package:flutter/material.dart';

import '../../../operations/ops_auto_create.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/router/draft_exit_guard.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../core/error/failure.dart';
import '../../../../shared/widgets/status_pill.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/records_table.dart';
import '../../../../shared/widgets/form_sheet.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../dashboard/presentation/providers/dashboard_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../../../inventory/presentation/providers/stock_providers.dart';
import '../../../accounting/presentation/screens/journal_entries_screen.dart';
import '../invoice_status.dart';
import '../../../../shared/widgets/load_more_bar.dart';
import '../../../common/presentation/providers/resource_providers.dart';
import '../providers/invoice_providers.dart';
import 'invoice_detail_dialog.dart';
import 'invoice_editor_screen.dart';
import '../../../data/presentation/widgets/list_export_actions.dart';

/// Sales and purchase invoices: the list, and the post/reverse actions.
///
/// A draft is harmless — it moves no stock and writes no ledger entry. Posting
/// is therefore the moment the figures become real, and it is always behind a
/// confirmation.
class InvoiceListScreen extends ConsumerStatefulWidget {
  const InvoiceListScreen({
    super.key,
    required this.kind,
    this.navigationKey,
    this.initialInvoiceId,
  });

  final InvoiceKind kind;
  final ValueKey<String>? navigationKey;
  final String? initialInvoiceId;

  @override
  ConsumerState<InvoiceListScreen> createState() => _InvoiceListScreenState();
}

class _InvoiceListScreenState extends ConsumerState<InvoiceListScreen> {
  String _status = '';
  bool _busy = false;
  final _exitRelay = InvoiceDraftExitRelay();
  late final DraftExitGuard _exitGuard;

  @override
  void initState() {
    super.initState();
    opsRunAutoCreate(this, _openEditor);
    final linkedInvoiceId = widget.initialInvoiceId;
    if (linkedInvoiceId != null && linkedInvoiceId.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) {
          _openDetail({'id': linkedInvoiceId, 'invoiceNumber': linkedInvoiceId});
        }
      });
    }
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

  String get _basePath => widget.kind.basePath;

  Future<void> _openEditor({String? invoiceId}) async {
    await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => InvoiceEditorScreen(
          kind: widget.kind,
          invoiceId: invoiceId,
          exitRelay: _exitRelay,
        ),
      ),
    );
  }

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';
  String _t(String ar, String en) => _arabic ? ar : en;

  Future<void> _approveCredit(Json row, {bool period = false}) async {
    final result = await showFormSheet(
      context,
      title: period
          ? _t('الموافقة على تجاوز مدة السداد', 'Approve payment-period exception')
          : _t('الموافقة على تجاوز حد الائتمان', 'Approve credit-limit exception'),
      fields: [FieldSpec('reason', _t('سبب الموافقة', 'Approval reason'),
        kind: FieldKind.multiline, required: true,
        helper: _t('سبب مكتوب لا يقل عن ٣ أحرف. تخص هذه الفاتورة فقط ولا ترحّلها.',
          'At least 3 characters. Approves this invoice only, without posting it.'))],
      onSubmit: (draft) async {
        final reason = draft['reason']?.toString().trim() ?? '';
        if (reason.length < 3) {
          throw ApiFailure(_t('اكتب سببًا لا يقل عن ٣ أحرف', 'Enter a reason of at least 3 characters'),
            statusCode: 422, fieldErrors: {'reason': _t('٣ أحرف على الأقل', 'At least 3 characters')});
        }
        try {
          await ref.read(apiClientProvider).post('$_basePath/${row['id']}/${period ? 'payment-term-approval' : 'credit-approval'}', body: {'reason': reason});
        } on ApiFailure catch (failure) {
          if (const {400, 403, 404, 409, 422}.contains(failure.statusCode)) rethrow;
          throw UncertainFormSubmission(failure);
        } catch (error) {
          throw UncertainFormSubmission(error);
        }
      },
    );
    if (result != null && mounted) {
      ref.invalidate(invoiceListProvider(widget.kind));
      showMessage(context, period
        ? _t('تمت الموافقة على تجاوز مدة السداد لهذه الفاتورة. لم تُرحّل الفاتورة.',
            'Payment-period exception approved for this invoice. The invoice was not posted.')
        : _t('تمت الموافقة على التجاوز لهذه الفاتورة. لم تُرحّل الفاتورة.',
            'Credit exception approved for this invoice. The invoice was not posted.'));
    }
  }

  /// Warnings the server attaches to a committed action.
  ///
  /// Posting has already happened, so these inform rather than block: a
  /// purchase invoice dated before stock that already moved cannot re-cost the
  /// earlier movements, and the person who posted is the one who needs to know
  /// that the new cost starts from today.
  Future<void> _showServerWarnings(Json result) async {
    final raw = result['warnings'];
    if (raw is! List || raw.isEmpty || !mounted) return;
    final lines = <String>[];
    for (final entry in raw) {
      if (entry is Map) {
        final warning = Map<String, dynamic>.from(entry);
        final message = _arabic
            ? text(warning, 'messageAr', fallback: text(warning, 'message'))
            : text(warning, 'message', fallback: text(warning, 'messageAr'));
        if (message.isNotEmpty && !lines.contains(message)) lines.add(message);
      } else if ('$entry'.trim().isNotEmpty && !lines.contains('$entry')) {
        lines.add('$entry');
      }
    }
    if (lines.isEmpty || !mounted) return;
    await showAppPlainError(context, lines.join('\n\n'));
  }

  Future<void> _post(Json row) async {
    final l10n = context.l10n;
    final ok = await confirmAction(
      context,
      title: l10n.post,
      message: l10n.confirmPost,
      confirmLabel: l10n.post,
    );
    if (!ok || !mounted) return;

    Json? posted;
    setState(() => _busy = true);
    try {
      posted = await ref.read(apiClientProvider).post('$_basePath/${row['id']}/post');
      await ref.read(invoiceListProvider(widget.kind).notifier).reload();
      if (mounted) showMessage(context, l10n.invoicePosted);
    } on Failure catch (e) {
      if (mounted) {
        ref.invalidate(invoiceListProvider(widget.kind));
        if (e is ApiFailure && e.code == 'CUSTOMER_CREDIT_LIMIT_EXCEEDED') {
          final summary = e.creditSummary;
          final explanation = _t(
            'ترحيل الفاتورة يتجاوز حد ائتمان العميل. يلزم موافقة مستخدم آخر لديه صلاحية الموافقة على تجاوز حد الائتمان. الفاتورة ما زالت مسودة.',
            'Posting exceeds the customer credit limit. Another user with credit-approval permission must approve it. The invoice is still a draft.');
          final figures = summary == null ? '' : '\n\n${_t('حد الائتمان', 'Credit limit')}: ${summary.creditLimit}'
            '\n${_t('الرصيد الحالي', 'Current balance')}: ${summary.currentBalance}'
            '\n${_t('المتبقي من الفاتورة', 'Invoice outstanding')}: ${summary.invoiceAmount}'
            '\n${_t('الرصيد بعد الترحيل', 'Balance after posting')}: ${summary.projectedBalance}';
          await showAppPlainError(context, '$explanation$figures');
        } else if (e is ApiFailure && e.code == 'CUSTOMER_PAYMENT_TERM_EXCEEDED') {
          await showAppPlainError(
            context,
            _t(
              'العميل تجاوز مدة السداد المتفق عليها، وله فواتير متأخرة. يلزم موافقة مستخدم آخر لديه صلاحية الموافقة. الفاتورة ما زالت مسودة.',
              'The customer is past the agreed payment period and has overdue invoices. Another user with approval permission must approve it. The invoice is still a draft.'),
          );
        } else {
          showMessage(context, e, error: true);
        }
      }
    } catch (error) {
      if (mounted) {
        // An unexpected failure may still follow a committed server action.
        ref.invalidate(invoiceListProvider(widget.kind));
        showAppError(context, error);
      }
    } finally {
      if (mounted) {
        ref.invalidate(stockListProvider);
        ref.invalidate(journalEntriesProvider);
        invalidateDashboardAndReports(ref);
        setState(() => _busy = false);
      }
    }
    // Outside the try: a warning about a posting that already committed is
    // not a failed posting, and must not be reported as one.
    if (mounted && posted != null) await _showServerWarnings(posted);
  }

  Future<void> _cancelDraft(Json row) async {
    final number = text(row, 'invoiceNumber');
    final ok = await confirmAction(
      context,
      title: _t('إلغاء المسودة', 'Cancel the draft'),
      message: _t(
        'ستُلغى المسودة $number. هي مسودة لم تُرحَّل، فلن يتحرك مخزون ولن يتغير رصيد الطرف. لا رجعة بعد الإلغاء.',
        'Draft $number will be cancelled. It was never posted, so no stock moves and no balance changes. This cannot be undone.',
      ),
      confirmLabel: _t('إلغاء المسودة', 'Cancel the draft'),
      destructive: true,
    );
    if (!ok || !mounted) return;

    setState(() => _busy = true);
    try {
      await ref.read(apiClientProvider).delete('$_basePath/${row['id']}');
      await ref.read(invoiceListProvider(widget.kind).notifier).reload();
      if (mounted) showMessage(context, _t('أُلغيت المسودة $number.', 'Draft $number was cancelled.'));
    } on Failure catch (e) {
      if (mounted) {
        ref.invalidate(invoiceListProvider(widget.kind));
        showMessage(context, e, error: true);
      }
    } catch (error) {
      if (mounted) {
        ref.invalidate(invoiceListProvider(widget.kind));
        showAppError(context, error);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _reverse(Json row) async {
    final l10n = context.l10n;
    final ok = await confirmAction(
      context,
      title: l10n.reverse,
      message: l10n.confirmReverse,
      confirmLabel: l10n.reverse,
      destructive: true,
    );
    if (!ok || !mounted) return;

    setState(() => _busy = true);
    try {
      await ref.read(apiClientProvider).post('$_basePath/${row['id']}/reverse');
      await ref.read(invoiceListProvider(widget.kind).notifier).reload();
      if (mounted) showMessage(context, l10n.invoiceReversed);
    } on Failure catch (e) {
      if (mounted) {
        ref.invalidate(invoiceListProvider(widget.kind));
        showMessage(context, e, error: true);
      }
    } catch (error) {
      if (mounted) {
        // An unexpected failure may still follow a committed server action.
        ref.invalidate(invoiceListProvider(widget.kind));
        showAppError(context, error);
      }
    } finally {
      if (mounted) {
        ref.invalidate(stockListProvider);
        ref.invalidate(journalEntriesProvider);
        invalidateDashboardAndReports(ref);
        setState(() => _busy = false);
      }
    }
  }

  void _openDetail(Json row) {
    showInvoiceDetail(context, kind: widget.kind, summary: row);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final provider = invoiceListProvider(widget.kind);
    final async = ref.watch(provider);
    final isSales = widget.kind.isSales;
    final user = ref.watch(currentUserProvider);

    final shownRows = async.value == null ? null : _filter(async.value!).length;
    final totalRows = ref.read(provider.notifier).total;

    return ModuleScaffold(
      title: isSales ? l10n.salesInvoices : l10n.purchaseInvoices,
      denseHeader: true,
      actions: [
        ListExportActions(
          list: isSales ? 'sales-invoices' : 'purchase-invoices',
          filters: {'status': ?(_status.isEmpty ? null : _status)},
        ),
      ],
      // A Wrap, not a Row: the header has a filter, a refresh, the count and
      // the new-invoice button to hold, and at 1366 they need to reflow rather
      // than overflow when the title takes its share.
      trailing: Wrap(
        spacing: 10,
        runSpacing: 6,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          DropdownButton<String>(
            value: _status,
            items: [
              DropdownMenuItem(value: '', child: Text(l10n.allStatuses)),
              DropdownMenuItem(value: 'draft', child: Text(l10n.draft)),
              DropdownMenuItem(value: 'posted', child: Text(l10n.posted)),
              DropdownMenuItem(value: 'reversed', child: Text(l10n.reversed)),
            ],
            onChanged: (value) {
              setState(() => _status = value ?? '');
              ref.read(provider.notifier).applyFilters({'status': ?(_status.isEmpty ? null : _status)});
            },
          ),
          IconButton(
            tooltip: l10n.refresh,
            onPressed: _busy || async.isLoading
                ? null
                : () => ref.read(provider.notifier).reload(),
            icon: const Icon(Icons.refresh),
          ),
          // How many invoices the table holds, in the header it belongs to
          // rather than on a line of its own: the list is read whole, so its
          // length is the total.
          Text(
            totalRows == null
                ? _t(
                    'الفواتير: ${shownRows ?? '—'}',
                    'Invoices: ${shownRows ?? '—'}',
                  )
                : _t(
                    'المعروض: ${shownRows ?? '—'} · الإجمالي: $totalRows',
                    'Shown: ${shownRows ?? '—'} · Total: $totalRows',
                  ),
            style: Theme.of(context).textTheme.labelMedium?.copyWith(
              color: Theme.of(context).colorScheme.onSurfaceVariant,
            ),
          ),
          if (user?.can(isSales ? 'sales.invoices.create' : 'purchases.invoices.create') == true)
            FilledButton.icon(
              onPressed: _busy ? null : _openEditor,
              icon: const Icon(Icons.add),
              label: Text(
                isSales ? l10n.newSalesInvoice : l10n.newPurchaseInvoice,
              ),
            ),
        ],
      ),
      body: AsyncStateView<List<Json>>(
        value: async,
        onRetry: () => ref.read(provider.notifier).reload(),
        isEmpty: (rows) => _filter(rows).isEmpty,
        emptyMessage: isSales
            ? _t(
                'لا توجد فواتير بيع بعد. اضغط «فاتورة بيع جديدة» لتسجيل أول فاتورة.',
                'No sales invoices yet. Choose "New sales invoice" to record the first one.',
              )
            : _t(
                'لا توجد فواتير شراء بعد. اضغط «فاتورة شراء جديدة» لتسجيل أول فاتورة.',
                'No purchase invoices yet. Choose "New purchase invoice" to record the first one.',
              ),
        data: (rows) => _withMore(
          provider,
          rows,
          RecordsTable(
          rows: _filter(rows),
          onTap: _openDetail,
          columns: [
            ColumnSpec(
              l10n.invoiceNumber,
              value: (r) => text(r, 'invoiceNumber'),
              emphasise: true,
            ),
            ColumnSpec(l10n.invoiceDate, value: (r) => text(r, 'invoiceDate')),
            ColumnSpec(
              isSales ? l10n.customer : l10n.supplier,
              value: (r) {
                final party = partyOf(r, widget.kind);
                return party.isEmpty ? '—' : localizedRecordName(party, arabic: Localizations.localeOf(context).languageCode == 'ar');
              },
            ),
            ColumnSpec(
              l10n.totalAmount,
              numeric: true,
              value: (r) => formatAmount(asString(r['totalAmount'])),
            ),
            if (isSales && (user?.canReadCost ?? false))
              ColumnSpec(
                l10n.grossProfit,
                numeric: true,
                value: (r) => formatAmount(asString(r['grossProfit'])),
              )
            else
              ColumnSpec(
                l10n.remaining,
                numeric: true,
                value: (r) => formatAmount(asString(r['balanceDue'])),
              ),
            ColumnSpec(
              l10n.status,
              value: (r) => statusLabel(context, r),
              tone: (r) => toneForStatus(text(r, 'status')),
            ),
          ],
          actions: (row) {
            final status = text(row, 'status').toLowerCase();
            return [
              if (status == 'draft' &&
                  user?.can(isSales ? 'sales.invoices.create' : 'purchases.invoices.create') == true &&
                  (isSales ? user?.can('sales.price.read') == true : user?.can('purchases.price.read') == true))
                IconButton(
                  tooltip: l10n.editDraftInvoice,
                  icon: const Icon(Icons.edit_outlined, size: 20),
                  onPressed: _busy
                      ? null
                      : () => _openEditor(invoiceId: text(row, 'id')),
                ),
              IconButton(
                tooltip: l10n.viewDetails,
                icon: const Icon(Icons.receipt_long_outlined, size: 20),
                onPressed: () => _openDetail(row),
              ),
              if (status == 'draft' && isSales &&
                  user?.can('sales.credit.approve') == true &&
                  text(row, 'createdBy') != user?.id)
                IconButton(
                  tooltip: _t('الموافقة على تجاوز حد الائتمان', 'Approve credit-limit exception'),
                  icon: const Icon(Icons.verified_user_outlined, size: 20),
                  onPressed: _busy ? null : () => _approveCredit(row),
                ),
              if (status == 'draft' && isSales &&
                  user?.can('sales.credit.approve') == true &&
                  text(row, 'createdBy') != user?.id)
                IconButton(
                  tooltip: _t('الموافقة على تجاوز مدة السداد', 'Approve payment-period exception'),
                  icon: const Icon(Icons.event_busy_outlined, size: 20),
                  onPressed: _busy ? null : () => _approveCredit(row, period: true),
                ),
              if (status == 'draft' && user?.can(isSales ? 'sales.invoices.post' : 'purchases.invoices.post') == true)
                IconButton(
                  tooltip: l10n.post,
                  icon: const Icon(Icons.check_circle_outline, size: 20),
                  onPressed: _busy ? null : () => _post(row),
                ),
              if (status == 'draft' && user?.can(isSales ? 'sales.invoices.create' : 'purchases.invoices.create') == true)
                IconButton(
                  tooltip: _t('إلغاء المسودة', 'Cancel the draft'),
                  icon: const Icon(Icons.delete_outline, size: 20),
                  onPressed: _busy ? null : () => _cancelDraft(row),
                ),
              if (status == 'posted' && user?.can(isSales ? 'sales.invoices.post' : 'purchases.invoices.post') == true)
                IconButton(
                  tooltip: l10n.reverse,
                  icon: const Icon(Icons.undo_outlined, size: 20),
                  onPressed: _busy ? null : () => _reverse(row),
                ),
            ];
          },
        ),
        ),
      ),
    );
  }

  /// The table, with the "show more" line under it when the server holds more rows.
  Widget _withMore(
    AsyncNotifierProvider<JsonListController, List<Json>> provider,
    List<Json> rows,
    Widget table,
  ) {
    final notifier = ref.read(provider.notifier);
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

  List<Json> _filter(List<Json> rows) {
    if (_status.isEmpty) return rows;
    return rows
        .where((r) => text(r, 'status').toLowerCase() == _status)
        .toList(growable: false);
  }
}
