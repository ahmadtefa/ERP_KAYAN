import 'package:data_table_2/data_table_2.dart';
import 'package:flutter/material.dart';

import '../../app/theme/design_tokens.dart';
import '../../core/json/json_utils.dart';
import '../extensions/l10n_extension.dart';
import 'table_stripes.dart';
import 'status_pill.dart';

/// One column of a [RecordsTable].
class ColumnSpec {
  const ColumnSpec(
    this.label, {
    required this.value,
    this.id,
    this.sortValue,
    this.numeric = false,
    this.flex = 1,
    this.emphasise = false,
    this.textDirection,
    this.tone,
    this.leading,
  });

  final String label;

  /// What this column is called when the screen remembers a sort or a column
  /// choice. A column without one cannot be sorted.
  final String? id;

  /// The number this column sorts by. A text column leaves it null and is
  /// never sorted: sorting "1,200.00" as text puts 900 above it.
  final num Function(Json row)? sortValue;

  /// Pulls the cell text out of a record. Returning null renders a dash.
  final String? Function(Json row) value;
  final bool numeric;
  final int flex;
  final bool emphasise;

  /// Overrides the ambient direction for values such as international phone numbers.
  final TextDirection? textDirection;

  /// When set, the cell is drawn as a status pill tinted by this tone. The
  /// text is still the same label the column already produced, so nothing is
  /// renamed by the presentation.
  final AppTone Function(Json row)? tone;

  /// A small widget drawn before the value, for columns whose meaning is
  /// better seen than read - a picture, a swatch. It is decoration: the
  /// value still carries the text, so a screen reader and a search still
  /// find it, and the column still exports to CSV.
  final Widget Function(Json row)? leading;
}

/// Draws a column's leading widget (a picture, a swatch) beside its text.
///
/// Columns without one return their child untouched, so this adds no layout
/// cost to the hundreds of cells that do not use it. The leading widget is
/// decoration: the text is still there for the reader, the screen reader and
/// the export.
class _CellWithLeading extends StatelessWidget {
  const _CellWithLeading({
    required this.column,
    required this.row,
    required this.child,
  });

  final ColumnSpec column;
  final Json row;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final leading = column.leading;
    if (leading == null) return child;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        leading(row),
        const SizedBox(width: AppSpacing.sm),
        Flexible(child: child),
      ],
    );
  }
}

/// A record list that stays readable on a phone and on a desktop.
///
/// Wide screens get a real table, dense enough for financial review: 42 px
/// rows, tabular numerals, a hairline header and a quiet hover highlight.
/// Narrow screens get one card per record, so nothing is squeezed into
/// unreadable columns.
class RecordsTable extends StatelessWidget {
  const RecordsTable({
    super.key,
    required this.columns,
    required this.rows,
    this.actions,
    this.onTap,
    this.isSelected,
    this.emphasiseRow,
    this.sortColumn,
    this.sortAscending = false,
    this.onSort,
  });

  final List<ColumnSpec> columns;
  final List<Json> rows;

  /// Which column the rows are sorted by, if any, and which way. The screen
  /// owns the order; the table only says which heading carries the arrow.
  final String? sortColumn;
  final bool sortAscending;

  /// Called with the column id when a heading is pressed. Null leaves every
  /// heading as plain text, which is what every other list keeps.
  final void Function(String id)? onSort;

  /// Extra buttons shown at the end of every record.
  final List<Widget> Function(Json row)? actions;
  final void Function(Json row)? onTap;

  /// The row the screen is currently working on, if it has one. That row takes
  /// the shared selected colour on top of the stripe.
  final bool Function(Json row)? isSelected;

  /// Rows that summarise other rows - a total under the shelves it adds up -
  /// are drawn heavier, so a total is never read as one more line of detail.
  final bool Function(Json row)? emphasiseRow;

  static const _wideBreakpoint = 760.0;

