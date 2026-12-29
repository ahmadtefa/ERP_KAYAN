import 'package:decimal/decimal.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../../../app/router/draft_exit_guard.dart';
import '../../../../core/error/failure.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/search_picker_dialog.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../providers/invoice_providers.dart';

/// A date the way a reader says it: 5 يناير 2026, or 5 January 2026.
String _dateLabel(BuildContext context, String raw) {
  final parsed = DateTime.tryParse(raw);
  if (parsed == null) return raw;
  return DateFormat.yMMMMd(
    Localizations.localeOf(context).toLanguageTag(),
  ).format(parsed);
}

class _ReturnLineDraft {
  _ReturnLineDraft({required this.source}) : quantity = TextEditingController();

  final Json source;
  final TextEditingController quantity;

  /// Why this line's quantity was refused, shown under the field.
  String? error;
  final GlobalKey key = GlobalKey();

  /// A return must use the same unit the original invoice line used. Legacy
  /// lines have no snapshot and fall back to the item's base unit with a
  /// factor of one, so the arithmetic is unchanged for old documents.
  String get unitName => text(source, 'unitName').isEmpty
      ? text(source, 'unit')
      : text(source, 'unitName');

  Decimal get _factor =>
      Decimal.tryParse(text(source, 'unitFactor', fallback: '1')) ??
      Decimal.one;

  /// Still returnable, expressed in the original unit. The stock figures are
  /// base units, so the base remainder is converted back through the factor.
  Decimal get remaining {
    final quantityValue =
        Decimal.tryParse(text(source, 'quantity')) ?? Decimal.zero;
    final alreadyReturned =
        Decimal.tryParse(text(source, 'returnedQuantity', fallback: '0')) ??
        Decimal.zero;
    final baseRemaining = quantityValue - alreadyReturned;
    final clamped =
        baseRemaining < Decimal.zero ? Decimal.zero : baseRemaining;
    return (clamped / _factor).toDecimal(scaleOnInfinitePrecision: 10);
  }

  void dispose() => quantity.dispose();
}

/// Creates a draft credit/debit note against a posted invoice.
class ReturnEditorScreen extends ConsumerStatefulWidget {
  const ReturnEditorScreen({super.key, required this.kind, required this.navigationKey});

  final InvoiceKind kind;
  final ValueKey<String> navigationKey;

  @override
  ConsumerState<ReturnEditorScreen> createState() => _ReturnEditorScreenState();
}

class _ReturnEditorScreenState extends ConsumerState<ReturnEditorScreen> {
  final _reason = TextEditingController();
  final _lines = <_ReturnLineDraft>[];
  String? _invoiceId;
  Json? _invoice;
  late String _returnDate;
  bool _loadingSource = false;
  bool _saving = false;
  bool _valueOnly = false;
  bool _confirmingExit = false;
  bool _saved = false;
  late final DraftExitGuard _exitGuard;

  Future<bool> _confirmExit() async {
    if (_saved) return true;
    if (_saving || _confirmingExit) return false;
    if (_invoiceId == null && _reason.text.isEmpty && _lines.every((line) => line.quantity.text.isEmpty)) return true;
    _confirmingExit = true;
    try {
      final ar = Localizations.localeOf(context).languageCode == 'ar';
      return await confirmAction(context,
        title: ar ? 'تغييرات غير محفوظة' : 'Unsaved changes',
        message: ar ? 'الخروج دون حفظ المرتجع؟' : 'Leave without saving the return?',
        confirmLabel: ar ? 'خروج' : 'Discard', destructive: true);
    } finally { _confirmingExit = false; }
  }

  @override
  void initState() {
    super.initState();
    _returnDate = _formatDate(DateTime.now());
    _exitGuard = ref.read(draftExitGuardProvider);
    _exitGuard.register(widget.navigationKey, _confirmExit);
  }

