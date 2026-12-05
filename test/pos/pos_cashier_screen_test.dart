import 'package:decimal/decimal.dart';
import 'package:erp_kayan/pos/pos_cart.dart';
import 'package:erp_kayan/pos/pos_catalog.dart';
import 'package:erp_kayan/pos/pos_format.dart';
import 'package:erp_kayan/pos/pos_models.dart';
import 'package:erp_kayan/pos/sale_queue.dart';
import 'package:erp_kayan/pos/screens/pos_cashier_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// The cashier screen, driven the way a cashier drives it: scan, pay, type
/// the amount, confirm. Money is checked in the sale that reaches the queue.
void main() {
  final catalog = PosCatalog(<PosItem>[
    PosItem(id: 'milk', code: 'M1', barcode: '6221034500011', nameAr: 'لبن كامل الدسم 1 لتر', price: Decimal.parse('42')),
    PosItem(id: 'rice', code: 'R1', barcode: '6221034500022', nameAr: 'أرز مصري 1 كجم', price: Decimal.parse('38.5')),
    PosItem(id: 'oil', code: 'O1', barcode: '6221034500033', nameAr: 'زيت عباد الشمس 1.8 لتر', price: Decimal.parse('105')),
    PosItem(id: 'sugar', code: 'S1', barcode: '6221034500044', nameAr: 'سكر أبيض 1 كجم', price: Decimal.parse('30')),
  ]);

  late List<PosSale> sales;
  late int pending;
  late bool saveFails;

  Future<void> open(WidgetTester tester, {Future<SyncOutcome> Function()? sync}) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(
        home: PosCashierScreen(
          catalog: catalog,
          deviceCode: 'POS-01',
          cashierName: 'محمود',
          clock: () => DateTime(2026, 12, 5, 10, 30),
          sync: sync,
          pendingCount: () => pending,
          onSale: (sale) async {
            if (saveFails) throw StateError('disk full');
            sales.add(sale);
            pending++;
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> scan(WidgetTester tester, String code) async {
    await tester.enterText(find.byKey(const Key('scan')), code);
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
  }

  /// Rings the invoice of the design picture: 2 milk, 1 rice, 1 oil, 2 sugar = 287.50.
  Future<void> ringDesignInvoice(WidgetTester tester) async {
    await scan(tester, '6221034500011');
    await scan(tester, '6221034500011');
    await scan(tester, '6221034500022');
    await scan(tester, '6221034500033');
    await scan(tester, '6221034500044');
    await scan(tester, '6221034500044');
  }

  String totalText(WidgetTester tester) => tester.widget<Text>(find.byKey(const Key('total'))).data!;

  setUp(() {
    sales = <PosSale>[];
    pending = 0;
    saveFails = false;
  });

  testWidgets('scanning adds lines, the same item raises its quantity, the total follows', (tester) async {
    await open(tester);
    expect(totalText(tester), '0.00');
    await ringDesignInvoice(tester);
    expect(totalText(tester), '287.50');
    expect(find.text('2'), findsWidgets);
    expect(tester.widget<Text>(find.byKey(const Key('qty-milk'))).data, '2');
    expect(tester.widget<Text>(find.byKey(const Key('qty-rice'))).data, '1');
  });

  testWidgets('the plus and minus buttons change the quantity and the total', (tester) async {
    await open(tester);
    await scan(tester, '6221034500022');
    await tester.tap(find.byKey(const Key('plus-rice')));
    await tester.pumpAndSettle();
    expect(totalText(tester), '77.00');
    await tester.tap(find.byKey(const Key('minus-rice')));
    await tester.tap(find.byKey(const Key('minus-rice')));
    await tester.pumpAndSettle();
    expect(totalText(tester), '0.00');
    expect(find.byKey(const Key('qty-rice')), findsNothing);
  });

  testWidgets('typing a name shows matches and tapping one adds it', (tester) async {
    await open(tester);
    await tester.enterText(find.byKey(const Key('scan')), 'سكر');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('result-sugar')), findsOneWidget);
    await tester.tap(find.byKey(const Key('result-sugar')));
    await tester.pumpAndSettle();
    expect(totalText(tester), '30.00');
  });

  testWidgets('pay opens with the cursor in the cash field and the total selected', (tester) async {
    await open(tester);
    await ringDesignInvoice(tester);
    await tester.tap(find.byKey(const Key('payBtn')));
    await tester.pumpAndSettle();
    final field = tester.widget<TextField>(find.byKey(const Key('cashField')));
    expect(field.controller!.text, '287.5');
    expect(field.controller!.selection, const TextSelection(baseOffset: 0, extentOffset: 5));
    final editable = tester.widget<EditableText>(
      find.descendant(of: find.byKey(const Key('cashField')), matching: find.byType(EditableText)),
    );
    expect(editable.focusNode.hasFocus, isTrue);
  });

  testWidgets('the phone field is optional: empty books no phone, a typed number travels with the sale', (tester) async {
    await open(tester);
    await ringDesignInvoice(tester);
    await tester.tap(find.byKey(const Key('payBtn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('customerPhone')), findsOneWidget);
    await tester.tap(find.byKey(const Key('confirmPay')));
    await tester.pumpAndSettle();
    expect(sales.single.customerPhone, isNull);
    expect(sales.single.toRequest().containsKey('customerPhone'), isFalse);
    await tester.tap(find.byKey(const Key('saleDone')));
    await tester.pumpAndSettle();

    await ringDesignInvoice(tester);
    await tester.tap(find.byKey(const Key('payBtn')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('customerPhone')), ' 01001234567 ');
    await tester.tap(find.byKey(const Key('confirmPay')));
    await tester.pumpAndSettle();
    expect(sales, hasLength(2));
    expect(sales.last.customerPhone, '01001234567');
    expect(sales.last.toRequest()['customerPhone'], '01001234567');
  });

  testWidgets('typing 300 shows 12.50 change at once, confirm books cash 287.50 and no card', (tester) async {
    await open(tester);
    await ringDesignInvoice(tester);
    await tester.tap(find.byKey(const Key('payBtn')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('cashField')), '300');
    await tester.pump();
    expect(tester.widget<Text>(find.byKey(const Key('changeValue'))).data, '12.50');
    await tester.tap(find.byKey(const Key('confirmPay')));
    await tester.pumpAndSettle();
    expect(sales, hasLength(1));
    expect(sales.single.cashAmount, '287.5');
    expect(sales.single.cardAmount, '0');
    expect(sales.single.total, Decimal.parse('287.5'));
    expect(sales.single.lines, hasLength(4));
    expect(sales.single.receiptNumber, 'POS-01-000001');
    expect(sales.single.invoiceDate, '2026-12-05');
    expect(tester.widget<Text>(find.byKey(const Key('doneChange'))).data, '12.50');
    await tester.tap(find.byKey(const Key('saleDone')));
    await tester.pumpAndSettle();
    expect(totalText(tester), '0.00');
  });

  testWidgets('Enter in the cash field confirms the exact amount without typing', (tester) async {
    await open(tester);
    await ringDesignInvoice(tester);
    await tester.tap(find.byKey(const Key('payBtn')));
    await tester.pumpAndSettle();
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expect(sales, hasLength(1));
    expect(sales.single.cashAmount, '287.5');
  });

  testWidgets('the shortcut chips only fill the field', (tester) async {
    await open(tester);
    await ringDesignInvoice(tester);
    await tester.tap(find.byKey(const Key('payBtn')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('chip-300')));
    await tester.pump();
    expect(tester.widget<TextField>(find.byKey(const Key('cashField'))).controller!.text, '300');
    expect(tester.widget<Text>(find.byKey(const Key('changeValue'))).data, '12.50');
    await tester.tap(find.byKey(const Key('chip-exact')));
    await tester.pump();
    expect(tester.widget<TextField>(find.byKey(const Key('cashField'))).controller!.text, '287.5');
    expect(sales, isEmpty);
  });

  testWidgets('the card button puts the whole total on the card and no cash in the drawer', (tester) async {
    await open(tester);
    await ringDesignInvoice(tester);
    await tester.tap(find.byKey(const Key('payBtn')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('chip-card')));
    await tester.pump();
    expect(tester.widget<Text>(find.byKey(const Key('cardValue'))).data, '287.50');
    await tester.tap(find.byKey(const Key('confirmPay')));
    await tester.pumpAndSettle();
    expect(sales.single.cashAmount, '0');
    expect(sales.single.cardAmount, '287.5');
  });

  testWidgets('cash 100 against 287.50 splits: 100 cash and 187.50 card', (tester) async {
    await open(tester);
    await ringDesignInvoice(tester);
    await tester.tap(find.byKey(const Key('payBtn')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('cashField')), '100');
    await tester.pump();
    expect(tester.widget<Text>(find.byKey(const Key('cardValue'))).data, '187.50');
    await tester.tap(find.byKey(const Key('confirmPay')));
    await tester.pumpAndSettle();
    expect(sales.single.cashAmount, '100');
    expect(sales.single.cardAmount, '187.5');
    expect(Decimal.parse(sales.single.cashAmount!) + Decimal.parse(sales.single.cardAmount!), sales.single.total);
  });

  testWidgets('an unreadable amount cannot be confirmed', (tester) async {
    await open(tester);
    await ringDesignInvoice(tester);
    await tester.tap(find.byKey(const Key('payBtn')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('cashField')), 'abc');
    await tester.pump();
    expect(find.byKey(const Key('payHint')), findsOneWidget);
    expect(tester.widget<FilledButton>(find.byKey(const Key('confirmPay'))).onPressed, isNull);
  });

  testWidgets('if the sale cannot be saved it stays on the screen', (tester) async {
    saveFails = true;
    await open(tester);
    await ringDesignInvoice(tester);
    await tester.tap(find.byKey(const Key('payBtn')));
    await tester.pumpAndSettle();
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('saveFailed')), findsOneWidget);
    expect(totalText(tester), '287.50');
    expect(sales, isEmpty);
  });

  testWidgets('hold sets the invoice aside and resume brings it back', (tester) async {
    await open(tester);
    await scan(tester, '6221034500033');
    await tester.tap(find.byKey(const Key('holdBtn')));
    await tester.pumpAndSettle();
    expect(totalText(tester), '0.00');
    await tester.tap(find.byKey(const Key('resumeBtn')));
    await tester.pumpAndSettle();
    expect(totalText(tester), '105.00');
  });

  testWidgets('clear all asks first and empties the invoice', (tester) async {
    await open(tester);
    await scan(tester, '6221034500033');
    await tester.tap(find.byKey(const Key('clearBtn')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('clearConfirm')));
    await tester.pumpAndSettle();
    expect(totalText(tester), '0.00');
  });

  testWidgets('a failed sync shows the red bar and the pending count, a good one turns it green', (tester) async {
    var up = false;
    await open(
      tester,
      sync: () async => up
          ? const SyncOutcome(sent: 0, synced: 0, held: 0, refused: 0)
          : const SyncOutcome(sent: 0, synced: 0, held: 0, refused: 0, failure: 'no network'),
    );
    expect(find.byKey(const Key('offlineBar')), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const Key('status'))).data, startsWith('غير متصل'));
    up = true;
    await tester.tap(find.byKey(const Key('retryNow')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('offlineBar')), findsNothing);
    expect(tester.widget<Text>(find.byKey(const Key('status'))).data, startsWith('متصل'));
    // Leave the tree so the screen's repeating sync timer is cancelled.
    await tester.pumpWidget(const SizedBox());
  });

  test('money is shown with two decimals and thousands commas', () {
    expect(posMoney(Decimal.parse('287.5')), '287.50');
    expect(posMoney(Decimal.parse('1234567.891')), '1,234,567.89');
    expect(posMoney(Decimal.zero), '0.00');
    expect(posQuantity(Decimal.parse('2')), '2');
    expect(posQuantity(Decimal.parse('0.50')), '0.5');
  });

  test('the cart merges the same item and drops a line at zero', () {
    final cart = PosCart();
    final item = catalog.items.first;
    cart.add(item);
    cart.add(item);
    expect(cart.lines, hasLength(1));
    expect(cart.pieces, Decimal.parse('2'));
    expect(cart.total, Decimal.parse('84'));
    cart.setQuantity(item.id, Decimal.zero);
    expect(cart.isEmpty, isTrue);
  });
}
