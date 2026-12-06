import 'package:flutter/material.dart';

import '../../app/theme/design_tokens.dart';

/// The one place a table row's colour is decided.
///
/// Every list in the product - invoices, stock, customers, suppliers, reports,
/// audit, users - reads its rows through this class, so the alternating
/// stripe, the selected row and the hover step cannot drift apart from screen
/// to screen, and each has exactly one dark-mode counterpart.
abstract final class TableRowTint {
  static bool _light(BuildContext context) =>
      Theme.of(context).brightness == Brightness.light;

  /// The paler step drawn on every second row.
  static Color stripe(BuildContext context) =>
      _light(context) ? AppColors.rowStripe : AppColors.darkRowStripe;

  /// The wash under the row the screen is currently working on. It is
  /// deliberately stronger than [stripe], so a selected row inside a striped
  /// list still stands out.
  static Color selected(BuildContext context) =>
      _light(context) ? AppColors.rowSelected : AppColors.darkRowSelected;

  /// The row a pointer is over, or the one the keyboard is on.
  static Color hover(BuildContext context) =>
      Theme.of(context).colorScheme.surfaceContainerLow;

  /// The plain colour of the row at [index]: a stripe on odd rows, nothing on
  /// even ones so the surface shows through.
  static Color? of(BuildContext context, int index, {bool selected = false}) {
    if (selected) return TableRowTint.selected(context);
    return index.isOdd ? stripe(context) : null;
  }

  /// The row's colour as a [DataTable] wants it: the row's own colour wins if
  /// it asked for one, then selection, then the pointer, then the stripe.
  static WidgetStateProperty<Color?> states(
    BuildContext context,
    int index, {
    bool selected = false,
    WidgetStateProperty<Color?>? existing,
  }) {
    return WidgetStateProperty.resolveWith((states) {
      final own = existing?.resolve(states);
      if (own != null) return own;
      if (selected || states.contains(WidgetState.selected)) {
        return TableRowTint.selected(context);
      }
      if (states.contains(WidgetState.hovered) ||
          states.contains(WidgetState.focused)) {
        return hover(context);
      }
      return index.isOdd ? stripe(context) : null;
    });
  }

  /// Re-dresses a whole [DataTable]'s rows with the shared stripe.
  ///
  /// A screen that builds its own [DataRow]s - the ones inside dialogs and the
  /// few tables that predate [RecordsTable] - wraps its list once with this and
  /// inherits the same look, instead of each screen inventing its own colour.
  static List<DataRow> rows(BuildContext context, List<DataRow> rows) => [
    for (var index = 0; index < rows.length; index++)
      _restriped(context, rows[index], index),
  ];

  static DataRow _restriped(BuildContext context, DataRow row, int index) {
    return DataRow(
      key: row.key,
      selected: row.selected,
      onSelectChanged: row.onSelectChanged,
      onLongPress: row.onLongPress,
      onHover: row.onHover,
      color: states(
        context,
        index,
        selected: row.selected,
        existing: row.color,
      ),
      mouseCursor: row.mouseCursor,
      cells: row.cells,
    );
  }
}
