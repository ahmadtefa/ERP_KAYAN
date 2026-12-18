import 'package:erp_kayan/features/accounting/data/datasources/chart_of_accounts_data_source.dart';
import 'package:erp_kayan/features/accounting/domain/entities/account.dart';
import 'package:erp_kayan/features/accounting/domain/entities/account_type.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/chart_of_accounts_screen.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart'
    show exportCapabilitiesProvider, ExportCapabilities;
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

/// «دليل الحسابات»: a dense header, and the search, the type filter and the
/// count on one thin line instead of a padded row.
class _Source implements ChartOfAccountsDataSource {
  final accounts = const [
    Account(id: 'root', companyId: 'c', code: '1', name: 'Assets', nameEn: 'Assets', nameAr: 'أصول', type: AccountType.asset, isPostable: false),
    Account(id: 'leaf', companyId: 'c', code: '1101', name: 'Cash', nameEn: 'Cash', nameAr: 'نقدية', type: AccountType.asset, parentId: 'root'),
    Account(id: 'leaf2', companyId: 'c', code: '1102', name: 'Bank', nameEn: 'Bank', nameAr: 'بنك', type: AccountType.asset, parentId: 'root'),
    Account(id: 'other', companyId: 'c', code: '2', name: 'Liabilities', nameEn: 'Liabilities', nameAr: 'التزامات', type: AccountType.liability),
  ];

  @override
  Future<List<Account>> fetchAccounts() async => [...accounts];

  @override
  Future<String> suggestCode({String? parentId}) async => '3';

  @override
  noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Future<void> _pump(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        chartOfAccountsDataSourceProvider.overrideWithValue(_Source()),
        currentUserProvider.overrideWithValue(
          const AppUser(
            id: 'u',
            username: 'accountant',
            fullName: 'Accountant',
            companyId: 'c',
            isSuperAdmin: true,
          ),
        ),
        exportCapabilitiesProvider.overrideWith(
          (ref) async => ExportCapabilities.unknown,
        ),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: ChartOfAccountsScreen()),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('the search, the filter and the count share one thin line',
      (tester) async {
    await _pump(tester);

    expect(find.text('الحسابات: 4'), findsOneWidget);
    final count = tester.getCenter(find.text('الحسابات: 4')).dy;
    final search = tester.getCenter(find.byType(TextField).first).dy;
    expect((count - search).abs(), lessThan(12));
  });

  testWidgets('the line sits above the tree', (tester) async {
    await _pump(tester);

    expect(
      tester.getTopLeft(find.text('الحسابات: 4')).dy,
      lessThan(tester.getTopLeft(find.textContaining('1101')).dy),
    );
  });

  testWidgets('searching still narrows the tree and the count', (tester) async {
    await _pump(tester);

    await tester.enterText(find.byType(TextField).first, 'بنك');
    await tester.pumpAndSettle();

    expect(find.text('الحسابات: 1'), findsOneWidget);
    expect(find.textContaining('1101'), findsNothing);
  });
}
