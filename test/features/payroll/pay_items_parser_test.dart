import 'package:flutter_test/flutter_test.dart';
import 'package:erp_kayan/features/payroll/presentation/payroll_screen.dart';

void main() {
  test('a thousands comma inside the amount is not a new cell', () {
    final items = parsePayItems('ALLOWANCE', 'بدل انتقال, 1,500');
    expect(items, isNotNull);
    expect(items!.single['amount'], '1500');
    expect(items.single['subjectToSI'], isTrue);
  });

  test('flags after the amount still work', () {
    final items = parsePayItems('DEDUCTION', 'نقابة, 50, 0, 1');
    expect(items!.single['amount'], '50');
    expect(items.single['subjectToSI'], isFalse);
    expect(items.single['subjectToTax'], isTrue);
  });

  test('anything that is not a plain number is refused', () {
    expect(parsePayItems('ALLOWANCE', 'بدل, 1e2'), isNull);
    expect(parsePayItems('ALLOWANCE', 'بدل, -5'), isNull);
    expect(parsePayItems('ALLOWANCE', 'بدل, 1.23456'), isNull);
  });

  test('brackets accept a thousands comma and an open last bracket', () {
    final b = parseBrackets('0, 40,000, 0\n40000, , 10');
    expect(b, isNotNull);
    expect(b![0]['to'], '40000');
    expect(b[1]['to'], isNull);
  });

  test('several thousands groups and stray spaces', () {
    expect(parsePayItems('ALLOWANCE', 'بدل, 1,500,000')!.single['amount'], '1500000');
    expect(parsePayItems('ALLOWANCE', 'بدل, 12,345.50, 0, 1')!.single['amount'], '12345.50');
    // "1, 500" is two cells (amount 1, flag 500): refused, never saved as 1.
    expect(parsePayItems('ALLOWANCE', 'بدل, 1, 500'), isNull);
  });

  test('compact brackets with three plain cells are kept as typed', () {
    final b = parseBrackets('0,100,0');
    expect(b![0]['to'], '100');
  });

  test('a closing figure not above the opening one is refused', () {
    expect(parseBrackets('10,000,25'), isNull);
    expect(parseBrackets('100, 100, 5'), isNull);
    expect(parseBrackets('100, , 5'), isNotNull);
  });
}
