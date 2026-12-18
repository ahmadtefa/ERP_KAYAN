import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/journal_entries_screen.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart'
    show exportCapabilitiesProvider, ExportCapabilities;
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «قيود اليومية»: the header carries how much of the journal is on the table
/// and how much the server holds, instead of spending a line of its own.
class _Api extends ApiClient {
  _Api({this.total = 128})
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  final int total;

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => _rows;

  @override
  int? lastTotalFor(String path) => total;

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {};
}

const _user = AppUser(
  id: 'u',
  username: 'accountant',
  fullName: 'Accountant',
  companyId: 'c',
  branchId: 'b',
  isSuperAdmin: true,
);

const _rows = [
  {'id': 'j1', 'entryNumber': 'JV-000017', 'entryDate': '2026-12-16', 'description': 'قيد أول', 'debit': '456.0000', 'credit': '456.0000', 'status': 'posted'},
  {'id': 'j2', 'entryNumber': 'JV-000016', 'entryDate': '2026-12-15', 'description': 'قيد ثاني', 'debit': '120.0000', 'credit': '120.0000', 'status': 'posted'},
  {'id': 'j3', 'entryNumber': 'JV-000015', 'entryDate': '2026-12-14', 'description': 'قيد ثالث', 'debit': '60.0000', 'credit': '60.0000', 'status': 'draft'},
];

Future<void> _pump(WidgetTester tester, {_Api? api}) async {
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api ?? _Api()),
        currentUserProvider.overrideWithValue(_user),
        exportCapabilitiesProvider.overrideWith(
          (ref) async => ExportCapabilities.unknown,
        ),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const JournalEntriesScreen(),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('the header says what is shown out of what the server holds',
      (tester) async {
    await _pump(tester);

    expect(find.text('المعروض: 3 · الإجمالي: 128'), findsOneWidget);
  });

  testWidgets('that line sits above the table', (tester) async {
    await _pump(tester);

    expect(
      tester.getTopLeft(find.text('المعروض: 3 · الإجمالي: 128')).dy,
      lessThan(tester.getTopLeft(find.text('JV-000017')).dy),
    );
  });

  testWidgets('a known total is printed, an unknown one is not invented',
      (tester) async {
    await _pump(tester, api: _Api(total: 42));

    expect(find.text('المعروض: 3 · الإجمالي: 42'), findsOneWidget);
  });

  testWidgets('the header keeps its two buttons', (tester) async {
    await _pump(tester);

    expect(find.byIcon(Icons.refresh), findsOneWidget);
    expect(find.text('قيد يومية جديد'), findsOneWidget);
  });
}
