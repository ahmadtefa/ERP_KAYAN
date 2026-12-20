import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../l10n/generated/app_localizations.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../auth/presentation/providers/auth_providers.dart';

/// Moving every sale price by one percentage, from the items screen.
///
/// The shop asked for one thing: raise or lower selling prices by a fixed
/// percent, for everything or for a part of the catalogue. What makes that safe
/// is the step in the middle - a preview that shows every old price beside its
/// new one, the margin it earns and the items it would sell under their own
/// cost - and the fact that applying carries the preview's own fingerprint, so
/// a price that moved in another window is refused instead of overwritten.
///
/// Nothing is written until the person has seen the numbers and confirmed them.
class BulkRepriceDialog extends ConsumerStatefulWidget {
  const BulkRepriceDialog({super.key, required this.canSeeCost});

  /// The cost and the margin are only shown to a role that may read them; the
  /// warnings still work, they simply do not print the cost itself.
  final bool canSeeCost;

  @override
  ConsumerState<BulkRepriceDialog> createState() => _BulkRepriceDialogState();
}

class _BulkRepriceDialogState extends ConsumerState<BulkRepriceDialog> {
  final _percent = TextEditingController(text: '10');
  String _direction = 'increase';
  String _scopeKind = 'all';
  String? _categoryId;
  final _chosen = <String>{};

  List<Json> _categories = const [];
  List<Json> _items = const [];
  bool _loadingLists = true;

  Json? _preview;
  bool _busy = false;
  String? _error;
  Json? _applied;

  @override
  void initState() {
    super.initState();
    _loadLists();
  }

  @override
  void dispose() {
    _percent.dispose();
    super.dispose();
  }

  Future<void> _loadLists() async {
    final api = ref.read(apiClientProvider);
    try {
      final results = await Future.wait<List<Json>>([
        api.getList('/inventory/categories'),
        api.getList('/inventory/items', query: {'limit': 500}),
      ]);
      if (!mounted) return;
      setState(() {
        _categories = results[0];
        _items = results[1];
        _loadingLists = false;
      });
    } on Object catch (error) {
      if (!mounted) return;
      setState(() {
        _loadingLists = false;
        _error = presentErrorText(context, error);
      });
    }
  }

  Map<String, dynamic> _request() => {
    'percent': _percent.text.trim(),
    'direction': _direction,
    'scope': {
      if (_scopeKind == 'all') 'all': true,
      if (_scopeKind == 'category' && _categoryId != null)
        'categoryIds': [_categoryId],
      if (_scopeKind == 'items') 'itemIds': _chosen.toList(),
    },
  };

