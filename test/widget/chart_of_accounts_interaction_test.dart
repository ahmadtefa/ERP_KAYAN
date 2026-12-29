import 'dart:async';

import 'package:erp_kayan/app/router/draft_exit_guard.dart';
import 'package:erp_kayan/core/error/failure.dart';
import 'package:erp_kayan/features/accounting/data/datasources/chart_of_accounts_data_source.dart';
import 'package:erp_kayan/features/accounting/domain/entities/account.dart';
import 'package:erp_kayan/features/accounting/domain/entities/account_type.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/chart_of_accounts_screen.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

class _ChartSource implements ChartOfAccountsDataSource {
  final List<Account> accounts = [
    const Account(id: 'root', companyId: 'c', code: '1', name: 'Assets',
        nameEn: 'Assets', nameAr: 'أصول', type: AccountType.asset, isPostable: false),
    const Account(id: 'child', companyId: 'c', code: '11', name: 'Current',
        nameEn: 'Current', nameAr: 'متداولة', type: AccountType.asset,
        parentId: 'root', isPostable: false),
    const Account(id: 'leaf', companyId: 'c', code: '1101', name: 'Cash',
        nameEn: 'Cash', nameAr: 'نقدية', type: AccountType.asset, parentId: 'child'),
    const Account(id: 'other', companyId: 'c', code: '2', name: 'Liabilities',
        nameEn: 'Liabilities', nameAr: 'التزامات', type: AccountType.liability),
  ];
  int loads = 0;
  AccountInput? createdInput;
  AccountInput? updatedInput;
  String? updatedId;
  bool failCreate = false;
  Failure? createError;
  bool commitBeforeFailure = false;
  int createAttempts = 0;
  Completer<Account>? createHold;

  @override
  Future<List<Account>> fetchAccounts() async { loads++; return [...accounts]; }
  @override
  Future<String> suggestCode({String? parentId}) async => '3';
  @override
  Future<Account> createAccount(AccountInput input) async {
    createAttempts++;
    createdInput = input;
    if (createHold != null) return createHold!.future;
    if (createError != null) throw createError!;
    if (failCreate && !commitBeforeFailure) throw StateError('Synthetic save failure');
    final account = Account(id: 'new', companyId: 'c', code: input.code ?? '3',
        name: input.nameEn, nameEn: input.nameEn, nameAr: input.nameAr, type: input.type);
    accounts.add(account);
    if (failCreate) throw StateError('Synthetic response lost after commit');
    return account;
  }
  @override
  Future<Account> updateAccount(String id, AccountInput input) async {
    updatedId = id;
    updatedInput = input;
    return accounts.firstWhere((account) => account.id == id);
  }
  @override
  Future<Account> setActive(String id, {required bool isActive}) => throw UnimplementedError();
  @override
  Future<void> deleteAccount(String id) => throw UnimplementedError();
}

