import 'package:decimal/decimal.dart';
import 'package:flutter/material.dart';

import '../cash_tender.dart';
import '../pos_format.dart';

/// How one sale was paid.
class PosPayment {
  PosPayment({
    required this.cash,
    required this.card,
    required this.change,
    Decimal? credit,
    this.phone = '',
  }) : credit = credit ?? Decimal.zero;

  /// The cash that stays in the drawer (never more than the total).
  final Decimal cash;

  /// What went through the card machine.
  final Decimal card;

  /// What the customer still owes on the sale. It is rung here, saved on the
  /// till and sent with the sale; the customer's credit limit is checked on the
  /// server when the sale syncs, which is the only place that sees every till.
  final Decimal credit;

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
  final TextEditingController _credit = TextEditingController();

  @override
  void initState() {
    super.initState();
    _cash.selection = TextSelection(baseOffset: 0, extentOffset: _cash.text.length);
  }

  @override
  void dispose() {
    _cash.dispose();
    _credit.dispose();
    _phone.dispose();
    super.dispose();
  }

  void _set(String text) {
    setState(() {
      _cash.text = text;
      _cash.selection = TextSelection.collapsed(offset: text.length);
    });
  }

  /// The credit the cashier typed, or null when the field does not hold a
  /// number. An empty field is no credit at all.
  Decimal? get _creditTyped {
    final text = _credit.text.trim();
    if (text.isEmpty) return Decimal.zero;
    return CashTender.parse(text);
  }

  void _confirm() {
    final kept = _tender.cashKept(_cash.text);
    final credit = _creditTyped;
    if (kept == null || credit == null) return;
    final card = widget.total - kept - credit;
    if (card < Decimal.zero) return;
    Navigator.pop(
      context,
      PosPayment(
        cash: kept,
        card: card,
        credit: credit,
        change: _tender.change(_cash.text) ?? Decimal.zero,
        phone: _phone.text.trim(),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final change = _tender.change(_cash.text);
    final typed = CashTender.parse(_cash.text);
    final kept = _tender.cashKept(_cash.text);
    final credit = _creditTyped;
    final phone = _phone.text.trim();
    // A credit sale needs a customer on the sale: the amount stays open on their
    // account, and a walk-in sale has no account to keep it on.
    final creditNeedsPhone = credit != null && credit > Decimal.zero && phone.isEmpty;
    final creditTooBig = credit != null && kept != null && kept + credit > widget.total;
    final creditWithChange = credit != null && credit > Decimal.zero && change != null;
    final card = (kept == null || credit == null) ? null : widget.total - kept - credit;
    final canConfirm = typed != null &&
        credit != null &&
        card != null &&
        card >= Decimal.zero &&
        !creditNeedsPhone &&
        !creditTooBig &&
        !creditWithChange;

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

    final creditLine = credit == null || credit <= Decimal.zero
        ? const SizedBox.shrink()
        : Text(
            'آجل على حساب العميل: ${posMoney(credit)}',
            key: const Key('creditValue'),
            style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold, color: _amber),
          );
    final creditProblem = creditNeedsPhone
        ? const Text(
            'البيع الآجل محتاج عميل مسجل برقم تليفون.',
            key: Key('creditNeedsPhone'),
            style: TextStyle(color: Colors.red),
          )
        : creditTooBig
            ? const Text(
                'الآجل أكبر من الباقي بعد الكاش.',
                key: Key('creditTooBig'),
                style: TextStyle(color: Colors.red),
              )
            : creditWithChange
                ? const Text(
                    'مفيش باقي للعميل ومعاه آجل في نفس الوقت.',
                    key: Key('creditWithChange'),
                    style: TextStyle(color: Colors.red),
                  )
                : const SizedBox.shrink();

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
            TextField(
              key: const Key('creditField'),
              controller: _credit,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              decoration: const InputDecoration(
                labelText: 'آجل على حساب العميل (اختياري)',
                helperText: 'يتسجل على حساب العميل، وحد الائتمان بيتراجع على السيرفر وقت المزامنة.',
              ),
              onChanged: (_) => setState(() {}),
              onSubmitted: (_) {
                if (canConfirm) _confirm();
              },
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
              // Typing the phone is what turns a credit sale from refused into
              // allowed, so the confirm button has to follow the field.
              onChanged: (_) => setState(() {}),
              onSubmitted: (_) {
                if (typed != null) _confirm();
              },
            ),
            const SizedBox(height: 16),
            result,
            creditLine,
            creditProblem,
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('إلغاء')),
        FilledButton(
          key: const Key('confirmPay'),
          onPressed: canConfirm ? _confirm : null,
          child: const Text('تأكيد الدفع'),
        ),
      ],
    );
  }
}
