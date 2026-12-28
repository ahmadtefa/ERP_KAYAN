import 'package:erp_kayan/core/json/amount_format.dart';
import 'package:erp_kayan/core/json/json_utils.dart';
import 'package:erp_kayan/features/plugins/data/plugins_data_source.dart';
import 'package:erp_kayan/features/plugins/domain/plugin_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/providers/plugins_providers.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/plugin_screen_page.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

/// The shell drawing a screen it did not write.
///
/// What these cover: the add-on declares columns and fields, the frame draws
/// them with the core table and form controls, money is only ever formatted
/// and never parsed, and a required field is refused before the add-on's
/// endpoint is called. The add-on's own code is not involved in any of it.
class _FakePlugins implements PluginsDataSource {
  _FakePlugins({this.rows = const []});

  final List<Json> rows;
  Map<String, dynamic>? submitted;
  String? submittedEndpoint;

  @override
  Future<List<PluginScreen>> fetchScreens() async => const [];

  @override
  Future<List<Json>> fetchRows(PluginScreen screen, {Map<String, dynamic>? query}) async => rows;

  /// What the add-on's route answers when a `selectRoute` field asks for its
  /// choices, and which route was asked for.
  List<Json> routeRows = const [];
  String? askedRoute;

  @override
  Future<List<PluginFieldOption>> fetchFieldOptions(PluginScreen screen, PluginField field) async {
    askedRoute = '/plugins/${screen.pluginId}/${field.route}';
    return [
      for (final row in routeRows)
        if ('${row[field.optionValue] ?? ''}'.isNotEmpty)
          PluginFieldOption(
            value: '${row[field.optionValue]}',
            labelAr: '${row[field.optionLabel] ?? row['name'] ?? row[field.optionValue]}',
          ),
    ];
  }

  // The administration calls are not exercised by these cases; the screen
  // that drives them has its own test.
  @override
  Future<List<Json>> fetchInstalled() async => const [];

  @override
  Future<Json> reconcile() async => const {};

  @override
  Future<Json> inspect(String packageBase64) async => const {};

  @override
  Future<Json> install(String packageBase64, {bool confirmedUnsigned = false}) async {
    lastUnsignedConfirmation = confirmedUnsigned;
    return const {};
  }

  /// Whether the screen asked for an unsigned package to be installed anyway.
  bool? lastUnsignedConfirmation;

  @override
  Future<List<Json>> refusedInbox() async => const [];

  @override
  Future<Json> acceptRefused(String file) async => const {};

  @override
  Future<Json> activate(String pluginId, String companyId, String key) async => const {};

  @override
  Future<Json> deactivate(String pluginId, String companyId) async => const {};

  @override
  Future<Json> remove(String pluginId, {bool dropData = false}) async => const {};

  /// What a detail screen's route answers, and which path was asked for.
  Json detail = const {};
  String? askedDetail;

  @override
  Future<Json> fetchDetail(PluginScreen screen, Map<String, String> values) async {
    askedDetail = '/plugins/${screen.pluginId}/${screen.endpointFor(values)}';
    return detail;
  }

  @override
  Future<Json> submit(PluginScreen screen, Map<String, dynamic> body) async {
    submittedEndpoint = '/plugins/${screen.pluginId}/${screen.endpoint}';
    submitted = body;
    return const {'ok': true};
  }
}

const _listScreen = PluginScreen(
  pluginId: 'manufacturing',
  pluginNameAr: 'التصنيع',
  id: 'boms',
  titleAr: 'قوائم المواد',
  type: PluginScreenType.list,
  endpoint: 'boms',
  columns: [
    PluginColumn(key: 'code', labelAr: 'الكود'),
    PluginColumn(key: 'unitCost', labelAr: 'تكلفة الوحدة', type: 'money'),
    PluginColumn(key: 'startedOn', labelAr: 'تاريخ البدء', type: 'date'),
  ],
);

const _formScreen = PluginScreen(
  pluginId: 'manufacturing',
  pluginNameAr: 'التصنيع',
  id: 'new-order',
  titleAr: 'أمر إنتاج جديد',
  type: PluginScreenType.form,
  endpoint: 'orders',
  fields: [
    PluginField(key: 'itemId', labelAr: 'الصنف', type: 'select', required: true, options: [
      PluginFieldOption(value: 'a', labelAr: 'صنف أ'),
    ]),
    PluginField(key: 'qty', labelAr: 'الكمية', type: 'number', required: true),
    PluginField(key: 'unitCost', labelAr: 'تكلفة الوحدة', type: 'money'),
    PluginField(key: 'note', labelAr: 'ملاحظة'),
    PluginField(key: 'urgent', labelAr: 'عاجل', type: 'checkbox'),
  ],
);