  Future<void> _runPreview() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
      _applied = null;
    });
    try {
      final answer = await ref
          .read(apiClientProvider)
          .post('/inventory/items/reprice/preview', body: _request());
      if (!mounted) return;
      setState(() => _preview = answer);
    } on Object catch (error) {
      if (!mounted) return;
      setState(() {
        _preview = null;
        _error = presentErrorText(context, error);
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _apply() async {
    final preview = _preview;
    if (preview == null || _busy) return;
    final l10n = context.l10n;
    final rows = listOf(preview['rows']);
    final changing = rows.where((row) => !_warnings(row['warnings']).contains('UNCHANGED')).length;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(l10n.bulkRepriceConfirmTitle),
        content: Text(l10n.bulkRepriceConfirmBody(changing)),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(MaterialLocalizations.of(dialogContext).cancelButtonLabel),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(l10n.bulkRepriceApply),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final answer = await ref.read(apiClientProvider).post(
        '/inventory/items/reprice/apply',
        body: {..._request(), 'fingerprint': asString(preview['fingerprint'])},
      );
      if (!mounted) return;
      setState(() {
        _applied = answer;
        _preview = null;
      });
    } on Object catch (error) {
      if (!mounted) return;
      setState(() => _error = presentErrorText(context, error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final preview = _preview;
    final applied = _applied;
    return AlertDialog(
      title: Text(l10n.bulkRepriceTitle),
      content: SizedBox(
        width: 720,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (applied != null)
                _appliedSummary(applied)
              else ...[
                _controls(l10n),
                const SizedBox(height: AppSpacing.md),
                if (_error != null)
                  Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
                if (preview != null) ...[
                  const SizedBox(height: AppSpacing.sm),
                  _previewTable(preview, l10n),
                ],
              ],
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: _busy ? null : () => Navigator.of(context).pop(applied != null),
          child: Text(applied != null ? MaterialLocalizations.of(context).closeButtonLabel : MaterialLocalizations.of(context).cancelButtonLabel),
        ),
        if (applied == null) ...[
          OutlinedButton.icon(
            onPressed: _busy || _loadingLists ? null : _runPreview,
            icon: const Icon(Icons.visibility_outlined, size: 18),
            label: Text(l10n.bulkRepricePreview),
          ),
          FilledButton.icon(
            onPressed: _busy || preview == null ? null : _apply,
            icon: const Icon(Icons.price_change_outlined, size: 18),
            label: Text(l10n.bulkRepriceApply),
          ),
        ],
      ],
    );
  }

  Widget _controls(AppLocalizations l10n) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            SizedBox(
              width: 140,
              child: TextField(
                key: const ValueKey('bulk-reprice-percent'),
                controller: _percent,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                decoration: InputDecoration(labelText: l10n.bulkRepricePercent),
                onChanged: (_) => setState(() => _preview = null),
              ),
            ),
            const SizedBox(width: AppSpacing.md),
            Expanded(
              child: SegmentedButton<String>(
                segments: [
                  ButtonSegment(value: 'increase', label: Text(l10n.bulkRepriceIncrease)),
                  ButtonSegment(value: 'decrease', label: Text(l10n.bulkRepriceDecrease)),
                ],
                selected: {_direction},
                onSelectionChanged: (value) => setState(() {
                  _direction = value.first;
                  _preview = null;
                }),
              ),
            ),
          ],
        ),
        const SizedBox(height: AppSpacing.md),
        Wrap(
          spacing: AppSpacing.sm,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            ChoiceChip(
              label: Text(l10n.bulkRepriceScopeAll),
              selected: _scopeKind == 'all',
              onSelected: (_) => setState(() {
                _scopeKind = 'all';
                _preview = null;
              }),
            ),
            ChoiceChip(
              label: Text(l10n.bulkRepriceScopeCategory),
              selected: _scopeKind == 'category',
              onSelected: _categories.isEmpty
                  ? null
                  : (_) => setState(() {
                      _scopeKind = 'category';
                      _categoryId ??= asString(_categories.first['id']);
                      _preview = null;
                    }),
            ),
            ChoiceChip(
              label: Text(l10n.bulkRepriceScopeItems(_chosen.length)),
              selected: _scopeKind == 'items',
              onSelected: (_) => setState(() {
                _scopeKind = 'items';
                _preview = null;
              }),
            ),
            if (_scopeKind == 'category')
              SizedBox(
                width: 220,
                child: DropdownButtonFormField<String>(
                  initialValue: _categoryId,
                  decoration: InputDecoration(labelText: l10n.bulkRepriceCategory),
                  items: [
                    for (final category in _categories)
                      DropdownMenuItem(
                        value: asString(category['id']),
                        child: Text(asString(category['nameAr']) ?? asString(category['nameEn']) ?? ''),
                      ),
                  ],
                  onChanged: (value) => setState(() {
                    _categoryId = value;
                    _preview = null;
                  }),
                ),
              ),
          ],
        ),
        if (_scopeKind == 'items') ...[
          const SizedBox(height: AppSpacing.sm),
          Container(
            height: 180,
            decoration: BoxDecoration(
              border: Border.all(color: Theme.of(context).dividerColor),
              borderRadius: BorderRadius.circular(8),
            ),
            child: _loadingLists
                ? const Center(child: CircularProgressIndicator())
                : ListView.builder(
                    itemCount: _items.length,
                    itemBuilder: (context, index) {
                      final item = _items[index];
                      final id = asString(item['id']) ?? '';
                      final label = asString(item['nameAr']) ?? asString(item['nameEn']) ?? '';
                      final code = asString(item['code']) ?? '';
                      return CheckboxListTile(
                        dense: true,
                        value: _chosen.contains(id),
                        title: Text('$code — $label'),
                        onChanged: (checked) => setState(() {
                          if (checked == true) {
                            _chosen.add(id);
                          } else {
                            _chosen.remove(id);
                          }
                          _preview = null;
                        }),
                      );
                    },
                  ),
          ),
        ],
      ],
    );
  }

  Widget _previewTable(Json preview, AppLocalizations l10n) {
    final rows = listOf(preview['rows']);
    final counts = preview['counts'] is Map
        ? Map<String, dynamic>.from(preview['counts'] as Map)
        : <String, dynamic>{};
    final belowCost = (asNum(counts['belowCost'])?.toInt() ?? 0);
    final unchanged = (asNum(counts['unchanged'])?.toInt() ?? 0);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          l10n.bulkRepriceSummary((asNum(counts['changing'])?.toInt() ?? 0), unchanged, belowCost),
          style: Theme.of(context).textTheme.bodyMedium,
        ),
        const SizedBox(height: AppSpacing.sm),
        SizedBox(
          height: 320,
          // A narrow window scrolls the table sideways instead of drawing it
          // over its own edge: six columns do not fit a phone, and the numbers
          // still have to be readable.
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: SingleChildScrollView(
              child: DataTable(
              columnSpacing: 18,
              columns: [
                DataColumn(label: Text(l10n.bulkRepriceItemCode)),
                DataColumn(label: Text(l10n.bulkRepriceItemName)),
                DataColumn(label: Text(l10n.bulkRepriceCurrent)),
                DataColumn(label: Text(l10n.bulkRepriceNew)),
                if (widget.canSeeCost) DataColumn(label: Text(l10n.bulkRepriceMargin)),
                DataColumn(label: Text(l10n.bulkRepriceWarnings)),
              ],
              rows: [
                for (final row in rows)
                  DataRow(cells: [
                    DataCell(Text(asString(row['code']) ?? '')),
                    DataCell(Text(asString(row['nameAr']) ?? '')),
                    // A number keeps its own direction inside an Arabic row: a
                    // negative margin read right-to-left would print as
                    // «4.55-» instead of «-4.55».
                    DataCell(_number(asString(row['currentPrice']) ?? '')),
                    DataCell(_number(asString(row['newPrice']) ?? '')),
                    if (widget.canSeeCost)
                      DataCell(_number(asString(row['newMarginPercent']) ?? '—')),
                    DataCell(Text(_warningText(_warnings(row['warnings']), l10n))),
                  ]),
              ],
              ),
            ),
          ),
        ),
      ],
    );
  }

  /// One number, drawn left to right whatever the sentence around it does.
  Widget _number(String value) => Directionality(
        textDirection: TextDirection.ltr,
        child: Text(value, textAlign: TextAlign.start),
      );

  Widget _appliedSummary(Json applied) {
    final l10n = context.l10n;
    return Container(
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.primaryContainer.withValues(alpha: 0.35),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            l10n.bulkRepriceDone((asNum(applied['changed'])?.toInt() ?? 0), asString(applied['batchNumber']) ?? ''),
            style: Theme.of(context).textTheme.titleMedium,
          ),
          const SizedBox(height: AppSpacing.xs),
          Text(l10n.bulkRepriceDoneNote((asNum(applied['skipped'])?.toInt() ?? 0))),
        ],
      ),
    );
  }

  /// The warnings arrive as a list of names; anything that is not a list is
  /// read as no warning at all rather than as a crash.
  List<String> _warnings(Object? raw) =>
      raw is List ? [for (final value in raw) '$value'] : const <String>[];

  String _warningText(List<String> warnings, AppLocalizations l10n) {
    if (warnings.isEmpty) return '—';
    return warnings
        .map((warning) => switch (warning) {
              'BELOW_COST' => l10n.bulkRepriceBelowCost,
              'NOT_POSITIVE' => l10n.bulkRepriceNotPositive,
              'UNCHANGED' => l10n.bulkRepriceUnchanged,
              'NO_COST' => l10n.bulkRepriceNoCost,
              _ => warning,
            })
        .join(' · ');
  }
}

/// Opens the dialog and answers whether anything was written, so the caller can
/// reload the list only when it has to.
Future<bool> showBulkRepriceDialog(BuildContext context, {required bool canSeeCost}) async {
  final changed = await showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (dialogContext) => BulkRepriceDialog(canSeeCost: canSeeCost),
  );
  return changed == true;
}
