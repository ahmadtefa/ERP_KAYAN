import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/app.dart';
import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/storage/token_store.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:integration_test/integration_test.dart';

/// Photographs the way a person records an expense: the boxes screen, the
/// payment voucher being filled in, the expense account chosen by name, and the
/// voucher saved as a draft with the post that moves the money.
///
/// The shop asked how to add expenses, in pictures. A picture of a screen built
/// by hand would answer a different question, so this opens the installed
/// program's own screens and presses its own buttons.
///
///   flutter test integration_test/expense_screens_test.dart -d windows \
///     --dart-define=KAYAN_LIVE_API=http://127.0.0.1:PORT/api/v1 \
///     --dart-define=KAYAN_SHOT_DIR=C:\path\to\shots \
///     --dart-define=KAYAN_LOGIN_USER=admin --dart-define=KAYAN_LOGIN_PASSWORD=...
const _liveApi = String.fromEnvironment('KAYAN_LIVE_API');
const _shotDir = String.fromEnvironment('KAYAN_SHOT_DIR');
const _username = String.fromEnvironment('KAYAN_LOGIN_USER', defaultValue: 'admin');
const _password = String.fromEnvironment('KAYAN_LOGIN_PASSWORD', defaultValue: 'Admin@12345');

const _width = 1366.0;
const _height = 900.0;

Future<bool> _until(WidgetTester tester, bool Function() ready, {int seconds = 45}) async {
  for (var i = 0; i < seconds * 2; i++) {
    if (ready()) return true;
    await tester.pump(const Duration(milliseconds: 500));
  }
  return ready();
}

Future<void> _capture(WidgetTester tester, String name) async {
  final view = tester.binding.renderViews.first;
  final layer = view.debugLayer! as OffsetLayer;
  final image = await layer.toImage(Offset.zero & view.size);
  final data = await image.toByteData(format: ui.ImageByteFormat.png);
  final file = File('$_shotDir/$name.png');
  file.parent.createSync(recursive: true);
  file.writeAsBytesSync(data!.buffer.asUint8List());
  // ignore: avoid_print
  print('SHOT $name: ${file.path} at ${view.size.width.toInt()}x${view.size.height.toInt()}');
}

/// The first of these texts that is on screen, in either language.
Finder? _anyOf(List<String> labels) {
  for (final label in labels) {
    final finder = find.text(label);
    if (finder.evaluate().isNotEmpty) return finder;
  }
  return null;
}

Future<void> _tapText(WidgetTester tester, List<String> labels, {bool last = false}) async {
  final finder = _anyOf(labels);
  if (finder == null) {
    // ignore: avoid_print
    print('NOTE none of ${labels.join(" / ")} is on screen');
    return;
  }
  await tester.tap(last ? finder.last : finder.first);
  await tester.pumpAndSettle(const Duration(seconds: 1));
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('an expense is recorded on the program own screens, in pictures', (tester) async {
    if (_liveApi.isEmpty || _shotDir.isEmpty) {
      // ignore: avoid_print
      print('skipped: KAYAN_LIVE_API / KAYAN_SHOT_DIR were not given, so there is no program to photograph');
      return;
    }

    tester.view.physicalSize = const Size(_width, _height);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await TokenStore().clear();
    await TokenStore().clearRememberedLogin();

    await tester.pumpWidget(
      ProviderScope(
        overrides: [appConfigProvider.overrideWithValue(AppConfig.forLocalServer(_liveApi))],
        child: const ErpApp(),
      ),
    );
    await tester.pumpAndSettle(const Duration(seconds: 1));

    bool loginShown() =>
        find.widgetWithText(TextFormField, 'Username').evaluate().isNotEmpty ||
        find.widgetWithText(TextFormField, 'اسم المستخدم').evaluate().isNotEmpty;

    await _until(tester, () => loginShown() || find.byType(Scaffold).evaluate().isNotEmpty);
    if (loginShown()) {
      final user = find.widgetWithText(TextFormField, 'Username').evaluate().isNotEmpty
          ? find.widgetWithText(TextFormField, 'Username')
          : find.widgetWithText(TextFormField, 'اسم المستخدم');
      final pass = find.widgetWithText(TextFormField, 'Password').evaluate().isNotEmpty
          ? find.widgetWithText(TextFormField, 'Password')
          : find.widgetWithText(TextFormField, 'كلمة المرور');
      await tester.enterText(user.first, _username);
      await tester.enterText(pass.first, _password);
      await tester.pump(const Duration(milliseconds: 300));
      final button = find.widgetWithText(FilledButton, 'Sign In').evaluate().isNotEmpty
          ? find.widgetWithText(FilledButton, 'Sign In')
          : find.widgetWithText(FilledButton, 'تسجيل الدخول');
      await tester.tap(button.last);
      expect(await _until(tester, () => !loginShown()), isTrue, reason: 'signing in must leave the sign-in screen');
    }

    // 1. The boxes and banks, with the receipt and payment tabs.
    final context = tester.element(find.byType(Scaffold).first);
    GoRouter.of(context).go(AppRoutes.cash);
    await _until(tester, () => find.byType(Scaffold).evaluate().isNotEmpty);
    await tester.pump(const Duration(seconds: 4));
    await tester.pumpAndSettle(const Duration(seconds: 2));
    await _capture(tester, '01-cash-and-banks');

    // 2. A new payment voucher, empty, with its fields on screen.
    await _tapText(tester, ['سند قبض أو صرف جديد', 'New receipt or payment voucher', 'سند جديد']);
    await tester.pump(const Duration(seconds: 2));
    await _tapText(tester, ['سند صرف', 'Payment voucher', 'Payment']);
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle(const Duration(seconds: 2));
    await _capture(tester, '02-new-payment-voucher');

    // 3. The expense account, chosen by its name from the list.
    await _tapText(tester, ['الحساب المقابل', 'Counter account', 'حساب المصروف', 'Expense account']);
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpAndSettle(const Duration(seconds: 1));
    await _capture(tester, '03-expense-account-list');
    await _tapText(
      tester,
      ['مصروفات', 'Expenses', 'إيجار', 'Rent', 'كهرباء', 'Electricity'],
      last: false,
    );
    await tester.pump(const Duration(seconds: 2));

    // 4. The voucher after saving: a draft, and the post that moves the money.
    final amount = find.byType(TextFormField);
    if (amount.evaluate().isNotEmpty) {
      await tester.enterText(amount.last, '150');
      await tester.pump(const Duration(milliseconds: 300));
    }
    await _tapText(tester, ['حفظ', 'Save']);
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle(const Duration(seconds: 2));
    await _capture(tester, '04-voucher-saved-draft');
  });
}
