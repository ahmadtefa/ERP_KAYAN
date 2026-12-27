import 'package:flutter/material.dart';

import '../../app/theme/design_tokens.dart';
import 'compact_toolbar.dart';

/// The header above a module screen.
///
/// One place decides how a page announces itself: an optional eyebrow (the
/// module family), the title, an optional one-line explanation, and the
/// actions that belong to the page. Every list screen uses this through
/// `ModuleScaffold`, so opening customers and opening budgets feels like the
/// same product.
///
/// The actions share the title's line and are drawn by [CompactToolbar], so
/// the header costs one short line however many controls a screen puts in it.
/// A list screen's value is the list, and a header that grows with every
/// button added takes that value away — the customers screen ended up showing
/// a single row under a header of two or three lines of buttons.
class PageHeader extends StatelessWidget {
  const PageHeader({
    super.key,
    required this.title,
    this.subtitle,
    this.eyebrow,
    this.actions = const [],
    this.leading,
    this.dense = false,
  });

  final String title;
  final String? subtitle;
  final String? eyebrow;
  final List<Widget> actions;

  /// An optional widget shown before the title — a back button, for example.
  final Widget? leading;
  final bool dense;

  /// The widest a page title may grow before it wraps. It stops a long name
  /// from pushing the toolbar onto a line of its own on a wide window.
  static const _titleMaxWidth = 380.0;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final hasSubtitle = subtitle != null && subtitle!.trim().isNotEmpty;
    final hasEyebrow = eyebrow != null && eyebrow!.trim().isNotEmpty;

    final titleBlock = Row(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        if (leading != null) ...[
          leading!,
          const SizedBox(width: AppSpacing.md),
        ],
        Flexible(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: _titleMaxWidth),
            child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              if (hasEyebrow)
                Padding(
                  padding: const EdgeInsets.only(bottom: 3),
                  child: Text(
                    eyebrow!.toUpperCase(),
                    style: theme.textTheme.labelSmall?.copyWith(
                      color: scheme.onSurfaceVariant,
                      letterSpacing: 1.1,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              Text(
                title,
                // The page's own name wraps rather than elides: at the
                // largest text size a long Arabic title must not become
                // "...".
                softWrap: true,
                style:
                    (dense
                            ? theme.textTheme.titleLarge
                            : theme.textTheme.headlineSmall)
                        ?.copyWith(
                          color: scheme.onSurface,
                          fontWeight: FontWeight.w700,
                          letterSpacing: -0.2,
                        ),
              ),
              if (hasSubtitle)
                Padding(
                  padding: const EdgeInsets.only(top: 3),
                  child: Text(
                    subtitle!,
                    softWrap: true,
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: scheme.onSurfaceVariant,
                    ),
                  ),
                ),
            ],
          ),
          ),
        ),
      ],
    );

    final toolbar = actions.isEmpty
        ? null
        : CompactToolbar(children: actions);

    return Container(
      color: scheme.surface,
      padding: EdgeInsets.fromLTRB(
        AppSpacing.xxl,
        dense ? AppSpacing.sm : AppSpacing.md,
        AppSpacing.xxl,
        dense ? AppSpacing.sm : AppSpacing.md,
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          if (toolbar == null) return titleBlock;
          // The title and the toolbar sit on one line whenever the controls
          // actually fit beside the title, and the toolbar drops to its own
          // line when they do not. A fixed breakpoint guessed at this: the
          // customers screen carries six controls, a screen with one refresh
          // button carries one, and the same window width cannot be right for
          // both. spaceBetween keeps the toolbar at the far end of the line
          // instead of crowding the title.
          // One row, the title first and the toolbar at the far end. The
          // toolbar used to be a second child of a wrapping row: when the two
          // did not fit on one run it dropped to a line of its own and its
          // own buttons then wrapped inside that line, so two buttons sat
          // one above the other in the corner of a header that was mostly
          // empty. Measured first, the toolbar keeps its line and the title
          // takes what is left, shrinking only when the controls need the
          // room.
          // Below this width the title and the controls cannot share a line:
          // a Wrap laid out with unbounded width puts every child on one run,
          // so the row ran 92 pixels past the edge in Arabic and drew the
          // overflow band across the header. On a narrow window the toolbar
          // takes its own line under the title instead.
          // A toolbar of seven controls needs most of a 1366 line: sharing the
          // row half and half wrapped it into three rows with the left half of
          // the header empty. Below the width where the whole set fits beside
          // the title, the controls take a line of their own - with the whole
          // width to spread across, not half of it.
          if (constraints.maxWidth < 1120) {
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                titleBlock,
                const SizedBox(height: AppSpacing.sm),
                Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: toolbar,
                ),
              ],
            );
          }
          return Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              Flexible(child: titleBlock),
              const SizedBox(width: AppSpacing.lg),
              toolbar,
            ],
          );
        },
      ),
    );
  }
}

/// A quiet breadcrumb. Only rendered when a screen actually knows its trail;
/// inventing one on every page would add noise without adding orientation.
class PageBreadcrumb extends StatelessWidget {
  const PageBreadcrumb({super.key, required this.items});

  final List<String> items;

  @override
  Widget build(BuildContext context) {
    if (items.length < 2) return const SizedBox.shrink();
    final theme = Theme.of(context);
    final children = <Widget>[];
    for (var index = 0; index < items.length; index += 1) {
      final isLast = index == items.length - 1;
      if (index > 0) {
        children.add(
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4),
            child: Icon(
              Icons.chevron_right, // mirrors itself in right-to-left
              size: 14,
              color: AppColors.textDisabled,
            ),
          ),
        );
      }
      children.add(
        Flexible(
          child: Text(
            items[index],
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: theme.textTheme.bodySmall?.copyWith(
              color: isLast ? AppColors.textPrimary : AppColors.textSecondary,
              fontWeight: isLast ? FontWeight.w600 : FontWeight.w400,
            ),
          ),
        ),
      );
    }
    // A Row that shrinks to its children has nothing to give the Flexible
    // texts inside it: the breadcrumb of a long screen name ran 92 pixels past
    // the edge in Arabic, drawn as a striped band over the header. Taking the
    // width it is offered lets the texts ellipsise instead.
    return Row(children: children);
  }
}

/// The toolbar strip under a header: search on one side, filters and actions
/// on the other. Reused by list screens so the controls always sit on the
/// same line at the same height.
class PageToolbar extends StatelessWidget {
  const PageToolbar({
    super.key,
    this.leading,
    this.trailing,
    this.padding = const EdgeInsets.fromLTRB(
      AppSpacing.xxl,
      AppSpacing.sm,
      AppSpacing.xxl,
      AppSpacing.md,
    ),
  });

  final Widget? leading;
  final Widget? trailing;
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context) {
    return Container(
      color: Theme.of(context).colorScheme.surface,
      padding: padding,
      child: Row(
        children: [
          if (leading != null) Flexible(child: leading!),
          const Spacer(),
          if (trailing != null) ...[
            const SizedBox(width: AppSpacing.md),
            trailing!,
          ],
        ],
      ),
    );
  }
}
