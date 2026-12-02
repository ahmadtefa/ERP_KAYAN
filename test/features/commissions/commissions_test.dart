import 'package:erp_kayan/features/commissions/presentation/commissions_screen.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('a percentage reads back the way it was typed', () {
    expect(percentText(62), '62%');
    expect(percentText(0.5), '0.5%');
    expect(percentText(1.25), '1.25%');
    expect(percentText(100), '100%');
    expect(percentText('2.5000'), '2.5%');
    expect(percentText(null), '—');
    expect(percentText('abc'), '—');
  });

  test('an achievement above the target still reads as a percentage', () {
    expect(percentText(140), '140%');
  });
}
