import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/plugins/domain/plugin_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/providers/plugins_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

class _Api extends ApiClient {
  _Api() : super(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore());
  @override
  Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query}) async => {'blocked': false};
  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async => {};
}

const _owner = AppUser(
  id: 'u',
  username: 'owner',
  fullName: 'Owner',
  companyId: 'co',
  isSuperAdmin: true,
  permissions: ['sales.invoices.read', 'inventory.items.read', 'accounting.journal.read'],
);

void main() {
  testWidgets('a company with no add-ons opens none, even when the server reports an enabled add-on screen', (tester) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_Api()),
          currentUserProvider.overrideWithValue(_owner),
          pluginScreensProvider.overrideWith(
            (ref) async => const [
              PluginScreen(
                pluginId: 'manufacturing',
                pluginNameAr: 'التصنيع',
                id: 'orders',
                titleAr: 'أوامر التصنيع',
                type: PluginScreenType.list,
                endpoint: 'orders',
              ),
            ],
          ),
        ],
        child: MaterialApp(
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const ErpShell(currentPath: AppRoutes.dashboard, child: Text('screen')),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // What a company without add-ons must not get is an add-on's screen: no
    // "أوامر التصنيع" in the menu, whatever the server still reports as
    // installed. The «الإضافات» heading belongs to the add-on frame itself and
    // is not a company's add-on, so its presence says nothing about this.
    expect(find.text('أوامر التصنيع'), findsNothing);
  });
}
