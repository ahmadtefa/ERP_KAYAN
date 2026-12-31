import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/cheques/presentation/cheques_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// The cheque cycle on the screen: what a person may do next follows the state
/// the cheque is actually in, so a cheque cannot be collected before it was
/// deposited and one the bank has already paid cannot be deposited again.
class _RowsApi extends ApiClient {
  _RowsApi()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/cheques') {
      return [
        {
          'id': 'held',
          'direction': 'RECEIVED',
          'status': 'HELD',
          'chequeNumber': '100451',
          'bankName': 'بنك مصر',
          'partyName': 'عميل أول',
          'dueDate': '2026-12-20',
          'amount': '15000.00',
          'overdue': true,
        },
        {
          'id': 'deposited',
          'direction': 'RECEIVED',
          'status': 'DEPOSITED',
          'chequeNumber': '100452',
          'bankName': 'بنك مصر',
          'partyName': 'عميل ثاني',
          'dueDate': '2026-12-28',
          'amount': '9000.00',
          'overdue': false,
        },
        {
          'id': 'paid',
          'direction': 'ISSUED',
          'status': 'COLLECTED',
          'chequeNumber': '100453',
          'bankName': 'البنك الأهلي',
          'partyName': 'مورد أول',
          'dueDate': '2026-12-10',
          'amount': '4000.00',
          'overdue': false,
        },
      ];
    }
    return const [];
  }

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => {};
}

const _accountant = AppUser(
  id: 'user-1',
  username: 'accountant',
  fullName: 'Accountant',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: ['cheques.read', 'cheques.manage'],
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('what a cheque offers next follows the state it is in', (tester) async {
    tester.view.physicalSize = const Size(1500, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_RowsApi()),
          currentUserProvider.overrideWithValue(_accountant),
        ],
        child: const MaterialApp(
          locale: Locale('en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: ChequesScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // A cheque that is still in the drawer is deposited, not collected.
    expect(find.byKey(const ValueKey('cheque-deposit-held')), findsOneWidget);
    expect(find.byKey(const ValueKey('cheque-collect-held')), findsNothing);

    // A deposited cheque is collected, and is not deposited a second time.
    expect(find.byKey(const ValueKey('cheque-collect-deposited')), findsOneWidget);
    expect(find.byKey(const ValueKey('cheque-deposit-deposited')), findsNothing);

    // A cheque the bank has already paid is final for an issued one: nothing left
    // to do with it, which is what stops a second payment to the same supplier.
    expect(find.byKey(const ValueKey('cheque-collect-paid')), findsNothing);
    expect(find.byKey(const ValueKey('cheque-deposit-paid')), findsNothing);

    // A cheque past its due date says so on its row.
    expect(find.textContaining('overdue'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
