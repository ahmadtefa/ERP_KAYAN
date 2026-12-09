import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../app/theme/design_tokens.dart';
import '../../../core/json/json_utils.dart';
import '../../../shared/widgets/form_sheet.dart';
import '../../../shared/widgets/records_table.dart';
import '../../../shared/widgets/state_views.dart';
import '../../auth/presentation/providers/auth_providers.dart';
import '../../common/presentation/screens/module_scaffold.dart';
import 'contracting_invoice_dialog.dart';
import 'contracting_invoice_print_page.dart';

/// «المقاولات»: the contracting add-on's tab on the contracts screen.
///
/// It shows, for every contract, what its vouchers put into «أعمال تحت التنفيذ»,
/// what came back, what the invoices closed onto themselves, what is still
/// standing, and the station's margin - and it is where a «فاتورة توريد وتركيب»
/// is written, posted, returned and printed.
final contractingOverviewProvider = FutureProvider.autoDispose<Json>((ref) async {
  return ref.read(apiClientProvider).getObject('/contracting/overview');
});

class ContractingTab extends ConsumerStatefulWidget {
  const ContractingTab({super.key});

  @override
  ConsumerState<ContractingTab> createState() => _ContractingTabState();
}

class _ContractingTabState extends ConsumerState<ContractingTab> {
  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(contractingOverviewProvider);
    return AsyncStateView<Json>(
      value: async,
      onRetry: () => ref.invalidate(contractingOverviewProvider),
      isEmpty: (_) => false,
      emptyMessage: '',
      data: (overview) {
        final rows = (overview['items'] as List? ?? const [])
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList();
        if (rows.isEmpty) {
          return Padding(
            padding: const EdgeInsets.all(AppSpacing.lg),
            child: Text(
              _arabic
                  ? 'مفيش عقود بعد. اعمل عقد من تبويب «العقود» وبعدها اصرف عليه مواد من إذن الصرف.'
                  : 'No contracts yet. Create one in the contracts tab, then issue material to it with an issue voucher.',
            ),
          );
        }
        return SingleChildScrollView(
          padding: const EdgeInsets.all(AppSpacing.md),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      _arabic
                          ? 'تكلفة كل محطة من الصرف الفعلي، والمفوتر، والرصيد القائم في «أعمال تحت التنفيذ».'
                          : 'Each station costed from what was actually issued, what was invoiced, and what is still standing in work in progress.',
                      style: Theme.of(context).textTheme.bodyMedium,
                    ),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  TextButton.icon(
                    key: const ValueKey('contracting-margin'),
                    onPressed: _openMargin,
                    icon: const Icon(Icons.insights_outlined, size: 18),
                    label: Text(_arabic ? 'ربح المحطة' : 'Station margin'),
                  ),
                  IconButton(
                    tooltip: _arabic ? 'تحديث' : 'Refresh',
                    icon: const Icon(Icons.refresh),
                    onPressed: () => ref.invalidate(contractingOverviewProvider),
                  ),
                ],
              ),
              const SizedBox(height: AppSpacing.sm),
              RecordsTable(
                rows: rows,
                onTap: _openContract,
                columns: [
                  ColumnSpec(_arabic ? 'الكود' : 'Code', value: (r) => text(r, 'code'), emphasise: true),
                  ColumnSpec(_arabic ? 'العقد' : 'Contract', value: (r) => text(r, 'titleAr')),
                  ColumnSpec(_arabic ? 'المصروف على العقد' : 'Spent on the contract', value: (r) => text(r, 'issuedCost')),
                  ColumnSpec(_arabic ? 'المرتجع' : 'Returned', value: (r) => text(r, 'returnedCost')),
                  ColumnSpec(_arabic ? 'المفوتر' : 'Invoiced', value: (r) => text(r, 'invoicedNet')),
                  ColumnSpec(_arabic ? 'المحمّل على الفواتير' : 'Charged to invoices', value: (r) => text(r, 'closedCost')),
                  ColumnSpec(
                    _arabic ? 'الرصيد القائم' : 'Standing',
                    value: (r) => text(r, 'openWip'),
                    tone: (r) => double.tryParse(text(r, 'openWip')) == 0 ? AppTone.neutral : AppTone.warning,
                  ),
                  ColumnSpec(
                    _arabic ? 'ربح المحطة' : 'Station margin',
                    value: (r) => r['margin'] == null ? '—' : text(r, 'margin'),
                    tone: (r) => r['margin'] == null ? AppTone.neutral : AppTone.success,
                  ),
                ],
                actions: (row) => [
                  IconButton(
                    key: ValueKey('contracting-open-${text(row, 'code')}'),
                    tooltip: _arabic ? 'تفاصيل المحطة' : 'Station details',
                    icon: const Icon(Icons.open_in_new, size: 20),
                    onPressed: () => _openContract(row),
                  ),
                ],
              ),
              if (overview['wipAccountCode'] != null)
                Padding(
                  padding: const EdgeInsets.only(top: AppSpacing.sm),
                  child: Text(
                    _arabic
                        ? 'الحساب: ${text(overview, 'wipAccountCode')} - أعمال تحت التنفيذ'
                        : 'Account: ${text(overview, 'wipAccountCode')} - work in progress',
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                ),
            ],
          ),
        );
      },
    );
  }

  Future<void> _openMargin() async {
    Json report;
    try {
      report = await ref.read(apiClientProvider).getObject('/contracting/reports/margin');
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
      return;
    }
    if (!mounted) return;
    final rows = (report['items'] as List? ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(_arabic ? 'ربح المحطة' : 'Station margin'),
        content: SizedBox(
          width: 640,
          height: 460,
          child: rows.isEmpty
              ? Text(_arabic ? 'مفيش محطات اتصرف عليها أو اتنفذت لسه.' : 'No station has been issued to or invoiced yet.')
              : ListView(
                  children: [
                    for (final row in rows)
                      Card(
                        child: ListTile(
                          title: Text('${text(row, 'code')} - ${text(row, 'titleAr')}'),
                          subtitle: Text(
                            row['note'] != null && text(row, 'note').isNotEmpty
                                ? text(row, 'note')
                                : '${_arabic ? 'المصروف على العقد' : 'Spent'}: ${text(row, 'issuedCost')} · '
                                    '${_arabic ? 'المحمّل على الفواتير' : 'Charged to invoices'}: ${text(row, 'closedCost')} · '
                                    '${_arabic ? 'الرصيد القائم' : 'Standing'}: ${text(row, 'openWip')} · '
                                    '${_arabic ? 'مفوتر' : 'Invoiced'}: ${text(row, 'invoicedNet')} · '
                                    '${_arabic ? 'ربح' : 'Margin'}: ${row['margin'] == null ? '—' : text(row, 'margin')}'
                                    '${row['marginPercent'] == null ? '' : ' (${text(row, 'marginPercent')}%)'}',
                          ),
                          trailing: Text(
                            text(row, 'openWip'),
                            style: const TextStyle(fontWeight: FontWeight.w600),
                          ),
                        ),
                      ),
                  ],
                ),
        ),
        actions: [TextButton(onPressed: () => Navigator.of(dialogContext).pop(), child: Text(_arabic ? 'إغلاق' : 'Close'))],
      ),
    );
  }

  Future<void> _openContract(Json row) async {
    Json detail;
    try {
      detail = await ref.read(apiClientProvider).getObject('/contracting/contracts/${text(row, 'id')}');
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
      return;
    }
    if (!mounted) return;
    final user = ref.read(currentUserProvider);
    final canManage = user?.can('contracting.manage') ?? false;
    final canPost = user?.can('contracting.invoice.post') ?? false;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setState) {
          final figures = Map<String, dynamic>.from(detail['figures'] as Map? ?? const {});
          final contract = Map<String, dynamic>.from(detail['contract'] as Map? ?? const {});
          final invoices = (detail['invoices'] as List? ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
          final vouchers = (detail['vouchers'] as List? ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();

          Future<void> reload() async {
            try {
              final next = await ref.read(apiClientProvider).getObject('/contracting/contracts/${text(row, 'id')}');
              setState(() => detail = next);
              ref.invalidate(contractingOverviewProvider);
            } catch (error) {
              if (mounted) showMessage(this.context, error, error: true);
            }
          }

          Widget line(String label, String value, {bool strong = false}) => Padding(
                padding: const EdgeInsets.symmetric(vertical: 2),
                child: Row(
                  children: [
                    Expanded(child: Text(label)),
                    Text(value, style: TextStyle(fontWeight: strong ? FontWeight.w700 : FontWeight.w600)),
                  ],
                ),
              );

          return AlertDialog(
            title: Text('${text(contract, 'code')} - ${text(contract, 'titleAr')}'),
            content: SizedBox(
              width: 720,
              height: 560,
              child: ListView(
                children: [
                  line(_arabic ? 'المصروف على العقد' : 'Spent on the contract', text(figures, 'issuedCost')),
                  line(_arabic ? 'المرتجع للمخزن' : 'Returned to store', text(figures, 'returnedCost')),
                  line(_arabic ? 'المفوتر (بدون ضريبة)' : 'Invoiced (net)', text(figures, 'invoicedNet')),
                  line(_arabic ? 'المحمّل على الفواتير' : 'Charged to invoices', text(figures, 'closedCost')),
                  line(_arabic ? 'الرصيد القائم في أعمال تحت التنفيذ' : 'Standing in work in progress', text(figures, 'openWip'), strong: true),
                  line(
                    _arabic ? 'ربح المحطة' : 'Station margin',
                    figures['margin'] == null ? '—' : text(figures, 'margin'),
                    strong: true,
                  ),
                  if (figures['note'] != null && text(figures, 'note').isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: Text(text(figures, 'note'), style: TextStyle(color: AppColors.warning)),
                    ),
                  const Divider(),
                  Text(_arabic ? 'أوامر الصرف والاستلام' : 'Issue and receipt vouchers', style: const TextStyle(fontWeight: FontWeight.w700)),
                  if (vouchers.isEmpty)
                    Padding(
                      padding: const EdgeInsets.all(8),
                      child: Text(_arabic ? 'مفيش صرف مسجّل على العقد' : 'Nothing has been issued to this contract yet'),
                    ),
                  for (final v in vouchers)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 2),
                      child: Row(
                        children: [
                          Expanded(child: Text('${text(v, 'documentNumber')} · ${text(v, 'documentDate')} · ${text(v, 'voucherKind')}')),
                          Text(text(v, 'wipAmount')),
                        ],
                      ),
                    ),
                  const Divider(),
                  Text(_arabic ? 'فواتير التوريد والتركيب' : 'Supply and installation invoices', style: const TextStyle(fontWeight: FontWeight.w700)),
                  if (invoices.isEmpty)
                    Padding(
                      padding: const EdgeInsets.all(8),
                      child: Text(_arabic ? 'مفيش فاتورة توريد وتركيب بعد.' : 'No supply and installation invoice yet.'),
                    ),
                  for (final invoice in invoices)
                    Card(
                      child: Padding(
                        padding: const EdgeInsets.all(8),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              '${text(invoice, 'invoiceNumber')} · ${text(invoice, 'invoiceDate')} · ${_statusLabel(text(invoice, 'status'))}',
                              style: const TextStyle(fontWeight: FontWeight.w600),
                            ),
                            line(_arabic ? 'قبل الضريبة' : 'Net', text(invoice, 'subTotal')),
                            line(_arabic ? 'الضريبة' : 'Tax', text(invoice, 'taxAmount')),
                            line(_arabic ? 'الإجمالي' : 'Total', text(invoice, 'totalAmount')),
                            line(_arabic ? 'التكلفة المقفولة على الفاتورة' : 'Cost closed onto it', text(invoice, 'wipClosed')),
                            Wrap(
                              spacing: 8,
                              children: [
                                if (canPost && text(invoice, 'status') == 'DRAFT')
                                  FilledButton(
                                    key: ValueKey('invoice-post-${text(invoice, 'invoiceNumber')}'),
                                    onPressed: () async {
                                      try {
                                        await ref.read(apiClientProvider).post('/contracting/invoices/${text(invoice, 'id')}/post');
                                        if (mounted) showMessage(this.context, _arabic ? 'اترحّلت الفاتورة وقفلت رصيد المحطة.' : 'The invoice was posted and closed the station balance.');
                                      } catch (error) {
                                        if (mounted) showMessage(this.context, error, error: true);
                                      }
                                      await reload();
                                    },
                                    child: Text(_arabic ? 'ترحيل' : 'Post'),
                                  ),
                                if (canPost && text(invoice, 'status') == 'POSTED')
                                  OutlinedButton(
                                    key: ValueKey('invoice-return-${text(invoice, 'invoiceNumber')}'),
                                    onPressed: () async {
                                      final done = await _returnInvoice(invoice);
                                      if (done) await reload();
                                    },
                                    child: Text(_arabic ? 'مردود' : 'Return'),
                                  ),
                                TextButton.icon(
                                  key: ValueKey('invoice-print-${text(invoice, 'invoiceNumber')}'),
                                  onPressed: () => openContractingInvoicePrint(
                                    this.context,
                                    ref,
                                    invoiceId: text(invoice, 'id'),
                                    arabic: _arabic,
                                  ),
                                  icon: const Icon(Icons.print_outlined, size: 18),
                                  label: Text(_arabic ? 'صفحة الطباعة' : 'Print page'),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                ],
              ),
            ),
            actions: [
              if (canManage)
                FilledButton.icon(
                  key: const ValueKey('contracting-new-invoice'),
                  onPressed: () async {
                    final created = await showContractingInvoiceDialog(
                      context,
                      ref,
                      contractId: text(contract, 'id'),
                      contractLabel: '${text(contract, 'code')} - ${text(contract, 'titleAr')}',
                    );
                    if (created) await reload();
                  },
                  icon: const Icon(Icons.add, size: 18),
                  label: Text(_arabic ? 'فاتورة توريد وتركيب' : 'Supply and installation invoice'),
                ),
              TextButton(onPressed: () => Navigator.of(dialogContext).pop(), child: Text(_arabic ? 'إغلاق' : 'Close')),
            ],
          );
        },
      ),
    );
  }

  Future<bool> _returnInvoice(Json invoice) async {
    var done = false;
    final saved = await showFormSheet(
      context,
      title: _arabic ? 'مردود على فاتورة ${text(invoice, 'invoiceNumber')}' : 'Return on invoice ${text(invoice, 'invoiceNumber')}',
      submitLabel: _arabic ? 'حفظ المردود' : 'Save the return',
      initial: {'returnDate': _today(), 'taxAmount': ''},
      fields: [
        FieldSpec('returnDate', _arabic ? 'تاريخ المردود' : 'Return date', kind: FieldKind.date, required: true),
        FieldSpec(
          'netAmount',
          _arabic ? 'قيمة المردود قبل الضريبة' : 'Returned value before tax',
          kind: FieldKind.decimal,
          required: true,
          helper: _arabic
              ? 'الفاتورة قيمتها ${text(invoice, 'subTotal')} قبل الضريبة. نصيب التكلفة يرجع لأعمال تحت التنفيذ ويتقفل في الفاتورة اللي بعدها.'
              : 'The invoice is ${text(invoice, 'subTotal')} before tax. The cost share goes back into work in progress and is closed again by the next invoice.',
        ),
        FieldSpec(
          'taxAmount',
          _arabic ? 'الضريبة (تسيبها فاضية وتحسب بنسبة الفاتورة)' : 'Tax (leave empty to take the invoice rate)',
          kind: FieldKind.decimal,
        ),
        FieldSpec('reason', _arabic ? 'السبب' : 'Reason', maxLength: 200),
      ],
      onSubmit: (values) async {
        await ref.read(apiClientProvider).post('/contracting/invoices/${text(invoice, 'id')}/return', body: {
          'returnDate': text(values, 'returnDate'),
          'netAmount': text(values, 'netAmount').trim(),
          if (text(values, 'taxAmount').trim().isNotEmpty) 'taxAmount': text(values, 'taxAmount').trim(),
          if (text(values, 'reason').trim().isNotEmpty) 'reason': text(values, 'reason').trim(),
        });
        done = true;
      },
    );
    if (saved != null && mounted) {
      showMessage(context, _arabic ? 'اتسجل المردود ورجعت التكلفة لأعمال تحت التنفيذ.' : 'The return was recorded and the cost went back into work in progress.');
    }
    return done;
  }

  String _today() {
    final d = DateTime.now();
    return '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
  }

  String _statusLabel(String s) => switch (s) {
        'DRAFT' => _arabic ? 'مسودة' : 'Draft',
        'POSTED' => _arabic ? 'مترحّلة' : 'Posted',
        'CANCELLED' => _arabic ? 'ملغية' : 'Cancelled',
        _ => s,
      };
}
