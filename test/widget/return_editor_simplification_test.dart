import 'package:erp_kayan/app/router/draft_exit_guard.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/return_editor_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'test_harness.dart';

/// «مرتجع جديد»: a form filled in one sitting, so the header is dense and the
/// room goes to the lines being counted instead of the margins around them.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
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
      'invoiceNumber': 'INV-1',
      'invoiceDate': '2026-01-01',
      'status': 'posted',
      'branchId': 'branch',
    },
  ];

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => {
    'id': 'invoice',
    'invoiceNumber': 'INV-1',
    'invoiceDate': '2026-01-01',
    'lines': [
      for (var i = 1; i <= 5; i++)
        {
          'id': 'line-$i',
          'itemCode': 'IT-$i',
          'description': 'Synthetic item $i',
          'quantity': '5',
          'returnedQuantity': '0',
          'unit': 'unit',
        },
    ],
  };
}

Future<void> _pump(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final container = ProviderContainer(
    overrides: [
      apiClientProvider.overrideWithValue(_Api()),
      currentUserProvider.overrideWithValue(
        const AppUser(
          id: 'u',
          username: 'u',
          fullName: 'u',
          companyId: 'c',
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
        builder: (context, state) => Scaffold(
          body: ReturnEditorScreen(
            kind: InvoiceKind.sales,
            navigationKey: state.pageKey,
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
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        routerConfig: router,
      ),
    ),
  );
  await tester.pumpAndSettle();
}

Future<double> _extent(WidgetTester tester) async {
  final state = tester.state<ScrollableState>(find.byType(Scrollable).first);
  return state.position.maxScrollExtent;
}

Future<void> _selectInvoice(WidgetTester tester) async {
  await tester.tap(find.byType(DropdownButtonFormField<String>));
  await tester.pumpAndSettle();
  await tester.tap(find.textContaining('INV-1').last);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('the header is dense: the form starts near the top',
      (tester) async {
    await _pump(tester);

    final form = tester.getTopLeft(
      find.byType(DropdownButtonFormField<String>),
    );
    // The ordinary header put the first field at 101 on this screen.
    expect(form.dy, lessThan(90));
  });

  testWidgets('five return lines need less scrolling than they used to',
      (tester) async {
    await _pump(tester);
    await _selectInvoice(tester);

    // Five lines used to ask for 273 pixels of scrolling; the tighter header,
    // margins and line cards bring that down to 175.
    expect(await _extent(tester), lessThan(200));
  });

  testWidgets('the first four lines are on screen without scrolling',
      (tester) async {
    await _pump(tester);
    await _selectInvoice(tester);

    final quantities = find.widgetWithText(TextField, 'الكمية المرتجعة');
    expect(tester.widgetList(quantities).length, greaterThanOrEqualTo(4));
    for (final element in quantities.evaluate().take(4)) {
      final box = element.renderObject! as RenderBox;
      final bottom = box.localToGlobal(Offset(0, box.size.height)).dy;
      expect(bottom, lessThan(768));
    }
  });

  testWidgets('the save button still follows the lines', (tester) async {
    await _pump(tester);
    await _selectInvoice(tester);

    await tester.drag(find.byType(Scrollable).first, const Offset(0, -400));
    await tester.pumpAndSettle();

    final save = find.byIcon(Icons.save_outlined);
    expect(save, findsOneWidget);
    final lastLine = find.widgetWithText(TextField, 'الكمية المرتجعة').last;
    expect(
      tester.getTopLeft(save).dy,
      greaterThan(tester.getTopLeft(lastLine).dy),
    );
  });
}
