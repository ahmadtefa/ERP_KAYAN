import 'package:erp_kayan/core/text/western_digits.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('Arabic-Indic digits and the Arabic decimal mark become Western digits', () {
    expect(westernDigits('١٢٫٥'), '12.5');
    expect(westernDigits('۱۲۳'), '123');
    expect(westernDigits('١٬٠٠٠'), '1000');
    expect(westernDigits('7.25'), '7.25');
  });

  test('a decimal comma is read as the decimal mark only when no dot is present', () {
    expect(numberText('١٢,٥'), '12.5');
    expect(numberText('1,000.5'), '1,000.5');
  });

  test('the formatter converts what is typed or pasted', () {
    const formatter = WesternDigitsFormatter();
    final result = formatter.formatEditUpdate(
      TextEditingValue.empty,
      const TextEditingValue(text: '٣٫٥'),
    );
    expect(result.text, '3.5');
  });
}
