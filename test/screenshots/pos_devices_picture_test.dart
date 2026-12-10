import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/pos/presentation/screens/pos_devices_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// The tills screen after two machines were registered: each one carries its
/// own store, created with it and named after it, so nothing is ever sold from
/// a shelf nobody chose. Synthetic data, no backend. CI uploads the picture
/// from KAYAN_VISUAL_OUTPUT.
class _PosApi extends ApiClient {
  _PosApi() : super(AppConfig.forLocalServer('http://screenshot.invalid/api/v1'), FakeTokenStore());

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async {
    switch (path) {
      case '/pos/devices':
        return [
          {
            'id': 'dev-1',
            'code': 'POS-01',
            'nameAr': 'كاشير الكاشير',
            'nameEn': 'Front till',
            'warehouseId': 'wh-1',
            'warehouseCode': 'POS-01',
            'warehouseNameAr': 'مخزن POS-01',
            'warehouseNameEn': 'POS-01 store',
            'cashAccountId': 'ca-1',
            'cashAccountCode': 'CA1',
            'lastSeenAt': '2026-12-10T09:15:00.000Z',
            'revokedAt': null,
            'pairingExpiresAt': null,
          },
          {
            'id': 'dev-2',
            'code': 'POS-02',
            'nameAr': 'كاشير الفرع',
            'nameEn': 'Branch till',
            'warehouseId': 'wh-2',
            'warehouseCode': 'POS-02',
            'warehouseNameAr': 'مخزن POS-02',
            'warehouseNameEn': 'POS-02 store',
            'cashAccountId': 'ca-1',
            'cashAccountCode': 'CA1',
            'lastSeenAt': '2026-12-10T10:02:00.000Z',
            'revokedAt': null,
            'pairingExpiresAt': null,
          },
        ];
      case '/inventory/warehouses':
        return [
          {'id': 'wh-1', 'code': 'POS-01', 'nameAr': 'مخزن POS-01', 'nameEn': 'POS-01 store', 'isActive': true},
          {'id': 'wh-2', 'code': 'POS-02', 'nameAr': 'مخزن POS-02', 'nameEn': 'POS-02 store', 'isActive': true},
        ];
      case '/cash/accounts':
        return [
          {'id': 'ca-1', 'code': 'CA1', 'kind': 'cash', 'nameAr': 'الخزنة الرئيسية', 'nameEn': 'Front box', 'isActive': true},
        ];
    }
    return const [];
  }

  @override
  Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query}) async => {'blocked': false};
}

Future<void> _loadScreenshotFonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    final bytes = await File('assets/fonts/IBMPlexSansArabic-$weight.ttf').readAsBytes();
    loader.addFont(Future.value(ByteData.sublistView(bytes)));
  }
  await loader.load();

  final roots = <String>{
    ?Platform.environment['FLUTTER_ROOT'],
    for (final part in (Platform.environment['PATH'] ?? '').split(':'))
      if (part.isNotEmpty) File(part).parent.path,
  };
  File? icons;
  for (final root in roots) {
    final candidate = File('$root/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (await candidate.exists()) {
      icons = candidate;
      break;
    }
  }
  if (icons == null) {
    throw StateError('Flutter SDK MaterialIcons font is required for screenshot tests');
  }
  await (FontLoader('MaterialIcons')..addFont(Future.value(ByteData.sublistView(await icons.readAsBytes())))).load();
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final enabled = Platform.environment['KAYAN_VISUAL_OUTPUT'] != null;
  setUpAll(_loadScreenshotFonts);

  testWidgets('each till has its own store, created with it', skip: !enabled, (tester) async {
    tester.view.physicalSize = const Size(1600, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(
      RepaintBoundary(
        key: key,
        child: ProviderScope(
          overrides: [
            apiClientProvider.overrideWithValue(_PosApi()),
            currentUserProvider.overrideWithValue(
              const AppUser(
                id: 'u',
                username: 'owner',
                fullName: 'م. أحمد',
                companyId: 'c',
                isSuperAdmin: true,
                permissions: <String>['pos.devices.manage'],
              ),
            ),
          ],
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: AppTheme.light(),
            locale: const Locale('ar'),
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            home: const PosDevicesScreen(),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('مخزن POS-01'), findsWidgets);
    expect(find.text('مخزن POS-02'), findsWidgets);
    await _shoot(tester, key, 'pos-devices-own-store-ar');
  });
}
