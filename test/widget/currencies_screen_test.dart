import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/currency/presentation/currencies_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// Foreign currencies on the screen: the rate the accountant typed, the day they
/// typed it, and a currency that is switched off saying so.
///
/// No rate is ever fetched or guessed - the service refuses to invent one - so
/// what matters here is that the screen shows the rate that was entered and
/// never fills a blank one with something plausible.
class _RowsApi extends ApiClient {
  _RowsApi()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  final List<String> requested = [];

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    requested.add(path);
    if (path == '/currencies') {
      return [
        {
          'code': 'USD',
          'nameAr': 'دولار أمريكي',
          'nameEn': 'US dollar',
          'latestRate': '48.5000',
          'latestRateDate': '2026-12-30',
          'isActive': true,
        },
        {
          'code': 'EUR',
          'nameAr': 'يورو',
          'nameEn': 'Euro',
          'latestRate': null,
          'latestRateDate': null,
          'isActive': false,
        },
      ];
    }
    return const [];
  }
}

const _accountant = AppUser(
  id: 'user-1',
  username: 'accountant',
  fullName: 'Accountant',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: ['currency.manage', 'currency.rates.manage'],
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a currency shows the rate that was entered, and a switched-off one says so',
      (tester) async {
    tester.view.physicalSize = const Size(1366, 768);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final api = _RowsApi();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          currentUserProvider.overrideWithValue(_accountant),
        ],
        child: const MaterialApp(
          locale: Locale('en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: CurrenciesScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(api.requested, contains('/currencies'));

    // The rate that was typed, and the day it was typed.
    expect(find.text('USD'), findsOneWidget);
    expect(find.text('48.5000'), findsOneWidget);
    expect(find.text('2026-12-30'), findsOneWidget);

    // A currency with no rate shows a dash, never a made-up number.
    expect(find.text('EUR'), findsOneWidget);
    expect(find.text('-'), findsWidgets);

    // A switched-off currency says so instead of looking available.
    expect(find.text('Switched off'), findsOneWidget);
    expect(find.text('Active'), findsOneWidget);

    // Whoever may enter rates is offered the action for each currency.
    expect(find.byKey(const ValueKey('currency-rate-USD')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
