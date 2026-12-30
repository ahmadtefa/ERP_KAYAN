import 'dart:async';

import 'package:flutter/material.dart';

import '../../../../shared/utils/today.dart';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/error/failure.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../app/router/app_router.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/customer_picker_dialog.dart';
import '../../../../shared/widgets/item_picker_dialog.dart';
import '../../../../shared/widgets/records_table.dart';
import '../../../../shared/widgets/search_picker_dialog.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/providers/resource_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../../domain/plugin_screen.dart';
import '../providers/plugins_providers.dart';

/// Draws one screen an add-on declared.
///
/// The add-on never supplies UI code: it names the screen, the columns or the
/// fields, and the frame renders them with the same table and form controls as
/// every core screen. Two add-ons can be open at once without colliding,
/// because the route carries both the add-on and the screen (`/addons/<id>/<screen>`),
/// and the data call goes to that add-on's own endpoint.
/// The route's gate: an add-on's screen opens only when the program offers it
/// to this company. A screen that is not on offer - the add-on is off, or the
/// address names a screen that does not exist - sends the person back to the
/// add-ons screen with the reason, instead of drawing an empty frame.
class AddonScreenGate extends ConsumerWidget {
  const AddonScreenGate({
    super.key,
    required this.pluginId,
    required this.screenId,
    this.navigationKey,
    this.initial = const {},
  });

  final String pluginId;
  final String screenId;
  final Key? navigationKey;

  /// Values carried by the address, used by a form opened from a row: the
  /// order a part is issued against is already on the row, so the person does
  /// not retype it.
  final Map<String, String> initial;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final screens = ref.watch(pluginScreensProvider);
    final offered = screens.asData?.value;
    if (offered != null &&
        !offered.any((s) => s.pluginId == pluginId && s.id == screenId)) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!context.mounted) return;
        // The reason travels with the address, so the add-ons screen says it
        // where the person lands rather than in a bar that may have nowhere to
        // appear (this frame has no scaffold of its own).
        context.go('${AppRoutes.addons}?notice=unavailable');
      });
      return const SizedBox.shrink();
    }
    return PluginScreenPage(
      pluginId: pluginId,
      screenId: screenId,
      navigationKey: navigationKey,
      initial: initial,
    );
  }
}

class PluginScreenPage extends ConsumerWidget {
  const PluginScreenPage({
    super.key,
    required this.pluginId,
    required this.screenId,
    this.navigationKey,
    this.initial = const {},
  });

  final String pluginId;
  final String screenId;
  final Key? navigationKey;
  final Map<String, String> initial;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final screens = ref.watch(pluginScreensProvider);
    return screens.when(
      skipLoadingOnRefresh: false,
      loading: () => ModuleScaffold(
        key: navigationKey,
        title: '',
        body: const LoadingView(),
      ),
      error: (error, _) => ModuleScaffold(
        key: navigationKey,
        title: '',
        body: ErrorView(
          message: error,
          onRetry: () => ref.invalidate(pluginScreensProvider),
        ),
      ),
      data: (all) {
        // The add-on's own screens travel together: a list screen draws the
        // actions it declared, and those actions are screens of the same
        // add-on with their own titles and permissions.
        final siblings = all
            .where((s) => s.pluginId == pluginId)
            .toList(growable: false);
        final screen = siblings.where((s) => s.id == screenId).firstOrNull;
        if (screen == null) {
          return _MissingScreen(
            pluginId: pluginId,
            navigationKey: navigationKey,
          );
        }
        return switch (screen.type) {
          PluginScreenType.form => _PluginFormScreen(
            screen: screen,
            navigationKey: navigationKey,
            initial: initial,
          ),
          PluginScreenType.detail => _PluginDetailScreen(
            screen: screen,
            navigationKey: navigationKey,
            initial: initial,
          ),
          PluginScreenType.list => _PluginListScreen(
            screen: screen,
            siblings: siblings,
            navigationKey: navigationKey,
          ),
        };
      },
    );
  }
}

/// The add-on is installed but not enabled for this company, or was removed
/// while the menu still had its entry. Saying so is better than an empty page:
/// the person needs to know it is not their data that vanished.
class _MissingScreen extends ConsumerWidget {
  const _MissingScreen({required this.pluginId, this.navigationKey});

  final String pluginId;
  final Key? navigationKey;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return ModuleScaffold(
      key: navigationKey,
      title: pluginId,
      body: EmptyView(
        icon: Icons.extension_off_outlined,
        message: arabic
            ? 'هذه الشاشة غير متاحة الآن: الإضافة غير مفعّلة لهذه الشركة أو أُزيلت من البرنامج.'
            : 'This screen is not available: the add-on is not enabled for this company or was removed.',
        action: TextButton.icon(
          onPressed: () => ref.invalidate(pluginScreensProvider),
          icon: const Icon(Icons.refresh),
          label: Text(context.l10n.retry),
        ),
      ),
    );
  }
}

/// A list screen: the columns the add-on declared, drawn with the core table.
class _PluginListScreen extends ConsumerWidget {
  const _PluginListScreen({
    required this.screen,
    required this.siblings,
    this.navigationKey,
  });

  final PluginScreen screen;

