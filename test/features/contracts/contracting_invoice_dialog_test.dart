import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/contracts/presentation/contracting_invoice_dialog.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../widget/test_harness.dart';

class _Api extends ApiClient {
  _Api() : super(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore());

  Map<String, dynamic>? postedBody;
  String? postedPath;

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async {
    if (path == '/inventory/items') {
      return [
        {'id': 'i-1', 'code': 'I1', 'nameAr': 'كابل', 'nameEn': 'Cable', 'unit': 'متر', 'isStockTracked': true},
      ];
    }
    return const [];
  }

  @override
  Future<Map<String, dynamic>> post(String path, {Object? body, String? idempotencyKey}) async {
    postedPath = path;
    postedBody = Map<String, dynamic>.from(body as Map);
    return {'id': 'invoice-1'};
  }
}

void main() {
  testWidgets('the invoice dialog sends the contract, prices the station as one figure and puts no price on the items', (tester) async {
    tester.view.physicalSize = const Size(1400, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final api = _Api();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          currentUserProvider.overrideWithValue(
            const AppUser(id: 'u', username: 'u', fullName: 'User', companyId: 'c', permissions: ['contracting.manage']),
          ),
        ],
        child: MaterialApp(
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(
            body: Consumer(
              builder: (context, ref, _) => TextButton(
                onPressed: () => showContractingInvoiceDialog(
                  context,
                  ref,
                  contractId: 'k-1',
                  contractLabel: 'K-1 - محطة مياه',
                ),
                child: const Text('فاتورة'),
              ),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('فاتورة'));
    await tester.pumpAndSettle();

    // The contract is not a field: the invoice is written from the station.
    expect(find.textContaining('K-1 - محطة مياه'), findsWidgets);

    await tester.tap(find.byType(DropdownButtonFormField<String>).first);
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('كابل').last);
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const ValueKey('contracting-invoice-lump')), '9000');
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('contracting-invoice-save')));
    await tester.pumpAndSettle();

    expect(api.postedPath, '/contracting/invoices');
    final body = api.postedBody!;
    expect(body['contractId'], 'k-1');
    expect(body['pricingMode'], 'LUMP');
    expect(body['lumpAmount'], '9000');
    final lines = (body['lines'] as List).cast<Map<String, dynamic>>();
    expect(lines, hasLength(1));
    expect(lines.first['itemId'], 'i-1');
    // In lump mode the line carries a quantity and a unit and no money at all.
    expect(lines.first.containsKey('unitPrice'), isFalse);
    expect(lines.first.containsKey('taxRate'), isFalse);
  });
}
