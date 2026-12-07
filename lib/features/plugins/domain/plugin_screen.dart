/// A screen an installed add-on asked the shell to draw.
///
/// The frame, not the add-on, owns the pixels: the add-on declares a title,
/// the columns of its list or the fields of its form, and one endpoint under
/// `/api/v1/plugins/<id>/`. The shell then draws that screen with the same
/// table, spacing and form controls as the core screens, so an add-on cannot
/// look like a different program bolted on - and cannot ship its own UI code
/// that reaches outside its own schema.
///
/// Nothing here is authorization: the server checks that the add-on is enabled
/// for the company and that the person holds the route's permission before a
/// single row is returned.
library;

enum PluginScreenType { list, form }

/// A column of a list screen.
class PluginColumn {
  const PluginColumn({
    required this.key,
    required this.labelAr,
    this.type = 'text',
    this.labels = const {},
  });

  final String key;
  final String labelAr;

  /// `text`, `number`, `money`, `date` or `status`. An unknown value is drawn
  /// as text rather than refused: the server validated the manifest, and a
  /// future column type must not break an installed add-on's screen.
  final String type;

  /// What a stored value is called on screen, for a status column: the add-on
  /// stores `COMPLETED`, the person reads «مكتمل». A value with no entry is
  /// shown as it is, never hidden.
  final Map<String, String> labels;

  factory PluginColumn.fromJson(Map<String, dynamic> json) {
    final rawLabels = json['labels'];
    return PluginColumn(
      key: '${json['key'] ?? ''}',
      labelAr: '${json['labelAr'] ?? json['key'] ?? ''}',
      type: '${json['type'] ?? 'text'}',
      labels: rawLabels is Map
          ? {
              for (final entry in rawLabels.entries)
                if (entry.value != null) '${entry.key}': '${entry.value}',
            }
          : const {},
    );
  }
}

class PluginFieldOption {
  const PluginFieldOption({required this.value, required this.labelAr});

  final String value;
  final String labelAr;

  factory PluginFieldOption.fromJson(Map<String, dynamic> json) => PluginFieldOption(
    value: '${json['value'] ?? ''}',
    labelAr: '${json['labelAr'] ?? json['value'] ?? ''}',
  );
}

/// A field of a form screen.
class PluginField {
  const PluginField({
    required this.key,
    required this.labelAr,
    this.type = 'text',
    this.required = false,
    this.options = const [],
  });

  final String key;
  final String labelAr;

  /// `text`, `number`, `money`, `date`, `select`, `checkbox` or `item`.
  ///
  /// `item` is the program's own item picker: the add-on stores the id the
  /// picker returns, and never has to read the item catalogue itself.
  final String type;
  final bool required;
  final List<PluginFieldOption> options;

  factory PluginField.fromJson(Map<String, dynamic> json) {
    final rawOptions = json['options'];
    return PluginField(
      key: '${json['key'] ?? ''}',
      labelAr: '${json['labelAr'] ?? json['key'] ?? ''}',
      type: '${json['type'] ?? 'text'}',
      required: json['required'] == true,
      options: rawOptions is List
          ? [
              for (final option in rawOptions)
                if (option is Map) PluginFieldOption.fromJson(Map<String, dynamic>.from(option)),
            ]
          : const [],
    );
  }
}

class PluginScreen {
  const PluginScreen({
    required this.pluginId,
    required this.pluginNameAr,
    required this.id,
    required this.titleAr,
    required this.type,
    required this.endpoint,
    this.permission,
    this.columns = const [],
    this.fields = const [],
  });

  final String pluginId;
  final String pluginNameAr;
  final String id;
  final String titleAr;
  final PluginScreenType type;

  /// Relative to `/plugins/<pluginId>/`, e.g. `boms`.
  final String endpoint;

  /// The permission that opens this screen, when the add-on declared one.
  /// Null means the whole add-on is the gate.
  final String? permission;
  final List<PluginColumn> columns;
  final List<PluginField> fields;

  /// Where the shell opens this screen. Both parts are manifest identifiers,
  /// validated by the server as `[a-z0-9_-]` only, so the route is safe to
  /// build as a path.
  String get route => '/addons/$pluginId/$id';

  factory PluginScreen.fromJson(Map<String, dynamic> json) {
    final rawColumns = json['columns'];
    final rawFields = json['fields'];
    return PluginScreen(
      pluginId: '${json['pluginId'] ?? ''}',
      pluginNameAr: '${json['pluginNameAr'] ?? json['pluginId'] ?? ''}',
      id: '${json['id'] ?? ''}',
      titleAr: '${json['titleAr'] ?? json['id'] ?? ''}',
      type: '${json['type']}' == 'form' ? PluginScreenType.form : PluginScreenType.list,
      endpoint: '${json['endpoint'] ?? ''}',
      permission: (json['permission'] is String && (json['permission'] as String).isNotEmpty)
          ? json['permission'] as String
          : null,
      columns: rawColumns is List
          ? [
              for (final column in rawColumns)
                if (column is Map) PluginColumn.fromJson(Map<String, dynamic>.from(column)),
            ]
          : const [],
      fields: rawFields is List
          ? [
              for (final field in rawFields)
                if (field is Map) PluginField.fromJson(Map<String, dynamic>.from(field)),
            ]
          : const [],
    );
  }

  /// Two add-ons may both call a screen `main`; the pair is what identifies it,
  /// and it is what the provider family caches by.
  @override
  bool operator ==(Object other) => other is PluginScreen && other.route == route;

  @override
  int get hashCode => route.hashCode;
}
