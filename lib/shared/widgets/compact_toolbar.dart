import 'package:flutter/material.dart';

import '../../app/theme/design_tokens.dart';

/// The one toolbar the program's list screens share.
///
/// A list screen's header carries everything that acts on the list: the search
/// box, the filters, the button that adds a record, and the ways out of the
/// list (export, backup, restore). Drawn at the size Material gives them, five
/// of those take two or three lines, and the list the screen exists for ends up
/// squeezed under them — which is what a customer saw on the customers screen.
///
/// So every control in a toolbar is drawn here at one compact height, in one
/// row, with one gap. Nothing about what a control does changes; only how much
/// room it takes. Screens never set those sizes themselves, so no screen can
/// drift back to the tall version.
class CompactToolbar extends StatelessWidget {
  const CompactToolbar({
    super.key,
    required this.children,
    this.gap = AppSizes.toolbarGap,
  });

  /// The controls, in reading order. Empty entries are skipped by the caller,
  /// so a permission that hides a button leaves no double gap behind.
  final List<Widget> children;

  final double gap;

  @override
  Widget build(BuildContext context) {
    return Theme(
      data: compactToolbarTheme(context),
      // A wrap, not a row: on the width the program is normally used at the
      // controls all fit on one line, and in a window too narrow for them the
      // last button moves under the others instead of being clipped off the
      // edge of the screen or hidden behind a sideways scroll.
      child: Wrap(
        spacing: gap,
        runSpacing: AppSpacing.xs,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: children,
      ),
    );
  }
}

/// The control sizes a toolbar uses, for the few places that draw their own
/// row instead of going through [CompactToolbar].
///
/// Applied as a [Theme] so a stock Material button, icon button, text field or
/// dropdown inside it takes the compact size without the screen restating
/// padding, height and font size at every call site.
ThemeData compactToolbarTheme(BuildContext context) {
  final base = Theme.of(context);
  final textTheme = base.textTheme;
  // The user's size setting scales the text once at the root; here it also
  // widens the controls, so a larger font cannot be clipped by a box that was
  // measured for the default size.
  final scale = MediaQuery.textScalerOf(context).scale(1);
  final height = AppSizes.toolbarHeight + (scale - 1) * 16;
  final iconSize = AppSizes.toolbarIconSize + (scale - 1) * 6;
  final label = TextStyle(
    fontFamily: textTheme.bodyMedium?.fontFamily,
    fontSize: AppSizes.toolbarFontSize,
    fontWeight: FontWeight.w600,
    height: 1.2,
  );

  ButtonStyle compact(ButtonStyle style) => style.copyWith(
    minimumSize: WidgetStatePropertyAll(Size(0, height)),
    maximumSize: const WidgetStatePropertyAll(Size.infinite),
    padding: const WidgetStatePropertyAll(
      EdgeInsets.symmetric(horizontal: 10, vertical: 2),
    ),
    iconSize: WidgetStatePropertyAll(iconSize),
    textStyle: WidgetStatePropertyAll(label),
    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
    visualDensity: VisualDensity.compact,
  );

  return base.copyWith(
    visualDensity: VisualDensity.compact,
    materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
    filledButtonTheme: FilledButtonThemeData(
      style: compact(base.filledButtonTheme.style ?? const ButtonStyle()),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: compact(base.outlinedButtonTheme.style ?? const ButtonStyle()),
    ),
    textButtonTheme: TextButtonThemeData(
      style: compact(base.textButtonTheme.style ?? const ButtonStyle()),
    ),
    iconButtonTheme: IconButtonThemeData(
      style: IconButton.styleFrom(
        minimumSize: Size.square(height),
        maximumSize: Size.square(height),
        padding: EdgeInsets.all(iconSize / 3),
        iconSize: iconSize,
        visualDensity: VisualDensity.compact,
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      ),
    ),
    inputDecorationTheme: base.inputDecorationTheme.copyWith(
      isDense: true,
      contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      prefixIconConstraints: BoxConstraints(
        minWidth: height - 4,
        minHeight: height - 4,
      ),
      suffixIconConstraints: BoxConstraints(
        minWidth: height - 4,
        minHeight: height - 4,
      ),
    ),
    // A plain DropdownButton takes its label from titleMedium, so a filter
    // inside a toolbar reads at the same size as the buttons beside it.
    textTheme: textTheme.copyWith(
      titleMedium: textTheme.titleMedium?.copyWith(
        fontSize: 13,
        fontWeight: FontWeight.w600,
      ),
    ),
  );
}
