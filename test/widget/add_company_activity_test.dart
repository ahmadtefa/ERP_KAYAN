import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/settings/presentation/widgets/add_company_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// The activity is chosen when the company is made, and its key is pasted in the
/// same card.
///
/// The activity decides the screens the company works with; it does not switch
/// anything on. The key is what does, and a company made with an activity whose
/// key has not arrived is shown its own number - the number a supplier issues a
/// key for - with a key box right there, so nobody has to hunt for it.
class _Api extends ApiClient {
  _Api(this.answer)
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3213/api/v1'),
        FakeTokenStore(),
      );

  final Map<String, dynamic> answer;
  final List<Map<String, dynamic>> posted = [];

  @override
  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async {
    posted.add({'path': path, 'body': body});
    return answer;
  }
}

const _admin = AppUser(
  id: 'u',
  username: 'u',
  fullName: 'User',
  companyId: 'fixture-company',
  isSuperAdmin: true,
);

Future<_Api> _pump(WidgetTester tester, Map<String, dynamic> answer) async {
  tester.view.physicalSize = const Size(1500, 2400);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final api = _Api(answer);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        currentUserProvider.overrideWithValue(_admin),
        apiClientProvider.overrideWithValue(api),
      ],
      child: wrapWithApp(
        child: const Scaffold(
          body: SingleChildScrollView(child: AddCompanyCard()),
        ),
      ),
    ),
  );
  await tester.tap(find.byKey(const Key('openAddCompany')));
  await tester.pumpAndSettle();
  return api;
}

Future<void> _fill(WidgetTester tester, {required String activity}) async {
  final fields = find.byType(TextField);
  await tester.enterText(fields.at(0), 'FARM');
  await tester.enterText(fields.at(1), 'المزرعة');
  await tester.enterText(fields.at(2), 'The farm');
  await tester.enterText(fields.at(3), 'admin-farm');
  await tester.enterText(
    find.byKey(const Key('addCompanyPassword')),
    'password-one-1',
  );
  await tester.enterText(
    find.byKey(const Key('addCompanyConfirm')),
    'password-one-1',
  );
  await tester.tap(find.byKey(const Key('addCompanyActivity')));
  await tester.pumpAndSettle();
  await tester.tap(find.text(activity).last);
  await tester.pumpAndSettle();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a shop sends no activity and asks for no key', (tester) async {
    final api = await _pump(tester, {
      'companyId': 'new-company',
      'activity': 'NORMAL',
      'addon': null,
    });
    await _fill(tester, activity: 'Shop');

    // A shop has no key to paste: the field is not offered at all.
    expect(find.byKey(const Key('newCompanyActivityKey')), findsNothing);

    await tester.tap(find.byKey(const Key('addCompanySubmit')));
    await tester.pumpAndSettle();

    final body = api.posted.single['body'] as Map<String, dynamic>;
    expect(body['activity'], 'NORMAL');
    expect(body.containsKey('pluginKey'), isFalse);
    // Nothing is left to activate, so no key step appears.
    expect(find.byKey(const Key('activateNewCompanyActivity')), findsNothing);
  });

  testWidgets('a farm sends its activity and offers the key step for its number',
      (tester) async {
    final api = await _pump(tester, {
      'companyId': 'company-farm-id',
      'activity': 'AGRICULTURE',
      'addon': {'id': 'agriculture', 'activated': false, 'problem': null},
    });
    await _fill(tester, activity: 'Agriculture');

    // The key box is offered while the company is being made, for a person who
    // already holds the key.
    expect(find.text('Activity key, if you already have it'), findsOneWidget);

    await tester.tap(find.byKey(const Key('addCompanySubmit')));
    await tester.pumpAndSettle();

    final body = api.posted.single['body'] as Map<String, dynamic>;
    expect(body['activity'], 'AGRICULTURE');

    // The company exists; its activity still needs the key, and the number the
    // supplier issues it for is on the screen.
    expect(find.byKey(const Key('newCompanyId')), findsOneWidget);
    expect(find.text('company-farm-id'), findsOneWidget);
    expect(find.byKey(const Key('activateNewCompanyActivity')), findsOneWidget);
  });

  testWidgets('an activity that came with its key needs no second step',
      (tester) async {
    final api = await _pump(tester, {
      'companyId': 'company-farm-id',
      'activity': 'AGRICULTURE',
      'addon': {'id': 'agriculture', 'activated': true, 'problem': null},
    });
    await _fill(tester, activity: 'Agriculture');

    // The key field on the form itself, for a person who already holds one.
    await tester.enterText(find.byType(TextField).last, 'KYNP1.abc.def');
    await tester.tap(find.byKey(const Key('addCompanySubmit')));
    await tester.pumpAndSettle();

    final body = api.posted.single['body'] as Map<String, dynamic>;
    expect(body['activity'], 'AGRICULTURE');
    expect(body['pluginKey'], 'KYNP1.abc.def');
    expect(find.byKey(const Key('activateNewCompanyActivity')), findsNothing);
  });

  testWidgets('every activity the program runs is offered', (tester) async {
    await _pump(tester, const {'companyId': 'x', 'activity': 'NORMAL'});

    await tester.tap(find.byKey(const Key('addCompanyActivity')));
    await tester.pumpAndSettle();

    for (final label in [
      'Shop',
      'Agriculture',
      'Manufacturing',
      'Advanced manufacturing',
      'Maintenance',
      'Dairy farm',
      'Contracting',
    ]) {
      expect(find.text(label), findsWidgets, reason: label);
    }
    expect(tester.takeException(), isNull);
  });
}
