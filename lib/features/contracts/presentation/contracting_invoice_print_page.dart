import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../app/theme/design_tokens.dart';
import '../../../core/json/json_utils.dart';
import '../../../features/auth/presentation/providers/auth_providers.dart';
import '../../../features/data/presentation/providers/data_providers.dart';
import '../../../shared/widgets/download_feedback.dart';
import '../../../shared/widgets/state_views.dart';

/// The «فاتورة توريد وتركيب» page as it prints.
///
/// It is the same document the server prints: in lump mode the items carry a
/// quantity and a unit and no money at all, the money is one line for the whole
/// station, and the tax is taken once on that line.
Future<void> openContractingInvoicePrint(
  BuildContext context,
  WidgetRef ref, {
  required String invoiceId,
  required bool arabic,
}) {
  return Navigator.of(context, rootNavigator: true).push(
    MaterialPageRoute<void>(
      builder: (_) => _ContractingInvoicePrintPage(invoiceId: invoiceId, arabic: arabic),
    ),
  );
}

class _ContractingInvoicePrintPage extends ConsumerStatefulWidget {
  const _ContractingInvoicePrintPage({required this.invoiceId, required this.arabic});

  final String invoiceId;
  final bool arabic;

  @override
  ConsumerState<_ContractingInvoicePrintPage> createState() => _ContractingInvoicePrintPageState();
}

class _ContractingInvoicePrintPageState extends ConsumerState<_ContractingInvoicePrintPage> {
  late Future<Json> _invoice;

  @override
  void initState() {
    super.initState();
    _invoice = ref.read(apiClientProvider).getObject('/contracting/invoices/${widget.invoiceId}');
  }

  void _reload() {
    setState(() {
      _invoice = ref.read(apiClientProvider).getObject('/contracting/invoices/${widget.invoiceId}');
    });
  }

