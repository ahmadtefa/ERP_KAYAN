import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/reports/presentation/reports_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// The VAT return on the screen, against the answer the server gives it.
///
/// The figures themselves are the service's business and its own integration
/// spec proves them from posted documents. What this pins is that the screen
/// shows what the service returned: both sides, per rate, and the net the tax
/// authority is owed - so a return that reads zero because a key was renamed
/// cannot pass as a quiet month.
class _FakeApiClient extends ApiClient {
  _FakeApiClient()
    : super(
        const AppConfig(
          environment: AppEnvironment.development,
          apiBaseUrl: 'https://test.invalid/api/v1',
          connectTimeout: Duration(seconds: 1),
          receiveTimeout: Duration(seconds: 1),
        ),
        FakeTokenStore(),
      );

  final List<String> requested = [];

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    requested.add(path);
    if (path.startsWith('/reports/vat-return')) {
      return {
        'from': '2026-12-01',
        'to': '2026-12-31',
        'scope': 'POSTED_INVOICES_AND_NOTES',
        'rows': [
          {
            'side': 'OUTPUT',
            'rate': '14.00',
            'taxableBase': '10000.0000',
            'tax': '1400.0000',
            'documents': 4,
          },
          {
            'side': 'INPUT',
            'rate': '14.00',
            'taxableBase': '5000.0000',
            'tax': '700.0000',
            'documents': 3,
          },
        ],
        'totals': {
          'outputTax': '1400.0000',
          'inputTax': '700.0000',
          'net': '700.0000',
        },
      };
    }
    return {};
  }
}

const _user = AppUser(
  id: 'user-1',
  username: 'accountant',
  fullName: 'Accountant',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: ['reports.vat-return.read'],
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the VAT return shows both sides per rate and the net due', (tester) async {
    tester.view.physicalSize = const Size(1366, 768);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final api = _FakeApiClient();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          currentUserProvider.overrideWithValue(_user),
        ],
        child: const MaterialApp(
          locale: Locale('en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(body: ReportsScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // The report is where an accountant looks for it: under the tax reports.
    await tester.tap(find.byTooltip('Tax'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('VAT return'));
    await tester.pumpAndSettle();

    expect(
      api.requested.where((path) => path.startsWith('/reports/vat-return')),
      isNotEmpty,
    );

    // Both sides of the return, at the rate they were taxed at.
    expect(find.text('Sales'), findsWidgets);
    expect(find.text('Purchases'), findsWidgets);
    expect(find.text('14.00'), findsWidgets);
    expect(find.text('10,000.00'), findsOneWidget);
    expect(find.text('5,000.00'), findsOneWidget);

    // The three figures a person files on: output, input and the net.
    expect(find.textContaining('Output VAT'), findsOneWidget);
    expect(find.textContaining('Input VAT'), findsOneWidget);
    expect(find.textContaining('Net (positive = payable)'), findsOneWidget);
    expect(find.text('1,400.00'), findsWidgets);
    expect(find.text('700.00'), findsWidgets);
    expect(tester.takeException(), isNull);
  });
}
