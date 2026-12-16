import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../../../app/router/app_router.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/page_header.dart';

/// Standard header above a module screen: title, actions and the body.
///
/// Every list screen in the program goes through this widget, which is what
/// makes the header, the action placement and the spacing identical whether
/// you open customers, budgets or the chart of accounts.
class ModuleScaffold extends StatelessWidget {
  const ModuleScaffold({
    super.key,
    required this.title,
    required this.body,
    this.actions = const [],
    this.trailing,
    this.subtitle,
    this.eyebrow,
    this.leading,
    this.denseHeader = false,
  });

  final String title;
  final String? subtitle;

  /// The module family shown above the title, e.g. "Accounting".
  final String? eyebrow;
  final Widget body;
  final List<Widget> actions;
  final Widget? trailing;
  final Widget? leading;
  final bool denseHeader;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Theme.of(context).scaffoldBackgroundColor,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          PageHeader(
            title: title,
            subtitle: subtitle,
            eyebrow: eyebrow,
            leading:
                leading ??
                IconButton(
                  tooltip: MaterialLocalizations.of(context).backButtonTooltip,
                  onPressed: () {
                    final navigator = Navigator.of(context);
                    if (navigator.canPop()) {
                      navigator.maybePop();
                    } else {
                      context.go(AppRoutes.dashboard);
                    }
                  },
                  icon: const Icon(Icons.arrow_back_rounded),
                ),
            dense: denseHeader,
            actions: [?trailing, ...actions],
          ),
          Container(
            height: 1,
            color: Theme.of(context).colorScheme.outlineVariant,
          ),
          Expanded(child: body),
        ],
      ),
    );
  }
}

/// A search box shared by every list screen.
///
/// It owns its controller when the screen does not supply one, so the clear
/// button can work without every caller adding state for it.
class SearchField extends StatefulWidget {
  const SearchField({
    super.key,
    required this.hint,
    required this.onChanged,
    this.controller,
    this.width = 240,
  });

  final String hint;
  final ValueChanged<String> onChanged;
  final TextEditingController? controller;
  final double width;

  @override
  State<SearchField> createState() => _SearchFieldState();
}

class _SearchFieldState extends State<SearchField> {
  TextEditingController? _owned;

  TextEditingController get _controller =>
      widget.controller ?? (_owned ??= TextEditingController());

  @override
  void dispose() {
    _owned?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    // A fixed width overflowed whenever the header gave the toolbar less room
    // than 300 pixels. Constraining only the maximum lets the box shrink to
    // fit beside the other actions instead of pushing them off the row.
    return ConstrainedBox(
      constraints: BoxConstraints(maxWidth: widget.width, minWidth: 120),
      child: ValueListenableBuilder<TextEditingValue>(
        valueListenable: _controller,
        builder: (context, value, _) {
          return TextField(
            controller: _controller,
            onChanged: widget.onChanged,
            // The toolbar's height is shared with the buttons beside it, so
            // the box is drawn dense and one text step smaller: a search box
            // taller than the buttons makes the whole line taller.
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(fontSize: 13),
            decoration: InputDecoration(
              hintText: widget.hint,
              isDense: true,
              filled: true,
              fillColor: scheme.surfaceContainerLow,
              prefixIcon: const Icon(Icons.search_rounded, size: 16),
              suffixIcon: value.text.isEmpty
                  ? null
                  : IconButton(
                      tooltip: MaterialLocalizations.of(context)
                          .deleteButtonTooltip,
                      icon: const Icon(Icons.close_rounded, size: 14),
                      onPressed: () {
                        _controller.clear();
                        widget.onChanged('');
                      },
                    ),
              border: OutlineInputBorder(
                borderRadius: AppRadii.control,
                borderSide: BorderSide(color: scheme.outlineVariant),
              ),
              enabledBorder: OutlineInputBorder(
                borderRadius: AppRadii.control,
                borderSide: BorderSide(color: scheme.outlineVariant),
              ),
              contentPadding: const EdgeInsets.symmetric(
                horizontal: 10,
                vertical: 6,
              ),
            ),
          );
        },
      ),
    );
  }
}

/// Reports the outcome of an action.
///
/// A success is a short note at the bottom of the screen: it is good news,
/// it can be missed without harm, and it must not interrupt what the person
/// is doing. An error is the opposite — it needs to be read and
/// acknowledged — so it goes to the central [AppErrorDialog] instead of
/// sliding away after four seconds.
void showMessage(BuildContext context, Object message, {bool error = false}) {
  if (error) {
    showAppError(context, message);
    return;
  }
  assert(message is String, 'Success messages must be strings');
  final scheme = Theme.of(context).colorScheme;
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(
      SnackBar(
        content: Row(
          children: [
            Icon(
              error
                  ? Icons.error_outline_rounded
                  : Icons.check_circle_outline_rounded,
              size: 18,
              color: Colors.white,
            ),
            const SizedBox(width: AppSpacing.sm),
            Expanded(child: Text(message is String ? message : '')),
          ],
        ),
        backgroundColor: error ? scheme.error : AppColors.navy,
      ),
    );
}

/// Turns any thrown object into something worth showing a user.
///
/// The wording comes from the same resolver the error dialog uses, so an
/// inline message and a modal one never disagree, and no technical text
/// (a stack trace, an SQL fragment, `property type should not exist`)
/// reaches the screen through this path.
String describeError(BuildContext context, Object error) =>
    presentErrorText(context, error);