const _routeFormScreen = PluginScreen(
  pluginId: 'agriculture',
  pluginNameAr: 'الزراعة',
  id: 'new-cycle',
  titleAr: 'دورة زراعية جديدة',
  type: PluginScreenType.form,
  endpoint: 'cycles',
  fields: [
    // The land is not a free-text box: the add-on keeps the list of lands and
    // the shell draws it, so a cycle cannot name a land the add-on does not
    // have.
    PluginField(
      key: 'landName',
      labelAr: 'اسم الأرض',
      type: 'selectRoute',
      required: true,
      route: 'lands',
      optionValue: 'id',
      optionLabel: 'nameAr',
    ),
    PluginField(key: 'qty', labelAr: 'المساحة', type: 'number'),
  ],
);

Future<void> _pump(
  WidgetTester tester, {
  required PluginScreen screen,
  required _FakePlugins plugins,
  List<PluginScreen>? screens,
  Map<String, String> initial = const {},
}) async {
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        pluginsDataSourceProvider.overrideWithValue(plugins),
        pluginScreensProvider.overrideWith((ref) async => screens ?? [screen]),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Scaffold(
          body: PluginScreenPage(
            pluginId: screen.pluginId,
            screenId: screen.id,
            initial: initial,
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

const _detailScreen = PluginScreen(
  pluginId: 'maintenance',
  pluginNameAr: 'الصيانة',
  id: 'order-detail',
  titleAr: 'تفاصيل أمر الصيانة',
  type: PluginScreenType.detail,
  endpoint: 'orders/{id}',
  fields: [
    PluginField(key: 'number', labelAr: 'رقم الأمر'),
    PluginField(key: 'status', labelAr: 'الحالة', type: 'status'),
    PluginField(key: 'invoiceTotal', labelAr: 'الفاتورة', type: 'money'),
  ],
  sections: [
    PluginDetailSection(
      key: 'parts',
      titleAr: 'القطع المستخدمة',
      columns: [
        PluginColumn(key: 'itemName', labelAr: 'الصنف'),
        PluginColumn(key: 'quantity', labelAr: 'الكمية', type: 'number'),
      ],
    ),
  ],
);

const _linesScreen = PluginScreen(
  pluginId: 'dairy',
  pluginNameAr: 'مزرعة الحلاب',
  id: 'new-ration',
  titleAr: 'عليقة جديدة',
  type: PluginScreenType.form,
  endpoint: 'rations',
  fields: [
    PluginField(key: 'nameAr', labelAr: 'اسم العليقة'),
    PluginField(
      key: 'components',
      labelAr: 'المكوّنات',
      type: 'lines',
      lineFields: [
        PluginField(key: 'itemName', labelAr: 'المكوّن'),
        PluginField(key: 'qty', labelAr: 'الكمية', type: 'number'),
        PluginField(key: 'unit', labelAr: 'الوحدة'),
      ],
    ),
  ],
);

void main() {
  testWidgets('a detail screen draws one record, its values and its tables', (tester) async {
    final plugins = _FakePlugins()
      ..detail = {
        'item': {
          'number': 'MO-12',
          'status': 'DELIVERED',
          'invoiceTotal': '1250.5',
        },
        'parts': [
          {'itemName': 'Compressor', 'quantity': 2},
        ],
      };
    await _pump(
      tester,
      screen: _detailScreen,
      plugins: plugins,
      screens: const [_detailScreen],
      // The row that opened the screen carried the order's own number.
      initial: const {'id': 'MO-12'},
    );

    // The path the route was asked for names that record, not a generic list.
    expect(plugins.askedDetail, '/plugins/maintenance/orders/MO-12');
    expect(find.text('MO-12'), findsOneWidget);
    expect(find.text('القطع المستخدمة'), findsOneWidget);
    expect(find.text('Compressor'), findsOneWidget);
    // Money is formatted the program's way, never parsed.
    expect(find.text(formatAmount('1250.5')), findsOneWidget);
  });

  testWidgets('a list screen draws the add-on columns, its title and its name', (tester) async {
    await _pump(
      tester,
      screen: _listScreen,
      plugins: _FakePlugins(rows: [
        {
          'id': '1',
          'code': 'BOM-1',
          'unitCost': '1250.5',
          'startedOn': '2026-12-08T00:00:00.000Z',
        },
      ]),
    );

    expect(find.text('قوائم المواد'), findsOneWidget);
    expect(find.text('التصنيع'), findsOneWidget);
    for (final label in ['الكود', 'تكلفة الوحدة', 'تاريخ البدء']) {
      expect(find.text(label), findsOneWidget);
    }
    expect(find.text('BOM-1'), findsOneWidget);
    // Money arrives as a string and is formatted, never parsed into a double.
    expect(find.text(formatAmount('1250.5')), findsOneWidget);
    expect(find.text('1250.5'), findsNothing);
    // The date column shows the day, not the whole timestamp.
    expect(find.text('2026-12-08'), findsOneWidget);
  });

  testWidgets('a list screen with no rows says so instead of showing an empty table', (tester) async {
    await _pump(tester, screen: _listScreen, plugins: _FakePlugins());

    expect(find.text('لا توجد بيانات للعرض'), findsOneWidget);
    expect(find.text('الكود'), findsNothing);
  });

  testWidgets('a form screen sends the typed values to the add-on endpoint', (tester) async {
    final plugins = _FakePlugins();
    await _pump(tester, screen: _formScreen, plugins: plugins);

    expect(find.text('أمر إنتاج جديد'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('plugin-field-itemId')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('صنف أ').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('plugin-field-qty')), '12');
    await tester.enterText(find.byKey(const ValueKey('plugin-field-unitCost')), '3.75');
    await tester.enterText(find.byKey(const ValueKey('plugin-field-note')), 'دفعة أولى');
    await tester.tap(find.byKey(const ValueKey('plugin-field-urgent')));
    await tester.pumpAndSettle();

    await tester.tap(find.text('حفظ'));
    await tester.pumpAndSettle();

    expect(plugins.submittedEndpoint, '/plugins/manufacturing/orders');
    expect(plugins.submitted, {
      'itemId': 'a',
      'qty': 12,
      'unitCost': '3.75',
      'note': 'دفعة أولى',
      'urgent': true,
    });
    expect(find.text('تم الحفظ'), findsOneWidget);
  });

  testWidgets('a lines field sends every row it holds, as one body', (tester) async {
    final plugins = _FakePlugins();
    await _pump(tester, screen: _linesScreen, plugins: plugins);

    // The form opens with one empty row, and a second one is added in place.
    await tester.enterText(find.byKey(const ValueKey('plugin-field-nameAr')), 'عليقة الصباح');
    await tester.enterText(find.byKey(const ValueKey('plugin-line-components-0-itemName')), 'ذرة');
    await tester.enterText(find.byKey(const ValueKey('plugin-line-components-0-qty')), '2.5');
    await tester.tap(find.byKey(const ValueKey('plugin-line-add-components')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('plugin-line-components-1-itemName')), 'صويا');
    await tester.enterText(find.byKey(const ValueKey('plugin-line-components-1-qty')), '1');

    await tester.tap(find.text('حفظ'));
    await tester.pumpAndSettle();

    // Two rows in one save, each its own object, the number kept a number, and
    // the untouched header field travelling beside them.
    expect(plugins.submittedEndpoint, '/plugins/dairy/rations');
    expect(plugins.submitted, {
      'nameAr': 'عليقة الصباح',
      'components': [
        {'itemName': 'ذرة', 'qty': 2.5, 'unit': ''},
        {'itemName': 'صويا', 'qty': 1, 'unit': ''},
      ],
    });
  });

  testWidgets('a required field is refused before the add-on is called', (tester) async {
    final plugins = _FakePlugins();
    await _pump(tester, screen: _formScreen, plugins: plugins);

    await tester.tap(find.text('حفظ'));
    await tester.pumpAndSettle();

    expect(plugins.submitted, isNull);
    expect(find.text('هذا الحقل مطلوب'), findsWidgets);
  });

  testWidgets('a screen the server no longer lists explains itself instead of a blank page', (tester) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          pluginsDataSourceProvider.overrideWithValue(_FakePlugins()),
          pluginScreensProvider.overrideWith((ref) async => const <PluginScreen>[]),
        ],
        child: MaterialApp(
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(
            body: PluginScreenPage(pluginId: 'manufacturing', screenId: 'boms'),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('هذه الشاشة غير متاحة'), findsOneWidget);
  });

  testWidgets('a list screen draws the actions it declares as buttons, not as menu entries', (tester) async {
    const orders = PluginScreen(
      pluginId: 'maintenance',
      pluginNameAr: 'الصيانة',
      id: 'orders',
      titleAr: 'أوامر الصيانة',
      type: PluginScreenType.list,
      endpoint: 'orders',
      columns: [PluginColumn(key: 'number', labelAr: 'رقم الأمر')],
      actions: ['new-order'],
    );
    const form = PluginScreen(
      pluginId: 'maintenance',
      pluginNameAr: 'الصيانة',
      id: 'new-order',
      titleAr: 'أمر صيانة جديد',
      type: PluginScreenType.form,
      endpoint: 'new-order',
      fields: [PluginField(key: 'fault', labelAr: 'العطل')],
    );

    await _pump(
      tester,
      screen: orders,
      screens: const [orders, form],
      plugins: _FakePlugins(rows: [
        {'id': '1', 'number': 'SP-1'},
      ]),
    );

    // The declared action is a button on the screen that starts it.
    expect(find.byKey(const ValueKey('plugin-action-new-order')), findsOneWidget);
    expect(find.text('أمر صيانة جديد'), findsOneWidget);
    // And nothing offers the whole catalogue as a wall of buttons.
    expect(find.byType(ActionChip), findsNothing);
  });

  testWidgets('the add-on settings are not repeated as a header button', (tester) async {
    const settingsScreen = PluginScreen(
      pluginId: 'manufacturing',
      pluginNameAr: 'التصنيع',
      id: 'settings-save',
      titleAr: 'إعدادات الصيانة',
      type: PluginScreenType.form,
      endpoint: 'settings',
      fields: [PluginField(key: 'laborAccount', labelAr: 'حساب العمالة')],
    );
    await _pump(
      tester,
      screen: _listScreen,
      plugins: _FakePlugins(rows: const []),
      screens: const [_listScreen, settingsScreen],
    );

    // Settings are an entry in the side menu, the same as every other screen
    // of the add-on. A button in the header of every screen opened the same
    // form the menu already offers, which the owner read as clutter.
    expect(find.byKey(const ValueKey('plugin-settings')), findsNothing);
    // The form itself is still a screen of the add-on, which is what the side
    // menu draws; this page never removes a screen from the list.
  });

  testWidgets('an add-on that declares no actions keeps one commands menu', (tester) async {
    const orders = PluginScreen(
      pluginId: 'maintenance',
      pluginNameAr: 'الصيانة',
      id: 'orders',
      titleAr: 'أوامر الصيانة',
      type: PluginScreenType.list,
      endpoint: 'orders',
      columns: [PluginColumn(key: 'number', labelAr: 'رقم الأمر')],
    );
    const form = PluginScreen(
      pluginId: 'maintenance',
      pluginNameAr: 'الصيانة',
      id: 'new-order',
      titleAr: 'أمر صيانة جديد',
      type: PluginScreenType.form,
      endpoint: 'new-order',
      fields: [PluginField(key: 'fault', labelAr: 'العطل')],
    );

    await _pump(
      tester,
      screen: orders,
      screens: const [orders, form],
      plugins: _FakePlugins(),
    );

    expect(find.byKey(const ValueKey('plugin-commands')), findsOneWidget);
    expect(find.byKey(const ValueKey('plugin-action-new-order')), findsNothing);
  });

  testWidgets('the commands menu is not repeated on every screen of the add-on', (tester) async {
    const lands = PluginScreen(
      pluginId: 'agriculture',
      pluginNameAr: 'الزراعة',
      id: 'lands',
      titleAr: 'الأراضي',
      type: PluginScreenType.list,
      endpoint: 'lands',
      columns: [PluginColumn(key: 'name', labelAr: 'اسم الأرض')],
    );
    const harvests = PluginScreen(
      pluginId: 'agriculture',
      pluginNameAr: 'الزراعة',
      id: 'harvests',
      titleAr: 'الحصاد',
      type: PluginScreenType.list,
      endpoint: 'harvests',
      columns: [PluginColumn(key: 'date', labelAr: 'التاريخ')],
    );
    const form = PluginScreen(
      pluginId: 'agriculture',
      pluginNameAr: 'الزراعة',
      id: 'new-land',
      titleAr: 'أرض جديدة',
      type: PluginScreenType.form,
      endpoint: 'new-land',
      fields: [PluginField(key: 'name', labelAr: 'اسم الأرض')],
    );

    // The add-on's first screen keeps the menu.
    await _pump(
      tester,
      screen: lands,
      screens: const [lands, harvests, form],
      plugins: _FakePlugins(),
    );
    expect(find.byKey(const ValueKey('plugin-commands')), findsOneWidget);

    // Any later screen does not: the same forms are in the menu beside it.
    await _pump(
      tester,
      screen: harvests,
      screens: const [lands, harvests, form],
      plugins: _FakePlugins(),
    );
    expect(find.byKey(const ValueKey('plugin-commands')), findsNothing);
  });

  testWidgets('a form opened from a row starts with the row value already filled', (tester) async {
    const orders = PluginScreen(
      pluginId: 'maintenance',
      pluginNameAr: 'الصيانة',
      id: 'orders',
      titleAr: 'أوامر الصيانة',
      type: PluginScreenType.list,
      endpoint: 'orders',
      columns: [PluginColumn(key: 'number', labelAr: 'رقم الأمر')],
      rowActions: [
        PluginRowAction(screenId: 'order-status', field: 'number', from: 'number'),
      ],
    );
    const form = PluginScreen(
      pluginId: 'maintenance',
      pluginNameAr: 'الصيانة',
      id: 'order-status',
      titleAr: 'تغيير حالة الأمر',
      type: PluginScreenType.form,
      endpoint: 'order-status',
      fields: [
        PluginField(key: 'number', labelAr: 'رقم الأمر', required: true),
        PluginField(key: 'status', labelAr: 'الحالة'),
      ],
    );
    final plugins = _FakePlugins(rows: [
      {'id': '1', 'number': 'SP-2026-00007'},
    ]);

    // The row carries its own number into the form's address.
    final router = GoRouter(
      initialLocation: '/addons/maintenance/orders',
      routes: [
        GoRoute(
          path: '/addons/:plugin/:screen',
          builder: (context, state) => Scaffold(
            body: PluginScreenPage(
              pluginId: state.pathParameters['plugin']!,
              screenId: state.pathParameters['screen']!,
              initial: state.uri.queryParameters,
            ),
          ),
        ),
      ],
    );
    addTearDown(router.dispose);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          pluginsDataSourceProvider.overrideWithValue(plugins),
          pluginScreensProvider.overrideWith((ref) async => const [orders, form]),
        ],
        child: MaterialApp.router(
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          routerConfig: router,
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byIcon(Icons.more_horiz).first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('تغيير حالة الأمر').last);
    await tester.pumpAndSettle();

    expect(router.routeInformationProvider.value.uri.path, '/addons/maintenance/order-status');
    expect(router.routeInformationProvider.value.uri.queryParameters['number'], 'SP-2026-00007');
    final field = tester.widget<TextFormField>(find.byKey(const ValueKey('plugin-field-number')));
    expect(field.controller!.text, 'SP-2026-00007');
  });

  testWidgets('a selectRoute field draws the add-on\'s own list and saves the chosen value', (tester) async {
    final plugins = _FakePlugins();
    plugins.routeRows = [
      {'id': 'land-1', 'nameAr': 'أرض القبلي'},
      {'id': 'land-2', 'nameAr': 'أرض البحري'},
    ];
    await _pump(tester, screen: _routeFormScreen, plugins: plugins);

    // The list came from the add-on's route, not from the manifest.
    expect(plugins.askedRoute, '/plugins/agriculture/lands');
    expect(find.text('اسم الأرض *'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('plugin-field-landName')));
    await tester.pumpAndSettle();
    expect(find.text('أرض القبلي'), findsWidgets);
    await tester.tap(find.text('أرض القبلي').last);
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const ValueKey('plugin-field-qty')), '3');
    await tester.tap(find.text('حفظ').last);
    await tester.pumpAndSettle();

    expect(plugins.submittedEndpoint, '/plugins/agriculture/cycles');
    expect(plugins.submitted?['landName'], 'land-1');
  });

  testWidgets('a selectRoute field keeps a stored value its route no longer lists', (tester) async {
    final plugins = _FakePlugins();
    plugins.routeRows = [
      {'id': 'land-2', 'nameAr': 'أرض البحري'},
    ];
    await _pump(
      tester,
      screen: _routeFormScreen,
      plugins: plugins,
      initial: const {'landName': 'land-1'},
    );

    // The row still carries a land the add-on has since removed: it stays
    // visible and stays saved, instead of being silently dropped.
    expect(find.text('land-1'), findsOneWidget);
  });
}