Future<void> _open(WidgetTester tester, _ChartSource source, {AppUser? user}) async {
  tester.view.physicalSize = const Size(1400, 900);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(ProviderScope(
    overrides: [
      chartOfAccountsDataSourceProvider.overrideWithValue(source),
      currentUserProvider.overrideWithValue(user ?? const AppUser(id:'u',username:'u',fullName:'User',companyId:'c',isSuperAdmin:true)),
      exportCapabilitiesProvider.overrideWith((ref) async => ExportCapabilities.unknown),
    ],
    child: MaterialApp(
      locale: const Locale('en'),
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: const Scaffold(body: ChartOfAccountsScreen()),
    ),
  ));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('read-only chart keeps navigation but hides all mutations', (tester) async {
    await _open(tester, _ChartSource(), user:const AppUser(id:'u',username:'u',fullName:'Reader',companyId:'c',permissions:['accounting.accounts.read']));
    expect(find.text('New account'),findsNothing);
    expect(find.byTooltip('Edit account'),findsNothing);
    expect(find.byTooltip('Deactivate account'),findsNothing);
    expect(find.byTooltip('Delete account'),findsNothing);
    expect(find.byTooltip('Collapse subaccounts'),findsWidgets);
    expect(find.byTooltip('Refresh'),findsOneWidget);
  });

  testWidgets('chart exposes only the actions granted to each role', (tester) async {
    await _open(tester, _ChartSource(), user:const AppUser(id:'u',username:'u',fullName:'Updater',companyId:'c',permissions:['accounting.accounts.update']));
    expect(find.text('New account'),findsNothing);
    expect(find.byTooltip('Edit account'),findsWidgets);
    expect(find.byTooltip('Deactivate account'),findsWidgets);
    expect(find.byTooltip('Delete account'),findsNothing);
  });

  testWidgets('create-only chart exposes creation but not other mutations', (tester) async {
    await _open(tester, _ChartSource(), user:const AppUser(id:'u',username:'u',fullName:'Creator',companyId:'c',permissions:['accounting.accounts.create']));
    expect(find.text('New account'),findsOneWidget);
    expect(find.byTooltip('Edit account'),findsNothing);
    expect(find.byTooltip('Deactivate account'),findsNothing);
    expect(find.byTooltip('Delete account'),findsNothing);
  });

  testWidgets('delete-only chart exposes deletion but not other mutations', (tester) async {
    await _open(tester, _ChartSource(), user:const AppUser(id:'u',username:'u',fullName:'Deleter',companyId:'c',permissions:['accounting.accounts.delete']));
    expect(find.text('New account'),findsNothing);
    expect(find.byTooltip('Edit account'),findsNothing);
    expect(find.byTooltip('Deactivate account'),findsNothing);
    expect(find.byTooltip('Delete account'),findsWidgets);
  });

  testWidgets('collapse hides all descendants, expand restores them', (tester) async {
    final source = _ChartSource();
    await _open(tester, source);
    expect(find.textContaining('1101  Cash'), findsOneWidget);
    await tester.tap(find.byTooltip('Collapse subaccounts').first);
    await tester.pumpAndSettle();
    expect(find.textContaining('11  Current'), findsNothing);
    expect(find.textContaining('1101  Cash'), findsNothing);
    expect(find.textContaining('2  Liabilities'), findsOneWidget);
    await tester.tap(find.byTooltip('Expand subaccounts'));
    await tester.pumpAndSettle();
    expect(find.textContaining('1101  Cash'), findsOneWidget);
  });

  testWidgets('refresh actually reloads the chart', (tester) async {
    final source = _ChartSource();
    await _open(tester, source);
    final before = source.loads;
    source.accounts.add(const Account(id: 'later', companyId: 'c', code: '3',
      name: 'Capital', nameEn: 'Capital', nameAr: 'رأس المال', type: AccountType.equity));
    await tester.tap(find.byTooltip('Refresh'));
    await tester.pumpAndSettle();
    expect(source.loads, greaterThan(before));
    expect(find.textContaining('3  Capital'), findsOneWidget);
  });

  testWidgets('long parent account names fit the editor and retain the selected parent', (tester) async {
    final source = _ChartSource();
    const longName = 'A synthetic parent account with a very long name for a narrow selection field';
    source.accounts.add(const Account(id:'long',companyId:'c',code:'SYN-VERY-LONG-CODE',
      name:longName,nameEn:longName,nameAr:'حساب تجريبي طويل',type:AccountType.asset));
    await _open(tester,source);
    await tester.tap(find.text('New account')); await tester.pumpAndSettle();
    expect(tester.takeException(),isNull);
    await tester.tap(find.byWidgetPredicate((w) => w.key.toString().contains('parent-account'))); await tester.pumpAndSettle();
    await tester.tap(find.textContaining(longName).last); await tester.pumpAndSettle();
    expect(tester.takeException(),isNull);
    await tester.enterText(find.widgetWithText(TextField,'Name in Arabic'),'حساب تجريبي');
    await tester.enterText(find.widgetWithText(TextField,'Name in English'),'Synthetic child');
    await tester.tap(find.text('Save')); await tester.pumpAndSettle();
    expect(source.createdInput?.parentId,'long');
  });

  testWidgets('new account form creates and reloads the chart', (tester) async {
    final source = _ChartSource();
    await _open(tester, source);
    await tester.tap(find.text('New account'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Name in Arabic'), 'أصل جديد');
    await tester.enterText(find.widgetWithText(TextField, 'Name in English'), 'New asset');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(source.createdInput, isNotNull);
    expect(source.createdInput!.toCreateJson().containsKey('isActive'), isFalse);
    expect(find.textContaining('3  New asset'), findsOneWidget);
  });
  testWidgets('detaching an account sends explicit null and its original parent', (tester) async {
    final source = _ChartSource();
    await _open(tester, source);
    final row = find.byKey(const ValueKey('leaf'));
    await tester.tap(find.descendant(of: row, matching: find.byTooltip('Edit account')));
    await tester.pumpAndSettle();
    await tester.tap(find.byWidgetPredicate((w) => w.key.toString().contains('parent-account')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('No parent (top-level)').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(source.updatedId, 'leaf');
    final payload = source.updatedInput!.toUpdateJson();
    expect(payload.containsKey('parentId'), isTrue);
    expect(payload['parentId'], isNull);
    expect(payload['expectedParentId'], 'child');
  });

  testWidgets('editing a name does not resend an unchanged parent', (tester) async {
    final source = _ChartSource();
    await _open(tester, source);
    final row = find.byKey(const ValueKey('leaf'));
    await tester.tap(find.descendant(of: row, matching: find.byTooltip('Edit account')));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Name in English'), 'Edited cash');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(source.updatedId, 'leaf');
    expect(source.updatedInput!.toUpdateJson().containsKey('parentId'), isFalse);
    expect(source.updatedInput!.toUpdateJson().containsKey('expectedParentId'), isFalse);
  });

  testWidgets('an uncertain save preserves the draft and refuses blind retry', (tester) async {
    final source = _ChartSource()..failCreate = true..commitBeforeFailure = true;
    await _open(tester, source);
    await tester.tap(find.text('New account'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Name in Arabic'), 'أصل جديد');
    await tester.enterText(find.widgetWithText(TextField, 'Name in English'), 'New asset');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsNWidgets(2));
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.widgetWithText(TextField, 'Name in English')).controller!.text,
        'New asset');
    expect(find.textContaining('The save result is uncertain'), findsOneWidget);
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Save')).onPressed, isNull);
    expect(source.createAttempts, 1);
    expect(source.loads, greaterThan(1));
    expect(source.accounts.where((account) => account.nameEn == 'New asset'), hasLength(1));
  });

  testWidgets('account save preserves HTTP status and hides a 5xx body', (tester) async {
    final source = _ChartSource()..createError = const ApiFailure('بيانات مصطنعة خاصة لا تعرض',statusCode:503);
    await _open(tester, source);
    await tester.tap(find.text('New account')); await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Name in Arabic'), 'أصل جديد');
    await tester.enterText(find.widgetWithText(TextField, 'Name in English'), 'New asset');
    await tester.tap(find.text('Save')); await tester.pumpAndSettle();
    expect(find.textContaining('بيانات مصطنعة خاصة'),findsNothing);
    expect(find.textContaining('result could not be confirmed'),findsOneWidget);
    await tester.tap(find.text('OK')); await tester.pumpAndSettle();
    expect(find.textContaining('The save result is uncertain'),findsOneWidget);
    expect(source.createAttempts,1);
  });

  testWidgets('cancel and system back ask before discarding edited fields', (tester) async {
    final source = _ChartSource();
    await _open(tester, source);
    await tester.tap(find.text('New account'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Name in English'), 'Unsaved asset');
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(find.text('Unsaved changes'), findsOneWidget);
    await tester.tap(find.text('Keep editing'));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.widgetWithText(TextField, 'Name in English')).controller!.text,
        'Unsaved asset');
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('Unsaved changes'), findsOneWidget);
    await tester.tap(find.text('Discard changes'));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(TextField, 'Name in English'), findsNothing);
    expect(source.createdInput, isNull);
  });

  testWidgets('routed chart navigation preserves or discards its open draft', (tester) async {
    tester.view.physicalSize = const Size(1400, 900); tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize); addTearDown(tester.view.resetDevicePixelRatio);
    final source = _ChartSource();
    final container = ProviderContainer(overrides:[
      chartOfAccountsDataSourceProvider.overrideWithValue(source),
      currentUserProvider.overrideWithValue(const AppUser(id:'u',username:'u',fullName:'User',companyId:'c',isSuperAdmin:true)),
      exportCapabilitiesProvider.overrideWith((ref) async => ExportCapabilities.unknown),
    ]);
    addTearDown(container.dispose);
    final router = GoRouter(initialLocation:'/chart',routes:[
      GoRoute(path:'/chart', onExit:(_,state) => container.read(draftExitGuardProvider).canLeave(state.pageKey),
        builder:(_,state) => Scaffold(body:ChartOfAccountsScreen(navigationKey:state.pageKey))),
      GoRoute(path:'/home', builder:(_,_) => const Scaffold(body:Text('Home destination'))),
    ]);
    addTearDown(router.dispose);
    await tester.pumpWidget(UncontrolledProviderScope(container:container,
      child:MaterialApp.router(locale:const Locale('en'),localizationsDelegates:AppLocalizations.localizationsDelegates,
        supportedLocales:AppLocalizations.supportedLocales,routerConfig:router)));
    await tester.pumpAndSettle();
    await tester.tap(find.text('New account')); await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Name in English'), 'Unsaved chart');
    router.go('/home'); await tester.pumpAndSettle();
    expect(find.text('Unsaved changes'),findsOneWidget);
    await tester.tap(find.text('Keep editing')); await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.widgetWithText(TextField, 'Name in English')).controller!.text,'Unsaved chart');
    router.go('/home'); await tester.pumpAndSettle();
    await tester.tap(find.text('Discard changes')); await tester.pumpAndSettle();
    expect(find.text('Home destination'),findsOneWidget);
    expect(find.widgetWithText(TextField, 'Name in English'),findsNothing);
    expect(source.createAttempts,0);
    expect(tester.takeException(),isNull);
  });

  testWidgets('routed chart navigation waits for a pending save', (tester) async {
    tester.view.physicalSize = const Size(1400, 900); tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize); addTearDown(tester.view.resetDevicePixelRatio);
    final source = _ChartSource()..createHold = Completer<Account>();
    final container = ProviderContainer(overrides:[chartOfAccountsDataSourceProvider.overrideWithValue(source),
      currentUserProvider.overrideWithValue(const AppUser(id:'u',username:'u',fullName:'User',companyId:'c',isSuperAdmin:true)),
      exportCapabilitiesProvider.overrideWith((ref) async => ExportCapabilities.unknown)]);
    addTearDown(container.dispose);
    final router = GoRouter(initialLocation:'/chart',routes:[
      GoRoute(path:'/chart', onExit:(_,state) => container.read(draftExitGuardProvider).canLeave(state.pageKey),
        builder:(_,state) => Scaffold(body:ChartOfAccountsScreen(navigationKey:state.pageKey))),
      GoRoute(path:'/home', builder:(_,_) => const Scaffold(body:Text('Home destination'))),
    ]);
    addTearDown(router.dispose);
    await tester.pumpWidget(UncontrolledProviderScope(container:container,
      child:MaterialApp.router(locale:const Locale('en'),localizationsDelegates:AppLocalizations.localizationsDelegates,
        supportedLocales:AppLocalizations.supportedLocales,routerConfig:router)));
    await tester.pumpAndSettle();
    await tester.tap(find.text('New account')); await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField,'Name in Arabic'),'أصل جديد');
    await tester.enterText(find.widgetWithText(TextField,'Name in English'),'New asset');
    await tester.tap(find.text('Save')); await tester.pump();
    expect(source.createAttempts,1);
    router.go('/home'); await tester.pumpAndSettle();
    expect(find.text('Home destination'),findsNothing);
    expect(find.text('Unsaved changes'),findsNothing);
    source.createHold!.complete(const Account(id:'saved',companyId:'c',code:'3',name:'New asset',
      nameEn:'New asset',nameAr:'أصل جديد',type:AccountType.asset));
    await tester.pumpAndSettle();
    expect(tester.takeException(),isNull);
  });

  testWidgets('a refused account shows each reason under its field and can be corrected', (tester) async {
    final source = _ChartSource()..createError = const ApiFailure('x',statusCode:400,code:'VALIDATION_FAILED',
      fieldErrors:{'code':'رقم الحساب مستخدم بالفعل','nameEn':'الاسم الإنجليزي طويل'});
    await _open(tester, source);
    await tester.tap(find.text('New account')); await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Name in Arabic'), 'أصل جديد');
    await tester.enterText(find.widgetWithText(TextField, 'Name in English'), 'New asset');
    await tester.tap(find.text('Save')); await tester.pumpAndSettle();
    expect(find.text('رقم الحساب مستخدم بالفعل'),findsOneWidget);
    expect(find.text('الاسم الإنجليزي طويل'),findsOneWidget);
    expect(find.byType(AlertDialog),findsOneWidget); // the account dialog itself, no error dialog on top
    expect(find.textContaining('The save result is uncertain'),findsNothing);
    expect(tester.widget<TextField>(find.widgetWithText(TextField, 'Name in English')).controller!.text,'New asset');
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Save')).onPressed, isNotNull);
    await tester.enterText(find.widgetWithText(TextField, 'Name in English'), 'New asset 2');
    await tester.pump();
    expect(find.text('الاسم الإنجليزي طويل'),findsNothing);
    expect(find.text('رقم الحساب مستخدم بالفعل'),findsOneWidget);
    source.createError = null;
    await tester.tap(find.text('Save')); await tester.pumpAndSettle();
    expect(source.createAttempts,2);
    expect(source.accounts.where((a) => a.nameEn == 'New asset 2'),hasLength(1));
  });
}
