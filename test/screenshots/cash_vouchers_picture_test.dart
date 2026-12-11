import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/cash/presentation/screens/cash_screen.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart'
    show exportCapabilitiesProvider, ExportCapabilities;
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «الخزائن والبنوك» as the accountant sees it, before and after the vouchers
/// tab was reorganised: the three accounts, then the vouchers with their state.
class _Api extends ApiClient {
  _Api() : super(AppConfig.forLocalServer('http://screenshot.invalid/api/v1'), FakeTokenStore());

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async {
    if (path.contains('/cash/accounts')) {
      return [
        {'id': 'a1', 'code': 'CASH-1', 'nameAr': 'الخزنة الرئيسية', 'nameEn': 'Main box', 'kind': 'cash', 'isActive': true, 'currency': 'EGP'},
        {'id': 'a2', 'code': 'BANK-1', 'nameAr': 'بنك مصر - جاري', 'nameEn': 'Banque Misr', 'kind': 'bank', 'isActive': true, 'currency': 'EGP'},
        {'id': 'a3', 'code': 'BANK-2', 'nameAr': 'بنك القاهرة - توفير', 'nameEn': 'Cairo Bank', 'kind': 'bank', 'isActive': true, 'currency': 'EGP'},
      ];
    }
    if (path.contains('/cash/vouchers')) {
      return [
        {
          'id': 'v1', 'voucherNumber': 'RC-0001', 'voucherDate': '2026-12-06', 'kind': 'receipt',
          'amount': '150.0000', 'currency': 'EGP', 'status': 'draft', 'approvalRequired': true,
          'createdBy': 'clerk', 'cashAccount': {'code': 'CASH-1', 'nameEn': 'Main box', 'nameAr': 'الخزنة الرئيسية'},
        },
        {
          'id': 'v2', 'voucherNumber': 'PY-0007', 'voucherDate': '2026-12-05', 'kind': 'payment',
          'amount': '2400.0000', 'currency': 'EGP', 'status': 'posted', 'approvalRequired': false,
          'createdBy': 'accountant', 'cashAccount': {'code': 'BANK-1', 'nameEn': 'Banque Misr', 'nameAr': 'بنك مصر - جاري'},
        },
      ];
    }
    return [];
  }

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async =>
      {'items': <Object>[], 'rows': <Object>[]};
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  await tester.runAsync(() async {
    final boundary = key.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
  });
}

void main() {
  setUpAll(() async {
    final loader = FontLoader('IBMPlexSansArabic');
    for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      loader.addFont(Future.value(ByteData.sublistView(File('assets/fonts/IBMPlexSansArabic-$w.ttf').readAsBytesSync())));
    }
    await loader.load();
    await (FontLoader('MaterialIcons')
          ..addFont(Future.value(ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()))))
        .load();
  });

  testWidgets('the cash screen, vouchers and accounts', (tester) async {
    tester.view.physicalSize = const Size(1500, 950);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(_Api()),
        currentUserProvider.overrideWithValue(const AppUser(
          id: 'u1', username: 'accountant', fullName: 'Accountant', companyId: 'company-1', branchId: 'branch-1',
          permissions: ['cash.accounts.read', 'cash.vouchers.read', 'cash.vouchers.create', 'cash.vouchers.post'],
        )),
        exportCapabilitiesProvider.overrideWith((ref) async => ExportCapabilities.unknown),
      ],
      child: MaterialApp(
        theme: AppTheme.light(),
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: RepaintBoundary(key: key, child: const Scaffold(body: CashScreen())),
      ),
    ));
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'cash-accounts-ar');

    await tester.tap(find.text('سندات القبض والصرف'));
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'cash-vouchers-ar');
  });
}