  @override
  Widget build(BuildContext context) {
    // The available width — not the device's — decides. Inside a
    // dialog or a narrow pane the screen may be wide while the table's
    // actual room is not, and sizing to the screen squeezed the table
    // into space it did not have.
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth.isFinite
            ? constraints.maxWidth
            : MediaQuery.sizeOf(context).width;
        if (width < _wideBreakpoint) {
          // Inside another scroll view (a document dialog on a phone)
          // the height is unbounded, where a lazy ListView cannot
          // live: shrink-wrap there and let the parent scroll.
          return _cardList(
            context,
            boundedHeight: constraints.maxHeight.isFinite,
          );
        }
        return _table(context);
      },
    );
  }

  /// The table itself: a header that stays put and rows that scroll under it.
  ///
  /// The heading used to ride the rows out of view, so a long list of amounts
  /// arrived with no column titles on screen and the person had to scroll back
  /// up to remember which column was which. The frame below pins the first row
  /// (the heading) and scrolls the records beneath it, with both bars pinned to
  /// the visible frame so a hidden column is never a mystery either.
  Widget _table(BuildContext context) => _StickyTable(owner: this);

  TextStyle? _cellStyle(ThemeData theme, ColumnSpec column, [Json? row]) {
    final base = column.numeric
        ? theme.textTheme.bodyMedium?.copyWith(
            fontFeatures: const [FontFeature.tabularFigures()],
          )
        : theme.textTheme.bodyMedium;
    if (!column.emphasise &&
        !(row != null && (emphasiseRow?.call(row) ?? false))) {
      return base;
    }
    return base?.copyWith(fontWeight: FontWeight.w600);
  }

  /// How wide a column has to be to show what it holds.
  ///
  /// The table used to size its columns from their content by itself; with a
  /// pinned heading it lays them out from a width it is given, so the width is
  /// measured here instead of guessed: the widest thing the column will draw -
  /// its heading, a name, an amount - plus the room a cell keeps around it.
  double _measure(
    BuildContext context,
    ThemeData theme,
    ColumnSpec column,
    List<Json> rows,
  ) {
    final scaler = MediaQuery.textScalerOf(context);
    final cellStyle = _cellStyle(theme, column);
    final headingStyle = theme.textTheme.labelSmall?.copyWith(
      color: theme.colorScheme.onSurfaceVariant,
      fontWeight: FontWeight.w700,
      letterSpacing: 0.4,
    );
    double widthOf(String? text, TextStyle? style) {
      if (text == null || text.isEmpty) return 0;
      final painter = TextPainter(
        text: TextSpan(text: text, style: style),
        textDirection: column.textDirection ?? TextDirection.ltr,
        maxLines: 1,
        textScaler: scaler,
      )..layout();
      return painter.width;
    }

    // A heading never wraps, so it is measured with room to spare: a heading
    // that lands a pixel wider than its measurement would be drawn clipped.
    var widest = widthOf(column.label, headingStyle) + 8;
    // A row's text is what the column is for; a picture or a pill adds its own
    // room beside it.
    for (final row in rows) {
      final value = column.value(row);
      final measured = widthOf(value, cellStyle);
      if (measured > widest) widest = measured;
    }
    if (column.leading != null) widest += 52;
    if (column.tone != null) widest += 52;
    // The same bounds the cell itself keeps: a name is never crushed below 110
    // and never takes the screen at 340; an amount stays whole at 90.
    final floor = column.numeric ? 90.0 : 110.0;
    final ceiling = column.numeric ? 220.0 : 340.0;
    // Room for the cell's own padding, which the table adds around the value.
    // A line that still does not fit wraps onto a second line inside the cell,
    // so a column measured a shade narrow never hides anything.
    final padded = widest + 36;
    return padded < floor ? floor : (padded > ceiling ? ceiling : padded);
  }

  /// One cell's value, before any optional leading widget is drawn.
  ///
  /// Kept in one place so a column with a picture and a column without
  /// one produce exactly the same text: only the decoration differs.
  Widget _plainCell(ThemeData theme, ColumnSpec column, Json row) {
    if (column.tone != null) {
      return Align(
        alignment: AlignmentDirectional.centerStart,
        // A pill keeps its own size and is scaled down by the pixel or two a
        // column can fall short, rather than drawn past the cell's edge.
        child: FittedBox(
          fit: BoxFit.scaleDown,
          alignment: AlignmentDirectional.centerStart,
          child: StatusPill(
            label: column.value(row) ?? '—',
            tone: column.tone!(row),
            dense: true,
          ),
        ),
      );
    }
    if (column.numeric) {
      return Text(
        column.value(row) ?? '—',
        textDirection: column.textDirection,
        softWrap: false,
        style: _cellStyle(theme, column, row),
      );
    }
    // A name gets room: the column asks for up to 340 px and the cell wraps
    // onto a second line before anything is cut. What still does not fit is
    // never lost - the whole text is in the tooltip, and the row grows to the
    // two lines instead of clipping them.
    final value = column.value(row) ?? '—';
    return ConstrainedBox(
      constraints: const BoxConstraints(minWidth: 110, maxWidth: 340),
      child: Tooltip(
        message: value,
        waitDuration: const Duration(milliseconds: 500),
        child: Text(
          value,
          textDirection: column.textDirection,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: _cellStyle(theme, column, row),
        ),
      ),
    );
  }

  Widget _cardList(BuildContext context, {required bool boundedHeight}) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return ListView.separated(
      padding: const EdgeInsets.all(AppSpacing.md),
      shrinkWrap: !boundedHeight,
      physics: boundedHeight ? null : const NeverScrollableScrollPhysics(),
      itemCount: rows.length,
      separatorBuilder: (_, _) => const SizedBox(height: AppSpacing.sm),
      itemBuilder: (context, index) {
        final row = rows[index];
        // The first column is the identifier, the rest are detail lines.
        final headline = columns.isEmpty ? '' : columns.first.value(row) ?? '—';
        return Material(
          color: scheme.surface,
          borderRadius: AppRadii.control,
          child: InkWell(
            borderRadius: AppRadii.control,
            onTap: onTap == null ? null : () => onTap!(row),
            child: Ink(
              padding: const EdgeInsets.all(AppSpacing.md),
              decoration: BoxDecoration(
                borderRadius: AppRadii.control,
                border: Border.all(
                  color: scheme.outlineVariant.withValues(alpha: 0.8),
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (columns.isEmpty)
                    Text(headline, style: theme.textTheme.titleSmall)
                  else
                    _CellWithLeading(
                      column: columns.first,
                      row: row,
                      child: Text(
                        headline,
                        textDirection: columns.first.textDirection,
                        style: theme.textTheme.titleSmall?.copyWith(
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  if (columns.length > 1) const SizedBox(height: AppSpacing.sm),
                  // Label above, value below at full card width. Side by
                  // side, a long Arabic account name and its amount
                  // fought over one narrow line and both lost — the
                  // compressed, overlapping look on phones. Stacked,
                  // each gets the whole width; numbers still never wrap.
                  for (final column in columns.skip(1))
                    Padding(
                      padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Text(
                            column.label,
                            style: theme.textTheme.bodySmall?.copyWith(
                              color: scheme.onSurfaceVariant,
                            ),
                          ),
                          const SizedBox(height: 2),
                          if (column.tone != null)
                            Align(
                              alignment: AlignmentDirectional.centerStart,
                              child: StatusPill(
                                label: column.value(row) ?? '—',
                                tone: column.tone!(row),
                                dense: true,
                              ),
                            )
                          else if (column.numeric)
                            SingleChildScrollView(
                              scrollDirection: Axis.horizontal,
                              child: Text(
                                column.value(row) ?? '—',
                                textDirection: column.textDirection,
                                softWrap: false,
                                style: theme.textTheme.bodyMedium?.copyWith(
                                  fontFeatures: const [
                                    FontFeature.tabularFigures(),
                                  ],
                                ),
                              ),
                            )
                          else
                            _CellWithLeading(
                              column: column,
                              row: row,
                              child: Text(
                                column.value(row) ?? '—',
                                textDirection: column.textDirection,
                                style: theme.textTheme.bodyMedium,
                              ),
                            ),
                        ],
                      ),
                    ),
                  if (actions != null) ...[
                    const SizedBox(height: AppSpacing.xs),
                    Align(
                      alignment: AlignmentDirectional.centerEnd,
                      child: Wrap(children: actions!(row)),
                    ),
                  ],
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}

/// The room one row button needs.
///
/// A button that draws only an icon is the size of its tap target; a menu that
/// draws a labelled chip is as wide as its label. The table lays its columns out
/// from a width it is given, so a column of buttons has to ask for the room it
/// needs - a button drawn past the edge of its cell is a button the person
/// cannot press.
double _actionWidth(Widget action) {
  if (action is IconButton) return 56;
  if (action is SizedBox) return action.width ?? 56;
  if (action is PopupMenuButton) return action.child is Chip ? 224 : 56;
  if (action is TextButton ||
      action is FilledButton ||
      action is OutlinedButton) {
    return 148;
  }
  return 56;
}

/// The table with a pinned heading.
///
/// A state of its own because the two scroll controllers belong to the frame,
/// not to a rebuild: passing them in from outside would tie every screen to a
/// widget it does not own, and creating them inside `build` would lose the
/// scroll position on every rebuild.
class _StickyTable extends StatefulWidget {
  const _StickyTable({required this.owner});

  final RecordsTable owner;

  @override
  State<_StickyTable> createState() => _StickyTableState();
}

class _StickyTableState extends State<_StickyTable> {
  final ScrollController _vertical = ScrollController();
  final ScrollController _horizontal = ScrollController();

  /// A heading that can be pressed to sort, with an arrow when it is the one
  /// the rows are sorted by. A column without an id stays plain text.
  Widget _heading(ColumnSpec column) {
    final id = column.id;
    final onSort = widget.owner.onSort;
    if (id == null || onSort == null) {
      return Text(column.label, softWrap: false);
    }
    final active = widget.owner.sortColumn == id;
    return InkWell(
      onTap: () => onSort(id),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(column.label, softWrap: false),
          if (active) ...[
            const SizedBox(width: 4),
            Icon(
              widget.owner.sortAscending
                  ? Icons.arrow_upward
                  : Icons.arrow_downward,
              size: 14,
            ),
          ],
        ],
      ),
    );
  }

  @override
  void dispose() {
    _vertical.dispose();
    _horizontal.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final owner = widget.owner;
    final columns = owner.columns;
    final rows = owner.rows;
    final actions = owner.actions;
    // The width every column needs, measured once per build: the table lays
    // itself out from these numbers, so they are the difference between a name
    // that reads and one that is cut off.
    final widths = [
      for (final column in columns)
        owner._measure(context, theme, column, rows),
    ];
    // The actions column holds real buttons, which cannot shrink the way text
    // can: its room is the widest row's buttons.
    final actionsWidth = actions == null || rows.isEmpty
        ? 0.0
        : rows
                  .take(12)
                  .map((row) {
                    var needed = 0.0;
                    for (final action in actions(row)) {
                      needed += _actionWidth(action);
                    }
                    return needed;
                  })
                  .fold<double>(
                    0,
                    (most, needed) => needed > most ? needed : most,
                  ) +
              24;
    // Thick, low-contrast bars are easy to miss on a dark surface, which is how
    // a hidden column went unnoticed. These are thick and clearly lighter than
    // the table behind them.
    final bars = ScrollbarThemeData(
      thickness: const WidgetStatePropertyAll(12),
      radius: const Radius.circular(6),
      thumbColor: WidgetStatePropertyAll(
        scheme.primary.withValues(alpha: 0.85),
      ),
      trackColor: WidgetStatePropertyAll(
        scheme.onSurface.withValues(alpha: 0.14),
      ),
      trackBorderColor: const WidgetStatePropertyAll(Colors.transparent),
      crossAxisMargin: 0,
    );
    return LayoutBuilder(
      builder: (context, constraints) {
        // The table needs a frame of its own to scroll inside: the heading can
        // only stay put if the records have somewhere to move. A screen that
        // lets the whole page scroll gives no such frame, so the table takes
        // the height of the window minus its own chrome instead of growing
        // without limit.
        final height = constraints.maxHeight.isFinite
            ? constraints.maxHeight
            : MediaQuery.sizeOf(context).height - 240;
        final framed = height < 220 ? 220.0 : height;
        // A table of four short columns came out as a narrow strip floating in
        // the middle of a 1366-wide screen. When the columns need less than the
        // frame, they share the spare width in proportion instead of leaving
        // the margins empty: a list fills the page it is drawn on, and the
        // table only scrolls sideways when the columns genuinely do not fit.
        final needed =
            widths.fold<double>(0, (sum, width) => sum + width) +
            (actions == null ? 0 : actionsWidth) +
            96;
        final available = constraints.maxWidth.isFinite
            ? constraints.maxWidth
            : needed;
        final scale = needed > 0 && available > needed
            ? available / needed
            : 1.0;
        final drawn = [for (final width in widths) width * scale];
        return ScrollbarTheme(
          data: bars,
          // Room for the two bars under the frame, so the last row and the
          // sideways bar are never cut off by the edge of the screen.
          child: Padding(
            padding: const EdgeInsetsDirectional.only(bottom: 12, end: 2),
            child: SizedBox(
              height: framed - 12,
              child: DataTable2(
                showCheckboxColumn: false,
                // The heading is row zero and never scrolls away.
                fixedTopRows: 1,
                isVerticalScrollBarVisible: true,
                isHorizontalScrollBarVisible: true,
                scrollController: _vertical,
                horizontalScrollController: _horizontal,
                // Every column is as wide as what it holds, exactly as it was
                // before the heading was pinned; the table scrolls sideways for
                // whatever does not fit, with the heading travelling with it.
                minWidth: needed * scale,
                // The heading colour comes from the theme with the band
                // behind it: set here as the muted on-surface colour, it
                // stayed dark on the dark band and the column names vanished
                // on every screen that draws its table through this widget.
                columns: [
                  for (var index = 0; index < columns.length; index++)
                    DataColumn2(
                      // A heading never wraps into a tower of syllables.
                      label: _heading(columns[index]),
                      numeric: columns[index].numeric,
                      fixedWidth: drawn[index],
                    ),
                  if (actions != null)
                    DataColumn2(
                      label: Text(context.l10n.actions, softWrap: false),
                      size: ColumnSize.S,
                      fixedWidth: actionsWidth * scale,
                    ),
                ],
                rows: [
                  for (var index = 0; index < rows.length; index++)
                    DataRow(
                      // The shared stripe: every second row is tinted, and the
                      // row the screen is working on keeps the selected colour
                      // over it.
                      color: TableRowTint.states(
                        context,
                        index,
                        selected: owner.isSelected?.call(rows[index]) ?? false,
                      ),
                      onSelectChanged: owner.onTap == null
                          ? null
                          : (_) => owner.onTap!(rows[index]),
                      cells: [
                        for (final column in columns)
                          DataCell(
                            // A column without a leading widget gets its cell
                            // back untouched: wrapping every cell in a widget of
                            // our own changed how the table measured them, and
                            // the invoice screenshot drifted 1.7% on columns that
                            // have no picture at all.
                            column.leading == null
                                ? owner._plainCell(theme, column, rows[index])
                                : _CellWithLeading(
                                    column: column,
                                    row: rows[index],
                                    child: owner._plainCell(
                                      theme,
                                      column,
                                      rows[index],
                                    ),
                                  ),
                          ),
                        if (actions != null)
                          DataCell(
                            // A row of buttons keeps its own size and is scaled
                            // down by the few pixels a column can fall short,
                            // rather than drawn past the edge of its cell: a
                            // button the person cannot press is worse than one
                            // drawn a shade smaller.
                            FittedBox(
                              fit: BoxFit.scaleDown,
                              alignment: AlignmentDirectional.centerStart,
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: actions(rows[index]),
                              ),
                            ),
                          ),
                      ],
                    ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}

/// Small coloured label for a document status.
///
/// Kept as the public name the screens already use; the visual treatment is
/// the shared [StatusPill] so every list speaks the same colour language.
class StatusChip extends StatelessWidget {
  const StatusChip({super.key, required this.label, required this.status});

  final String label;
  final String status;

  @override
  Widget build(BuildContext context) {
    return StatusPill(label: label, tone: toneForStatus(status), dense: true);
  }
}
