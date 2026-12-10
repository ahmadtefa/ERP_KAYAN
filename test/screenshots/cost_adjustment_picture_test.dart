import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/cost_adjustment_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «تسوية تكلفة» as the accountant sees it: a shelf holding 10 units worth
/// 500 (average 50), priced again at 60, with the difference and the reason on
/// screen before anything is posted. Synthetic data, no backend. CI uploads the
/// picture from KAYAN_VISUAL_OUTPUT so a person can look at it.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/inventory/cost-adjustments/preview') {
      return {
        'warehouse': {
          'id': 'wh-1',
          'code': 'WH-01',
          'nameAr': 'المخزن الرئيسي',
          'nameEn': 'Main warehouse',
        },
        'item': {
          'id': 'item-1',
          'code': 'IT-0042',
          'nameAr': 'سيراميك ٦٠×٦٠',
          'nameEn': 'Ceramic tile 60x60',
          'unit': 'متر',
        },
        'quantity': '10.0000',
        'value': '500.0000',
        'unitCost': '50.000000',
        'averageCost': '50.000000',
      };
    }
    return <String, dynamic>{};
  }

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/inventory/warehouses') {
      return [
        {
          'id': 'wh-1',
          'code': 'WH-01',
          'nameAr': 'المخزن الرئيسي',
          'nameEn': 'Main warehouse',
          'isActive': true,
        },
      ];
    }
    if (path == '/inventory/items') {
      return [
        {
          'id': 'item-1',
          'code': 'IT-0042',
          'nameAr': 'سيراميك ٦٠×٦٠',
          'nameEn': 'Ceramic tile 60x60',
          'unit': 'متر',
        },
      ];
    }
    if (path == '/inventory/cost-adjustments') {
      return [
        {
          'id': 'h1',
          'date': '2026-11-28',
          'difference': '-120.0000',
          'quantityAfter': '10.0000',
          'valueAfter': '500.0000',
          'unitCostAfter': '50.000000',
          'createdAt': '2026-11-28T09:00:00.000Z',
          'createdBy': 'user-1',
        },
      ];
    }
    return const <Map<String, dynamic>>[];
  }
}

const _user = AppUser(
  id: 'user-1',
  username: 'accountant',
  fullName: 'Accountant',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: [
    'inventory.items.read',
    'inventory.warehouses.read',
    'inventory.cost-adjust.manage',
  ],
);

Future<void> _fonts(WidgetTester tester) async {
  await tester.runAsync(() async {
    final loader = FontLoader('IBMPlexSansArabic');
    for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      loader.addFont(
        Future.value(
          ByteData.sublistView(
            File('assets/fonts/IBMPlexSansArabic-$w.ttf').readAsBytesSync(),
          ),
        ),
      );
    }
    await loader.load();
    await (FontLoader('MaterialIcons')
          ..addFont(
            Future.value(
              ByteData.sublistView(
                File(materialIconsFontPath).readAsBytesSync(),
              ),
            ),
          ))
        .load();
  });
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  final boundary =
      key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('cost adjustment picture (Arabic, shelf priced again)', (
    tester,
  ) async {
    await _fonts(tester);
    tester.view.physicalSize = const Size(1440, 1200);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_Api()),
          currentUserProvider.overrideWithValue(_user),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          locale: const Locale('ar'),
          home: RepaintBoundary(
            key: key,
            child: const Scaffold(body: CostAdjustmentScreen()),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('WH-01').last);
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField).first, 'IT-0042');
    await tester.pumpAndSettle();
    await tester.tap(find.text('IT-0042').last);
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField).at(1), '60');
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byType(TextField).at(2),
      'سعر الشراء الحقيقي كان ٦٠ للمتر مش ٥٠',
    );
    await tester.pumpAndSettle();

    await _shoot(tester, key, 'cost-adjustment-ar');
  });
}
