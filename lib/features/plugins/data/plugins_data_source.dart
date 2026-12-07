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
        if ('${row['pluginId'] ?? ''}'.isNotEmpty && '${row['id'] ?? ''}'.isNotEmpty)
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

  Future<Map<String, dynamic>> submit(
    PluginScreen screen,
    Map<String, dynamic> body,
  ) => _client.post(
    '/plugins/${screen.pluginId}/${screen.endpoint}',
    body: body,
  );
}
