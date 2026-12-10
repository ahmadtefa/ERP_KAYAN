import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/contracts/presentation/contracting_invoice_print_page.dart';
import 'package:erp_kayan/features/contracts/presentation/contracting_tab.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../widget/test_harness.dart';

class _Api extends ApiClient {
  _Api({this.lump = true, this.showItemPrices = false, this.notes})
      : super(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore());

  final bool lump;
  final bool showItemPrices;
  final String? notes;
  final posted = <String>[];

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async {
    if (path == '/contracting/overview') {
      return {
        'wipAccountCode': '1108',
        'items': [
          {
            'id': 'k-1', 'code': 'K-1', 'titleAr': 'محطة مياه', 'customerName': 'شركة المياه', 'status': 'OPEN',
            'issuedCost': '4000.00', 'returnedCost': '0.00', 'openWip': '1000.00', 'closedCost': '3000.00',
            'invoicedNet': '9000.00', 'invoicedTax': '1260.00', 'invoicedTotal': '10260.00',
            'invoiceCount': 1, 'issueDocuments': 2, 'cost': '4000.00', 'margin': '5000.00', 'marginPercent': 55.56, 'note': null,
          },
        ],
      };
    }
    if (path == '/contracting/reports/margin') {
      return {
        'wipAccountCode': '1108',
        'items': [
          {
            'contractId': 'k-1', 'code': 'K-1', 'titleAr': 'محطة مياه', 'customerName': 'شركة المياه',
            'issuedCost': '4000.00', 'returnedCost': '0.00', 'closedCost': '3000.00', 'openWip': '1000.00',
            'invoicedNet': '9000.00', 'cost': '4000.00', 'margin': '5000.00', 'marginPercent': 55.56,
            'note': null, 'invoiceCount': 1,
          },
        ],
      };
    }
    if (path == '/contracting/contracts/k-1') {
      return {
        'contract': {'id': 'k-1', 'code': 'K-1', 'titleAr': 'محطة مياه', 'customerId': 'c-1', 'status': 'OPEN'},
        'figures': {
          'issuedCost': '4000.00', 'returnedCost': '0.00', 'openWip': '1000.00', 'closedCost': '3000.00',
          'invoicedNet': '9000.00', 'invoicedTax': '1260.00', 'invoicedTotal': '10260.00', 'invoiceCount': 1,
          'issueDocuments': 2, 'cost': '4000.00', 'margin': '5000.00', 'marginPercent': 55.56, 'note': null,
        },
        'vouchers': [
          {'id': 'd-1', 'documentNumber': 'EX-1', 'documentDate': '2026-12-01', 'voucherKind': 'ISSUE', 'status': 'POSTED', 'wipAmount': '4000.00', 'lineCount': 2},
        ],
        'invoices': [
          {
            'id': 'i-1', 'invoiceNumber': 'TI-000001', 'invoiceDate': '2026-12-02', 'pricingMode': lump ? 'LUMP' : 'ITEMIZED',
            'subTotal': '9000.00', 'taxAmount': '1260.00', 'totalAmount': '10260.00', 'wipClosed': '3000.00', 'status': 'POSTED',
          },
        ],
      };
    }
    if (path == '/contracting/invoices/i-1') {
      return {
        'id': 'i-1', 'invoiceNumber': 'TI-000001', 'invoiceDate': '2026-12-02',
        'contractCode': 'K-1', 'titleAr': 'محطة مياه', 'customerName': 'شركة المياه',
        'pricingMode': lump ? 'LUMP' : 'ITEMIZED',
        'showItemPrices': showItemPrices,
        'notes': notes,
        'subTotal': '9000.00', 'taxAmount': '1260.00', 'totalAmount': '10260.00', 'wipClosed': '3000.00',
        'discountAmount': '0.00', 'status': 'POSTED', 'returns': <Map<String, dynamic>>[],
        'lines': [
          {'lineNumber': 1, 'description': 'كابل', 'itemName': 'كابل', 'quantity': '20.0000', 'unitName': 'متر', 'unitPrice': '0.00', 'lineTotal': '0.00'},
          {'lineNumber': 2, 'description': 'لوحة', 'itemName': 'لوحة', 'quantity': '2.0000', 'unitName': 'عدد', 'unitPrice': '0.00', 'lineTotal': '0.00'},
        ],
      };
    }
    return const {};
  }

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async => const [];

  @override
  Future<Map<String, dynamic>> post(String path, {Object? body, String? idempotencyKey}) async {
    posted.add(path);
    return {'id': 'i-1'};
  }
}

Future<_Api> _pump(WidgetTester tester, Widget child, {List<String> permissions = const ['contracting.read', 'contracting.manage', 'contracting.invoice.post'], bool lump = true, bool showItemPrices = false, String? notes}) async {
  tester.view.physicalSize = const Size(1600, 1100);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final api = _Api(lump: lump, showItemPrices: showItemPrices, notes: notes);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api),
        currentUserProvider.overrideWithValue(
          AppUser(id: 'u', username: 'u', fullName: 'User', companyId: 'c', permissions: permissions),
        ),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Scaffold(body: child),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return api;
}

