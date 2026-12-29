import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/licensing/data/licence_data_source.dart';
import 'package:erp_kayan/features/licensing/presentation/providers/licence_providers.dart';
import 'package:erp_kayan/features/licensing/presentation/screens/licence_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../widget/test_harness.dart';

/// The repair as the person at the machine sees it: paste the key the supplier
/// sent, press the one repair offered, read what changed.
class _RepairApi extends ApiClient {
  _RepairApi()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  String? sentAction;
  String? sentKey;

  @override
  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async {
    final map = (body as Map).cast<String, dynamic>();
    sentAction = '${map['action']}';
    sentKey = '${map['key']}';
    return {
      'action': 'UPGRADE_LEGACY_ROW',
      'applied': true,
      'changes': [
        'تم إثبات الترخيص الموجود في مكانه. لم يتغيّر رقم الترخيص ولا الجهاز ولا تاريخ الانتهاء.',
      ],
    };
  }
}

final _status = LicenceStatus.fromJson({
  'state': 'ACTIVE',
  'blocked': false,
  'configured': true,
  'enforcement': 'enforce',
});

const _superAdmin = AppUser(
  id: 'user-1',
  username: 'owner',
  fullName: 'Owner',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: ['admin.license.manage'],
  isSuperAdmin: true,
);

void main() {
  testWidgets('a super admin repairs the licence with a maintenance key', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1400, 1400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final api = _RepairApi();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          currentUserProvider.overrideWithValue(_superAdmin),
          licenceStatusProvider.overrideWith((ref) async => _status),
        ],
        child: MaterialApp(
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(body: LicenceScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();

    final card = find.text('إصلاح الترخيص');
    await tester.ensureVisible(card);
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField).last, 'KYNM1.synthetic.key');
    final repair = find.text('ترقية الترخيص القديم في مكانه');
    await tester.ensureVisible(repair);
    await tester.pumpAndSettle();
    await tester.tap(repair);
    await tester.pumpAndSettle();

    // The repair asks first: it changes the installation's licence.
    await tester.tap(find.text('تأكيد'));
    await tester.pumpAndSettle();

    expect(api.sentAction, 'UPGRADE_LEGACY_ROW');
    expect(api.sentKey, 'KYNM1.synthetic.key');
    expect(
      find.textContaining('لم يتغيّر رقم الترخيص ولا الجهاز ولا تاريخ الانتهاء'),
      findsOneWidget,
    );
    expect(tester.takeException(), isNull);
  });
}
