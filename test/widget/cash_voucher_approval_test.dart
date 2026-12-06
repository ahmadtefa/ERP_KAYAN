import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/cash/presentation/screens/cash_screen.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart' show exportCapabilitiesProvider, ExportCapabilities;
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// One receipt waiting for an approver.
final _waiting = <String, dynamic>{
  'id': 'v1',
  'voucherNumber': 'RC-0001',
  'voucherDate': '2026-12-06',
  'kind': 'receipt',
  'amount': '150.0000',
  'currency': 'EGP',
  'status': 'draft',
  'approvalRequired': true,
  'createdBy': 'clerk',
  'cashAccount': {'code': 'CASH-1', 'nameEn': 'Main box', 'nameAr': 'الخزنة الرئيسية'},
};

class _Api extends ApiClient {
  _Api() : super(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore());
  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async =>
      path.contains('/cash/vouchers') ? [_waiting] : [];
  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async =>
      {'items': <Object>[], 'rows': <Object>[]};
}

void main() {
  testWidgets('a voucher waiting for approval offers approval, not posting', (tester) async {
    tester.view.physicalSize = const Size(1700, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(_Api()),
        currentUserProvider.overrideWithValue(const AppUser(
          id: 'u1',
          username: 'clerk',
          fullName: 'Clerk',
          companyId: 'company-1',
          branchId: 'branch-1',
          permissions: ['cash.accounts.read', 'cash.vouchers.read', 'cash.vouchers.create', 'cash.vouchers.post'],
        )),
        exportCapabilitiesProvider.overrideWith((ref) async => ExportCapabilities.unknown),
      ],
      child: MaterialApp(
        locale: const Locale('en'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: CashScreen()),
      ),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Receipts & payments'));
    await tester.pumpAndSettle();

    expect(find.text('Waiting approval'), findsOneWidget);
    expect(find.byKey(const ValueKey('voucher-approve-v1')), findsOneWidget);
    // Posting it directly is not offered: the creator's own click would be refused.
    expect(find.byTooltip('Post'), findsNothing);

    await tester.tap(find.byKey(const ValueKey('voucher-approve-v1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('approver-username')), findsOneWidget);
    expect(find.byKey(const ValueKey('approver-password')), findsOneWidget);
  });
}
