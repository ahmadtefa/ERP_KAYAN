import 'package:erp_kayan/core/text/name_search.dart';
import 'package:flutter_test/flutter_test.dart';

/// The item list and the party list search the same three fields, so one
/// function answers both. It used to be copied into each screen.
void main() {
  final rows = <Map<String, dynamic>>[
    {'code': 'IT-001', 'nameEn': 'Sugar bag', 'nameAr': 'شيكارة سكر'},
    {'code': 'IT-002', 'nameEn': 'Rice', 'nameAr': 'أرز'},
    {'code': 'CU-010', 'nameEn': 'Ahmed Ali', 'nameAr': 'أحمد علي'},
  ];

  test('an empty query keeps every row', () {
    expect(filterByCodeAndName(rows, '').length, rows.length);
  });

  test('matches the code in any case', () {
    expect(filterByCodeAndName(rows, 'it-00').map((r) => r['code']), ['IT-001', 'IT-002']);
  });

  test('matches the English name in any case', () {
    expect(filterByCodeAndName(rows, 'RICE').map((r) => r['code']), ['IT-002']);
  });

  test('matches the Arabic name as typed', () {
    expect(filterByCodeAndName(rows, 'أرز').map((r) => r['code']), ['IT-002']);
  });

  test('answers nothing when nothing matches', () {
    expect(filterByCodeAndName(rows, 'zzz'), isEmpty);
  });
}
