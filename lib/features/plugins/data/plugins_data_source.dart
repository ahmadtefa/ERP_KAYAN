import '../../../core/network/api_client.dart';
import '../domain/plugin_screen.dart';

/// The add-on screens the server says this company may see, and the data
/// behind each one.
///
/// The client never names a table or a schema: it asks for the add-on's
/// endpoint and the server decides whether that add-on is enabled here and
/// whether this person holds the permission the route declared.
class PluginsDataSource {
  PluginsDataSource(this._client);

  final ApiClient _client;

  Future<List<PluginScreen>> fetchScreens() async {
    final rows = await _client.getList('/plugins/screens');
    return [
      for (final row in rows)
        if ('${row['pluginId'] ?? ''}'.isNotEmpty &&
            '${row['id'] ?? ''}'.isNotEmpty)
          PluginScreen.fromJson(row),
    ];
  }

  Future<List<Map<String, dynamic>>> fetchRows(
    PluginScreen screen, {
    Map<String, dynamic>? query,
  }) => _client.getList(
    '/plugins/${screen.pluginId}/${screen.endpoint}',
    query: query,
  );

  /// One record of a detail screen, and the arrays beside it.
  ///
  /// The path carries the record's own value, put there by the row that opened
  /// the screen - the order number, the animal's tag - so the person never
  /// retypes a value they can already see.
  Future<Map<String, dynamic>> fetchDetail(
    PluginScreen screen,
    Map<String, String> values,
  ) => _client.getObject(
    '/plugins/${screen.pluginId}/${screen.endpointFor(values)}',
  );

  /// The choices a `selectRoute` field offers, read from the add-on's own
  /// route.
  ///
  /// The add-on keeps owning the list - its lands, its worker types, its
  /// machines - and the shell asks for it through the same `/plugins/<id>/`
  /// prefix as the screen, so the server still decides whether the add-on is
  /// enabled here and whether this person holds the route's permission. The
  /// label falls back to `name`, then to the value itself, so a route that
  /// names its field differently is never drawn blank.
  Future<List<PluginFieldOption>> fetchFieldOptions(
    PluginScreen screen,
    PluginField field,
  ) async {
    final route = field.route ?? '';
    if (route.isEmpty) return const [];
    final rows = await _client.getList('/plugins/${screen.pluginId}/$route');
    final options = <PluginFieldOption>[];
    for (final row in rows) {
      final value = '${row[field.optionValue] ?? ''}';
      if (value.isEmpty) continue;
      final label = '${row[field.optionLabel] ?? row['name'] ?? value}';
      options.add(
        PluginFieldOption(
          value: value,
          labelAr: label.isEmpty ? value : label,
          // Whatever the row names itself by: the code the person types, the
          // English name, the barcode on the shelf.
          searchText: [
            value,
            label,
            for (final key in const ['code', 'nameEn', 'barcode', 'nameOnly'])
              if (row[key] != null) '${row[key]}',
          ].join(' '),
        ),
      );
    }
    return options;
  }

  /// The add-ons installed on this program. Owner only; the server refuses
  /// everyone else with the words the screen shows.
  Future<List<Map<String, dynamic>>> fetchInstalled() =>
      _client.getList('/plugins');

  /// Reads a package without installing it, so the administrator sees what it
  /// is and whether it fits this version before anything is written.
  Future<Map<String, dynamic>> inspect(String packageBase64) =>
      _client.post('/plugins/inspect', body: {'packageBase64': packageBase64});

  /// Installs a package the screen read with [inspect].
  ///
  /// [confirmedUnsigned] is the owner's own words after the warning: this package carries no
  /// vendor signature and he still wants it. It is the only way an unsigned package is installed,
  /// and the server refuses it outright for anything but the missing-signature case.
  Future<Map<String, dynamic>> install(
    String packageBase64, {
    bool confirmedUnsigned = false,
  }) => _client.post(
    '/plugins/install',
    body: {
      'packageBase64': packageBase64,
      if (confirmedUnsigned) 'confirmedUnsigned': true,
    },
  );

  /// The packages the add-on inbox refused, with the reason and whether the owner may accept
  /// one (a missing vendor signature can be accepted; a wrong one never).
  Future<List<Map<String, dynamic>>> refusedInbox() async {
    final body = await _client.getObject('/plugins/inbox');
    final rows = body['refused'];
    return [
      for (final row in (rows is List ? rows : const []))
        if (row is Map) Map<String, dynamic>.from(row),
    ];
  }

  /// The owner accepting one refused package: the server installs it only when the refusal was
  /// a missing vendor signature.
  Future<Map<String, dynamic>> acceptRefused(String file) =>
      _client.post('/plugins/inbox/accept', body: {'file': file});

  /// Installs whatever an add-on's own Setup left for the program.
  ///
  /// The program does this itself when it starts; asking again as this screen
  /// opens means an add-on installed while the program was running appears
  /// without closing and reopening it.
  Future<Map<String, dynamic>> reconcile() =>
      _client.post('/plugins/reconcile');

  Future<Map<String, dynamic>> activate(
    String pluginId,
    String companyId,
    String key,
  ) => _client.post(
    '/plugins/$pluginId/activate',
    body: {'companyId': companyId, 'key': key},
  );

  Future<Map<String, dynamic>> deactivate(String pluginId, String companyId) =>
      _client.post(
        '/plugins/$pluginId/deactivate',
        body: {'companyId': companyId},
      );

  /// Removes the add-on from the program. [dropData] also drops the schema that
  /// holds its own data; without it the data stays and comes back if the same
  /// add-on is installed again.
  Future<Map<String, dynamic>> remove(
    String pluginId, {
    bool dropData = false,
  }) => _client.delete('/plugins/$pluginId?dropData=$dropData');

  Future<Map<String, dynamic>> submit(
    PluginScreen screen,
    Map<String, dynamic> body,
  ) => _client.post(
    '/plugins/${screen.pluginId}/${screen.endpoint}',
    body: body,
  );
}