  @override
  void dispose() {
    _exitGuard.unregister(widget.navigationKey, _confirmExit);
    _reason.dispose();
    for (final line in _lines) {
      line.dispose();
    }
    super.dispose();
  }

  String _formatDate(DateTime date) =>
      '${date.year.toString().padLeft(4, '0')}-'
      '${date.month.toString().padLeft(2, '0')}-'
      '${date.day.toString().padLeft(2, '0')}';

  /// The invoice the screen is working on, said the way the list said it, so
  /// the field shows the same words the person chose.
  String? get _chosenInvoice {
    final invoice = _invoice;
    if (invoice == null) return null;
    return '${text(invoice, 'invoiceNumber')} · '
        '${_dateLabel(context, text(invoice, 'invoiceDate'))}';
  }

  String _customerOf(Json invoice) {
    final party = invoice['customer'] ?? invoice['supplier'];
    if (party is! Map) return '';
    final map = Map<String, dynamic>.from(party);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return arabic ? text(map, 'nameAr', fallback: text(map, 'nameEn')) : text(map, 'nameEn');
  }

  Future<void> _loadInvoice(String id) async {
    setState(() {
      _invoiceId = id;
      _invoice = null;
      _loadingSource = true;
      for (final line in _lines) {
        line.dispose();
      }
      _lines.clear();
    });
    try {
      final invoice = await ref
          .read(apiClientProvider)
          .getObject('${widget.kind.basePath}/$id');
      if (!mounted) return;
      final lines = listOf(invoice['lines'])
          .map((source) => _ReturnLineDraft(source: source))
          .toList(growable: false);
      setState(() {
        _invoice = invoice;
        _lines.addAll(lines);
        _loadingSource = false;
        final invoiceDate = DateTime.tryParse(text(invoice, 'invoiceDate'));
        if (invoiceDate != null && DateTime.now().isBefore(invoiceDate)) {
          _returnDate = _formatDate(invoiceDate);
        }
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _loadingSource = false);
      showAppError(context, error);
    }
  }

  Future<void> _chooseDate() async {
    final sourceDate = DateTime.tryParse(text(_invoice ?? const {}, 'invoiceDate'));
    final firstDate = sourceDate ?? DateTime(2000);
    final today = DateTime.now();
    final initialDate = today.isBefore(firstDate) ? firstDate : today;
    final selected = await showDatePicker(
      context: context,
      initialDate: initialDate,
      firstDate: firstDate,
      lastDate: initialDate,
    );
    if (selected != null && mounted) {
      setState(() => _returnDate = _formatDate(selected));
    }
  }

  List<Json> _eligibleInvoices(List<Json> invoices, String? branchId) =>
      invoices.where((invoice) {
        if (text(invoice, 'status').toLowerCase() != 'posted') return false;
        // An invoice that posted returns have already taken back in full has nothing left to return.
        final total = Decimal.tryParse(text(invoice, 'totalAmount')) ?? Decimal.zero;
        if (total > Decimal.zero && (Decimal.tryParse(text(invoice, 'returnedAmount')) ?? Decimal.zero) >= total) return false;
        if (branchId == null) return true;
        return text(invoice, 'branchId') == branchId;
      }).toList(growable: false);

  Future<void> _save() async {
    final l10n = context.l10n;
    if (_invoiceId == null || _invoice == null) {
      showMessage(context, l10n.selectOriginalInvoice, error: true);
      return;
    }
    final lines = <Json>[];
    final included = <_ReturnLineDraft>[];
    setState(() {
      for (final draft in _lines) {
        draft.error = null;
      }
    });
    for (var index = 0; index < _lines.length; index++) {
      final draft = _lines[index];
      final raw = draft.quantity.text.trim();
      if (raw.isEmpty) continue;
      final quantity = Decimal.tryParse(raw);
      if (quantity == null || quantity <= Decimal.zero) {
        _flagLine(draft, l10n.mustBePositive);
        return;
      }
      if (quantity > draft.remaining) {
        final arabic = Localizations.localeOf(context).languageCode == 'ar';
        final left = formatQuantity(draft.remaining.toString(), decimals: 4);
        _flagLine(
          draft,
          arabic
              ? 'الكمية المدخلة أكبر من المتبقي للإرجاع في هذا البند. المتبقي $left ${draft.unitName} فقط. قلّل الكمية أو امسح الحقل. لم يُحفظ شيء.'
              : 'The quantity is more than what is left to return on this line. Only $left ${draft.unitName} is left. Lower the quantity or clear the field. Nothing was saved.',
        );
        return;
      }
      included.add(draft);
      lines.add({
        'originalLineId': text(draft.source, 'id'),
        'quantity': raw,
        // Echo the original unit; the server rejects any mismatch.
        if (text(draft.source, 'unitName').isNotEmpty)
          'unitName': text(draft.source, 'unitName'),
      });
    }
    if (lines.isEmpty) {
      showMessage(context, l10n.addLineFirst, error: true);
      return;
    }

    setState(() => _saving = true);
    try {
      await ref.read(apiClientProvider).post(
        widget.kind.returnsPath,
        body: {
          'originalInvoiceId': _invoiceId,
          'returnDate': _returnDate,
          if (_reason.text.trim().isNotEmpty) 'reason': _reason.text.trim(),
          if (widget.kind.isSales && _valueOnly) 'valueOnly': true,
          'lines': lines,
        },
      );
      await ref.read(returnListProvider(widget.kind).notifier).reload();
      if (!mounted) return;
      showMessage(context, l10n.returnCreated);
      _saved = true;
      if (context.canPop()) {
        context.pop(true);
      } else {
        context.go(widget.kind.returnsRoute);
      }
    } catch (error) {
      if (!mounted) return;
      var marked = false;
      if (error is ApiFailure && error.fieldErrors.isNotEmpty) {
        final pattern = RegExp(r'^lines\.(\d+)\.quantity$');
        final rest = <String, String>{};
        _ReturnLineDraft? first;
        setState(() {
          for (final entry in error.fieldErrors.entries) {
            final match = pattern.firstMatch(entry.key);
            final index = match == null ? -1 : int.parse(match.group(1)!);
            if (index >= 0 && index < included.length) {
              included[index].error = entry.value;
              first ??= included[index];
            } else {
              rest[entry.key] = entry.value;
            }
          }
        });
        marked = first != null;
        if (marked) _scrollToLine(first!);
        if (rest.isNotEmpty) {
          showAppError(
            context,
            ApiFailure(
              error.message,
              statusCode: error.statusCode,
              fieldErrors: rest,
            ),
          );
        }
      }
      if (!marked && !(error is ApiFailure && error.fieldErrors.isNotEmpty)) {
        showAppError(context, error);
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  void _flagLine(_ReturnLineDraft draft, String reason) {
    setState(() => draft.error = reason);
    showMessage(context, reason, error: true);
    _scrollToLine(draft);
  }

  void _scrollToLine(_ReturnLineDraft draft) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = draft.key.currentContext;
      if (target != null && target.mounted) Scrollable.ensureVisible(target);
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final user = ref.watch(currentUserProvider);
    final invoices = ref.watch(invoiceListProvider(widget.kind));
    final canCreate = !_saved && user?.branchId != null &&
        (user!.can(widget.kind.isSales ? 'sales.returns.manage' : 'purchases.returns.manage'));

    return ModuleScaffold(
      leading: IconButton(key:const Key('return-editor-back'),tooltip:MaterialLocalizations.of(context).backButtonTooltip,
        icon:const Icon(Icons.arrow_back),onPressed:_saving ? null : () {
          if (context.canPop()) { context.pop(); } else { context.go(widget.kind.returnsRoute); }
        }),
      title: widget.kind.isSales ? l10n.newSalesReturn : l10n.newPurchaseReturn,
      body: invoices.when(
        loading: () => const LoadingView(),
        error: (error, _) => ErrorView(
          message: error,
          onRetry: () => ref.read(invoiceListProvider(widget.kind).notifier).reload(),
        ),
        data: (rows) {
          final eligible = _eligibleInvoices(rows, user?.branchId);
          if (eligible.isEmpty) {
            return EmptyView(
              message: widget.kind.isSales
                  ? l10n.noSalesInvoices
                  : l10n.noPurchaseInvoices,
              icon: Icons.receipt_long_outlined,
            );
          }
          return ListView(
            padding: const EdgeInsets.all(20),
            children: [
              // The eligible invoices are every invoice of the period, so this
              // is a long list, not a handful: it opens a search window that is
              // ready to type in rather than a dropdown to scroll.
              _InvoiceChoiceField(
                key: const ValueKey('return-original-invoice'),
                label: l10n.originalInvoice,
                chosen: _chosenInvoice,
                enabled: canCreate && !_saving,
                onChoose: () async {
                  final picked = await showSearchPicker(
                    context,
                    title: l10n.originalInvoice,
                    hint: 'ابحث برقم الفاتورة أو العميل / search by invoice number or party',
                    selected: _invoiceId,
                    options: [
                      for (final invoice in eligible)
                        SearchPickerOption(
                          value: text(invoice, 'id'),
                          label: text(invoice, 'invoiceNumber'),
                          subtitle:
                              '${_dateLabel(context, text(invoice, 'invoiceDate'))}'
                              '${_customerOf(invoice).isEmpty ? '' : ' · ${_customerOf(invoice)}'}',
                          searchText: text(invoice, 'invoiceNumber'),
                        ),
                    ],
                  );
                  if (picked != null) _loadInvoice(picked);
                },
              ),
              if (_invoice != null) ...[
                const SizedBox(height: 14),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Wrap(
                      spacing: 20,
                      runSpacing: 12,
                      children: [
                        Text(
                          '${l10n.originalInvoice}: ${text(_invoice!, 'invoiceNumber')}',
                          style: Theme.of(context).textTheme.titleSmall,
                        ),
                        Text(
                          '${widget.kind.isSales ? l10n.customer : l10n.supplier}: '
                          '${localizedRecordName(partyOf(_invoice!, widget.kind), arabic: Localizations.localeOf(context).languageCode == 'ar').isEmpty ? '—' : localizedRecordName(partyOf(_invoice!, widget.kind), arabic: Localizations.localeOf(context).languageCode == 'ar')}',
                        ),
                        TextButton.icon(
                          onPressed: _saving || _saved ? null : _chooseDate,
                          icon: const Icon(Icons.calendar_today_outlined),
                          label: Text(
                            '${l10n.returnDate}: '
                            '${_dateLabel(context, _returnDate)}',
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _reason,
                  enabled: !_saving && !_saved,
                  decoration: InputDecoration(
                    labelText: l10n.returnReason,
                    prefixIcon: const Icon(Icons.info_outline),
                  ),
                ),
                if (widget.kind.isSales) ...[
                  const SizedBox(height: 8),
                  CheckboxListTile(
                    contentPadding: EdgeInsets.zero,
                    controlAffinity: ListTileControlAffinity.leading,
                    value: _valueOnly,
                    onChanged: _saving || _saved
                        ? null
                        : (value) => setState(() => _valueOnly = value ?? false),
                    title: Text(
                      Localizations.localeOf(context).languageCode == 'ar'
                          ? 'قيمة فقط بدون رجوع بضاعة'
                          : 'Value only, no goods returned',
                    ),
                  ),
                  if (_valueOnly)
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: Theme.of(context).colorScheme.errorContainer,
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Icon(Icons.warning_amber_rounded),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              Localizations.localeOf(context).languageCode == 'ar'
                                  ? 'تنبيه: المخزون لن يتحرك ولن تُسجَّل أي تكلفة بضاعة مرتجعة. '
                                      'سيُخفَّض رصيد العميل والمبيعات والضريبة فقط.'
                                  : 'Warning: stock will not move and no cost of goods is returned. '
                                      'Only the customer balance, sales and VAT are reduced.',
                            ),
                          ),
                        ],
                      ),
                    ),
                ],
                const SizedBox(height: 16),
                Text(l10n.returnLines, style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 8),
                if (_loadingSource)
                  const LinearProgressIndicator()
                else if (_lines.isEmpty)
                  EmptyView(message: l10n.noData)
                else
                  for (final line in _lines) _lineCard(context, line),
                const SizedBox(height: 18),
                Align(
                  alignment: AlignmentDirectional.centerEnd,
                  child: FilledButton.icon(
                    onPressed: !canCreate || _saving || _loadingSource ? null : _save,
                    icon: _saving
                        ? const SizedBox.square(
                            dimension: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.save_outlined),
                    label: Text(l10n.createReturn),
                  ),
                ),
              ],
              if (!canCreate && !_saved) ...[
                const SizedBox(height: 12),
                Text(
                  Localizations.localeOf(context).languageCode == 'ar'
                      ? 'لا يمكنك إنشاء مرتجع: يلزمك صلاحية إنشاء الفواتير وفرع مرتبط بحسابك. اطلب ذلك من مدير النظام.'
                      : 'You cannot create a return: you need the permission to create invoices and a branch assigned to your account. Ask a system administrator.',
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
              ],
            ],
          );
        },
      ),
    );
  }

  Widget _lineCard(BuildContext context, _ReturnLineDraft line) {
    final l10n = context.l10n;
    final name = text(line.source, 'itemNameEn').isNotEmpty
        ? text(line.source, 'itemNameEn')
        : text(line.source, 'description', fallback: l10n.invoiceLines);
    final code = text(line.source, 'itemCode');
    return Card(
      key: line.key,
      margin: const EdgeInsets.only(bottom: 8),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Row(
          children: [
            const Icon(Icons.inventory_2_outlined),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(code.isEmpty ? name : '$code · $name'),
                  const SizedBox(height: 4),
                  Text(
                    '${l10n.remainingToReturn}: ${formatQuantity(line.remaining.toString(), decimals: 4)} '
                    '${line.unitName}',
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                ],
              ),
            ),
            const SizedBox(width: 12),
            SizedBox(
              width: 150,
              child: TextField(
                controller: line.quantity,
                enabled: line.remaining > Decimal.zero && !_saving && !_saved,
                onChanged: (_) {
                  if (line.error != null) setState(() => line.error = null);
                },
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                inputFormatters: [
                  FilteringTextInputFormatter.allow(RegExp(r'[0-9.]')),
                ],
                decoration: InputDecoration(
                  labelText: l10n.quantityToReturn,
                  helperText: line.unitName,
                  errorText: line.error,
                  isDense: true,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}


/// A labelled field that shows the invoice chosen so far and opens the search
/// window when pressed. It replaces a dropdown that could only be scrolled.
class _InvoiceChoiceField extends StatelessWidget {
  const _InvoiceChoiceField({
    super.key,
    required this.label,
    required this.chosen,
    required this.enabled,
    required this.onChoose,
  });

  final String label;
  final String? chosen;
  final bool enabled;
  final VoidCallback onChoose;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return InkWell(
      onTap: enabled ? onChoose : null,
      borderRadius: BorderRadius.circular(6),
      child: InputDecorator(
        decoration: InputDecoration(
          labelText: label,
          border: const OutlineInputBorder(),
          isDense: true,
          suffixIcon: const Icon(Icons.search),
          enabled: enabled,
        ),
        child: Text(
          chosen ?? '',
          overflow: TextOverflow.ellipsis,
          style: chosen == null
              ? theme.textTheme.bodyMedium?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                )
              : theme.textTheme.bodyMedium,
        ),
      ),
    );
  }
}