  /// Every screen of the same add-on, so an action can be named and gated.
  final List<PluginScreen> siblings;
  final Key? navigationKey;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final rows = ref.watch(pluginRowsProvider(screen));
    final user = ref.watch(currentUserProvider);
    // A declared permission that the person does not hold hides the action
    // rather than offering a form the server will refuse. The owner keeps
    // every action: the server lets the owner through the same way.
    bool can(String? permission) =>
        permission == null ||
        (user?.isSuperAdmin ?? false) ||
        (user?.can(permission) ?? false);
    return ModuleScaffold(
      key: navigationKey,
      title: screen.titleAr,
      eyebrow: screen.pluginNameAr,
      actions: [
        ..._actionButtons(context, can),
        IconButton(
          tooltip: context.l10n.refresh,
          onPressed: () => ref.invalidate(pluginRowsProvider(screen)),
          icon: const Icon(Icons.refresh),
        ),
      ],
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // The commands menu that names every form is on this screen only, so
          // the screen that carries it says where the rest of the add-on's
          // screens are. Without the line, a person who came here for one form
          // would look for the others in the header and not find them.
          if (siblings.isNotEmpty && siblings.first.id == screen.id)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
              child: Row(
                children: [
                  Icon(
                    Icons.menu_open_rounded,
                    size: 16,
                    color: Theme.of(context).colorScheme.onSurfaceVariant,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      Localizations.localeOf(context).languageCode == 'ar'
                          ? 'باقي شاشات الإضافة في القائمة الجانبية تحت «الإضافات».'
                          : 'The rest of this add-on’s screens are in the side menu under “Add-ons”.',
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ),
                ],
              ),
            ),
          Expanded(
            child: AsyncStateView<List<Json>>(
              value: rows,
              isEmpty: (data) => data.isEmpty,
              onRetry: () => ref.invalidate(pluginRowsProvider(screen)),
              data: (data) => RecordsTable(
                columns: _columnsFor(screen, data),
                rows: data,
                actions: screen.rowActions.isEmpty
                    ? null
                    : (row) => _rowActions(context, row, can),
              ),
            ),
          ),
        ],
      ),
    );
  }

  /// The buttons this screen declared, in the order the add-on listed them.
  ///
  /// A form is an action, not a destination: "أمر صيانة جديد" is a button on
  /// the orders screen, not a menu entry of its own. An add-on that declares
  /// no actions keeps one commands menu instead, so a package written before
  /// this existed still reaches its forms.
  List<Widget> _actionButtons(
    BuildContext context,
    bool Function(String?) can,
  ) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final byId = {for (final sibling in siblings) sibling.id: sibling};
    final buttons = <Widget>[];
    final drawn = <String>{};
    for (final id in screen.actions) {
      final action = byId[id];
      if (action == null || !can(action.permission)) continue;
      // A button that opens the screen it is drawn on does nothing a person can
      // see, and a package that declares the same action twice would draw the
      // same button twice. Neither belongs in a header.
      if (action.route == screen.route || !drawn.add(action.route)) continue;
      buttons.add(
        Padding(
          padding: const EdgeInsetsDirectional.only(end: AppSpacing.sm),
          child: FilledButton.tonalIcon(
            key: ValueKey('plugin-action-${action.id}'),
            onPressed: () => context.go(action.route),
            icon: const Icon(Icons.add_rounded, size: 18),
            label: Text(action.titleAr),
          ),
        ),
      );
    }
    // The commands menu names every form of the add-on at once. It belongs on
    // the add-on's own first screen, where someone arriving at the add-on
    // looks for its work; on every other screen it repeated the same list in
    // the header, and those forms are already one entry away in the menu
    // beside the screen. One place, not every header.
    final isAddonHome = siblings.isNotEmpty && siblings.first.id == screen.id;
    if (isAddonHome && screen.actions.isEmpty && screen.rowActions.isEmpty) {
      final forms = [
        for (final sibling in siblings)
          if (sibling.type == PluginScreenType.form &&
              can(sibling.permission) &&
              // The settings form is not a command: it is an entry in the side
              // menu, and it stays there.
              sibling.id != 'settings-save' &&
              !sibling.titleAr.contains('إعدادات'))
            sibling,
      ];
      if (forms.isNotEmpty) {
        buttons.add(
          PopupMenuButton<String>(
            key: const ValueKey('plugin-commands'),
            tooltip: arabic ? 'أوامر الإضافة' : 'Add-on commands',
            onSelected: (route) => context.go(route),
            itemBuilder: (context) => [
              for (final form in forms)
                PopupMenuItem(value: form.route, child: Text(form.titleAr)),
            ],
            child: Padding(
              padding: const EdgeInsetsDirectional.only(end: AppSpacing.sm),
              child: Chip(
                avatar: const Icon(Icons.bolt_outlined, size: 16),
                label: Text(arabic ? 'أوامر الإضافة' : 'Add-on commands'),
              ),
            ),
          ),
        );
      }
    }
    return buttons;
  }

  /// One menu per row: the actions that belong to that record, with its own
  /// value carried into the form.
  List<Widget> _rowActions(
    BuildContext context,
    Json row,
    bool Function(String?) can,
  ) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final byId = {for (final sibling in siblings) sibling.id: sibling};
    final entries = <PopupMenuEntry<String>>[];
    for (final action in screen.rowActions) {
      final target = byId[action.screenId];
      if (target == null || !can(target.permission)) continue;
      final raw = row[action.from];
      final value = raw == null ? '' : '$raw';
      final route = value.isEmpty
          ? target.route
          : '${target.route}?${Uri(queryParameters: {action.field: value}).query}';
      entries.add(PopupMenuItem(value: route, child: Text(target.titleAr)));
    }
    if (entries.isEmpty) return const [];
    return [
      PopupMenuButton<String>(
        key: ValueKey(
          'plugin-row-actions-${row[actionKeyOf(screen)] ?? entries.length}',
        ),
        tooltip: arabic ? 'إجراءات' : 'Actions',
        icon: const Icon(Icons.more_horiz, size: 18),
        onSelected: (route) => context.go(route),
        itemBuilder: (context) => entries,
      ),
    ];
  }

  /// The column a row is identified by on screen, for a stable key. The first
  /// declared column is the record's own name - the number, the code.
  String actionKeyOf(PluginScreen screen) =>
      screen.columns.isEmpty ? 'id' : screen.columns.first.key;

  /// The declared columns, or — for an add-on that returned rows without
  /// declaring them — the keys of the first row, so the screen still shows the
  /// data instead of an empty table.
  List<ColumnSpec> _columnsFor(PluginScreen screen, List<Json> rows) {
    if (screen.columns.isNotEmpty) {
      return [
        for (final column in screen.columns)
          ColumnSpec(
            column.labelAr,
            value: (row) =>
                _cellValue(row[column.key], column.type, column.labels),
            numeric: column.type == 'money' || column.type == 'number',
          ),
      ];
    }
    if (rows.isEmpty) return const [];
    return [
      for (final key in rows.first.keys)
        ColumnSpec(key, value: (row) => _cellValue(row[key], 'text')),
    ];
  }
}

/// A detail screen: one record, its own values, and the tables beside it.
///
/// A workshop order is more than its row in the list: the parts it consumed,
/// the service lines it charged for, the movements it caused. The add-on's route
/// returns them together, and this screen draws the record's values as a list of
/// labels and then each block as its own table - the same table the lists use,
/// so nothing about it looks like a different program.
class _PluginDetailScreen extends ConsumerWidget {
  const _PluginDetailScreen({
    required this.screen,
    this.navigationKey,
    this.initial = const {},
  });

