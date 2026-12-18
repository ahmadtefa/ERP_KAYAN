import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../../../core/error/failure.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/widgets/status_pill.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/records_table.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../dashboard/presentation/providers/dashboard_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../../../inventory/presentation/providers/stock_providers.dart';
import '../../../accounting/presentation/screens/journal_entries_screen.dart';
import '../invoice_status.dart';
import '../providers/invoice_providers.dart';

/// A date the way a reader says it: 5 يناير 2026, or 5 January 2026.
String _dateLabel(BuildContext context, String raw) {
  final parsed = DateTime.tryParse(raw);
  if (parsed == null) return raw;
  return DateFormat.yMMMMd(
    Localizations.localeOf(context).toLanguageTag(),
  ).format(parsed);
}

/// Opens one return document, wherever it is asked for: the returns list, or
/// a partner's statement of account. The dialog is the same one in both
/// places - a second copy of the figures would be a second set of figures.
Future<void> showReturnDetail(
  BuildContext context,
  WidgetRef ref, {
  required InvoiceKind kind,
  required String id,
}) async {
  try {
    final detail = await ref
        .read(apiClientProvider)
        .getObject('${kind.returnsPath}/$id');
    if (!context.mounted) return;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) =>
          _ReturnDetailDialog(kind: kind, invoice: detail),
    );
  } on Failure catch (error) {
    if (context.mounted) showMessage(context, error, error: true);
  }
}

/// Sales credit notes and purchase debit notes, kept apart from ordinary
/// invoices so every row on these screens is genuinely a return.
class ReturnsScreen extends ConsumerStatefulWidget {
  const ReturnsScreen({super.key, required this.kind});

  final InvoiceKind kind;

  @override
  ConsumerState<ReturnsScreen> createState() => _ReturnsScreenState();
}

class _ReturnsScreenState extends ConsumerState<ReturnsScreen> {
  String _status = '';
  bool _busy = false;

  Future<void> _createReturn() async {
    final created = await context.push<bool>(widget.kind.newReturnPath);
    if (!mounted || created != true) return;
    await ref.read(returnListProvider(widget.kind).notifier).reload();
  }

