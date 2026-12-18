import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/payroll/presentation/payroll_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «الرواتب وشؤون العاملين»: the section chips are a switch, not a title, so
/// they take one thin line and the month's figures start higher up.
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
  }) async {
    if (path == '/hr/payroll/runs') {
      return [
        for (var m = 1; m <= 6; m++)
          {
            'id': 'run-$m',
            'month': '2026-${m.toString().padLeft(2, '0')}',
            'status': m.isEven ? 'PAID' : 'DRAFT',
            'totalGross': '10000.0000',
            'totalNet': '9000.0000',
          },
      ];
    }
    if (path == '/hr/employees') {
      return [
        {
          'id': 'e1',
          'code': 'EMP-1',
          'nameAr': 'موظف تجريبي',
          'nameEn': 'Synthetic employee',
          'isActive': true,
        },
      ];
    }
    return const [];
  }
}

const _user = AppUser(
  id: 'u',
  username: 'hr',
  fullName: 'HR',
  companyId: 'c',
  branchId: 'branch',
  permissions: [
    'payroll.run.read',
    'payroll.run.create',
    'payroll.report.read',
    'hr.employee.read',
    'hr.employee.manage',
    'hr.attendance.read',
    'hr.loan.read',
    'payroll.eos.read',
    'payroll.settings.read',
  ],
);

Future<void> _pump(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(_Api()),
        currentUserProvider.overrideWithValue(_user),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const PayrollScreen(),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('the section chips take one thin line under a dense header',
      (tester) async {
    await _pump(tester);

    final chip = tester.getTopLeft(find.text('مسيّرات الرواتب'));
    // The ordinary header put the chips at 110 on this screen.
    expect(chip.dy, lessThan(100));
  });

  testWidgets('the first run of the year starts high on the screen',
      (tester) async {
    await _pump(tester);

    final firstRow = tester.getTopLeft(find.text('2026-01'));
    // It used to start at 218.
    expect(firstRow.dy, lessThan(210));
  });

  testWidgets('the chips still switch the section', (tester) async {
    await _pump(tester);

    expect(find.text('2026-01'), findsOneWidget);
    await tester.tap(find.text('الموظفون'));
    await tester.pumpAndSettle();

    expect(find.text('2026-01'), findsNothing);
    expect(find.text('EMP-1'), findsOneWidget);
  });

  testWidgets('the section actions stay in the header', (tester) async {
    await _pump(tester);

    final button = tester.getCenter(find.text('مسيّر شهر جديد')).dy;
    final chip = tester.getCenter(find.text('مسيّرات الرواتب')).dy;
    expect(button, lessThan(chip));
  });
}
