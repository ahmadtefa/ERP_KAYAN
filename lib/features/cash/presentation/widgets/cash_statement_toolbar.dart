import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../shared/widgets/download_feedback.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../data/presentation/providers/data_providers.dart';

/// A short label in the reader's language.
String _t(BuildContext context, String ar, String en) =>
    Localizations.localeOf(context).languageCode == 'ar' ? ar : en;

/// The periods an accountant asks for by name.
enum StatementPeriod { thisMonth, lastMonth, lastThreeMonths, yearToDate }

/// The period, the search and the ways out of the statement: one row, always.
///
/// Buttons stacked one under another push the data down the page for no
/// reason. On a narrow window they shrink to their icons and the export
/// actions fold into one "more" menu, so the row never wraps.
class CashStatementToolbar extends ConsumerWidget {
  const CashStatementToolbar({
    super.key,
    required this.from,
    required this.to,
    required this.accountId,
    required this.search,
    required this.query,
    required this.onQuery,
    required this.onPickPeriod,
    required this.onPreset,
    required this.onClear,
    required this.onJumpToDate,
  });

  final String from;
  final String to;
  final String accountId;
  final TextEditingController search;
  final String query;
  final ValueChanged<String> onQuery;
  final VoidCallback onPickPeriod;
  final ValueChanged<StatementPeriod> onPreset;
  final VoidCallback onClear;

  /// Move the page to the movements of one day without touching the period:
  /// a reader hunting a movement should not have to scroll for it, and should
  /// not lose the balances of the period they were reading.
  final ValueChanged<DateTime> onJumpToDate;

