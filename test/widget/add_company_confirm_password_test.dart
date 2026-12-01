import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/settings/presentation/widgets/add_company_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

const _admin = AppUser(
  id: 'u',
  username: 'u',
  fullName: 'User',
  companyId: 'fixture-company',
  isSuperAdmin: true,
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('Add company asks to confirm the password and refuses a mismatch', (tester) async {
    tester.view.physicalSize = const Size(1500, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [currentUserProvider.overrideWithValue(_admin)],
        child: wrapWithApp(child: const Scaffold(body: SingleChildScrollView(child: AddCompanyCard()))),
      ),
    );
    await tester.tap(find.byKey(const Key('openAddCompany')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('addCompanyConfirm')), findsOneWidget);
    final fields = find.byType(TextField);
    await tester.enterText(fields.at(0), 'C2');
    await tester.enterText(fields.at(1), 'شركة');
    await tester.enterText(fields.at(2), 'Company two');
    await tester.enterText(fields.at(3), 'admin2');
    await tester.enterText(find.byKey(const Key('addCompanyPassword')), 'password-one-1');
    await tester.enterText(find.byKey(const Key('addCompanyConfirm')), 'password-two-2');
    await tester.tap(find.byKey(const Key('addCompanySubmit')));
    await tester.pumpAndSettle();
    expect(find.text('The two passwords do not match. Type the same password in both fields.'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
