import 'dart:io';

import 'package:decimal/decimal.dart';
import 'package:erp_kayan/pos/pos_models.dart';
import 'package:erp_kayan/pos/sale_queue.dart';
import 'package:erp_kayan/pos/screens/pos_pay_dialog.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// A sale on credit has to survive the two places it can quietly disappear:
/// the till's own file while the network is gone, and the payment window that
/// decides how much of the total the customer still owes.
void main() {
  PosSale sale({String? credit}) => PosSale(
        clientKey: 'POS-01-1',
        receiptNumber: 'R-1',
        invoiceDate: '2026-12-08',
        soldAt: '2026-12-08T10:00:00.000Z',
        lines: [
          PosLine(itemId: 'item-1', code: 'IT-1', nameAr: 'شاي', quantity: '2', unitPrice: '100.00'),
        ],
        cashAmount: '100.00',
        cardAmount: '50.00',
        creditAmount: credit,
      );

  test('the credit part is sent with the sale, and a paid sale sends none', () {
    expect(sale(credit: '50.00').toRequest()['creditAmount'], '50.00');
    expect(sale().toRequest().containsKey('creditAmount'), isFalse);
  });

  test('a credit sale keeps its credit after the till is closed and reopened', () async {
    final directory = await Directory.systemTemp.createTemp('kayan-pos-credit');
    addTearDown(() async {
      if (await directory.exists()) await directory.delete(recursive: true);
    });
    final file = File('${directory.path}/pos-queue.json');

    final queue = await SaleQueue.open(file);
    await queue.add(sale(credit: '50.00'));

    final reopened = await SaleQueue.open(file);
    expect(reopened.pending, hasLength(1));
    expect(reopened.pending.single.creditAmount, '50.00');
  });

  Future<PosPayment?> pay(
    WidgetTester tester, {
    required String cash,
    required String credit,
    String phone = '',
  }) async {
    PosPayment? result;
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              result = await showDialog<PosPayment>(
                context: context,
                builder: (_) => PosPayDialog(total: Decimal.parse('100')),
              );
            },
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('cashField')), cash);
    await tester.enterText(find.byKey(const Key('creditField')), credit);
    if (phone.isNotEmpty) {
      await tester.enterText(find.byKey(const Key('customerPhone')), phone);
    }
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('confirmPay')));
    await tester.pumpAndSettle();
    return result;
  }

  testWidgets('credit without a customer is refused before it can be rung', (tester) async {
    final payment = await pay(tester, cash: '40', credit: '60');
    expect(payment, isNull, reason: 'the sale must not be rung without a customer');
    expect(find.byKey(const Key('creditNeedsPhone')), findsOneWidget);
  });

  testWidgets('credit with a customer is rung with the rest left on their account', (tester) async {
    final payment = await pay(tester, cash: '40', credit: '60', phone: '01000000000');
    expect(payment, isNotNull);
    expect(payment!.cash, Decimal.parse('40'));
    expect(payment.card, Decimal.zero);
    expect(payment.credit, Decimal.parse('60'));
  });

  testWidgets('credit above what the cash leaves is refused', (tester) async {
    final payment = await pay(tester, cash: '90', credit: '20', phone: '01000000000');
    expect(payment, isNull);
    expect(find.byKey(const Key('creditTooBig')), findsOneWidget);
  });
}
