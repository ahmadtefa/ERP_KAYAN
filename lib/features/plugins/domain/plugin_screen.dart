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

enum PluginScreenType { list, form, detail }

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
  const PluginFieldOption({
    required this.value,
    required this.labelAr,
    this.searchText = '',
  });

  final String value;
  final String labelAr;

  /// The code, the English name and the barcode of the row, when the add-on
  /// sends them: a shop types whichever part it remembers, and a search that
  /// only matches the Arabic name makes it read the whole list to find a code.
  final String searchText;

  factory PluginFieldOption.fromJson(Map<String, dynamic> json) =>
      PluginFieldOption(
        value: '${json['value'] ?? ''}',
        labelAr: '${json['labelAr'] ?? json['value'] ?? ''}',
        searchText: '${json['searchText'] ?? ''}',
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
    this.route,
    this.optionValue = 'id',
    this.optionLabel = 'nameAr',
    this.defaultToday = true,
    this.showWhenField,
    this.showWhenValues = const {},
    this.section,
    this.lineFields = const [],
  });

  final String key;
  final String labelAr;

  /// `text`, `number`, `money`, `date`, `select`, `selectRoute`, `checkbox`,
  /// `item` or `customer`.
  ///
  /// `item` is the program's own item picker: the add-on stores the id the
  /// picker returns, and never has to read the item catalogue itself.
  final String type;
  final bool required;
  final List<PluginFieldOption> options;

  /// For `selectRoute`: the add-on route the choices are read from, under the
  /// same `/plugins/<id>/` prefix as the screen itself. The add-on keeps
  /// owning its own list - a land, a worker type, a machine - and the shell
  /// asks for it instead of the add-on typing the choices into the manifest,
  /// where they would go stale the moment a row was added.
  final String? route;

  /// Which field of a row the form stores (default `id`), and which one the
  /// person reads (default `nameAr`, falling back to `name` and then the
  /// value itself, so a route that names it differently is never blank).
  final String optionValue;
  final String optionLabel;

  /// A date field records when something happened, so a new form starts it at
  /// today rather than empty. An add-on whose date is about the future - a
  /// planned start, an expected harvest, an expiry - declares
  /// `"defaultToday": false` on that field and keeps starting empty.
  final bool defaultToday;

  /// Shown only while another field of the same form holds one of these values.
  /// A labour expense says which kind of labour only once it says it is one;
  /// an empty field that has nothing to do with the row is a question the
  /// person has to answer twice.
  final String? showWhenField;
  final Set<String> showWhenValues;

  /// The heading this field sits under on a long form.
  ///
  /// Eighteen settings in one run of boxes is a wall: the farm's own choices
  /// and the accounts they post to are two different questions, and a heading
  /// over each is what makes the screen readable without tabs to hunt through.
  /// A form whose add-on declares no headings stays one flat list.
  final String? section;

  /// For a `lines` field: the columns of the repeating row.
  ///
  /// A document with components - a ration's feed, a recipe's parts - is one
  /// record with many lines. Entered one line per screen it is a screen per
  /// component and a save per component; a `lines` field holds them all in the
  /// one form and sends them as one body.
  final List<PluginField> lineFields;

  /// Whether this field belongs on the form, given what has been chosen.
  bool visibleWith(Map<String, dynamic> values) {
    final gate = showWhenField;
    if (gate == null) return true;
    return showWhenValues.contains('${values[gate] ?? ''}');
  }

  factory PluginField.fromJson(Map<String, dynamic> json) {
    final rawOptions = json['options'];
    return PluginField(
      key: '${json['key'] ?? ''}',
      labelAr: '${json['labelAr'] ?? json['key'] ?? ''}',
      type: '${json['type'] ?? 'text'}',
      required: json['required'] == true,
      route: json['route'] == null ? null : '${json['route']}',
      optionValue: '${json['optionValue'] ?? 'id'}',
      optionLabel: '${json['optionLabel'] ?? 'nameAr'}',
      defaultToday: json['defaultToday'] != false,
      showWhenField: json['showWhenField'] == null
          ? null
          : '${json['showWhenField']}',
      section: json['section'] == null ? null : '${json['section']}',
      lineFields: json['lineFields'] is List
          ? [
              for (final line in json['lineFields'] as List)
                if (line is Map)
                  PluginField.fromJson(Map<String, dynamic>.from(line)),
            ]
          : const [],
      showWhenValues: json['showWhenValues'] is List
          ? {for (final value in json['showWhenValues'] as List) '$value'}
          : const {},
      options: rawOptions is List
          ? [
              for (final option in rawOptions)
                if (option is Map)
                  PluginFieldOption.fromJson(Map<String, dynamic>.from(option)),
            ]
          : const [],
    );
  }
}

/// One row action a list screen declares: the form to open, and which of the
/// row's own columns fills which of that form's fields.
class PluginRowAction {
  const PluginRowAction({
    required this.screenId,
    required this.field,
    required this.from,
  });

  /// The form screen's id, inside the same add-on.
  final String screenId;

