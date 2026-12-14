import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/invoice_editor_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// The sales invoice screen as it is today and as it is after the
/// simplification: same synthetic data, same size, whole screen, so the two
/// pictures can be put side by side.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/sales/invoices/tax-pricing') {
      return {'pricesIncludeTax': false};
    }
    return const {};
  }

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/inventory/items') {
      return [
        {
          'id': 'item-1',
          'code': 'ACC-003',
          'nameAr': 'مساحة للآلات استانس 70 x 50 محمله',
          'nameEn': 'Stand 70x50',
          'isActive': true,
          'unitName': 'قطعة',
          'salePrice': '2000.0000',
        },
      ];
    }
    if (path == '/parties/customers') {
      return [
        {
          'id': 'cust-1',
          'code': 'C-001',
          'nameAr': 'ا. الواثق كفر دميره',
          'nameEn': 'Al Wathiq',
          'isActive': true,
        },
      ];
    }
    if (path == '/inventory/warehouses') {
      return [
        {
          'id': 'wh-1',
          'code': 'KDM-MAIN',
          'nameAr': 'كفر دميره - المخزن الرئيسي',
          'nameEn': 'Kafr Damira main store',
          'isDefault': true,
          'isActive': true,
        },
      ];
    }
    return const [];
  }
}

const _user = AppUser(
  id: 'user-1',
  username: 'admin',
  fullName: 'System Administrator',
  companyId: 'company-1',
  isSuperAdmin: true,
  branchId: 'branch-1',
);

Future<void> _fonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    loader.addFont(
      Future.value(
        ByteData.sublistView(File('assets/fonts/IBMPlexSansArabic-$w.ttf').readAsBytesSync()),
      ),
    );
  }
  await loader.load();
  var dir = File(Platform.resolvedExecutable).parent;
  while (dir.path != dir.parent.path) {
    final file = File('${dir.path}/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (file.existsSync()) {
      await (FontLoader('MaterialIcons')
            ..addFont(Future.value(ByteData.sublistView(file.readAsBytesSync()))))
          .load();
      break;
    }
    dir = dir.parent;
  }
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

Future<GlobalKey> _pumpEditor(WidgetTester tester) async {
  await _fonts();
  tester.view.physicalSize = const Size(1440, 900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final key = GlobalKey();
  await tester.pumpWidget(
    RepaintBoundary(
      key: key,
      child: ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_Api()),
          currentUserProvider.overrideWithValue(_user),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const InvoiceEditorScreen(kind: InvoiceKind.sales),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return key;
}

void main() {
  testWidgets('sales invoice screen, whole screen', (tester) async {
    final key = await _pumpEditor(tester);
    await _shoot(tester, key, Platform.environment['KAYAN_SHOT_NAME'] ?? 'sales-invoice');
  });
}
