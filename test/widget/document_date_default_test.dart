import 'package:erp_kayan/features/plugins/domain/plugin_screen.dart';
import 'package:erp_kayan/shared/utils/today.dart';
import 'package:erp_kayan/shared/widgets/form_sheet.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// The date a person records is today's date, until they say otherwise.
///
/// Ahmed's rule: a new document opens on today, so nobody has to type it and no
/// save is refused for an empty date - and a planned date, which is about the
/// future, keeps starting empty because a default there would be a wrong answer
/// waiting to be saved.
void main() {
  test('a blank date is blank, and today is the date the program stores', () {
    expect(isBlankDate(''), isTrue);
    expect(isBlankDate('   '), isTrue);
    expect(isBlankDate(null), isTrue);
    expect(isBlankDate('2026-12-24'), isFalse);

    final fixed = DateTime(2026, 3, 7);
    expect(isoToday(fixed), '2026-03-07');
    expect(isoToday(DateTime(2026, 11, 30)), '2026-11-30');
    // The program's own clock, which is the day the person is working in.
    expect(isoToday(), matches(RegExp(r'^\d{4}-\d{2}-\d{2}$')));
  });

  testWidgets('a new record opens on today when the field records something now', (tester) async {
    await tester.pumpWidget(
      wrapWithApp(
        child: Scaffold(
          body: Builder(
            builder: (context) => FilledButton(
              onPressed: () => showFormSheet(
                context,
                title: 'فاتورة',
                fields: const [
                  FieldSpec('voucherDate', 'تاريخ السند', kind: FieldKind.date, defaultToday: true),
                ],
                onSubmit: (values) async {},
              ),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    final field = tester.widget<TextFormField>(
      find.widgetWithText(TextFormField, 'تاريخ السند'),
    );
    expect(field.controller?.text, isoToday());
  });

  testWidgets('a planned date still starts empty', (tester) async {
    await tester.pumpWidget(
      wrapWithApp(
        child: Scaffold(
          body: Builder(
            builder: (context) => FilledButton(
              onPressed: () => showFormSheet(
                context,
                title: 'قسط',
                fields: const [
                  FieldSpec('firstDue', 'تاريخ أول قسط', kind: FieldKind.date),
                ],
                onSubmit: (values) async {},
              ),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    final field = tester.widget<TextFormField>(
      find.widgetWithText(TextFormField, 'تاريخ أول قسط'),
    );
    expect(field.controller?.text, isEmpty);
  });

  testWidgets('an existing record keeps its own date, not today', (tester) async {
    await tester.pumpWidget(
      wrapWithApp(
        child: Scaffold(
          body: Builder(
            builder: (context) => FilledButton(
              onPressed: () => showFormSheet(
                context,
                title: 'تعديل',
                initial: const {'voucherDate': '2026-01-02'},
                fields: const [
                  FieldSpec('voucherDate', 'تاريخ السند', kind: FieldKind.date, defaultToday: true),
                ],
                onSubmit: (values) async {},
              ),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    final field = tester.widget<TextFormField>(
      find.widgetWithText(TextFormField, 'تاريخ السند'),
    );
    expect(field.controller?.text, '2026-01-02');
  });

  group('an add-on date field', () {
    test('records today unless the add-on says it is about the future', () {
      final records = PluginField.fromJson(const {
        'key': 'orderDate',
        'labelAr': 'التاريخ',
        'type': 'date',
      });
      final planned = PluginField.fromJson(const {
        'key': 'expectedHarvestOn',
        'labelAr': 'الحصاد المتوقع',
        'type': 'date',
        'defaultToday': false,
      });
      expect(records.defaultToday, isTrue);
      expect(planned.defaultToday, isFalse);
    });

    test('the add-ons that ship with the program mark their planned dates', () {
      // The manifests are read in the backend's own test for their content;
      // here it is only the rule the shell applies.
      expect(
        PluginField.fromJson(const {'key': 'expiryDate', 'type': 'date', 'defaultToday': false})
            .defaultToday,
        isFalse,
      );
    });
  });
}
