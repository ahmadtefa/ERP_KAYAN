import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/router/draft_exit_guard.dart';
import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/return_editor_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../widget/test_harness.dart';

/// «مرتجع مبيعات جديد» at 1366x768 with an invoice chosen: the header, the
/// invoice card, the reason, and five lines to count.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => {'blocked': false};

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => [
    {
      'id': 'invoice',
      'invoiceNumber': 'INV-2041',
      'invoiceDate': '2026-12-10',
      'status': 'posted',
      'branchId': 'branch',
      'partyNameAr': 'مؤسسة النور',
    },
  ];

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => {
    'id': 'invoice',
    'invoiceNumber': 'INV-2041',
    'invoiceDate': '2026-12-10',
    'party': {'nameAr': 'مؤسسة النور', 'nameEn': 'Al Nour'},
    'lines': [
      for (var i = 1; i <= 5; i++)
        {
          'id': 'line-$i',
          'itemCode': 'IT-10$i',
          'itemNameAr': 'صنف تجريبي $i',
          'itemNameEn': 'Synthetic item $i',
          'quantity': '5',
          'returnedQuantity': '0',
          'unit': 'قطعة',
        },
    ],
  };
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  await tester.runAsync(() async {
    final boundary =
        key.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
  });
}

void main() {
  setUpAll(() async {
    final loader = FontLoader('IBMPlexSansArabic');
    for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      loader.addFont(
        Future.value(
          ByteData.sublistView(
            File('assets/fonts/IBMPlexSansArabic-$w.ttf').readAsBytesSync(),
          ),
        ),
      );
    }
    await loader.load();
    await (FontLoader('MaterialIcons')..addFont(
          Future.value(
            ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()),
          ),
        ))
        .load();
  });

  testWidgets('the sales return form with an invoice chosen', (tester) async {
    tester.view.physicalSize = const Size(1366, 768);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    final container = ProviderContainer(
      overrides: [
        apiClientProvider.overrideWithValue(_Api()),
        currentUserProvider.overrideWithValue(
          const AppUser(
            id: 'u',
            username: 'clerk',
            fullName: 'Clerk',
            companyId: 'company-1',
            branchId: 'branch',
            isSuperAdmin: true,
          ),
        ),
      ],
    );
    addTearDown(container.dispose);
    final router = GoRouter(
      initialLocation: '/return',
      routes: [
        GoRoute(
          path: '/return',
          onExit: (_, state) =>
              container.read(draftExitGuardProvider).canLeave(state.pageKey),
          builder: (context, state) => RepaintBoundary(
            key: key,
            child: Scaffold(
              body: ReturnEditorScreen(
                kind: InvoiceKind.sales,
                navigationKey: state.pageKey,
              ),
            ),
          ),
        ),
      ],
    );
    addTearDown(router.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp.router(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          routerConfig: router,
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('INV-2041').last);
    await tester.pumpAndSettle();

    await _shoot(tester, key, 'return-editor-ar');
  });
}
