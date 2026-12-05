import 'package:decimal/decimal.dart';
import 'package:flutter/material.dart';

import '../cash_tender.dart';
import '../pos_format.dart';

/// How one sale was paid.
class PosPayment {
  const PosPayment({required this.cash, required this.card, required this.change, this.phone = ''});

  /// The cash that stays in the drawer (never more than the total).
  final Decimal cash;

  /// What went through the card machine.
  final Decimal card;

  /// The change handed back to the customer.
  final Decimal change;

  /// The customer's phone number, or empty for the walk-in customer.
  final String phone;
}

/// The payment window, built from the Almarwa Lite one: the cursor is in the
/// cash field, which starts with the total selected; the change shows as the
/// cashier types; the quick buttons only fill the same field; cash below the
/// total puts the rest on the card; the card button puts all of it there.
class PosPayDialog extends StatefulWidget {
  const PosPayDialog({super.key, required this.total});

  final Decimal total;

  @override
  State<PosPayDialog> createState() => _PosPayDialogState();
}

class _PosPayDialogState extends State<PosPayDialog> {
  static const Color _green = Color(0xFF1B7F3B);
  static const Color _amber = Color(0xFFB26A00);

  late final CashTender _tender = CashTender(widget.total);
  final TextEditingController _phone = TextEditingController();
  late final TextEditingController _cash = TextEditingController(text: widget.total.toString());

  @override
  void initState() {
    super.initState();
    _cash.selection = TextSelection(baseOffset: 0, extentOffset: _cash.text.length);
  }

  @override
  void dispose() {
    _cash.dispose();
    _phone.dispose();
    super.dispose();
  }

  void _set(String text) {
    setState(() {
      _cash.text = text;
      _cash.selection = TextSelection.collapsed(offset: text.length);
    });
  }

  void _confirm() {
    final kept = _tender.cashKept(_cash.text);
    if (kept == null) return;
    Navigator.pop(
      context,
      PosPayment(
        cash: kept,
        card: _tender.cardRemainder(_cash.text) ?? Decimal.zero,
        change: _tender.change(_cash.text) ?? Decimal.zero,
        phone: _phone.text.trim(),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final change = _tender.change(_cash.text);
    final card = _tender.cardRemainder(_cash.text);
    final typed = CashTender.parse(_cash.text);

    Widget result;
    if (typed == null) {
      result = const Text(
        'اكتب المبلغ بالأرقام فقط مثل 150 أو 150.50. وللكارت اكتب 0.',
        key: Key('payHint'),
        style: TextStyle(color: Colors.red),
      );
    } else if (change != null) {
      result = Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('الباقي للعميل'),
          Text(
            posMoney(change),
            key: const Key('changeValue'),
            style: const TextStyle(fontSize: 38, fontWeight: FontWeight.bold, color: _green),
          ),
        ],
      );
    } else {
      result = Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('الباقي يتحاسب كارت (ماكينة ATM)'),
          Text(
            posMoney(card ?? widget.total),
            key: const Key('cardValue'),
            style: const TextStyle(fontSize: 38, fontWeight: FontWeight.bold, color: _amber),
          ),
          const Text(
            'يتسجل على حساب البنك المنفصل، والكاش على الخزينة.',
            style: TextStyle(fontSize: 13, color: Color(0xFF6B7280)),
          ),
        ],
      );
    }

    return AlertDialog(
      scrollable: true,
      title: Text('الإجمالي ${posMoney(widget.total)}', key: const Key('payTitle')),
      content: SizedBox(
        width: 400,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            TextField(
              key: const Key('cashField'),
              controller: _cash,
              autofocus: true,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              style: const TextStyle(fontSize: 30),
              decoration: const InputDecoration(labelText: 'المدفوع نقدًا'),
              onChanged: (_) => setState(() {}),
              onSubmitted: (_) => _confirm(),
            ),
            const SizedBox(height: 14),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                ActionChip(
                  key: const Key('chip-exact'),
                  label: const Text('المبلغ بالضبط'),
                  onPressed: () => _set(widget.total.toString()),
                ),
                for (final note in CashTender.shortcutNotes)
                  ActionChip(
                    key: Key('chip-$note'),
                    label: Text('$note'),
                    onPressed: () => _set('$note'),
                  ),
                ActionChip(
                  key: const Key('chip-card'),
                  avatar: const Icon(Icons.credit_card, size: 18),
                  label: const Text('كارت / ATM (كله)'),
                  onPressed: () => _set('0'),
                ),
              ],
            ),
            const SizedBox(height: 14),
            TextField(
              key: const Key('customerPhone'),
              controller: _phone,
              keyboardType: TextInputType.phone,
              decoration: const InputDecoration(
                labelText: 'رقم موبايل العميل (اختياري)',
                helperText: 'سيبه فاضي لو عميل نقدي.',
              ),
              onSubmitted: (_) {
                if (typed != null) _confirm();
              },
            ),
            const SizedBox(height: 16),
            result,
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('إلغاء')),
        FilledButton(
          key: const Key('confirmPay'),
          onPressed: typed == null ? null : _confirm,
          child: const Text('تأكيد الدفع'),
        ),
      ],
    );
  }
}
