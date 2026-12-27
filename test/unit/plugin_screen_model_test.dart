import 'package:erp_kayan/features/plugins/domain/plugin_screen.dart';
import 'package:flutter_test/flutter_test.dart';

/// What the shell reads out of the add-on screens payload.
///
/// The payload is the frame's contract with an add-on it did not write, so it
/// is read defensively: a screen the add-on declared with a column type the
/// shell does not know must still draw, and two add-ons that both name a
/// screen `main` must not share one address.
void main() {
  test('reads a list screen with its columns and permission', () {
    final screen = PluginScreen.fromJson(const {
      'pluginId': 'manufacturing',
      'pluginNameAr': 'التصنيع',
      'id': 'boms',
      'titleAr': 'قوائم المواد',
      'type': 'list',
      'endpoint': 'boms',
      'permission': 'plugin.manufacturing.boms.read',
      'columns': [
        {'key': 'code', 'labelAr': 'الكود'},
        {'key': 'unitCost', 'labelAr': 'تكلفة الوحدة', 'type': 'money'},
      ],
    });

    expect(screen.type, PluginScreenType.list);
    expect(screen.titleAr, 'قوائم المواد');
    expect(screen.pluginNameAr, 'التصنيع');
    expect(screen.columns.map((c) => c.labelAr), ['الكود', 'تكلفة الوحدة']);
    expect(screen.columns.last.type, 'money');
    expect(screen.permission, 'plugin.manufacturing.boms.read');
    expect(screen.fields, isEmpty);
  });

  test('reads a form screen with its fields, options and required flags', () {
    final screen = PluginScreen.fromJson(const {
      'pluginId': 'manufacturing',
      'pluginNameAr': 'التصنيع',
      'id': 'new-order',
      'titleAr': 'أمر إنتاج جديد',
      'type': 'form',
      'endpoint': 'orders',
      'fields': [
        {'key': 'itemId', 'labelAr': 'الصنف', 'type': 'select', 'required': true, 'options': [
          {'value': 'a', 'labelAr': 'صنف أ'},
        ]},
        {'key': 'qty', 'labelAr': 'الكمية', 'type': 'number', 'required': true},
        {'key': 'note', 'labelAr': 'ملاحظة'},
      ],
    });

    expect(screen.type, PluginScreenType.form);
    expect(screen.fields.length, 3);
    expect(screen.fields.first.required, isTrue);
    expect(screen.fields.first.options.single.labelAr, 'صنف أ');
    expect(screen.fields[1].type, 'number');
    expect(screen.fields[2].required, isFalse);
  });

  test('reads a detail screen, its sections, and the path its row fills', () {
    final screen = PluginScreen.fromJson(const {
      'pluginId': 'maintenance',
      'pluginNameAr': 'الصيانة',
      'id': 'order-detail',
      'titleAr': 'تفاصيل أمر الصيانة',
      'type': 'detail',
      'endpoint': 'orders/{id}',
      'fields': [
        {'key': 'number', 'labelAr': 'رقم الأمر'},
        {'key': 'status', 'labelAr': 'الحالة', 'type': 'status'},
      ],
      'sections': [
        {
          'key': 'parts',
          'titleAr': 'القطع المستخدمة',
          'columns': [
            {'key': 'itemName', 'labelAr': 'الصنف'},
            {'key': 'quantity', 'labelAr': 'الكمية', 'type': 'number'},
          ],
        },
      ],
    });

    expect(screen.type, PluginScreenType.detail);
    expect(screen.sections.single.titleAr, 'القطع المستخدمة');
    expect(screen.sections.single.columns.last.type, 'number');
    // The row's own value is written into the path, not typed by the person.
    expect(screen.endpointFor({'id': 'MO-12'}), 'orders/MO-12');
    // A placeholder the row did not fill stays as it is, so the server's own
    // refusal names the value that is missing.
    expect(screen.endpointFor(const {}), 'orders/{id}');
  });

  test('a screen with no declared permission is gated by the add-on alone', () {
    final screen = PluginScreen.fromJson(const {
      'pluginId': 'packs',
      'pluginNameAr': 'حزمة',
      'id': 'main',
      'titleAr': 'شاشة',
      'type': 'list',
      'endpoint': 'rows',
      'permission': null,
    });
    expect(screen.permission, isNull);
  });

  test('a status column carries what each stored value is called on screen', () {
    final screen = PluginScreen.fromJson(const {
      'pluginId': 'manufacturing',
      'id': 'orders',
      'titleAr': 'أوامر الإنتاج',
      'type': 'list',
      'endpoint': 'orders',
      'columns': [
        {
          'key': 'status',
          'labelAr': 'الحالة',
          'type': 'status',
          'labels': {'OPEN': 'مفتوح', 'COMPLETED': 'مكتمل'},
        },
      ],
    });
    expect(screen.columns.single.labels['COMPLETED'], 'مكتمل');
  });

  test('an unknown screen type still draws as a list instead of crashing', () {
    final screen = PluginScreen.fromJson(const {
      'pluginId': 'p',
      'id': 'main',
      'titleAr': 'شاشة',
      'type': 'kanban',
      'endpoint': 'rows',
    });
    expect(screen.type, PluginScreenType.list);
  });

  test('two add-ons that both declare a screen called main get separate routes', () {
    PluginScreen make(String pluginId) => PluginScreen.fromJson({
      'pluginId': pluginId,
      'pluginNameAr': pluginId,
      'id': 'main',
      'titleAr': 'شاشة',
      'type': 'list',
      'endpoint': 'rows',
    });

    final manufacturing = make('manufacturing');
    final packs = make('packs');

    expect(manufacturing.route, '/addons/manufacturing/main');
    expect(packs.route, '/addons/packs/main');
    expect(manufacturing, isNot(equals(packs)));
    expect(manufacturing, equals(make('manufacturing')));
  });
}