  @override
  Widget build(BuildContext context) {
    final ar = widget.arabic;
    final compact = MediaQuery.sizeOf(context).width < 720;
    return Scaffold(
      backgroundColor: AppColors.surfaceSunken,
      appBar: AppBar(
        backgroundColor: AppColors.surface,
        title: Text(ar ? 'صفحة الطباعة' : 'Print page'),
        actions: [
          TextButton.icon(
            key: const ValueKey('contracting-print-open'),
            onPressed: () => runPrint(
              context,
              ref.read(reportLinkProvider).contractingInvoicePrint(
                    id: widget.invoiceId,
                    language: ar ? 'ar' : 'en',
                  ),
            ),
            icon: const Icon(Icons.print_outlined, size: 18),
            label: Text(ar ? 'طباعة' : 'Print'),
          ),
          const SizedBox(width: AppSpacing.sm),
        ],
      ),
      body: FutureBuilder<Json>(
        future: _invoice,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snapshot.hasError) {
            return ErrorView(message: snapshot.error ?? '', onRetry: _reload);
          }
          final invoice = snapshot.data ?? const <String, dynamic>{};
          return SingleChildScrollView(
            padding: EdgeInsets.all(compact ? AppSpacing.md : AppSpacing.xxl),
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 900),
                child: Directionality(
                  textDirection: ar ? TextDirection.rtl : TextDirection.ltr,
                  child: Container(
                    color: AppColors.surface,
                    padding: const EdgeInsets.all(32),
                    child: _document(invoice, ar),
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
  }

  Widget _document(Json invoice, bool ar) {
    final itemized = text(invoice, 'pricingMode') == 'ITEMIZED';
    // «إجمالي فقط» hides every item price. The switch is the invoice's own
    // showItemPrices, not the pricing mode: an itemized invoice may still be
    // printed with no price on any line, exactly as the printed page does it.
    final showMoney = itemized && invoice['showItemPrices'] == true;
    final note = (invoice['notes'] as String? ?? '').trim();
    final lines = (invoice['lines'] as List? ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
    final returns = (invoice['returns'] as List? ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();

    // The document's own family, so a line drawn from raw spans (the meta row)
    // prints in the same font as the rest of the page instead of falling back to
    // whatever the platform picks.
    final family = Theme.of(context).textTheme.bodyMedium?.fontFamily;
    TextStyle head = TextStyle(fontWeight: FontWeight.w700, fontSize: 18, fontFamily: family);
    TextStyle label = TextStyle(color: AppColors.textSecondary, fontSize: 12, fontFamily: family);
    TextStyle cell = TextStyle(fontSize: 13, fontFamily: family);

    // A row of two plain texts rather than one raw span: the document prints in
    // the program's own font, and a raw span falls back to the platform's.
    Widget meta(String name, String value) => Padding(
          padding: const EdgeInsets.only(left: 24, bottom: 4),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text('$name: ', style: label),
              Text(value, style: cell.copyWith(fontWeight: FontWeight.w600)),
            ],
          ),
        );

    Widget totalRow(String name, String value, {bool strong = false}) => Padding(
          padding: const EdgeInsets.symmetric(vertical: 3),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Text(
                  name,
                  style: TextStyle(fontWeight: strong ? FontWeight.w700 : FontWeight.w400, fontSize: 13),
                ),
              ),
              const SizedBox(width: 12),
              Text(value, style: TextStyle(fontWeight: strong ? FontWeight.w700 : FontWeight.w600, fontSize: 13)),
            ],
          ),
        );

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(ar ? 'فاتورة توريد وتركيب' : 'Supply and installation invoice', style: head),
        const SizedBox(height: 12),
        Wrap(
          spacing: 24,
          runSpacing: 4,
          children: [
            meta(ar ? 'رقم الفاتورة' : 'Invoice number', text(invoice, 'invoiceNumber')),
            meta(ar ? 'التاريخ' : 'Date', text(invoice, 'invoiceDate')),
            meta(ar ? 'العقد' : 'Contract', '${text(invoice, 'contractCode')} - ${text(invoice, 'titleAr')}'),
            meta(ar ? 'العميل' : 'Customer', text(invoice, 'customerName')),
          ],
        ),
        const SizedBox(height: 16),
        Table(
          border: TableBorder.all(color: AppColors.border),
          columnWidths: {
            0: const FixedColumnWidth(36),
            1: const FlexColumnWidth(3),
            2: const FixedColumnWidth(70),
            3: const FixedColumnWidth(70),
            if (showMoney) 4: const FixedColumnWidth(90),
            if (showMoney) 5: const FixedColumnWidth(100),
          },
          children: [
            TableRow(
              decoration: BoxDecoration(color: AppColors.surfaceSunken),
              children: [
                _th('#', cell),
                _th(ar ? 'البند' : 'Item', cell),
                _th(ar ? 'الكمية' : 'Quantity', cell, end: true),
                _th(ar ? 'الوحدة' : 'Unit', cell),
                if (showMoney) _th(ar ? 'السعر' : 'Price', cell, end: true),
                if (showMoney) _th(ar ? 'الإجمالي' : 'Total', cell, end: true),
              ],
            ),
            for (final line in lines)
              TableRow(
                children: [
                  _td(text(line, 'lineNumber'), cell),
                  _td(text(line, 'description', fallback: text(line, 'itemName')), cell),
                  _td(_qty(text(line, 'quantity')), cell, end: true),
                  _td(text(line, 'unitName'), cell),
                  if (showMoney) _td(text(line, 'unitPrice'), cell, end: true),
                  if (showMoney) _td(text(line, 'lineTotal'), cell, end: true),
                ],
              ),
          ],
        ),
        const SizedBox(height: 12),
        Align(
          alignment: AlignmentDirectional.centerEnd,
          child: SizedBox(
            width: 320,
            child: Column(
              children: [
                if (!itemized)
                  totalRow(ar ? 'إجمالي أعمال التوريد والتركيب' : 'Total supply and installation work', text(invoice, 'subTotal'), strong: true)
                else
                  totalRow(ar ? 'الإجمالي قبل الضريبة' : 'Subtotal', text(invoice, 'subTotal')),
                if (text(invoice, 'discountAmount') != '0.00' && text(invoice, 'discountAmount').isNotEmpty)
                  totalRow(ar ? 'الخصم' : 'Discount', text(invoice, 'discountAmount')),
                totalRow(ar ? 'ضريبة القيمة المضافة' : 'VAT', text(invoice, 'taxAmount')),
                const Divider(),
                totalRow(ar ? 'الإجمالي' : 'Total', text(invoice, 'totalAmount'), strong: true),
              ],
            ),
          ),
        ),
        if (text(invoice, 'status') == 'DRAFT')
          Padding(
            padding: const EdgeInsets.only(top: 16),
            child: Text(
              ar ? 'مسودة - لم تُرحّل' : 'Draft - not posted',
              style: TextStyle(color: AppColors.error, fontWeight: FontWeight.w700),
            ),
          ),
        if (note.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(ar ? 'ملاحظات' : 'Notes', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
                const SizedBox(height: 4),
                Text(note, style: cell),
              ],
            ),
          ),
        if (returns.isNotEmpty) ...[
          const SizedBox(height: 16),
          Text(ar ? 'المردودات على الفاتورة' : 'Returns on this invoice', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
          for (final row in returns)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                '${text(row, 'returnNumber')} · ${text(row, 'returnDate')} · ${text(row, 'total')}',
                style: cell,
              ),
            ),
        ],
      ],
    );
  }

  String _qty(String value) {
    final parsed = double.tryParse(value);
    if (parsed == null) return value;
    return parsed == parsed.roundToDouble() ? parsed.toStringAsFixed(0) : parsed.toStringAsFixed(2);
  }

  Widget _th(String value, TextStyle style, {bool end = false}) => Padding(
        padding: const EdgeInsets.all(8),
        child: Text(value, textAlign: end ? TextAlign.end : TextAlign.start, style: style.copyWith(fontWeight: FontWeight.w700)),
      );

  Widget _td(String value, TextStyle style, {bool end = false}) => Padding(
        padding: const EdgeInsets.all(8),
        child: Text(value, textAlign: end ? TextAlign.end : TextAlign.start, style: style),
      );
}