  Future<void> _post(Json row) async {
    final l10n = context.l10n;
    final accepted = await confirmAction(
      context,
      title: l10n.post,
      message: l10n.confirmPostReturn,
      confirmLabel: l10n.post,
    );
    if (!accepted || !mounted) return;

    setState(() => _busy = true);
    try {
      await ref
          .read(apiClientProvider)
          .post('${widget.kind.returnsPath}/${text(row, 'id')}/post');
      await ref.read(returnListProvider(widget.kind).notifier).reload();
      if (mounted) showMessage(context, l10n.returnPosted);
    } on Failure catch (error) {
      if (mounted) {
        ref.invalidate(returnListProvider(widget.kind));
        showMessage(context, error, error: true);
      }
    } catch (error) {
      if (mounted) {
        ref.invalidate(returnListProvider(widget.kind));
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

  Future<void> _reverse(Json row) async {
    final l10n = context.l10n;
    final accepted = await confirmAction(
      context,
      title: l10n.reverse,
      message: l10n.confirmReverse,
      confirmLabel: l10n.reverse,
      destructive: true,
    );
    if (!accepted || !mounted) return;

    setState(() => _busy = true);
    try {
      await ref
          .read(apiClientProvider)
          .post('${widget.kind.returnsPath}/${text(row, 'id')}/reverse');
      await ref.read(returnListProvider(widget.kind).notifier).reload();
      if (mounted) showMessage(context, l10n.returnReversed);
    } on Failure catch (error) {
      if (mounted) {
        ref.invalidate(returnListProvider(widget.kind));
        showMessage(context, error, error: true);
      }
    } catch (error) {
      if (mounted) {
        ref.invalidate(returnListProvider(widget.kind));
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

  Future<void> _cancelDraft(Json row) async {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final number = text(row, 'invoiceNumber');
    final accepted = await confirmAction(
      context,
      title: arabic ? 'إلغاء المسودة' : 'Cancel the draft',
      message: arabic
          ? 'سيُلغى المرتجع $number. المرتجع مسودة لم تُرحَّل، فلن يتحرك مخزون ولن يتغير رصيد الطرف. لا رجعة بعد الإلغاء.'
          : 'Return $number will be cancelled. It is a draft that was never posted, so no stock moves and no balance changes. This cannot be undone.',
      confirmLabel: arabic ? 'إلغاء المسودة' : 'Cancel the draft',
      destructive: true,
    );
    if (!accepted || !mounted) return;

    setState(() => _busy = true);
    try {
      await ref
          .read(apiClientProvider)
          .delete('${widget.kind.returnsPath}/${text(row, 'id')}');
      await ref.read(returnListProvider(widget.kind).notifier).reload();
      if (mounted) {
        showMessage(
          context,
          arabic ? 'أُلغي المرتجع $number.' : 'Return $number was cancelled.',
        );
      }
    } on Failure catch (error) {
      if (mounted) {
        ref.invalidate(returnListProvider(widget.kind));
        showMessage(context, error, error: true);
      }
    } catch (error) {
      if (mounted) {
        ref.invalidate(returnListProvider(widget.kind));
        showAppError(context, error);
      }
    } finally {
      if (mounted) {
        invalidateDashboardAndReports(ref);
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _showDetails(Json summary) async {
    await showReturnDetail(
      context,
      ref,
      kind: widget.kind,
      id: text(summary, 'id'),
    );
  }

  List<Json> _filter(List<Json> rows) {
    if (_status.isEmpty) return rows;
    return rows
        .where((row) => text(row, 'status').toLowerCase() == _status)
        .toList(growable: false);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final user = ref.watch(currentUserProvider);
    final provider = returnListProvider(widget.kind);
    final async = ref.watch(provider);
    final isSales = widget.kind.isSales;
    final canCreate =
        user?.branchId != null &&
        (user!.can(
          isSales ? 'sales.returns.manage' : 'purchases.returns.manage',
        ));
    final canPost =
        user?.can(
          isSales ? 'sales.invoices.post' : 'purchases.invoices.post',
        ) ??
        false;

    final shownRows = async.value == null ? null : _filter(async.value!).length;
    final totalRows = ref.read(provider.notifier).total;

    return ModuleScaffold(
      title: isSales ? l10n.salesReturns : l10n.purchaseReturns,
      denseHeader: true,
      // A Wrap, not a Row: the filter, the refresh, the count and the new-return
      // button have to reflow at 1366 rather than overflow.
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
            onChanged: (value) => setState(() => _status = value ?? ''),
          ),
          IconButton(
            tooltip: l10n.refresh,
            onPressed: _busy || async.isLoading
                ? null
                : () => ref.read(provider.notifier).reload(),
            icon: const Icon(Icons.refresh),
          ),
          Text(
            // The list is read whole, so its length is the total; when the
            // server reports a total too, the line says both.
            totalRows == null
                ? 'المرتجعات: ${shownRows ?? '—'}'
                : 'المعروض: ${shownRows ?? '—'} · الإجمالي: $totalRows',
            style: Theme.of(context).textTheme.labelMedium?.copyWith(
              color: Theme.of(context).colorScheme.onSurfaceVariant,
            ),
          ),
          FilledButton.icon(
            onPressed: _busy || !canCreate ? null : _createReturn,
            icon: const Icon(Icons.add),
            label: Text(isSales ? l10n.newSalesReturn : l10n.newPurchaseReturn),
          ),
        ],
      ),
      body: AsyncStateView<List<Json>>(
        value: async,
        onRetry: () => ref.read(provider.notifier).reload(),
        isEmpty: (rows) => _filter(rows).isEmpty,
        emptyMessage: Localizations.localeOf(context).languageCode == 'ar'
            ? 'لا توجد مرتجعات بعد. اضغط «${isSales ? l10n.newSalesReturn : l10n.newPurchaseReturn}» لتسجيل أول مرتجع.'
            : 'No returns yet. Choose "${isSales ? l10n.newSalesReturn : l10n.newPurchaseReturn}" to record the first one.',
        data: (rows) => RecordsTable(
          rows: _filter(rows),
          onTap: _showDetails,
          columns: [
            ColumnSpec(
              l10n.invoiceNumber,
              value: (row) => text(row, 'invoiceNumber'),
              emphasise: true,
            ),
            ColumnSpec(
              l10n.invoiceDate,
              value: (row) => _dateLabel(context, text(row, 'invoiceDate')),
            ),
            ColumnSpec(
              l10n.originalInvoice,
              value: (row) => text(row, 'originalInvoiceNumber', fallback: '—'),
            ),
            ColumnSpec(
              isSales ? l10n.customer : l10n.supplier,
              value: (row) {
                final party = row[widget.kind.partyKey];
                return party is Map
                    ? localizedRecordName(Map<String, dynamic>.from(party), arabic: Localizations.localeOf(context).languageCode == 'ar')
                    : '—';
              },
            ),
            ColumnSpec(
              Localizations.localeOf(context).languageCode == 'ar'
                  ? 'قيمة المرتجع'
                  : 'Return value',
              numeric: true,
              value: (row) => formatAmount(asString(row['totalAmount'])),
            ),
            ColumnSpec(
              l10n.status,
              value: (row) => statusLabel(context, row),
              tone: (row) => toneForStatus(text(row, 'status')),
            ),
          ],
          actions: (row) {
            final status = text(row, 'status').toLowerCase();
            return [
              IconButton(
                tooltip: l10n.viewDetails,
                icon: const Icon(Icons.receipt_long_outlined, size: 20),
                onPressed: _busy ? null : () => _showDetails(row),
              ),
              if (status == 'draft' && canPost)
                IconButton(
                  tooltip: l10n.post,
                  icon: const Icon(Icons.check_circle_outline, size: 20),
                  onPressed: _busy ? null : () => _post(row),
                ),
              if (status == 'draft' && canCreate)
                IconButton(
                  tooltip: Localizations.localeOf(context).languageCode == 'ar'
                      ? 'إلغاء المسودة'
                      : 'Cancel the draft',
                  icon: const Icon(Icons.delete_outline, size: 20),
                  onPressed: _busy ? null : () => _cancelDraft(row),
                ),
              if (status == 'posted' && canPost)
                IconButton(
                  tooltip: l10n.reverse,
                  icon: const Icon(Icons.undo_outlined, size: 20),
                  onPressed: _busy ? null : () => _reverse(row),
                ),
            ];
          },
        ),
      ),
    );
  }
}

class _ReturnDetailDialog extends StatelessWidget {
  const _ReturnDetailDialog({required this.kind, required this.invoice});

  final InvoiceKind kind;
  final Json invoice;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final lines = listOf(invoice['lines']);
    return AlertDialog(
      title: Text(text(invoice, 'invoiceNumber')),
      content: SizedBox(
        width: 620,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                '${l10n.originalInvoice}: ${text(invoice, 'originalInvoiceNumber', fallback: '—')}',
              ),
              const SizedBox(height: 6),
              Text(
                '${l10n.invoiceDate}: '
                '${_dateLabel(context, text(invoice, 'invoiceDate'))}',
              ),
              const SizedBox(height: 6),
              Text('${l10n.status}: ${statusLabel(context, invoice)}'),
              if (text(invoice, 'returnReason').isNotEmpty) ...[
                const SizedBox(height: 6),
                Text('${l10n.returnReason}: ${text(invoice, 'returnReason')}'),
              ],
              // A value-only credit note left the shelf alone on purpose. The
              // reader should see why here, not work it out from a movement
              // that is not there.
              if (flag(invoice, 'valueOnly')) ...[
                const SizedBox(height: 6),
                Text(
                  Localizations.localeOf(context).languageCode == 'ar'
                      ? 'قيمة فقط بدون رجوع بضاعة: المخزون ما اتحركش، ومفيش تكلفة بضاعة مرتجعة.'
                      : 'Value only, no goods returned: the stock did not move and no cost came back.',
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
              ],
              const Divider(height: 24),
              Text(
                l10n.returnLines,
                style: Theme.of(context).textTheme.titleSmall,
              ),
              for (final line in lines)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(
                    text(line, 'itemNameEn').isEmpty
                        ? text(line, 'description')
                        : text(line, 'itemNameEn'),
                  ),
                  subtitle: Text(
                    '${l10n.quantityToReturn}: ${formatQuantity(text(line, 'quantity'), decimals: 4)} · '
                    '${l10n.totalAmount}: ${formatAmount(text(line, 'lineTotal'))}',
                  ),
                  trailing:
                      kind.isSales || text(line, 'landedCostAmount') == '0.0000'
                      ? null
                      : Text(
                          '${l10n.landedCosts}: ${formatAmount(text(line, 'landedCostAmount'))}',
                        ),
                ),
              const Divider(height: 24),
              Align(
                alignment: AlignmentDirectional.centerEnd,
                child: Text(
                  '${l10n.totalAmount}: ${formatAmount(text(invoice, 'totalAmount'))}',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.cancel),
        ),
      ],
    );
  }
}