  final PluginScreen screen;
  final Key? navigationKey;

  /// The values the row carried into the path, e.g. the order's id.
  final Map<String, String> initial;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final detail = ref.watch(
      pluginDetailProvider((screen: screen, values: initial)),
    );
    return ModuleScaffold(
      key: navigationKey,
      title: screen.titleAr,
      eyebrow: screen.pluginNameAr,
      actions: [
        IconButton(
          tooltip: context.l10n.refresh,
          onPressed: () => ref.invalidate(
            pluginDetailProvider((screen: screen, values: initial)),
          ),
          icon: const Icon(Icons.refresh),
        ),
      ],
      body: AsyncStateView<Json>(
        value: detail,
        onRetry: () => ref.invalidate(
          pluginDetailProvider((screen: screen, values: initial)),
        ),
        data: (body) {
          // The record itself, when the add-on wraps it in `item`; otherwise the
          // answer is the record.
          final record = body['item'] is Map
              ? Json.from(body['item'] as Map)
              : body;
          return ListView(
            padding: const EdgeInsets.all(AppSpacing.md),
            children: [
              Card(
                margin: EdgeInsets.zero,
                child: Padding(
                  padding: const EdgeInsets.all(AppSpacing.md),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      for (final field in screen.fields)
                        Padding(
                          padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              SizedBox(
                                width: 200,
                                child: Text(
                                  field.labelAr,
                                  style: theme.textTheme.bodySmall?.copyWith(
                                    color: scheme.onSurfaceVariant,
                                  ),
                                ),
                              ),
                              Expanded(
                                child: Text(
                                  _cellValue(record[field.key], field.type) ??
                                      '—',
                                  style: theme.textTheme.bodyMedium,
                                ),
                              ),
                            ],
                          ),
                        ),
                    ],
                  ),
                ),
              ),
              for (final section in screen.sections) ...[
                const SizedBox(height: AppSpacing.lg),
                Text(section.titleAr, style: theme.textTheme.titleSmall),
                const SizedBox(height: AppSpacing.sm),
                Builder(
                  builder: (context) {
                    final rows = _sectionRows(body[section.key]);
                    if (rows.isEmpty) {
                      return Text(
                        '—',
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: scheme.onSurfaceVariant,
                        ),
                      );
                    }
                    return SizedBox(
                      height: 320,
                      child: RecordsTable(
                        rows: rows,
                        columns: section.columns.isEmpty
                            ? [
                                for (final key in rows.first.keys)
                                  ColumnSpec(
                                    key,
                                    value: (row) =>
                                        _cellValue(row[key], 'text'),
                                  ),
                              ]
                            : [
                                for (final column in section.columns)
                                  ColumnSpec(
                                    column.labelAr,
                                    value: (row) => _cellValue(
                                      row[column.key],
                                      column.type,
                                      column.labels,
                                    ),
                                    numeric:
                                        column.type == 'money' ||
                                        column.type == 'number',
                                  ),
                              ],
                      ),
                    );
                  },
                ),
              ],
            ],
          );
        },
      ),
    );
  }

  /// The rows of one block: an array of records, or nothing when the add-on's
  /// answer carries no such key.
  List<Json> _sectionRows(Object? raw) => raw is List
      ? [
          for (final row in raw)
            if (row is Map) Json.from(row),
        ]
      : const [];
}

/// One row of a `lines` field: a cell per column, typed by the column.
///
/// The row owns its own controllers so two rows of the same table never share a
/// cell, and so a row can be removed without renumbering the rest.
class _LineRow {
  _LineRow(this.fields) {
    for (final field in fields) {
      if (field.type == 'item' || field.type == 'customer' ||
          field.type == 'select' || field.type == 'selectRoute') {
        values[field.key] = null;
        labels[field.key] = '';
      } else {
        cells[field.key] = TextEditingController();
      }
    }
  }

  final List<PluginField> fields;
  final cells = <String, TextEditingController>{};
  final values = <String, String?>{};
  final labels = <String, String>{};

  void dispose() {
    for (final controller in cells.values) {
      controller.dispose();
    }
  }

  /// The row as the add-on receives it: a number stays a number, everything else
  /// is what it reads, and an untouched cell travels as an empty string.
  Map<String, dynamic> toJson() {
    final row = <String, dynamic>{};
    for (final field in fields) {
      if (field.type == 'number') {
        final raw = (cells[field.key]?.text ?? '').trim();
        row[field.key] = raw.isEmpty ? null : (num.tryParse(raw) ?? raw);
      } else if (field.type == 'item' || field.type == 'customer' ||
          field.type == 'select' || field.type == 'selectRoute') {
        row[field.key] = values[field.key] ?? '';
      } else {
        row[field.key] = (cells[field.key]?.text ?? '').trim();
      }
    }
    return row;
  }
}

/// How a save ended, as three different things a person has to be able to tell
/// apart: the server said no, we never heard back, or it saved and we could not
/// read it again.
enum _SaveEnding { none, refused, unknown, savedButUnread, saved }

/// A form screen: the fields the add-on declared, sent to its endpoint.
class _PluginFormScreen extends ConsumerStatefulWidget {
  const _PluginFormScreen({
    required this.screen,
    this.navigationKey,
    this.initial = const {},
  });

  final PluginScreen screen;
  final Key? navigationKey;

  /// Values carried by the address when the form was opened from a row.
  final Map<String, String> initial;

  @override
  ConsumerState<_PluginFormScreen> createState() => _PluginFormScreenState();
}

class _PluginFormScreenState extends ConsumerState<_PluginFormScreen> {
  final _formKey = GlobalKey<FormState>();
  final _controllers = <String, TextEditingController>{};
  final _values = <String, Object?>{};
  final _itemLabels = <String, String>{};

  /// The rows of every `lines` field, one list per field.
  final _lines = <String, List<_LineRow>>{};

  /// The choices a `selectRoute` field is still reading from its add-on, and
  /// the answer once it arrives. Kept per field so a form with two route
  /// selects does not ask twice for the same list.
  final _routeOptions = <String, Future<List<PluginFieldOption>>>{};
  bool _saving = false;

