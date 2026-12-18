import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../../app/theme/design_tokens.dart';
import '../../core/json/json_utils.dart';
import '../extensions/l10n_extension.dart';
import 'persistent_table_scroll.dart';
import 'table_stripes.dart';
import 'status_pill.dart';

/// One column of a [RecordsTable].
class ColumnSpec {
  const ColumnSpec(
    this.label, {
    required this.value,
    this.numeric = false,
    this.flex = 1,
    this.emphasise = false,
    this.textDirection,
    this.tone,
    this.leading,
  });

  final String label;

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
  });

  final List<ColumnSpec> columns;
  final List<Json> rows;

  /// Extra buttons shown at the end of every record.
  final List<Widget> Function(Json row)? actions;
  final void Function(Json row)? onTap;

  /// The row the screen is currently working on, if it has one. That row takes
  /// the shared selected colour on top of the stripe.
  final bool Function(Json row)? isSelected;

  static const _wideBreakpoint = 760.0;

  /// The narrowest this table can be while every heading still reads on one
  /// line and every column keeps room for a value.
  ///
  /// Measured from the headings themselves rather than a fixed number of
  /// pixels per column, because "Actions" and "Unit" do not need the same
  /// room. The screen is filled only when this fits: a table squeezed below
  /// it would cut headings and values, so there it keeps its natural width
  /// and scrolls sideways instead.
  /// What one heading needs: its longest word, never its whole line.
  ///
  /// A heading may wrap onto a second line, but a single word cannot be cut in
  /// half - and a column narrower than its longest word did exactly that
  /// ("حد الائتمان" came out as "حد الائتمن"). Measuring the longest word keeps
  /// the column wide enough for every word it holds, while still letting the
  /// heading wrap.
  double _headingNeed(TextStyle? headingStyle, String label, TextDirection direction) {
    var widest = 0.0;
    for (final word in label.split(' ')) {
      if (word.isEmpty) continue;
      final painter = TextPainter(
        text: TextSpan(text: word, style: headingStyle),
        maxLines: 1,
        textDirection: direction,
      )..layout();
      if (painter.width > widest) widest = painter.width;
    }
    return math.max(widest + 32, 90);
  }

  /// Room for the row's own buttons: one icon button each, never squeezed.
  double _actionsWidth() {
    final buttons = rows.isEmpty ? 3 : actions!(rows.first).length;
    return math.max(120, buttons * 52 + 24);
  }

  double _narrowestWidth(BuildContext context, TextStyle? headingStyle) {
    var total = 0.0;
    final direction = Directionality.of(context);
    for (final column in columns) {
      total += _headingNeed(headingStyle, column.label, direction);
    }
    if (actions != null) total += _actionsWidth();
    return total;
  }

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
        final headingStyle = Theme.of(context).textTheme.labelSmall?.copyWith(
          fontWeight: FontWeight.w700,
          letterSpacing: 0.4,
        );
        // Fill the screen when the table fits in it; keep the natural width
        // and the sideways scroll when it does not.
        final narrowest = _narrowestWidth(context, headingStyle) + 32;
        final fills = width >= narrowest;
        final widths = fills
            ? _columnWidths(context, headingStyle, width)
            : null;
        return _table(context, fills: fills, width: width, widths: widths);
      },
    );
  }

  /// The width each column gets when the table fills the screen.
  ///
  /// Every column's share is its own measured need, so a wide heading keeps a
  /// wide column and a short one gives its room away. The shares add up to the
  /// width that is actually there - the frame's bar, the margins and the
  /// spacing are taken out first - so the table cannot overflow by a pixel.
  List<double> _columnWidths(
    BuildContext context,
    TextStyle? headingStyle,
    double width,
  ) {
    const spacing = 24.0;
    const margin = 12.0;
    final direction = Directionality.of(context);
    final needs = <double>[
      for (final column in columns)
        _headingNeed(headingStyle, column.label, direction),
    ];
    final actionsWidth = actions == null ? 0.0 : _actionsWidth();
    final gaps = (columns.length - 1) * spacing + 2 * margin;
    final room = width - 16 - actionsWidth - gaps;
    final total = needs.fold<double>(0, (sum, need) => sum + need);
    if (total <= 0 || room <= 0) return needs.map<double>((_) => 120).toList();
    return [for (final need in needs) math.max(60, room * need / total)];
  }

  Widget _table(
    BuildContext context, {
    required bool fills,
    required double width,
    List<double>? widths,
  }) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final table = DataTable(
        showCheckboxColumn: false,
        columnSpacing: fills ? 24 : 56,
        horizontalMargin: fills ? 12 : 24,
        headingTextStyle: theme.textTheme.labelSmall?.copyWith(
          color: scheme.onSurfaceVariant,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.4,
        ),
        columns: [
          for (var index = 0; index < columns.length; index++)
            DataColumn(
              // A heading never wraps into a tower of syllables: the
              // column takes the width its heading needs and the
              // table scrolls sideways for the rest.
              // A heading never wraps into a tower of syllables: the column
              // takes the width its heading needs and the table scrolls
              // sideways for the rest. When the table fills the screen there is
              // no scrolling to fall back on, so there the heading may wrap
              // rather than overflow the column it was given.
              label: Text(columns[index].label, softWrap: fills),
              numeric: columns[index].numeric,
              // Sharing the width between the columns is what makes the table
              // reach the edge of the screen. It only happens when the table
              // fits: inside an unbounded sideways scroll a flexing column
              // collapses to nothing, which is why the measured width above
              // decides, not a setting.
              columnWidth: widths == null
                  ? null
                  : FixedColumnWidth(widths[index]),
            ),
          if (actions != null)
            DataColumn(
              label: Text(context.l10n.actions, softWrap: fills),
              // The buttons keep their own width when the table fills the
              // screen: a flexing actions column squeezed them until the row
              // inside it overflowed.
              columnWidth: fills ? FixedColumnWidth(_actionsWidth()) : null,
            ),
        ],
        rows: [
          for (var index = 0; index < rows.length; index++)
            DataRow(
              // The shared stripe: every second row is tinted, and the row the
              // screen is working on keeps the selected colour over it.
              color: TableRowTint.states(
                context,
                index,
                selected: isSelected?.call(rows[index]) ?? false,
              ),
              onSelectChanged: onTap == null
                  ? null
                  : (_) => onTap!(rows[index]),
              cells: [
                for (final column in columns)
                  DataCell(
                    // A column without a leading widget gets its cell
                    // back untouched: wrapping every cell in a widget of
                    // our own changed how DataTable measured them, and the
                    // invoice screenshot drifted 1.7% on columns that have
                    // no picture at all.
                    column.leading == null
                        ? _plainCell(theme, column, rows[index])
                        : _CellWithLeading(
                            column: column,
                            row: rows[index],
                            child: _plainCell(theme, column, rows[index]),
                          ),
                  ),
                if (actions != null)
                  DataCell(
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: actions!(rows[index]),
                    ),
                  ),
              ],
            ),
        ],
      );
    return PersistentTableScroll(
      // The frame keeps room for its own bars; the table gets the rest, so the
      // last column ends at the edge instead of under the bar.
      child: fills ? SizedBox(width: width - 16, child: table) : table,
    );
  }

  TextStyle? _cellStyle(ThemeData theme, ColumnSpec column) {
    final base = column.numeric
        ? theme.textTheme.bodyMedium?.copyWith(
            fontFeatures: const [FontFeature.tabularFigures()],
          )
        : theme.textTheme.bodyMedium;
    if (!column.emphasise) return base;
    return base?.copyWith(fontWeight: FontWeight.w600);
  }

  /// One cell's value, before any optional leading widget is drawn.
  ///
  /// Kept in one place so a column with a picture and a column without
  /// one produce exactly the same text: only the decoration differs.
  Widget _plainCell(ThemeData theme, ColumnSpec column, Json row) {
    if (column.tone != null) {
      return Align(
        alignment: AlignmentDirectional.centerStart,
        child: StatusPill(
          label: column.value(row) ?? '—',
          tone: column.tone!(row),
          dense: true,
        ),
      );
    }
    if (column.numeric) {
      return Text(
        column.value(row) ?? '—',
        textDirection: column.textDirection,
        softWrap: false,
        style: _cellStyle(theme, column),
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
          style: _cellStyle(theme, column),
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
