import 'package:decimal/decimal.dart';
import 'package:erp_kayan/pos/cash_tender.dart';
import 'package:flutter_test/flutter_test.dart';

/// The cashier types what the customer handed over; the change is what comes
/// back. A wrong change is money out of the till, so each rule is pinned.
void main() {
  final tender = CashTender(Decimal.parse('287.50'));

  test('typing 300 gives 12.50 change', () {
    expect(tender.change('300'), Decimal.parse('12.50'));
    expect(tender.isEnough('300'), isTrue);
  });

  test('the exact amount gives zero change', () {
    expect(tender.change('287.5'), Decimal.zero);
    expect(tender.isEnough('287.50'), isTrue);
  });

  test('short cash has no change and the rest goes on the card', () {
    expect(tender.change('200'), isNull);
    expect(tender.isEnough('200'), isFalse);
    expect(tender.cardRemainder('200'), Decimal.parse('87.50'));
    expect(tender.cashKept('200'), Decimal.parse('200'));
    expect(tender.cardRemainder('300'), isNull);
  });

  test('zero cash means the whole total is card', () {
    expect(tender.cardRemainder('0'), Decimal.parse('287.50'));
    expect(tender.cashKept('0'), Decimal.zero);
  });

  test('cash kept in the drawer never exceeds the total', () {
    expect(tender.cashKept('300'), Decimal.parse('287.50'));
    expect(tender.cashKept(''), isNull);
  });

  test('Arabic digits and the Arabic decimal mark are read', () {
    expect(CashTender.parse('٣٠٠'), Decimal.parse('300'));
    expect(CashTender.parse('٢٨٧٫٥'), Decimal.parse('287.5'));
    expect(tender.change('٣٠٠'), Decimal.parse('12.50'));
  });

  test('a comma before one or two digits is a decimal mark, otherwise a thousands mark', () {
    expect(CashTender.parse('287,5'), Decimal.parse('287.5'));
    expect(CashTender.parse('1,000'), Decimal.parse('1000'));
    expect(CashTender.parse('1,250.5'), Decimal.parse('1250.5'));
    expect(CashTender.parse('١٬٠٠٠'), Decimal.parse('1000'));
    expect(CashTender.parse('.5'), Decimal.parse('0.5'));
    expect(CashTender.parse(' 3 0 0 '), Decimal.parse('300'));
  });

  test('empty, lone dot, two dots and letters give nothing, not a wrong change', () {
    expect(CashTender.parse(''), isNull);
    expect(CashTender.parse('.'), isNull);
    expect(CashTender.parse('1.2.3'), isNull);
    expect(CashTender.parse('abc'), isNull);
    expect(tender.change(''), isNull);
    expect(tender.isEnough(''), isFalse);
  });

  test('shortcuts are the exact amount then 200, 300, 500', () {
    expect(tender.shortcuts(), ['287.5', '200', '300', '500']);
    expect(tender.change(tender.shortcuts()[0]), Decimal.zero);
    expect(tender.change(tender.shortcuts()[2]), Decimal.parse('12.5'));
  });
}
