part of '../quotation_editor_screen.dart';

class _AddColumnDialog extends StatefulWidget {
  const _AddColumnDialog({required this.existingKeys});

  final Set<String> existingKeys;

  @override
  State<_AddColumnDialog> createState() => _AddColumnDialogState();
}

class _AddColumnDialogState extends State<_AddColumnDialog> {
  final _labelEnController = TextEditingController();
  final _labelArController = TextEditingController();
  var _kind = 'text';
  var _width = 2;

  @override
  void dispose() {
    _labelEnController.dispose();
    _labelArController.dispose();
    super.dispose();
  }

  String _kindLabel(String kind) {
    final l10n = context.l10n;
    return switch (kind) {
      'number' => l10n.columnTypeNumber,
      'quantity' => l10n.columnTypeQuantity,
      'price' => l10n.columnTypePrice,
      'percent' => l10n.columnTypePercent,
      _ => l10n.columnTypeText,
    };
  }

  void _confirm() {
    final l10n = context.l10n;
    final labelAr = _labelArController.text.trim();
    final labelEn = _labelEnController.text.trim();
    if (labelAr.isEmpty && labelEn.isEmpty) {
      showMessage(context, l10n.columnNameRequired, error: true);
      return;
    }
    // Generated, unique inside this table, and never shown: renaming the
    // column later must not orphan its values.
    var key = 'custom-${DateTime.now().microsecondsSinceEpoch}';
    var suffix = 0;
    while (widget.existingKeys.contains(key)) {
      suffix += 1;
      key = 'custom-${DateTime.now().microsecondsSinceEpoch}-$suffix';
    }
    Navigator.of(context).pop(
      _QColumnDraft(
        key: key,
        labelEn: labelEn,
        labelAr: labelAr,
        width: _width,
        kind: _kind,
        numeric: _kind != 'text',
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    return AlertDialog(
      title: Text(l10n.addColumn),
      // A fixed content width and a scroll view: an AlertDialog sizes
      // itself by intrinsic measurement, and dropdowns measured
      // intrinsically inside that pass can claim absurd extents and
      // overflow a plain column. Bounded and scrollable, it simply fits.
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                key: const ValueKey('new-column-name-ar'),
                controller: _labelArController,
                autofocus: true,
                decoration: InputDecoration(
                  labelText: l10n.columnLabelAr,
                  border: const OutlineInputBorder(),
                  isDense: true,
                ),
              ),
              const SizedBox(height: 8),
              TextField(
                key: const ValueKey('new-column-name-en'),
                controller: _labelEnController,
                decoration: InputDecoration(
                  labelText: l10n.columnLabelEn,
                  border: const OutlineInputBorder(),
                  isDense: true,
                ),
              ),
              const SizedBox(height: 8),
              Row(
                children: [
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      key: const ValueKey('new-column-kind'),
                      initialValue: _kind,
                      isExpanded: true,
                      decoration: InputDecoration(
                        labelText: l10n.columnType,
                        border: const OutlineInputBorder(),
                        isDense: true,
                      ),
                      items: [
                        for (final option in _columnKinds)
                          DropdownMenuItem(
                            value: option,
                            child: Text(_kindLabel(option)),
                          ),
                      ],
                      onChanged: (value) =>
                          setState(() => _kind = value ?? 'text'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  SizedBox(
                    width: 110,
                    child: DropdownButtonFormField<int>(
                      key: const ValueKey('new-column-width'),
                      initialValue: _width,
                      isExpanded: true,
                      decoration: InputDecoration(
                        labelText: l10n.columnWidth,
                        border: const OutlineInputBorder(),
                        isDense: true,
                      ),
                      items: [
                        for (var option = 1; option <= 6; option++)
                          DropdownMenuItem(
                            value: option,
                            child: Text('$option'),
                          ),
                      ],
                      onChanged: (value) => setState(() => _width = value ?? 2),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.cancel),
        ),
        FilledButton(
          key: const ValueKey('confirm-add-column'),
          onPressed: _confirm,
          child: Text(l10n.add),
        ),
      ],
    );
  }
}

class _QuotationTermsDialog extends ConsumerWidget {
  const _QuotationTermsDialog({required this.onUse});

  final void Function(Json term) onUse;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final terms = ref.watch(quotationTermsProvider);
    return AlertDialog(
      title: Text(l10n.manageSavedTerms),
      content: SizedBox(
        width: 560,
        height: 380,
        child: terms.when(
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (error, _) => Text(presentErrorText(context, error)),
          data: (rows) {
            if (rows.isEmpty) return Center(child: Text(l10n.noSavedTerms));
            return ListView.separated(
              itemCount: rows.length,
              separatorBuilder: (context, index) => const Divider(height: 1),
              itemBuilder: (context, index) {
                final term = rows[index];
                return ListTile(
                  title: Text(text(term, 'title')),
                  subtitle: Text(
                    text(term, 'body'),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      TextButton(
                        onPressed: () {
                          Navigator.of(context).pop();
                          onUse(term);
                        },
                        child: Text(l10n.insertSavedTerms),
                      ),
                      IconButton(
                        tooltip: l10n.remove,
                        icon: const Icon(Icons.delete_outline),
                        onPressed: () async {
                          final ok = await showDialog<bool>(
                            context: context,
                            builder: (confirm) => AlertDialog(
                              title: Text(l10n.remove),
                              content: Text(l10n.removeSavedTerm),
                              actions: [
                                TextButton(
                                  onPressed: () =>
                                      Navigator.of(confirm).pop(false),
                                  child: Text(l10n.cancel),
                                ),
                                FilledButton(
                                  onPressed: () =>
                                      Navigator.of(confirm).pop(true),
                                  child: Text(l10n.remove),
                                ),
                              ],
                            ),
                          );
                          if (ok != true) return;
                          try {
                            await ref
                                .read(apiClientProvider)
                                .delete(
                                  '/sales/quotation-terms/${text(term, 'id')}',
                                );
                            ref.invalidate(quotationTermsProvider);
                          } on Failure catch (error) {
                            if (context.mounted) {
                              showMessage(context, error, error: true);
                            }
                          }
                        },
                      ),
                    ],
                  ),
                );
              },
            );
          },
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.close),
        ),
      ],
    );
  }
}