  /// What the screen was filled with, so cancel can put it back.
  Map<String, dynamic> _loaded = {};

  /// How the last save ended. The three failures are not the same failure: a
  /// refusal is final and the values are still here, an answer that never came
  /// leaves the save unknown until it is checked, and a save that landed but
  /// could not be read back is done - telling someone "try again" then writes a
  /// second one.
  _SaveEnding _ending = _SaveEnding.none;
  String _endingText = '';

  /// Only true after the first save attempt, so a required picker does not
  /// turn red before the person has had a chance to fill it.
  bool _submitted = false;

  @override
  void initState() {
    super.initState();
    for (final field in widget.screen.fields) {
      if (field.type == 'checkbox' ||
          field.type == 'select' ||
          field.type == 'selectRoute') {
        _values[field.key] = field.type == 'checkbox' ? false : null;
      } else {
        // A date field records when something happened, so a new form opens on
        // today instead of empty. A field the add-on marks as a future date
        // (`"defaultToday": false`) keeps starting empty.
        _controllers[field.key] = TextEditingController(
          text: field.type == 'date' && field.defaultToday ? isoToday() : '',
        );
      }
    }
    // The choices of a route select are read once, when the form opens: the
    // add-on's own list, drawn as the form's dropdown.
    for (final field in widget.screen.fields) {
      if (field.type == 'lines') {
        // One empty row to start from: a table with no row and no obvious way
        // to add one is a field nobody fills.
        _lines[field.key] = [_LineRow(field.lineFields)];
      }
    }
    for (final field in widget.screen.fields) {
      if (field.type == 'selectRoute') {
        _routeOptions[field.key] = ref
            .read(pluginsDataSourceProvider)
            .fetchFieldOptions(widget.screen, field);
      }
    }
    // A form opened from a row arrives with the row's own value, so the order
    // number the person is looking at is already in the form.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      // Opening a screen is not a save: a read that fails here leaves the form
      // as it opened rather than putting an error on a screen nobody touched.
      unawaited(_loadStoredValues().catchError((Object _) => false));
    });
    for (final field in widget.screen.fields) {
      final seed = widget.initial[field.key];
      if (seed == null || seed.isEmpty) continue;
      switch (field.type) {
        case 'checkbox':
          _values[field.key] = seed == 'true' || seed == '1';
        case 'select':
          // Only a value the add-on declared may seed a dropdown: anything
          // else would be a choice the form cannot draw.
          if (field.options.any((option) => option.value == seed)) {
            _values[field.key] = seed;
          }
        case 'selectRoute':
          // The stored value is kept even before its list has arrived: a form
          // saved without touching this field must not lose it.
          _values[field.key] = seed;
        case 'item':
        case 'customer':
          _values[field.key] = seed;
        default:
          _controllers[field.key]?.text = seed;
      }
    }
  }

  /// Fills the form with what the server already holds.
  ///
  /// A form that opens empty on a settings screen asks the person to retype
  /// values the program already knows, and a save then writes those retyped
  /// values over the stored ones. The add-on's own read answers with the same
  /// keys the form posts back, so the form can be filled from it.
  Future<bool> _loadStoredValues() async {
    if (widget.screen.type != PluginScreenType.form) return false;
    // A create form reads its endpoint too, and that endpoint is the list it
    // adds to: filling it from there would put the first existing record into a
    // new one. Only a form the add-on marks as a stored one opens filled.
    if (!widget.screen.loadStored) return false;
    if (widget.screen.endpoint.isEmpty) return false;
    // A read that fails is left to the caller: on open it means the form keeps
    // the values it started with, and after a save it means the save landed but
    // could not be confirmed.
    final rows = await ref
        .read(pluginsDataSourceProvider)
        .fetchRows(widget.screen);
    if (!mounted || rows.isEmpty) return false;
    final row = rows.first;
    setState(() {
      for (final field in widget.screen.fields) {
        if (!row.containsKey(field.key)) continue;
        final raw = row[field.key];
        switch (field.type) {
          case 'checkbox':
            _values[field.key] = raw == true || raw == 'true' || raw == '1';
          case 'select':
          case 'selectRoute':
          case 'item':
          case 'customer':
            final value = raw == null ? '' : '$raw';
            if (value.isNotEmpty) _values[field.key] = value;
          default:
            final value = raw == null ? '' : '$raw';
            if (value.isNotEmpty) _controllers[field.key]?.text = value;
        }
      }
      _loaded = {
        for (final field in widget.screen.fields)
          field.key: _values[field.key] ?? _controllers[field.key]?.text ?? '',
      };
    });
    // A stored id is a code, and a form that shows a code asks the person to
    // trust it. The name is read from the same catalogue the picker offers, so
    // the box says which item it is before anybody touches it.
    await _labelStoredChoices();
    return true;
  }

  /// Puts the name of a stored item or customer in its box.
  Future<void> _labelStoredChoices() async {
    for (final field in widget.screen.fields) {
      if (field.type != 'item' && field.type != 'customer') continue;
      final id = _values[field.key];
      if (id is! String || id.isEmpty) continue;
      if ((_itemLabels[field.key] ?? '').isNotEmpty) continue;
      try {
        final rows = await (field.type == 'item'
                ? ref.read(activeItemsProvider.future)
                : ref.read(activeCustomersProvider.future))
            .timeout(const Duration(seconds: 8));
        for (final row in rows) {
          if ('${row['id']}' != id) continue;
          final name = text(row, 'nameAr').isNotEmpty
              ? text(row, 'nameAr')
              : text(row, 'nameEn');
          if (name.isNotEmpty && mounted) {
            setState(() => _itemLabels[field.key] = name);
          }
          break;
        }
      } on Object {
        // A catalogue that will not answer leaves the code in the box, which is
        // what it showed before: no reason to fail the screen for it.
      }
    }
  }

  /// The values the screen was filled with, back again.
  void _resetToLoaded() {
    setState(() {
      for (final field in widget.screen.fields) {
        final value = _loaded[field.key];
        if (field.type == 'checkbox') {
          _values[field.key] = value == true;
        } else if (field.type == 'select' ||
            field.type == 'selectRoute' ||
            field.type == 'item' ||
            field.type == 'customer') {
          _values[field.key] = value == null || '$value'.isEmpty ? null : value;
        } else {
          _controllers[field.key]?.text = value == null ? '' : '$value';
        }
      }
    });
  }

  @override
  void dispose() {
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    super.dispose();
  }

  Map<String, dynamic> _body() {
    final body = <String, dynamic>{};
    for (final field in widget.screen.fields) {
      // A field the form is not showing is not part of what is being saved: a
      // labour type left over from a choice the person changed their mind about
      // must not travel with an equipment expense.
      if (!field.visibleWith(_values)) continue;
      switch (field.type) {
        case 'lines':
          final rows = (_lines[field.key] ?? const <_LineRow>[])
              .map((row) => row.toJson())
              .where((row) => row.values.any((value) => '$value'.trim().isNotEmpty))
              .toList();
          body[field.key] = rows;
        case 'checkbox':
          body[field.key] = _values[field.key] == true;
        case 'select':
        case 'selectRoute':
        case 'item':
        case 'customer':
          body[field.key] = _values[field.key];
        case 'number':
          final raw = _controllers[field.key]!.text.trim();
          body[field.key] = raw.isEmpty ? null : (num.tryParse(raw) ?? raw);
        default:
          // Money stays a string, the same discipline as the rest of the
          // client: no binary floating point ever touches an amount.
          body[field.key] = _controllers[field.key]!.text.trim();
      }
    }
    return body;
  }

  Future<void> _submit() async {
    setState(() => _submitted = true);
    if (!(_formKey.currentState?.validate() ?? false)) return;
    setState(() {
      _saving = true;
      _ending = _SaveEnding.none;
      _endingText = '';
    });
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final sent = _body();
    Object? failure;
    try {
      await ref.read(pluginsDataSourceProvider).submit(widget.screen, sent);
    } on Object catch (error) {
      failure = error;
    }
    if (!mounted) return;
    setState(() => _saving = false);

    if (failure != null) {
      final status = failure is ApiFailure ? failure.statusCode : null;
      final refused = status != null && status >= 400 && status < 500;
      setState(() {
        if (refused) {
          // The server read the request and said no. The values stay in the
          // form so the person can fix the one thing it named.
          _ending = _SaveEnding.refused;
          // The add-on's own sentence says which box is wrong and what it
          // expects; a generic line sends the person hunting.
          final own = failure is ApiFailure ? failure.message.trim() : '';
          _endingText = own.isNotEmpty
              ? own
              : presentErrorText(context, failure, statusCode: status);
        } else {
          // No answer came back: the save may or may not have landed, and
          // pressing save again could write a second one.
          _ending = _SaveEnding.unknown;
          _endingText = arabic
              ? 'الشبكة قطعت قبل ما نعرف الحفظ تم ولا لأ. متدوسش «حفظ» تاني قبل ما تتأكد — دوس «اتأكد من الحفظ».'
              : 'The connection dropped before we knew whether the save landed. Do not save again before checking.';
        }
      });
      return;
    }

    // The server accepted the save. Reading the stored values back is the other
    // half: a save nobody can read is a save nobody can trust.
    final readBack = await _readStored();
    if (!mounted) return;
    if (!readBack) {
      setState(() {
        _ending = _SaveEnding.savedButUnread;
        _endingText = arabic
            ? 'الإعدادات اتحفظت على السيرفر، بس مش قادرين نقراها تاني دلوقتي. دوس «حاول تقرا تاني».'
            : 'The settings were saved, but they could not be read back just now.';
      });
      return;
    }
    if (!widget.screen.loadStored) {
      // A create form starts clean for the next record; a stored form keeps
      // what it just saved, which is what the person is looking at.
      for (final controller in _controllers.values) {
        controller.clear();
      }
      for (final field in widget.screen.fields) {
        if (field.type == 'checkbox') _values[field.key] = false;
        if (field.type == 'select' || field.type == 'selectRoute') {
          _values[field.key] = null;
        }
      }
    }
    setState(() => _ending = _SaveEnding.saved);
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(context.l10n.saved)),
    );
    // A sibling list screen of the same add-on shows the new row without a
    // restart.
    ref.read(pluginRowsRevisionProvider.notifier).bump();
  }

  /// Asks the add-on for the values it holds, and says whether the answer
  /// arrived. A read that fails is a different thing from a read that is empty.
  Future<bool> _readStored() async {
    try {
      await _loadStoredValues();
      return true;
    } on Object {
      return false;
    }
  }

  /// The save that may or may not have landed: read the stored values and see
  /// whether the server now holds what was sent.
  Future<void> _checkUnknownSave() async {
    final sent = _body();
    final before = Map<String, dynamic>.from(_loaded);
    final readBack = await _readStored();
    if (!mounted) return;
    if (!readBack) {
      setState(() {
        _ending = _SaveEnding.unknown;
        _endingText = 'لسه مش قادرين نقرا من السيرفر. جرّب «اتأكد من الحفظ» تاني بعد شوية.';
      });
      return;
    }
    var landed = false;
    for (final field in widget.screen.fields) {
      final wasSent = sent[field.key];
      if (wasSent == null) continue;
      final now = _values[field.key] ?? _controllers[field.key]?.text ?? '';
      if ('$now' == '$wasSent') landed = true;
    }
    setState(() {
      if (landed) {
        _ending = _SaveEnding.saved;
        _endingText = 'اتأكدنا: القيم اللي بعتها محفوظة على السيرفر.';
        _loaded = Map<String, dynamic>.from(before);
      } else {
        _ending = _SaveEnding.refused;
        _endingText = 'القيم اللي بعتها مش محفوظة على السيرفر — الحفظ متمش. القيم لسه في الفورم، دوس «حفظ» تاني.';
      }
    });
  }

  /// The line under the form that says what happened, with the one action that
  /// makes sense for it: none for a refusal (the form keeps the values), a
  /// check for an answer that never came, and a re-read for a save that landed.
  Widget _saveEndingBanner() {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final scheme = Theme.of(context).colorScheme;
    final (Color colour, IconData icon, String? action, VoidCallback? onAction) =
        switch (_ending) {
      _SaveEnding.refused => (scheme.error, Icons.error_outline, null, null),
      _SaveEnding.unknown => (
        const Color(0xFF9A6700),
        Icons.help_outline,
        arabic ? 'اتأكد من الحفظ' : 'Check the save',
        _checkUnknownSave,
      ),
      _SaveEnding.savedButUnread => (
        const Color(0xFF1F6F43),
        Icons.check_circle_outline,
        arabic ? 'حاول تقرا تاني' : 'Read again',
        () async {
          final ok = await _readStored();
          if (!mounted) return;
          setState(() {
            _ending = ok ? _SaveEnding.saved : _SaveEnding.savedButUnread;
            if (ok) _endingText = '';
          });
        },
      ),
      _ => (scheme.primary, Icons.info_outline, null, null),
    };
    return Container(
      key: const ValueKey('plugin-save-ending'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(
        horizontal: AppSpacing.xl,
        vertical: AppSpacing.sm,
      ),
      color: colour.withValues(alpha: 0.08),
      child: Row(
        children: [
          Icon(icon, size: 18, color: colour),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: Text(
              _endingText,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(color: colour),
            ),
          ),
          if (action != null)
            TextButton(
              key: const ValueKey('plugin-save-ending-action'),
              onPressed: onAction,
              child: Text(action),
            ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return ModuleScaffold(
      key: widget.navigationKey,
      title: widget.screen.titleAr,
      eyebrow: widget.screen.pluginNameAr,
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(AppSpacing.xl),
              child: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 1180),
                  child: Form(
                    key: _formKey,
                    child: LayoutBuilder(
                      builder: (context, constraints) {
                        // Two fields to a line on a wide screen, one on a
                        // narrow one: eighteen settings one under the other made
                        // a page three screens long. Never three to a line -
                        // the Arabic labels are long and would be cut.
                        final twoUp = constraints.maxWidth >= 900;
                        final visible = [
                          for (final field in widget.screen.fields)
                            if (field.visibleWith(_values)) field,
                        ];
                        final rows = <Widget>[];
                        // Grouped by the heading the add-on declared, in the
                        // order it declared them: the farm's own choices first,
                        // then the accounts they post to. A form with no
                        // headings is one group and reads as a flat list.
                        final groups = <String, List<PluginField>>{};
                        for (final field in visible) {
                          (groups[field.section ?? ''] ??= []).add(field);
                        }
                        for (final entry in groups.entries) {
                          if (entry.key.isNotEmpty) {
                            rows.add(
                              Padding(
                                key: ValueKey('plugin-section-${entry.key}'),
                                padding: const EdgeInsetsDirectional.only(
                                  top: AppSpacing.md,
                                  bottom: AppSpacing.sm,
                                ),
                                child: Text(
                                  entry.key,
                                  style: Theme.of(context)
                                      .textTheme
                                      .titleSmall
                                      ?.copyWith(
                                        color: Theme.of(context).colorScheme.primary,
                                        fontWeight: FontWeight.w600,
                                      ),
                                ),
                              ),
                            );
                          }
                          final fields = entry.value;
                          for (var index = 0; index < fields.length; index += 2) {
                            final pair = fields.skip(index).take(2).toList();
                            if (twoUp && pair.length == 2) {
                              rows.add(
                                Row(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Expanded(child: _fieldWidget(pair[0])),
                                    const SizedBox(width: AppSpacing.lg),
                                    Expanded(child: _fieldWidget(pair[1])),
                                  ],
                                ),
                              );
                            } else {
                              for (final field in pair) {
                                rows.add(_fieldWidget(field));
                              }
                            }
                            rows.add(const SizedBox(height: AppSpacing.md));
                          }
                        }
                        return Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: rows,
                        );
                      },
                    ),
                  ),
                ),
              ),
            ),
          ),
          // What the last save did, when it did not simply succeed: a refusal
          // to fix, an unknown result to check, or a save to read back again.
          if (_ending != _SaveEnding.none && _ending != _SaveEnding.saved)
            _saveEndingBanner(),
          // The save is always on screen: a form that hides its button under
          // eighteen fields makes the person scroll to finish.
          Container(
            padding: const EdgeInsets.symmetric(
              horizontal: AppSpacing.xl,
              vertical: AppSpacing.md,
            ),
            decoration: BoxDecoration(
              color: Theme.of(context).colorScheme.surface,
              border: Border(
                top: BorderSide(color: Theme.of(context).colorScheme.outlineVariant),
              ),
            ),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                TextButton(
                  onPressed: _saving ? null : _resetToLoaded,
                  child: Text(context.l10n.cancel),
                ),
                const SizedBox(width: AppSpacing.sm),
                FilledButton.icon(
                  onPressed: _saving ? null : _submit,
                  icon: _saving
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.save_outlined),
                  label: Text(context.l10n.save),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  /// A choice that hides another field also forgets that field's value.
  void _clearFieldsHiddenBy(String changedKey) {
    for (final field in widget.screen.fields) {
      if (field.showWhenField != changedKey) continue;
      if (field.visibleWith(_values)) continue;
      _values[field.key] = null;
      _controllers[field.key]?.clear();
    }
  }

  /// The add-on screen whose list is behind a route, so an empty choice can
  /// send the person to the screen that fills it.
  PluginScreen? _screenForRoute(String? route) {
    if (route == null || route.isEmpty) return null;
    for (final screen
        in ref.read(pluginScreensProvider).value ?? const <PluginScreen>[]) {
      if (screen.pluginId != widget.screen.pluginId) continue;
      if (screen.type != PluginScreenType.list) continue;
      if (screen.endpoint == route) return screen;
    }
    return null;
  }

  /// One field, with its label drawn once above it.
  ///
  /// Material's floating label is what this replaces. On a dense, filled field
  /// the label floats up to the border and the outline is not cut for it, so a
  /// field carrying a value read as a caption sitting on the line, while an
  /// empty one read as a placeholder inside it - two different spacings for the
  /// same field. Drawing the label ourselves makes an empty field, a filled one
  /// and a focused one sit at exactly the same distance from their label.
  Widget _fieldWidget(PluginField field) {
    // A checkbox carries its own label in its tile; drawing one above it as
    // well would print the same words twice.
    if (field.type == 'checkbox') return _fieldInput(field);
    final label = field.required ? '${field.labelAr} *' : field.labelAr;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsetsDirectional.only(start: 4, bottom: 6),
          child: Text(label, style: Theme.of(context).textTheme.bodySmall),
        ),
        _fieldInput(field),
      ],
    );
  }

  /// A `lines` field: a small table of rows, added and removed inside the form.
  ///
  /// The document is saved once, with its lines in the same body, instead of one
  /// screen and one save per component.
  Widget _linesInput(PluginField field) {
    final rows = _lines[field.key] ??= [_LineRow(field.lineFields)];
    final columns = field.lineFields;
    return Column(
      key: ValueKey('plugin-field-${field.key}'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          decoration: BoxDecoration(
            border: Border.all(color: Theme.of(context).colorScheme.outlineVariant),
            borderRadius: BorderRadius.circular(8),
          ),
          child: Column(
            children: [
              Container(
                color: Theme.of(context).colorScheme.surfaceContainerHighest,
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                child: Row(
                  children: [
                    for (final column in columns)
                      Expanded(
                        child: Text(
                          column.labelAr,
                          style: Theme.of(context).textTheme.bodySmall?.copyWith(
                                fontWeight: FontWeight.w600,
                              ),
                        ),
                      ),
                    const SizedBox(width: 40),
                  ],
                ),
              ),
              for (var index = 0; index < rows.length; index += 1)
                Padding(
                  key: ValueKey('plugin-line-${field.key}-$index'),
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      for (final column in columns)
                        Expanded(child: _lineCell(field, rows[index], column, index)),
                      SizedBox(
                        width: 40,
                        child: IconButton(
                          tooltip: 'حذف السطر',
                          icon: const Icon(Icons.close, size: 18),
                          onPressed: rows.length == 1
                              ? null
                              : () => setState(() {
                                    rows.removeAt(index).dispose();
                                  }),
                        ),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ),
        Align(
          alignment: AlignmentDirectional.centerStart,
          child: TextButton.icon(
            key: ValueKey('plugin-line-add-${field.key}'),
            onPressed: () => setState(() {
              rows.add(_LineRow(columns));
            }),
            icon: const Icon(Icons.add, size: 18),
            label: const Text('سطر جديد'),
          ),
        ),
      ],
    );
  }

  /// One cell of a line: a plain box, the program's item picker, or a choice.
  Widget _lineCell(PluginField field, _LineRow row, PluginField column, int index) {
    final cellKey = ValueKey('plugin-line-${field.key}-$index-${column.key}');
    if (column.type == 'item') {
      return InkWell(
        key: cellKey,
        onTap: () async {
          final item = await showItemPicker(
            context,
            title: column.labelAr,
            branchId: ref.read(currentUserProvider)?.branchId,
          );
          if (item == null || !mounted) return;
          setState(() {
            row.values[column.key] = '${item['id']}';
            row.labels[column.key] = text(item, 'nameAr').isNotEmpty
                ? text(item, 'nameAr')
                : text(item, 'nameEn');
          });
        },
        child: InputDecorator(
          decoration: const InputDecoration(
            isDense: true,
            suffixIcon: Icon(Icons.inventory_2_outlined, size: 16),
          ),
          child: Text(row.labels[column.key] ?? row.values[column.key] ?? ''),
        ),
      );
    }
    if (column.type == 'select' || column.type == 'selectRoute') {
      return DropdownButtonFormField<String>(
        key: cellKey,
        initialValue: row.values[column.key],
        isDense: true,
        decoration: const InputDecoration(isDense: true),
        items: [
          for (final option in column.options)
            DropdownMenuItem(value: option.value, child: Text(option.labelAr)),
        ],
        onChanged: (value) => setState(() => row.values[column.key] = value),
      );
    }
    return TextFormField(
      key: cellKey,
      controller: row.cells[column.key],
      keyboardType: column.type == 'number' || column.type == 'money'
          ? const TextInputType.numberWithOptions(decimal: true)
          : TextInputType.text,
      decoration: const InputDecoration(isDense: true),
    );
  }

  Widget _fieldInput(PluginField field) {
    if (field.type == 'lines') return _linesInput(field);
    String? validate(String? value) {
      if (!field.required) return null;
      final filled =
          field.type == 'checkbox' ||
              field.type == 'select' ||
              field.type == 'selectRoute' ||
              field.type == 'item' ||
              field.type == 'customer'
          ? _values[field.key] != null && _values[field.key] != false
          : (value ?? '').trim().isNotEmpty;
      return filled ? null : context.l10n.requiredField;
    }

    if (field.type == 'checkbox') {
      return CheckboxListTile(
        key: ValueKey('plugin-field-${field.key}'),
        contentPadding: EdgeInsets.zero,
        controlAffinity: ListTileControlAffinity.leading,
        title: Text(field.labelAr),
        value: _values[field.key] == true,
        onChanged: (checked) =>
            setState(() => _values[field.key] = checked ?? false),
      );
    }
    if (field.type == 'item') {
      final chosenId = _values[field.key] as String?;
      return InkWell(
        key: ValueKey('plugin-field-${field.key}'),
        onTap: () async {
          final item = await showItemPicker(
            context,
            title: field.labelAr,
            branchId: ref.read(currentUserProvider)?.branchId,
          );
          if (item == null || !mounted) return;
          setState(() {
            _values[field.key] = '${item['id']}';
            _itemLabels[field.key] = text(item, 'nameAr').isNotEmpty
                ? text(item, 'nameAr')
                : text(item, 'nameEn');
          });
        },
        child: InputDecorator(
          isEmpty: chosenId == null,
          decoration: InputDecoration(
            errorText: field.required && _submitted && chosenId == null
                ? context.l10n.requiredField
                : null,
            suffixIcon: const Icon(Icons.inventory_2_outlined),
          ),
          child: Text(_itemLabels[field.key] ?? chosenId ?? ''),
        ),
      );
    }
    if (field.type == 'customer') {
      final chosenId = _values[field.key] as String?;
      return InkWell(
        key: ValueKey('plugin-field-${field.key}'),
        onTap: () async {
          final customer = await showCustomerPicker(
            context,
            title: field.labelAr,
          );
          if (customer == null || !mounted) return;
          setState(() {
            _values[field.key] = '${customer['id']}';
            _itemLabels[field.key] = text(customer, 'nameAr').isNotEmpty
                ? text(customer, 'nameAr')
                : text(customer, 'nameEn');
          });
        },
        child: InputDecorator(
          isEmpty: chosenId == null,
          decoration: InputDecoration(
            errorText: field.required && _submitted && chosenId == null
                ? context.l10n.requiredField
                : null,
            suffixIcon: const Icon(Icons.people_outline),
          ),
          child: Text(_itemLabels[field.key] ?? chosenId ?? ''),
        ),
      );
    }
    if (field.type == 'selectRoute') {
      final chosen = _values[field.key] as String?;
      return FutureBuilder<List<PluginFieldOption>>(
        future: _routeOptions[field.key],
        builder: (context, snapshot) {
          final loading = snapshot.connectionState != ConnectionState.done;
          final options = snapshot.data ?? const <PluginFieldOption>[];
          // A required choice from a list that is empty cannot be typed around:
          // the add-on would refuse the name anyway, and a person staring at an
          // empty dropdown needs to be told what to do first, with the way there.
          if (!loading &&
              options.isEmpty &&
              !snapshot.hasError &&
              field.required) {
            final target = _screenForRoute(field.route);
            return Container(
              key: ValueKey('plugin-field-${field.key}-empty'),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                border: Border.all(
                  color: Theme.of(context).colorScheme.error
                      .withValues(alpha: 0.5),
                ),
                borderRadius: BorderRadius.circular(8),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'مفيش «${field.labelAr}» مسجّل لسه، والحقل ده اختيار من القائمة مش كتابة. '
                    'سجّل ${target == null ? 'الأول' : '«${target.titleAr}»'} الأول، وبعدها ارجع للشاشة دي.',
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                  if (target != null)
                    Align(
                      alignment: AlignmentDirectional.centerStart,
                      child: TextButton.icon(
                        key: ValueKey('plugin-field-${field.key}-go'),
                        onPressed: () => context.go(
                          '/addons/${widget.screen.pluginId}/${target.id}',
                        ),
                        icon: const Icon(Icons.open_in_new, size: 16),
                        label: Text('افتح «${target.titleAr}»'),
                      ),
                    ),
                ],
              ),
            );
          }
          // A stored value the route no longer returns still has to be visible:
          // dropping it would silently rewrite the row on the next save.
          final items = [
            ...options,
            if (chosen != null &&
                !options.any((option) => option.value == chosen))
              PluginFieldOption(value: chosen, labelAr: chosen),
          ];
          // A list of the add-on's own rows is a list a person types to find:
          // the cycle, the store, the ration, the animal. A plain dropdown
          // makes them scroll it and read it, which is the complaint the
          // program's own screens already answered with a search window. This
          // is the same window, filled from the add-on's route.
          return SearchPickerFormField(
            key: ValueKey('plugin-field-${field.key}'),
            label: field.labelAr,
            initialValue: items.any((option) => option.value == chosen)
                ? chosen
                : null,
            helperText: loading
                ? 'بنجيب الخيارات…'
                : snapshot.hasError
                ? 'تعذّر تحميل الخيارات من الإضافة. اقفل الشاشة وافتحها تاني.'
                : null,
            hint: 'دوّر بالكود أو الاسم',
            options: [
              for (final option in items)
                SearchPickerOption(
                  value: option.value,
                  label: option.labelAr,
                  searchText: option.searchText.isEmpty
                      ? option.labelAr
                      : '${option.labelAr} ${option.searchText}',
                ),
            ],
            validator: validate,
            enabled: !loading && !snapshot.hasError,
            onChanged: (value) => setState(() {
              _values[field.key] = value;
              _clearFieldsHiddenBy(field.key);
            }),
          );
        },
      );
    }
    if (field.type == 'select') {
      return DropdownButtonFormField<String>(
        key: ValueKey('plugin-field-${field.key}'),
        initialValue: _values[field.key] as String?,
        decoration: const InputDecoration(),
        items: [
          for (final option in field.options)
            DropdownMenuItem(value: option.value, child: Text(option.labelAr)),
        ],
        validator: validate,
        onChanged: (value) => setState(() {
          _values[field.key] = value;
          _clearFieldsHiddenBy(field.key);
        }),
      );
    }
    if (field.type == 'date') {
      return TextFormField(
        key: ValueKey('plugin-field-${field.key}'),
        controller: _controllers[field.key],
        readOnly: true,
        decoration: InputDecoration(
          hintText: 'YYYY-MM-DD',
          suffixIcon: const Icon(Icons.event_outlined, size: 18),
        ),
        validator: validate,
        onTap: () async {
          final current = DateTime.tryParse(
            _controllers[field.key]!.text.trim(),
          );
          final now = DateTime.now();
          final picked = await showDatePicker(
            context: context,
            initialDate: current ?? now,
            firstDate: DateTime(now.year - 5),
            lastDate: DateTime(now.year + 5, 12, 31),
          );
          if (picked == null || !mounted) return;
          setState(() {
            _controllers[field.key]!.text =
                '${picked.year.toString().padLeft(4, '0')}-'
                '${picked.month.toString().padLeft(2, '0')}-'
                '${picked.day.toString().padLeft(2, '0')}';
          });
        },
      );
    }
    return TextFormField(
      key: ValueKey('plugin-field-${field.key}'),
      controller: _controllers[field.key],
      decoration: const InputDecoration(),
      keyboardType: field.type == 'number' || field.type == 'money'
          ? const TextInputType.numberWithOptions(decimal: true)
          : TextInputType.text,
      validator: validate,
    );
  }
}

/// One cell, formatted by the column type the add-on declared. Money arrives
/// as a string from the server and is only ever formatted, never parsed.
String? _cellValue(
  Object? raw,
  String type, [
  Map<String, String> labels = const {},
]) {
  final value = asString(raw);
  if (value == null) return null;
  if (labels.containsKey(value)) return labels[value];
  switch (type) {
    case 'money':
      return formatAmount(value);
    case 'number':
      // A quantity is stored at four decimals; a person reads 10, not 10.0000,
      // while a real fraction keeps its digits.
      if (!value.contains('.')) return value;
      final trimmed = value.replaceFirst(RegExp(r'0+$'), '');
      return trimmed.endsWith('.')
          ? trimmed.substring(0, trimmed.length - 1)
          : trimmed;
    case 'date':
      // The server sends ISO-8601; the date part is what a list shows.
      return value.length >= 10 ? value.substring(0, 10) : value;
    default:
      return value;
  }
}
