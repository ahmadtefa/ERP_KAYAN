import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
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

import '../widget/test_harness.dart';

class _Api extends ApiClient {
  _Api() : super(AppConfig.forLocalServer('http://screenshot.invalid/api/v1'), FakeTokenStore());

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async {
    if (path.contains('/parties/customers')) {
      return [
        {'id': 'c1', 'code': 'C-001', 'nameAr': 'مؤسسة النور للتجارة', 'nameEn': 'Al Nour', 'phone': '01001234567', 'creditLimit': '50000.0000', 'balance': '12400.0000', 'isActive': true},
        {'id': 'c2', 'code': 'C-002', 'nameAr': 'ورشة الأمل', 'nameEn': 'Al Amal', 'phone': '01112223334', 'creditLimit': '0.0000', 'balance': '0.0000', 'isActive': true},
        {'id': 'c3', 'code': 'C-003', 'nameAr': 'أحمد فتحي', 'nameEn': 'Ahmed Fathy', 'phone': '01223334445', 'creditLimit': '10000.0000', 'balance': '9800.0000', 'isActive': false},
      ];
    }
    return [];
  }

  /// The real client remembers the total the server reported; this fake says
  /// it too, so the strip above the list shows a real figure in the picture.
  @override
  int? lastTotalFor(String path) => path.contains('/parties/') ? 3 : null;

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async => {};
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  await tester.runAsync(() async {
    final boundary = key.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
  });
}

void main() {
  setUpAll(() async {
    final loader = FontLoader('IBMPlexSansArabic');
    for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      loader.addFont(Future.value(ByteData.sublistView(File('assets/fonts/IBMPlexSansArabic-$w.ttf').readAsBytesSync())));
    }
    await loader.load();
    await (FontLoader('MaterialIcons')
          ..addFont(Future.value(ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()))))
        .load();
  });

  testWidgets('the customers list', (tester) async {
    tester.view.physicalSize = const Size(1500, 950);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(_Api()),
        currentUserProvider.overrideWithValue(const AppUser(
          id: 'u1', username: 'accountant', fullName: 'Accountant', companyId: 'company-1', branchId: 'branch-1',
          permissions: ['parties.customers.read', 'parties.customers.create', 'parties.customers.update'],
        )),
      ],
      child: MaterialApp(
        theme: AppTheme.light(),
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: RepaintBoundary(key: key, child: const Scaffold(body: PartiesScreen(kind: PartyKind.customer))),
      ),
    ));
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'parties-customers-ar');
  });
}
