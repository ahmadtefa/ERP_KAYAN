import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/reports/presentation/reports_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// The customer-profit report as the owner reads it: the customers he actually
/// sells to, their margin, and the one customer whose goods never moved.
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
    if (path.startsWith('/reports/customer-profit')) {
      return {
        'from': '2026-12-01',
        'to': '2026-12-31',
        'canSeeCost': true,
        'rows': [
          {
            'customerId': 'c1',
            'code': 'C-001',
            'nameAr': 'مؤسسة النور للتجارة',
            'nameEn': 'Al Nour Trading',
            'documents': 14,
            'quantity': '860.000',
            'revenue': '125000.00',
            'tax': '17500.00',
            'cost': '96000.00',
            'margin': '29000.00',
            'marginPercent': '23.20',
            'alert': null,
            'costKnown': true,
          },
          {
            'customerId': 'c2',
            'code': 'C-002',
            'nameAr': 'شركة الأمل للمقاولات',
            'nameEn': 'Al Amal Contracting',
            'documents': 9,
            'quantity': '420.000',
            'revenue': '74200.00',
            'tax': '10388.00',
            'cost': '61800.00',
            'margin': '12400.00',
            'marginPercent': '16.71',
            'alert': null,
            'costKnown': true,
          },
          {
            'customerId': 'c3',
            'code': 'C-003',
            'nameAr': 'ورشة الحرية للأثاث',
            'nameEn': 'El Horeya Furniture',
            'documents': 6,
            'quantity': '150.000',
            'revenue': '31800.00',
            'tax': '4452.00',
            'cost': '33500.00',
            'margin': '-1700.00',
            'marginPercent': '-5.35',
            'alert': 'BELOW_COST',
            'costKnown': true,
          },
          {
            'customerId': 'c4',
            'code': 'C-004',
            'nameAr': 'أحمد فتحي',
            'nameEn': 'Ahmed Fathy',
            'documents': 2,
            'quantity': '24.000',
            'revenue': '5600.00',
            'tax': '784.00',
            'cost': '4300.00',
            'margin': '1300.00',
            'marginPercent': '23.21',
            'alert': null,
            'costKnown': true,
          },
        ],
        'totals': {
          'revenue': '236600.00',
          'tax': '33124.00',
          'cost': '195600.00',
          'margin': '41000.00',
          'marginPercent': '17.33',
          'customers': 4,
        },
        'excluded': {'customers': 2, 'revenue': '8200.00', 'quantity': '31.000'},
      };
    }
    if (path.startsWith('/reports/sales')) {
      return {
        'rows': [
          {
            'invoiceNumber': 'INV-00142',
            'invoiceDate': '2026-12-03',
            'customer': {'nameAr': 'مؤسسة النور للتجارة', 'nameEn': 'Al Nour Trading'},
            'totalAmount': '18400.00',
            'paidAmount': '18400.00',
            'outstanding': '0.00',
          },
          {
            'invoiceNumber': 'INV-00148',
            'invoiceDate': '2026-12-09',
            'customer': {'nameAr': 'مؤسسة النور للتجارة', 'nameEn': 'Al Nour Trading'},
            'totalAmount': '9600.00',
            'paidAmount': '4000.00',
            'outstanding': '5600.00',
          },
          {
            'invoiceNumber': 'INV-00155',
            'invoiceDate': '2026-12-17',
            'customer': {'nameAr': 'مؤسسة النور للتجارة', 'nameEn': 'Al Nour Trading'},
            'totalAmount': '22750.00',
            'paidAmount': '0.00',
            'outstanding': '22750.00',
          },
        ],
        'totals': {
          'total': '50750.00',
          'paid': '22400.00',
          'outstanding': '28350.00',
          'documents': 3,
        },
      };
    }
    return {};
  }
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  await tester.runAsync(() async {
    final boundary =
        key.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
  });
}

void main() {
  setUpAll(() async {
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
    await (FontLoader('MaterialIcons')..addFont(
          Future.value(
            ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()),
          ),
        ))
        .load();
  });

  testWidgets('customer profit and the dive into one customer', (tester) async {
    tester.view.physicalSize = const Size(1366, 768);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_Api()),
          currentUserProvider.overrideWithValue(
            const AppUser(
              id: 'u1',
              username: 'accountant',
              fullName: 'Accountant',
              companyId: 'company-1',
              branchId: 'branch-1',
              permissions: [
                'reports.customer-profit.read',
                'reports.sales.read',
              ],
            ),
          ),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: RepaintBoundary(
            key: key,
            child: const Scaffold(body: ReportsScreen()),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await openReport(tester, 'ربحية العملاء');
    await _shoot(tester, key, 'customer-profit-ar');

    await tester.tap(find.text('مؤسسة النور للتجارة').first);
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'customer-profit-dive-ar');
  });
}