  /// The field of that form to fill.
  final String field;

  /// The column of the list screen the value is read from.
  final String from;

  factory PluginRowAction.fromJson(Map<String, dynamic> json) =>
      PluginRowAction(
        screenId: '${json['screen'] ?? ''}',
        field: '${json['field'] ?? ''}',
        from: '${json['from'] ?? ''}',
      );
}

/// One block of a detail screen: the array the add-on's route returns beside
/// the record itself - the parts an order consumed, the movements it caused.
class PluginDetailSection {
  const PluginDetailSection({
    required this.key,
    required this.titleAr,
    this.columns = const [],
  });

  /// The key the array arrives under, e.g. `parts`.
  final String key;
  final String titleAr;
  final List<PluginColumn> columns;

  factory PluginDetailSection.fromJson(Map<String, dynamic> json) {
    final rawColumns = json['columns'];
    return PluginDetailSection(
      key: '${json['key'] ?? ''}',
      titleAr: '${json['titleAr'] ?? json['key'] ?? ''}',
      columns: rawColumns is List
          ? [
              for (final column in rawColumns)
                if (column is Map)
                  PluginColumn.fromJson(Map<String, dynamic>.from(column)),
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
    this.actions = const [],
    this.rowActions = const [],
    this.sections = const [],
    this.loadStored = false,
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

  /// The form screens this list screen opens as buttons above its table.
  ///
  /// A form is an action, not a destination: it belongs to the screen that
  /// starts it. An add-on that declares none keeps its forms in one commands
  /// menu, so a package written before this existed still works.
  final List<String> actions;

  /// The form screens this list screen opens from a single row.
  final List<PluginRowAction> rowActions;

  /// The tables a detail screen draws under the record, in the order declared.
  final List<PluginDetailSection> sections;

  /// Whether the form opens on what the add-on already holds.
  ///
  /// Only a settings form does. A create form's endpoint is the list it creates
  /// into, so reading it before the form is drawn fills a new record with
  /// somebody else's - the first animal's tag, the first land's name - and the
  /// save then writes those over it. The add-on says which form is which.
  final bool loadStored;

  /// The endpoint with the row's own values put into its `{placeholders}`.
  ///
  /// A detail screen shows one record, so its path says which one: the value
  /// the row already carries is written into the path instead of being typed.
  String endpointFor(Map<String, String> values) {
    var path = endpoint;
    for (final entry in values.entries) {
      path = path.replaceAll(
        '{${entry.key}}',
        Uri.encodeComponent(entry.value),
      );
    }
    return path;
  }

  /// Where the shell opens this screen. Both parts are manifest identifiers,
  /// validated by the server as `[a-z0-9_-]` only, so the route is safe to
  /// build as a path.
  String get route => '/addons/$pluginId/$id';

  factory PluginScreen.fromJson(Map<String, dynamic> json) {
    final rawColumns = json['columns'];
    final rawFields = json['fields'];
    final rawActions = json['actions'];
    final rawRowActions = json['rowActions'];
    return PluginScreen(
      pluginId: '${json['pluginId'] ?? ''}',
      pluginNameAr: '${json['pluginNameAr'] ?? json['pluginId'] ?? ''}',
      id: '${json['id'] ?? ''}',
      titleAr: '${json['titleAr'] ?? json['id'] ?? ''}',
      type: switch ('${json['type']}') {
        'form' => PluginScreenType.form,
        'detail' => PluginScreenType.detail,
        _ => PluginScreenType.list,
      },
      endpoint: '${json['endpoint'] ?? ''}',
      permission:
          (json['permission'] is String &&
              (json['permission'] as String).isNotEmpty)
          ? json['permission'] as String
          : null,
      columns: rawColumns is List
          ? [
              for (final column in rawColumns)
                if (column is Map)
                  PluginColumn.fromJson(Map<String, dynamic>.from(column)),
            ]
          : const [],
      fields: rawFields is List
          ? [
              for (final field in rawFields)
                if (field is Map)
                  PluginField.fromJson(Map<String, dynamic>.from(field)),
            ]
          : const [],
      actions: rawActions is List
          ? [
              for (final action in rawActions)
                if (action is String && action.isNotEmpty) action,
            ]
          : const [],
      sections: json['sections'] is List
          ? [
              for (final section in json['sections'] as List)
                if (section is Map)
                  PluginDetailSection.fromJson(
                    Map<String, dynamic>.from(section),
                  ),
            ]
          : const [],
      loadStored: json['loadStored'] == true,
      rowActions: rawRowActions is List
          ? [
              for (final action in rawRowActions)
                if (action is Map)
                  PluginRowAction.fromJson(Map<String, dynamic>.from(action)),
            ]
          : const [],
    );
  }

  /// Two add-ons may both call a screen `main`; the pair is what identifies it,
  /// and it is what the provider family caches by.
  @override
  bool operator ==(Object other) =>
      other is PluginScreen && other.route == route;

  @override
  int get hashCode => route.hashCode;
}
