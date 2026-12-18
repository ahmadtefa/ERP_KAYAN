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

  /// How much of the header a page title may take before it wraps. It stops a
  /// long name from pushing the toolbar onto a line of its own on a wide
  /// window, without squeezing a normal title into two lines on a screen that
  /// has room for it: the payroll title needed 400 and wrapped at a flat 380,
  /// which cost the screen the ten pixels the dense header had just won.
  static const _titleShare = 0.45;
  static const _titleMin = 320.0;
  static const _titleMax = 560.0;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final available = MediaQuery.sizeOf(context).width;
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
            constraints: BoxConstraints(
              maxWidth: (available * _titleShare).clamp(_titleMin, _titleMax),
            ),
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
          return Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: AppSpacing.lg,
            runSpacing: AppSpacing.sm,
            children: [
              titleBlock,
              ConstrainedBox(
                constraints: BoxConstraints(maxWidth: constraints.maxWidth),
                child: toolbar,
              ),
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
    return Row(mainAxisSize: MainAxisSize.min, children: children);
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