void main() {
  testWidgets('the contracting tab shows the two cost columns, the standing balance and the station margin', (tester) async {
    await _pump(tester, const ContractingTab());

    expect(find.text('المصروف على العقد'), findsOneWidget);
    expect(find.text('المحمّل على الفواتير'), findsOneWidget);
    expect(find.text('الرصيد القائم'), findsOneWidget);
    expect(find.text('ربح المحطة'), findsWidgets);
    expect(find.text('K-1'), findsOneWidget);
    expect(find.text('4000.00'), findsOneWidget);
    expect(find.text('3000.00'), findsOneWidget);
    expect(find.text('1000.00'), findsOneWidget);
    expect(find.text('5000.00'), findsOneWidget);
  });

  testWidgets('opening a station shows its vouchers, its invoices and the cost each invoice was charged', (tester) async {
    await _pump(tester, const ContractingTab());

    await tester.tap(find.text('K-1'));
    await tester.pumpAndSettle();

    expect(find.text('EX-1 · 2026-12-01 · ISSUE'), findsOneWidget);

    // The invoices sit under the vouchers in the same list.
    await tester.dragUntilVisible(
      find.byKey(const ValueKey('invoice-return-TI-000001')),
      find.byType(ListView).last,
      const Offset(0, -200),
    );
    await tester.pumpAndSettle();
    expect(find.text('TI-000001 · 2026-12-02 · مترحّلة'), findsOneWidget);
    expect(find.text('التكلفة المقفولة على الفاتورة'), findsOneWidget);
    // A posted invoice is returned against, not posted again.
    expect(find.byKey(const ValueKey('invoice-return-TI-000001')), findsOneWidget);
    expect(find.byKey(const ValueKey('invoice-post-TI-000001')), findsNothing);
  });

  testWidgets('the print page prints the items with a quantity and a unit and one total line, with no prices', (tester) async {
    late WidgetRef captured;
    await _pump(
      tester,
      Consumer(
        builder: (context, ref, _) {
          captured = ref;
          return TextButton(
            onPressed: () => openContractingInvoicePrint(context, captured, invoiceId: 'i-1', arabic: true),
            child: const Text('فتح'),
          );
        },
      ),
    );

    await tester.tap(find.text('فتح'));
    await tester.pumpAndSettle();

    expect(find.text('إجمالي أعمال التوريد والتركيب'), findsOneWidget);
    expect(find.text('متر'), findsOneWidget);
    expect(find.text('20'), findsOneWidget);
    // No price and no line total column in lump mode.
    expect(find.text('السعر'), findsNothing);
    expect(find.text('0.00'), findsNothing);
    expect(find.text('10260.00'), findsOneWidget);
  });

  testWidgets('an itemized invoice set to totals only shows no item price on screen, and its notes are on the page', (tester) async {
    late WidgetRef captured;
    await _pump(
      tester,
      Consumer(
        builder: (context, ref, _) {
          captured = ref;
          return TextButton(
            onPressed: () => openContractingInvoicePrint(context, captured, invoiceId: 'i-1', arabic: true),
            child: const Text('فتح'),
          );
        },
      ),
      lump: false,
      showItemPrices: false,
      notes: 'التسليم بعد التركيب والاختبار',
    );

    await tester.tap(find.text('فتح'));
    await tester.pumpAndSettle();

    // Itemized, but the invoice says the prices stay off the page.
    expect(find.text('السعر'), findsNothing);
    expect(find.text('0.00'), findsNothing);
    // The money is still there as totals.
    expect(find.text('الإجمالي قبل الضريبة'), findsOneWidget);
    expect(find.text('10260.00'), findsOneWidget);
    // The note the office typed is on the page it prints.
    expect(find.text('ملاحظات'), findsOneWidget);
    expect(find.text('التسليم بعد التركيب والاختبار'), findsOneWidget);
  });

  testWidgets('an itemized invoice that shows its prices still shows the price columns', (tester) async {
    late WidgetRef captured;
    await _pump(
      tester,
      Consumer(
        builder: (context, ref, _) {
          captured = ref;
          return TextButton(
            onPressed: () => openContractingInvoicePrint(context, captured, invoiceId: 'i-1', arabic: true),
            child: const Text('فتح'),
          );
        },
      ),
      lump: false,
      showItemPrices: true,
    );

    await tester.tap(find.text('فتح'));
    await tester.pumpAndSettle();

    expect(find.text('السعر'), findsOneWidget);
    expect(find.text('الإجمالي'), findsWidgets);
    expect(find.text('0.00'), findsWidgets);
    expect(find.text('ملاحظات'), findsNothing);
  });
}
