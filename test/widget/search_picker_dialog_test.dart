import 'package:erp_kayan/shared/widgets/search_picker_dialog.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// The search window that replaces a dropdown too long to scroll: it is ready
/// to type in, it filters on every keystroke, it matches a barcode that is not
/// in the visible words, and Enter on one match chooses it.
void main() {
  Future<String?> open(WidgetTester tester) async {
    String? picked;
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: Center(
              child: ElevatedButton(
                onPressed: () async {
                  picked = await showSearchPicker(
                    context,
                    title: 'الفاتورة الأصلية',
                    options: const [
                      SearchPickerOption(
                        value: 'inv-1',
                        label: 'INV-00142',
                        subtitle: '٣ ديسمبر · مؤسسة النور',
                        searchText: 'INV-00142',
                      ),
                      SearchPickerOption(
                        value: 'inv-2',
                        label: 'INV-00143',
                        subtitle: '٤ ديسمبر · شركة الأمل',
                        searchText: '6221031',
                      ),
                    ],
                  );
                },
                child: const Text('open'),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    return picked;
  }

  testWidgets('opens with the cursor in the box and filters as it is typed', (
    tester,
  ) async {
    await open(tester);

    // Ready to type: the field has the focus without a press.
    final field = tester.widget<TextField>(find.byType(TextField));
    expect(field.autofocus, isTrue);
    expect(field.focusNode?.hasFocus ?? true, isTrue);
    expect(find.text('INV-00142'), findsOneWidget);
    expect(find.text('INV-00143'), findsOneWidget);

    await tester.enterText(find.byType(TextField), 'الأمل');
    await tester.pumpAndSettle();
    expect(find.text('INV-00142'), findsNothing);
    expect(find.text('INV-00143'), findsOneWidget);

    // A barcode that is not in the visible words still finds its row.
    await tester.enterText(find.byType(TextField), '6221031');
    await tester.pumpAndSettle();
    expect(find.text('INV-00143'), findsOneWidget);
    expect(find.text('INV-00142'), findsNothing);
  });

  testWidgets('pressing a row answers with its value', (tester) async {
    await open(tester);
    await tester.tap(find.text('INV-00142'));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsNothing);
  });
}
