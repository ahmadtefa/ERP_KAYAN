import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/payroll/presentation/payroll_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «الرواتب وشؤون العاملين» at 1366x768: the year's runs, with the section
/// switch on one thin line under the header.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/hr/payroll/runs') {
      const months = [
        '2026-11',
        '2026-10',
        '2026-09',
        '2026-08',
        '2026-07',
        '2026-06',
        '2026-05',
        '2026-04',
      ];
      return [
        for (var i = 0; i < months.length; i++)
          {
            'id': 'run-$i',
            'month': months[i],
            'status': i < 2 ? 'PAID' : 'DRAFT',
            'totalGross': '${48000 + i * 500}.0000',
            'totalNet': '${43000 + i * 450}.0000',
          },
      ];
    }
    return const [];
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

  testWidgets('the payroll runs screen', (tester) async {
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
              id: 'u',
              username: 'hr',
              fullName: 'HR',
              companyId: 'company-1',
              branchId: 'branch',
              permissions: [
                'payroll.run.read',
                'payroll.run.create',
                'payroll.report.read',
                'hr.employee.read',
                'hr.attendance.read',
                'hr.loan.read',
                'payroll.eos.read',
                'payroll.settings.read',
              ],
            ),
          ),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: RepaintBoundary(key: key, child: const PayrollScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'payroll-ar');
  });
}