  Future<void> _pickJumpDate(BuildContext context) async {
    final picked = await showDatePicker(
      context: context,
      firstDate: DateTime(2000),
      lastDate: DateTime(DateTime.now().year + 5),
      initialDate: DateTime.now(),
    );
    if (picked == null) return;
    onJumpToDate(picked);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final language = Localizations.localeOf(context).languageCode;
    final arabic = language == 'ar';
    final user = ref.watch(currentUserProvider);
    // The same grants the server checks: reading the cash report and taking a
    // file away. A button that can only be refused is worse than no button.
    final canExport = user != null &&
        user.can('reports.cash.read') &&
        user.can('reports.export');
    final links = ref.read(reportLinkProvider);
    final capabilities = ref.watch(exportCapabilitiesProvider);
    final pdfReady = capabilities.asData?.value.pdfOnTheServer ?? false;

    Future<void> saveAs(String format) => runDownload(
          context,
          links.file(
            report: 'cash-statement',
            format: format,
            language: language,
            from: from,
            to: to,
            accountId: accountId,
          ),
        );

    Future<void> saveAsPdf() => runDownload(
          context,
          links.pdf(
            report: 'cash-statement',
            language: language,
            from: from,
            to: to,
            accountId: accountId,
          ),
        );

    Future<void> printStatement() => runPrint(
          context,
          links.print(
            report: 'cash-statement',
            language: language,
            from: from,
            to: to,
            accountId: accountId,
          ),
        );

    Future<void> runExportAction(String choice) => switch (choice) {
          'print' => printStatement(),
          'pdf' => saveAsPdf(),
          'excel' => saveAs('xlsx'),
          _ => Future<void>.value(),
        };

    return Padding(
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.md,
        AppSpacing.sm,
        AppSpacing.md,
        AppSpacing.sm,
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final wide = constraints.maxWidth >= 1080;
          final roomy = constraints.maxWidth >= 860;

          final period = roomy
              ? OutlinedButton.icon(
                  onPressed: onPickPeriod,
                  icon: const Icon(Icons.date_range_outlined, size: 18),
                  label: Text(
                    '$from  •  $to',
                    style: const TextStyle(
                      fontFeatures: [FontFeature.tabularFigures()],
                    ),
                  ),
                )
              : IconButton.outlined(
                  tooltip: '$from — $to',
                  onPressed: onPickPeriod,
                  icon: const Icon(Icons.date_range_outlined, size: 18),
                );

          final presets = PopupMenuButton<StatementPeriod>(
            tooltip: _t(context, 'فترة سريعة', 'Quick period'),
            onSelected: onPreset,
            itemBuilder: (context) => [
              PopupMenuItem(
                value: StatementPeriod.thisMonth,
                child: Text(_t(context, 'الشهر الحالي', 'This month')),
              ),
              PopupMenuItem(
                value: StatementPeriod.lastMonth,
                child: Text(_t(context, 'الشهر الماضي', 'Last month')),
              ),
              PopupMenuItem(
                value: StatementPeriod.lastThreeMonths,
                child: Text(_t(context, 'آخر ٣ شهور', 'Last 3 months')),
              ),
              PopupMenuItem(
                value: StatementPeriod.yearToDate,
                child: Text(_t(context, 'من أول السنة', 'Year to date')),
              ),
            ],
            // Drawn as a control rather than a disabled button, so it reads as
            // something to press while the tap still reaches the menu.
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(AppRadii.md),
                border: Border.all(
                  color: Theme.of(context).colorScheme.outline,
                ),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.event_note_outlined, size: 18),
                  if (roomy) ...[
                    const SizedBox(width: 6),
                    Text(_t(context, 'فترة سريعة', 'Quick period')),
                  ],
                  const Icon(Icons.expand_more, size: 18),
                ],
              ),
            ),
          );

          final field = TextField(
            controller: search,
            onChanged: onQuery,
            textInputAction: TextInputAction.search,
            decoration: InputDecoration(
              isDense: true,
              hintText: _t(
                context,
                'ابحث في البيان أو رقم المستند أو نوعه',
                'Search description, document number or type',
              ),
              prefixIcon: const Icon(Icons.search, size: 18),
              suffixIcon: query.isEmpty
                  ? null
                  : IconButton(
                      tooltip:
                          MaterialLocalizations.of(context).deleteButtonTooltip,
                      onPressed: () => onQuery(''),
                      icon: const Icon(Icons.close, size: 16),
                    ),
              border: const OutlineInputBorder(),
            ),
          );

          final jump = roomy
              ? OutlinedButton.icon(
                  onPressed: () => _pickJumpDate(context),
                  icon: const Icon(Icons.my_location_outlined, size: 18),
                  label: Text(_t(context, 'روح لتاريخ', 'Go to date')),
                )
              : IconButton.outlined(
                  tooltip: _t(context, 'روح لتاريخ', 'Go to date'),
                  onPressed: () => _pickJumpDate(context),
                  icon: const Icon(Icons.my_location_outlined, size: 18),
                );

          final clear = IconButton.outlined(
            tooltip: _t(context, 'تصفير الفلتر', 'Clear filters'),
            onPressed: onClear,
            icon: const Icon(Icons.filter_alt_off_outlined, size: 18),
          );

          final exports = <Widget>[
            if (canExport && pdfReady)
              roomy
                  ? OutlinedButton.icon(
                      onPressed: saveAsPdf,
                      icon: const Icon(Icons.picture_as_pdf_outlined, size: 18),
                      label: const Text('PDF'),
                    )
                  : IconButton.outlined(
                      tooltip: 'PDF',
                      onPressed: saveAsPdf,
                      icon: const Icon(Icons.picture_as_pdf_outlined, size: 18),
                    ),
            if (canExport)
              roomy
                  ? OutlinedButton.icon(
                      onPressed: () => saveAs('xlsx'),
                      icon: const Icon(Icons.grid_on_outlined, size: 18),
                      label: const Text('Excel'),
                    )
                  : IconButton.outlined(
                      tooltip: 'Excel',
                      onPressed: () => saveAs('xlsx'),
                      icon: const Icon(Icons.grid_on_outlined, size: 18),
                    ),
            if (canExport)
              wide
                  ? FilledButton.tonalIcon(
                      onPressed: printStatement,
                      icon: const Icon(Icons.print_outlined, size: 18),
                      label: Text(arabic ? 'طباعة' : 'Print'),
                    )
                  : PopupMenuButton<String>(
                      tooltip: _t(context, 'المزيد', 'More'),
                      onSelected: runExportAction,
                      icon: const Icon(Icons.more_horiz),
                      itemBuilder: (context) => [
                        PopupMenuItem(
                          value: 'print',
                          child: Text(_t(context, 'طباعة', 'Print')),
                        ),
                        PopupMenuItem(
                          value: 'pdf',
                          child: const Text('PDF'),
                        ),
                        PopupMenuItem(
                          value: 'excel',
                          child: const Text('Excel'),
                        ),
                      ],
                    ),
          ];

          return Row(
            children: [
              period,
              const SizedBox(width: AppSpacing.sm),
              presets,
              const SizedBox(width: AppSpacing.sm),
              Expanded(child: field),
              const SizedBox(width: AppSpacing.sm),
              jump,
              const SizedBox(width: AppSpacing.sm),
              clear,
              if (exports.isNotEmpty) ...[
                const SizedBox(width: AppSpacing.sm),
                // One row, never a stack: the export actions sit side by side
                // and share whatever width is left.
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    for (var index = 0; index < exports.length; index++) ...[
                      if (index > 0) const SizedBox(width: AppSpacing.sm),
                      exports[index],
                    ],
                  ],
                ),
              ],
            ],
          );
        },
      ),
    );
  }
}
