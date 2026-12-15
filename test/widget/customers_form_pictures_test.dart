import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/parties/presentation/screens/parties_screen.dart';

import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// Pictures of the customer form, before and after its fields were grouped:
/// the same customer, rendered twice.

class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => const [];

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {'items': <Object>[], 'total': 0};

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {'items': <Object>[], 'total': 0};
}

final _key = GlobalKey();

const _user = AppUser(
  id: 'u',
  username: 'u',
  fullName: 'Accountant',
  companyId: 'c',
  branchId: 'br',
  isSuperAdmin: true,
);

Future<void> _fonts(WidgetTester tester) => tester.runAsync(() async {
  await (FontLoader('IBMPlexSansArabic')
        ..addFont(
          Future.value(
            ByteData.sublistView(
              File('assets/fonts/IBMPlexSansArabic-Regular.ttf').readAsBytesSync(),
            ),
          ),
        ))
      .load();
  await (FontLoader('MaterialIcons')
        ..addFont(
          Future.value(ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync())),
        ))
      .load();
});

Future<void> _shot(WidgetTester tester, String name) async {
  final boundary = _key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile(name).writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

Future<void> _openForm(WidgetTester tester, {required bool ar}) async {
  tester.view.physicalSize = const Size(1200, 1700);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await _fonts(tester);
  await tester.pumpWidget(
    RepaintBoundary(
      key: _key,
      child: ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_Api()),
          currentUserProvider.overrideWithValue(_user),
          appConfigProvider.overrideWithValue(
            AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
          ),
        ],
        child: MaterialApp(
          theme: ThemeData(fontFamily: 'IBMPlexSansArabic'),
          locale: Locale(ar ? 'ar' : 'en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(
            body: PartiesScreen(kind: PartyKind.customer),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  await tester.tap(find.text(ar ? 'عميل جديد' : 'New customer').first);
  await tester.pumpAndSettle();

  await tester.enterText(find.widgetWithText(TextField, ar ? 'الرمز' : 'Code'), 'C-100');
  await tester.enterText(
    find.widgetWithText(TextField, ar ? 'الاسم (عربي)' : 'Name (English)'),
    ar ? 'مؤسسة النور' : 'Al Nour Co',
  );
  await tester.pumpAndSettle();
}

void main() {
  for (final ar in [false, true]) {
    final tag = ar ? 'ar' : 'en';
    testWidgets('new customer form, $tag', (tester) async {
      await _openForm(tester, ar: ar);
      await _shot(tester, 'customers-form-$tag');
    });
  }
}
