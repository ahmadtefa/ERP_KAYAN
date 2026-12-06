import 'package:decimal/decimal.dart';
import 'package:erp_kayan/app/theme/design_tokens.dart';
import 'package:erp_kayan/pos/pos_catalog.dart';
import 'package:erp_kayan/pos/pos_format.dart';
import 'package:erp_kayan/pos/screens/pos_cashier_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// The four screen rules, proved on the till itself:
///
///  * the item name is the widest column and wraps instead of being cut;
///  * the add bar sits under the table, never scrolls, adds on Enter and on the
///    button, and the cursor comes back to the box;
///  * rows alternate, the selected row has its own colour, and the dark theme
///    has its own pair of both.
const _longName =
    'شاي معلب فاخر بالحبهان عبوة 250 جرام من انتاج شركة النور للتوزيع والتجارة';

void main() {
  final catalog = PosCatalog(<PosItem>[
    PosItem(
      id: 'tea',
      code: 'T1',
      barcode: '6221034500011',
      nameAr: 'شاي',
      price: Decimal.parse('45'),
    ),
    PosItem(
      id: 'long',
      code: 'T2',
      barcode: '6221034500022',
      nameAr: _longName,
      price: Decimal.parse('250'),
    ),
    PosItem(
      id: 'sugar',
      code: 'S1',
      barcode: '6221034500033',
      nameAr: 'سكر 1 كجم',
      price: Decimal.parse('30'),
    ),
  ]);

  Future<void> open(WidgetTester tester, {int pending = 0}) async {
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
          clock: () => DateTime(2026, 12, 6, 9),
          pendingCount: () => pending,
          onSale: (_) async {},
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

  group('the item name', () {
    testWidgets('wraps onto more lines instead of being cut', (tester) async {
      await open(tester);
      await scan(tester, 'T2');

      final name = find.text(_longName);
      expect(name, findsOneWidget);
      final widget = tester.widget<Text>(name);
      expect(
        widget.overflow,
        isNot(TextOverflow.ellipsis),
        reason: 'no name is ever cut with a row of dots',
      );
      expect(widget.maxLines, isNull);
      // Two lines at least: the whole name is on screen.
      expect(tester.getSize(name).height, greaterThan(30));
    });

    testWidgets('the name column is the widest one on the row', (tester) async {
      await open(tester);
      await scan(tester, 'T2');
      final nameWidth = tester.getSize(find.text(_longName)).width;
      // The quantity cell is a fixed 200 wide; the name gets more than that.
      expect(nameWidth, greaterThan(200));
    });
  });

  group('the add bar', () {
    testWidgets('stays put while the invoice scrolls, and Enter adds', (
      tester,
    ) async {
      await open(tester);
      for (final code in ['T1', 'T2', 'S1', 'T1', 'T2', 'S1', 'T1', 'T2']) {
        await scan(tester, code);
      }
      final box = find.byKey(const Key('scan'));
      final before = tester.getRect(box);

      await tester.drag(find.byKey(const Key('lines')), const Offset(0, -400));
      await tester.pumpAndSettle();
      expect(
        tester.getRect(box),
        before,
        reason: 'the bar is pinned under the table',
      );

      // Enter adds and the box is ready for the next item.
      await tester.enterText(box, 'T1');
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
      final editable = find.descendant(
        of: box,
        matching: find.byType(EditableText),
      );
      expect(tester.widget<EditableText>(editable).controller.text, isEmpty);
      expect(tester.widget<EditableText>(editable).focusNode.hasFocus, isTrue);
    });

    testWidgets('the button adds the same way Enter does', (tester) async {
      await open(tester);
      await tester.enterText(find.byKey(const Key('scan')), 'سكر');
      await tester.tap(find.byKey(const Key('addItem')));
      await tester.pumpAndSettle();
      expect(find.text('سكر 1 كجم'), findsWidgets);
      expect(
        tester.getSize(find.byKey(const Key('addItem'))).height,
        greaterThanOrEqualTo(56),
        reason: 'the add button is at least 56 high',
      );
    });

    testWidgets('an empty Enter adds nothing and says nothing', (tester) async {
      await open(tester);
      await tester.enterText(find.byKey(const Key('scan')), '   ');
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
      expect(find.text('الفاتورة فاضية'), findsOneWidget);
      expect(find.byKey(const Key('results')), findsNothing);
    });
  });

  group('row colours', () {
    /// The colour of the row that carries [itemId], read from the one
    /// container that paints it.
    Color? rowColour(WidgetTester tester, String itemId) {
      final container = tester.widget<Container>(
        find
            .descendant(
              of: find.byKey(Key('line-$itemId')),
              matching: find.byType(Container),
            )
            .first,
      );
      return container.color ?? (container.decoration as BoxDecoration?)?.color;
    }

    testWidgets('alternate, and the tapped line takes the selected colour', (
      tester,
    ) async {
      await open(tester);
      await scan(tester, 'T1');
      await scan(tester, 'S1');
      await scan(tester, 'T2');

      expect(rowColour(tester, 'tea'), isNull);
      expect(rowColour(tester, 'sugar'), AppColors.rowStripe);
      expect(rowColour(tester, 'long'), isNull);

      // A tap on the row itself, not on its quantity buttons.
      await tester.tap(find.text('سكر 1 كجم').first);
      await tester.pumpAndSettle();
      expect(rowColour(tester, 'sugar'), AppColors.rowSelected);
      expect(rowColour(tester, 'tea'), isNull);
      expect(rowColour(tester, 'long'), isNull);
    });

    testWidgets('the dark theme has its own stripe and selected colour', (
      tester,
    ) async {
      await open(tester);
      await scan(tester, 'T1');
      await scan(tester, 'S1');
      await tester.tap(find.byKey(const Key('themeToggle')));
      await tester.pumpAndSettle();

      expect(rowColour(tester, 'tea'), isNull);
      expect(rowColour(tester, 'sugar'), AppColors.darkRowStripe);

      await tester.tap(find.text('سكر 1 كجم').first);
      await tester.pumpAndSettle();
      expect(rowColour(tester, 'sugar'), AppColors.darkRowSelected);
      // The invoice itself does not change when the theme does.
      expect(
        tester.widget<Text>(find.byKey(const Key('total'))).data,
        posMoney(Decimal.parse('75')),
      );
    });
  });

  group('the waiting line', () {
    Future<String> status(WidgetTester tester, int pending) async {
      await open(tester, pending: pending);
      return tester.widget<Text>(find.byKey(const Key('status'))).data!;
    }

    testWidgets('counts the waiting sales in the approved forms', (
      tester,
    ) async {
      expect(await status(tester, 1), contains('فيه فاتورة واحدة مستنية الترحيل'));
      expect(await status(tester, 2), contains('فيه فاتورتين مستنية الترحيل'));
      expect(await status(tester, 5), contains('فيه 5 فواتير مستنية الترحيل'));
      expect(await status(tester, 12), contains('فيه 12 فاتورة مستنية الترحيل'));
    });

    testWidgets('says nothing about waiting when there is none', (tester) async {
      expect(await status(tester, 0), isNot(contains('فيه')));
    });

    testWidgets('the clear button says تفريغ, not مسح', (tester) async {
      await open(tester);
      expect(find.text('تفريغ'), findsOneWidget);
      expect(find.text('مسح الكل'), findsNothing);
    });
  });
}
