import '../../../../shared/widgets/persistent_table_scroll.dart';

import 'dart:convert';

import '../../../../core/platform/browser_actions.dart';
import '../../../../core/platform/picked_file.dart';

import 'package:decimal/decimal.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../../../app/router/app_router.dart';
import '../../../../app/router/draft_exit_guard.dart';
import '../../../../app/theme/design_tokens.dart';
import '../../../../core/error/failure.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/discount_math.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/item_picker_dialog.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/search_picker_dialog.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/page_header.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/providers/resource_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../../../../shared/widgets/discount_kind_label.dart';
import '../document/quotation_document.dart';
import '../providers/quotation_providers.dart';
import '../../../../shared/widgets/table_stripes.dart';

/// The file chooser behind the letterhead button. A seam so tests can hand
/// the editor a file without a system dialogue.
final quotationBackgroundPickerProvider =
    Provider<Future<PickedFile?> Function(List<String> extensions)>(
      (ref) =>
          (extensions) => pickFile(extensions: extensions),
    );

/// The biggest letterhead file the server takes (it sends it as base64 inside
/// a 6 MB request body).
const quotationBackgroundMaxBytes = 4 * 1024 * 1024;

/// A date the way a reader says it: 5 يناير 2026, or 5 January 2026.
///
/// The value that travels to the server stays the plain yyyy-mm-dd string; only
/// what the button shows is spelled out.
String _dateLabel(BuildContext context, String raw) {
  final parsed = DateTime.tryParse(raw);
  if (parsed == null) return raw;
  return DateFormat.yMMMMd(Localizations.localeOf(context).toLanguageTag())
      .format(parsed);
}

class _QLineDraft {
  _QLineDraft({
    this.itemId,
    String description = '',
    String origin = '',
    String unit = '',
    String quantity = '1',
    String unitPrice = '0',
    Map<String, String>? customValues,
  }) : description = TextEditingController(text: description),
       origin = TextEditingController(text: origin),
       unit = TextEditingController(text: unit),
       quantity = TextEditingController(text: quantity),
       unitPrice = TextEditingController(text: unitPrice),
       customValues = customValues ?? {},
       customValueControllers = {};

  String? itemId;
  final TextEditingController description;
  final TextEditingController origin;
  final TextEditingController unit;
  final TextEditingController quantity;
  final TextEditingController unitPrice;

  /// Values for user-defined columns, keyed by the column's key.
  final Map<String, String> customValues;

  /// Controllers for custom value fields, created lazily and disposed with
  /// the line draft.
  final Map<String, TextEditingController> customValueControllers;

  Decimal get lineTotal {
    final qty = Decimal.tryParse(quantity.text.trim()) ?? Decimal.zero;
    final price = Decimal.tryParse(unitPrice.text.trim()) ?? Decimal.zero;
    return (qty * price).round(scale: moneyScale);
  }

  TextEditingController customValueController(String key, String initial) {
    return customValueControllers.putIfAbsent(
      key,
      () => TextEditingController(text: initial),
    );
  }

  void dispose() {
    description.dispose();
    origin.dispose();
    unit.dispose();
    quantity.dispose();
    unitPrice.dispose();
    for (final c in customValueControllers.values) {
      c.dispose();
    }
  }
}

/// The built-in line fields a column can name. Anything else is a
/// user-defined column whose key the editor generated and whose heading is
/// the name the person typed.
const _builtinColumnKeys = {
  'itemCode',
  'description',
  'countryOfOrigin',
  'unit',
  'quantity',
  'unitPrice',
  'lineTotal',
};

/// The kinds a user-defined column can have, stored with the layout.
const _columnKinds = ['text', 'number', 'quantity', 'price', 'percent'];

/// One line column as this offer prints it. The key names a line field; the
/// labels override the built-in text, and a hidden column is kept so it can be
/// turned back on without rebuilding the layout.
class _QColumnDraft {
  _QColumnDraft({
    required this.key,
    String labelEn = '',
    String labelAr = '',
    this.visible = true,
    this.width = 2,
    this.numeric = false,
    this.kind = 'text',
  }) : labelEn = TextEditingController(text: labelEn),
       labelAr = TextEditingController(text: labelAr);

  final String key;
  final TextEditingController labelEn;
  final TextEditingController labelAr;
  bool visible;
  int width;

  /// Whether the column holds a monetary quantity. User-defined columns
  /// default to text unless the user marks them numeric.
  bool numeric;

  /// How a user-defined column's values are entered and printed:
  /// text | number | quantity | price | percent. Anything but text is
  /// numeric; the two are kept in sync by [applyKind].
  String kind;

  void applyKind(String value) {
    kind = value;
    numeric = value != 'text';
  }

  bool get isBuiltIn => _builtinColumnKeys.contains(key);

  _QColumnDraft copy() => _QColumnDraft(
    key: key,
    labelEn: labelEn.text,
    labelAr: labelAr.text,
    visible: visible,
    width: width,
    numeric: numeric,
    kind: kind,
  );

  void dispose() {
    labelEn.dispose();
    labelAr.dispose();
  }
}

class _QTableDraft {
  _QTableDraft({String title = '', List<_QColumnDraft>? columns})
    : title = TextEditingController(text: title),
      discountValue = TextEditingController(),
      columns = columns ?? _standardColumnDrafts(),
      lines = [_QLineDraft()];

  final TextEditingController title;
  DiscountKind discountKind = DiscountKind.none;
  final TextEditingController discountValue;

  /// This table's own column layout. Each table of an offer carries its
  /// own, so adding «إضافة عمود» inside one section never changes the
  /// columns of another.
  final List<_QColumnDraft> columns;
  final List<_QLineDraft> lines;

  Decimal get gross =>
      lines.fold(Decimal.zero, (sum, line) => sum + line.lineTotal);

  ResolvedDiscount get discount => resolveDiscount(
    gross,
    discountKind,
    Decimal.tryParse(discountValue.text.trim()),
  );

  Decimal get net => discount.net;

  void dispose() {
    title.dispose();
    discountValue.dispose();
    for (final column in columns) {
      column.dispose();
    }
    for (final line in lines) {
      line.dispose();
    }
  }
}

/// The six columns every offer printed before layouts were configurable,
/// and what a new table starts with.
List<_QColumnDraft> _standardColumnDrafts() => [
  for (final entry in const [
    ('description', 4, 'text'),
    ('countryOfOrigin', 2, 'text'),
    ('unit', 1, 'text'),
    ('quantity', 1, 'quantity'),
    ('unitPrice', 2, 'price'),
    ('lineTotal', 2, 'price'),
  ])
    _QColumnDraft(
      key: entry.$1,
      width: entry.$2,
      kind: entry.$3,
      numeric: entry.$3 != 'text',
    ),
];

/// Reads a stored layout. Any key is accepted — built-in keys and
/// user-defined keys alike. An offer saved before this feature has none, so
/// it starts from the standard six rather than from an empty table.
List<_QColumnDraft> _columnDraftsFrom(Object? raw) {
  final rows = listOf(raw);
  if (rows.isEmpty) return _standardColumnDrafts();
  return [
    for (final row in rows)
      if (text(row, 'key').isNotEmpty)
        _QColumnDraft(
          key: text(row, 'key'),
          labelEn: text(row, 'labelEn'),
          labelAr: text(row, 'labelAr'),
          visible: row['visible'] != false,
          width: (asNum(row['width']) ?? 2).toInt(),
          numeric: row['numeric'] == true,
          kind: _columnKinds.contains(text(row, 'kind'))
              ? text(row, 'kind')
              : (row['numeric'] == true ? 'number' : 'text'),
        ),
  ];
}

/// Creates or edits a draft quotation with any number of titled tables.
///
/// The screen never posts anything: quotations have no ledger or stock effect.
/// Issuing the offer and converting it to an invoice are separate actions in
/// the detail dialog, each with its own permission and confirmation.

/// «إضافة عمود» as its own widget, so the name controllers live and die
/// with the dialog's element. They used to be created before showDialog
/// and disposed in its `.then`, which can fire before the exiting route's
/// last rebuild — a TextField then re-subscribed to a disposed controller
/// ("used after being disposed") and the whole Navigator teardown fell
/// over. The dialog returns the finished draft; the caller files it.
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

class QuotationEditorScreen extends ConsumerStatefulWidget {
  const QuotationEditorScreen({
    super.key,
    this.quotationId,
    this.navigationKey,
  });

  final String? quotationId;
  final ValueKey<String>? navigationKey;

  @override
  ConsumerState<QuotationEditorScreen> createState() =>
      _QuotationEditorScreenState();
}

class _QuotationEditorScreenState extends ConsumerState<QuotationEditorScreen> {
  final _tables = <_QTableDraft>[];
  final _subject = TextEditingController();
  QuotationDocumentDesign _design = QuotationDocumentDesign.defaultDesign();
  bool _showTaxId = true;
  final _discountValue = TextEditingController();
  final _terms = TextEditingController();
  final _notes = TextEditingController();
  final _managerName = TextEditingController();
  final _responsibleName = TextEditingController();
  final _responsiblePhone = TextEditingController();
  DiscountKind _discountKind = DiscountKind.none;
  String? _customerId;

  /// Reasons the server (or this screen) gave for header fields, shown
  /// beside the field. Cleared per field as the person edits it.
  final _serverErrors = <String, String>{};
  final _inputErrors = <TextEditingController, String>{};
  final _inputKeys = <TextEditingController, GlobalKey>{};
  GlobalKey _inputKey(TextEditingController controller) =>
      _inputKeys.putIfAbsent(controller, GlobalKey.new);
  void _revealInputError() {
    if (_inputErrors.isEmpty) return;
    final controller = _inputErrors.keys.first;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = _inputKeys[controller]?.currentContext;
      if (target != null && target.mounted) {
        Scrollable.ensureVisible(target, alignment: 0.35);
      }
    });
  }

  final _sentTableLines = <List<_QLineDraft>>[];

  final _errorFieldKeys = <String, GlobalKey>{
    'customerId': GlobalKey(),
    'subject': GlobalKey(),
    'terms': GlobalKey(),
    'notes': GlobalKey(),
    'quotationDate': GlobalKey(),
    'validUntil': GlobalKey(),
  };

  /// Marks header fields, then brings the first marked one (in screen order)
  /// into view. Input is untouched.
  void _flagFields(Map<String, String> errors) {
    setState(() {
      _serverErrors
        ..clear()
        ..addAll(errors);
    });
    for (final field in const ['customerId', 'subject', 'terms', 'notes']) {
      if (!errors.containsKey(field)) continue;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        final target = _errorFieldKeys[field]?.currentContext;
        if (target != null && target.mounted) Scrollable.ensureVisible(target);
      });
      break;
    }
  }

  void _clearFieldError(String field) {
    if (_serverErrors.containsKey(field)) {
      setState(() => _serverErrors.remove(field));
    }
  }

  String _currency = 'EGP';
  late String _date;
  String? _validUntil;
  bool _saving = false;
  bool _loading = false;
  bool _loadFailed = false;
  bool _confirmingExit = false;
  late String _savedSnapshot;
  late final DraftExitGuard _exitGuard;

  String _snapshot() => jsonEncode({
    'customer': _customerId,
    'currency': _currency,
    'date': _date,
    'validUntil': _validUntil,
    'subject': _subject.text,
    'terms': _terms.text,
    'notes': _notes.text,
    'taxId': _showTaxId,
    'manager': _managerName.text,
    'responsible': _responsibleName.text,
    'phone': _responsiblePhone.text,
    'discountKind': _discountKind.name,
    'discount': _discountValue.text,
    'design': _design.toJson(),
    'tables': [
      for (final table in _tables)
        {
          'title': table.title.text,
          'discountKind': table.discountKind.name,
          'discount': table.discountValue.text,
          'columns': [
            for (final column in table.columns)
              [
                column.key,
                column.labelEn.text,
                column.labelAr.text,
                column.visible,
                column.width,
                column.numeric,
                column.kind,
              ],
          ],
          'lines': [
            for (final line in table.lines)
              [
                line.itemId,
                line.description.text,
                line.origin.text,
                line.unit.text,
                line.quantity.text,
                line.unitPrice.text,
                line.customValues,
              ],
          ],
        },
    ],
  });

  Future<bool> _confirmExit() async {
    if (_saving || _confirmingExit) return false;
    if (_loading || _loadFailed || _snapshot() == _savedSnapshot) return true;
    _confirmingExit = true;
    try {
      final ar = Localizations.localeOf(context).languageCode == 'ar';
      return await confirmAction(
        context,
        title: ar ? 'تغييرات غير محفوظة' : 'Unsaved changes',
        message: ar
            ? 'الخروج دون حفظ عرض السعر؟'
            : 'Leave without saving the quotation?',
        confirmLabel: ar ? 'خروج' : 'Discard',
        destructive: true,
      );
    } finally {
      _confirmingExit = false;
    }
  }

  @override
  void initState() {
    super.initState();
    final now = DateTime.now();
    _date =
        '${now.year.toString().padLeft(4, '0')}-'
        '${now.month.toString().padLeft(2, '0')}-'
        '${now.day.toString().padLeft(2, '0')}';
    _tables.add(_QTableDraft());
    _savedSnapshot = _snapshot();
    _exitGuard = ref.read(draftExitGuardProvider);
    final key = widget.navigationKey;
    if (key != null) _exitGuard.register(key, _confirmExit);
    if (widget.quotationId != null) {
      _loading = true;
      _loadFailed = true;
      _load();
    }
  }

  Future<void> _load() async {
    try {
      final quotation = await ref
          .read(apiClientProvider)
          .getObject('/sales/quotations/${widget.quotationId}');
      if (!mounted) return;
      for (final table in _tables) {
        table.dispose();
      }
      _tables.clear();
      for (final tableRow in listOf(quotation['tables'])) {
        // Each table reopens with its own layout. The server returns the
        // effective layout per table; the quotation-level list is only a
        // fallback for responses from before per-table columns existed.
        final table = _QTableDraft(
          title: text(tableRow, 'title'),
          columns: _columnDraftsFrom(
            tableRow['columns'] ?? quotation['columns'],
          ),
        );
        table.discountKind = discountKindOf(text(tableRow, 'discountType'));
        table.discountValue.text = table.discountKind == DiscountKind.percent
            ? text(tableRow, 'discountPercent', fallback: '')
            : text(tableRow, 'discountAmount', fallback: '');
        if (table.discountValue.text == '0.0000') table.discountValue.clear();
        for (final line in table.lines) {
          line.dispose();
        }
        table.lines.clear();
        for (final row in listOf(tableRow['lines'])) {
          final rawCustom = row['customValues'];
          final customValues = <String, String>{};
          if (rawCustom is Map) {
            rawCustom.forEach((k, v) {
              customValues[k.toString()] = v.toString();
            });
          }
          table.lines.add(
            _QLineDraft(
              itemId: text(row, 'itemId').isEmpty ? null : text(row, 'itemId'),
              description: text(row, 'description'),
              origin: text(row, 'countryOfOrigin'),
              unit: text(row, 'unit'),
              quantity: text(row, 'quantity', fallback: '1'),
              unitPrice: text(row, 'unitPrice', fallback: '0'),
              customValues: customValues,
            ),
          );
        }
        if (table.lines.isEmpty) table.lines.add(_QLineDraft());
        _tables.add(table);
      }
      if (_tables.isEmpty) _tables.add(_QTableDraft());
      _discountKind = discountKindOf(text(quotation, 'discountType'));
      _discountValue.text = _discountKind == DiscountKind.percent
          ? text(quotation, 'discountPercent', fallback: '')
          : text(quotation, 'discountAmount', fallback: '');
      if (_discountValue.text == '0.0000') _discountValue.clear();
      if (_discountKind == DiscountKind.none) _discountValue.clear();
      _terms.text = text(quotation, 'terms');
      _notes.text = text(quotation, 'notes');
      _subject.text = text(quotation, 'subject');
      _showTaxId = quotation['showTaxId'] != false;
      _managerName.text = text(quotation, 'managerName');
      _responsibleName.text = text(quotation, 'responsibleName');
      _responsiblePhone.text = text(quotation, 'responsiblePhone');
      setState(() {
        _customerId = text(
          Map<String, dynamic>.from(quotation['customer'] as Map? ?? const {}),
          'id',
        );
        if (_customerId!.isEmpty) _customerId = null;
        _currency = text(quotation, 'currency', fallback: 'EGP');
        _date = text(quotation, 'quotationDate', fallback: _date);
        final valid = text(quotation, 'validUntil');
        _validUntil = valid.isEmpty ? null : valid;
        final rawDesign = quotation['design'];
        if (rawDesign is Map) {
          _design = QuotationDocumentDesign.fromJson(
            rawDesign as Map<String, dynamic>,
          );
        }
        _loading = false;
        _loadFailed = false;
        _savedSnapshot = _snapshot();
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _loadFailed = true;
      });
      showAppError(context, error);
    }
  }

  void _retryLoad() {
    if (_loading || widget.quotationId == null) return;
    setState(() {
      _loading = true;
      _loadFailed = true;
    });
    _load();
  }

  /// The column catalogue, in the order the picker offers it.
  static const _columnKeys = [
    'itemCode',
    'description',
    'countryOfOrigin',
    'unit',
    'quantity',
    'unitPrice',
    'lineTotal',
  ];

  String _columnName(String key) {
    final l10n = context.l10n;
    return switch (key) {
      'itemCode' => l10n.itemCode,
      'description' => l10n.description,
      'countryOfOrigin' => l10n.countryOfOrigin,
      'unit' => l10n.unit,
      'quantity' => l10n.quantity,
      'unitPrice' => l10n.unitPrice,
      'lineTotal' => l10n.lineTotal,
      // A user-defined key names itself. (This used to fall through to
      // "line total", so every custom column showed up in the dialog
      // wearing a built-in column's name.)
      _ => key,
    };
  }

  /// One table's layout as it will be stored: order, labels, visibility,
  /// width, and the kind of each user-defined column.
  List<Map<String, dynamic>> _columnBodyOf(List<_QColumnDraft> columns) => [
    for (final column in columns)
      {
        'key': column.key,
        if (column.labelEn.text.trim().isNotEmpty)
          'labelEn': column.labelEn.text.trim(),
        if (column.labelAr.text.trim().isNotEmpty)
          'labelAr': column.labelAr.text.trim(),
        'visible': column.visible,
        'width': column.width,
        if (column.numeric) 'numeric': true,
        if (!column.isBuiltIn) 'kind': column.kind,
      },
  ];

  /// Copies a saved entry's text onto this quotation. The copy is what the
  /// document stores, so editing the library later cannot rewrite it.
  void _insertSavedTerm(Json term) {
    final body = text(term, 'body');
    if (body.isEmpty) return;
    setState(() => _terms.text = body);
    showMessage(context, context.l10n.termsInserted);
  }

  Future<void> _saveTermsToLibrary() async {
    final l10n = context.l10n;
    final body = _terms.text.trim();
    if (body.isEmpty) {
      showMessage(context, l10n.termsBody, error: true);
      return;
    }
    final titleController = TextEditingController();
    final title = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(l10n.saveTermsToLibrary),
        content: TextField(
          controller: titleController,
          autofocus: true,
          decoration: InputDecoration(
            labelText: l10n.termsTitle,
            border: const OutlineInputBorder(),
          ),
          onSubmitted: (value) => Navigator.of(dialogContext).pop(value),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: Text(l10n.cancel),
          ),
          FilledButton(
            onPressed: () =>
                Navigator.of(dialogContext).pop(titleController.text),
            child: Text(l10n.save),
          ),
        ],
      ),
    );
    if (title == null || title.trim().isEmpty || !mounted) return;
    try {
      await ref
          .read(apiClientProvider)
          .post(
            '/sales/quotation-terms',
            body: {'title': title.trim(), 'body': body},
          );
      ref.invalidate(quotationTermsProvider);
      if (mounted) showMessage(context, l10n.termsSaved);
    } on Failure catch (error) {
      if (mounted) showMessage(context, error, error: true);
    }
  }

  Future<void> _openTermsLibrary() async {
    await showDialog<void>(
      context: context,
      builder: (_) => _QuotationTermsDialog(onUse: _insertSavedTerm),
    );
  }

  @override
  void dispose() {
    final key = widget.navigationKey;
    if (key != null) _exitGuard.unregister(key, _confirmExit);
    for (final table in _tables) {
      table.dispose();
    }
    _discountValue.dispose();
    _subject.dispose();
    _terms.dispose();
    _notes.dispose();
    _managerName.dispose();
    _responsibleName.dispose();
    _responsiblePhone.dispose();
    super.dispose();
  }

  List<Decimal> get _tableNets =>
      _tables.map((table) => table.net).toList(growable: false);

  ResolvedDiscount get _documentDiscount {
    final base = _tableNets.fold(Decimal.zero, (sum, net) => sum + net);
    return resolveDiscount(
      base,
      _discountKind,
      Decimal.tryParse(_discountValue.text.trim()),
    );
  }

  Future<void> _pickDate({required bool validUntil}) async {
    final current = validUntil ? _validUntil : _date;
    final picked = await showDatePicker(
      context: context,
      initialDate: current == null ? DateTime.now() : DateTime.parse(current),
      firstDate: DateTime(2000),
      lastDate: DateTime(2100),
    );
    if (picked == null || !mounted) return;
    final iso =
        '${picked.year.toString().padLeft(4, '0')}-'
        '${picked.month.toString().padLeft(2, '0')}-'
        '${picked.day.toString().padLeft(2, '0')}';
    setState(() {
      if (validUntil) {
        _serverErrors.remove('validUntil');
        _validUntil = iso;
      } else {
        _serverErrors.remove('quotationDate');
        _date = iso;
      }
    });
  }

  /// A dropdown may only start on a value it lists. A customer that has since
  /// been deactivated keeps its quotation working without a change.
  String? _choice(List<Json> rows, String? id) {
    if (id == null || id.isEmpty) return null;
    return rows.any((row) => text(row, 'id') == id) ? id : null;
  }

  void _applyItem(_QLineDraft line, Json item, String language) {
    final name = language == 'ar' && text(item, 'nameAr').isNotEmpty
        ? text(item, 'nameAr')
        : text(item, 'nameEn');
    if (line.description.text.trim().isEmpty) line.description.text = name;
    if (line.unit.text.trim().isEmpty) line.unit.text = text(item, 'unit');
    if (line.origin.text.trim().isEmpty) {
      // Only ever the item's own registered origin; never guessed.
      line.origin.text = text(item, 'countryOfOrigin');
    }
    if (line.unitPrice.text.trim().isEmpty ||
        line.unitPrice.text.trim() == '0') {
      line.unitPrice.text = formatQuantity(
        text(item, 'salePrice'),
        decimals: 2,
      );
    }
  }

  Future<void> _save() async {
    if (_saving || _loading || _loadFailed) return;
    final l10n = context.l10n;
    if (_customerId == null) {
      _flagFields({'customerId': l10n.selectCustomer});
      showMessage(context, l10n.selectCustomer, error: true);
      return;
    }
    final tables = <Json>[];
    _inputErrors.clear();
    _sentTableLines.clear();
    for (final table in _tables) {
      if (table.title.text.trim().isEmpty) {
        _inputErrors[table.title] = l10n.tableTitle;
      }
      final active = table.lines
          .where(
            (l) => l.description.text.trim().isNotEmpty || l.itemId != null,
          )
          .toList();
      if (active.isEmpty) _inputErrors[table.title] = l10n.quotationNeedsTable;
      for (final line in active) {
        final qty = Decimal.tryParse(line.quantity.text.trim());
        if (qty == null || qty <= Decimal.zero) {
          _inputErrors[line.quantity] = l10n.mustBePositive;
        }
        final rawPrice = line.unitPrice.text.trim();
        final price = rawPrice.isEmpty
            ? Decimal.zero
            : Decimal.tryParse(rawPrice);
        if (price == null || price < Decimal.zero) {
          _inputErrors[line.unitPrice] =
              Localizations.localeOf(context).languageCode == 'ar'
              ? 'اكتب سعرًا صحيحًا بدون سالب'
              : 'Enter a valid price, zero or more';
        }
      }
      if (table.discountKind != DiscountKind.none) {
        final raw = table.discountValue.text.trim();
        final value = raw.isEmpty ? Decimal.zero : Decimal.tryParse(raw);
        if (value == null ||
            value < Decimal.zero ||
            (table.discountKind == DiscountKind.percent &&
                value > Decimal.fromInt(100)) ||
            (table.discountKind == DiscountKind.amount &&
                value > table.gross)) {
          _inputErrors[table.discountValue] =
              Localizations.localeOf(context).languageCode == 'ar'
              ? 'اكتب خصمًا صحيحًا لا يتجاوز قيمة الجدول أو ١٠٠٪'
              : 'Enter a valid discount within the table value or 100%';
        }
      }
      _sentTableLines.add(active);
    }
    if (_inputErrors.isNotEmpty) {
      setState(() {});
      _revealInputError();
      return;
    }
    for (final table in _tables) {
      final title = table.title.text.trim();
      if (title.isEmpty) {
        showMessage(context, l10n.tableTitle, error: true);
        return;
      }
      final lines = <Json>[];
      for (final line in table.lines) {
        final quantity = line.quantity.text.trim();
        final parsed = Decimal.tryParse(quantity);
        if (line.description.text.trim().isEmpty && line.itemId == null) {
          continue;
        }
        if (parsed == null || parsed <= Decimal.zero) {
          showMessage(context, l10n.mustBePositive, error: true);
          return;
        }
        lines.add({
          'itemId': ?line.itemId,
          'description': line.description.text.trim(),
          'countryOfOrigin': line.origin.text.trim(),
          'unit': line.unit.text.trim(),
          'quantity': quantity,
          'unitPrice': line.unitPrice.text.trim().isEmpty
              ? '0'
              : line.unitPrice.text.trim(),
          if (line.customValues.isNotEmpty) 'customValues': line.customValues,
        });
      }
      if (lines.isEmpty) {
        showMessage(context, l10n.quotationNeedsTable, error: true);
        return;
      }
      final discountText = table.discountValue.text.trim();
      tables.add({
        'title': title,
        // The layout travels with its table: definitions, order, labels,
        // widths and kinds — the same names the preview and the PDF use.
        'columns': _columnBodyOf(table.columns),
        'discountType': ?discountTypeOf(table.discountKind),
        if (table.discountKind == DiscountKind.percent &&
            discountText.isNotEmpty)
          'discountPercent': discountText,
        if (table.discountKind == DiscountKind.amount &&
            discountText.isNotEmpty)
          'discountAmount': discountText,
        'lines': lines,
      });
    }
    if (tables.isEmpty) {
      showMessage(context, l10n.quotationNeedsTable, error: true);
      return;
    }

    if (_tables.any(
      (table) => !table.columns.any((column) => column.visible),
    )) {
      showMessage(context, l10n.keepOneColumnVisible, error: true);
      return;
    }

    // The submitted snapshot must not be edited while it is in flight.
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() => _saving = true);
    try {
      final body = <String, dynamic>{
        'quotationDate': _date,
        'validUntil': ?_validUntil,
        'customerId': _customerId,
        'currency': _currency,
        'terms': _terms.text.trim(),
        'notes': _notes.text.trim(),
        'subject': _subject.text.trim(),
        'showTaxId': _showTaxId,
        // The quotation-level layout stays as the legacy default (the first
        // table's); each table's own layout above is what prints.
        'columns': _columnBodyOf(_tables.first.columns),
        if (_design.toJson().isNotEmpty) 'design': _design.toJson(),
        'discountType': ?discountTypeOf(_discountKind),
        if (_discountKind == DiscountKind.percent &&
            _discountValue.text.trim().isNotEmpty)
          'discountPercent': _discountValue.text.trim(),
        if (_discountKind == DiscountKind.amount &&
            _discountValue.text.trim().isNotEmpty)
          'discountAmount': _discountValue.text.trim(),
        'managerName': _managerName.text.trim(),
        'responsibleName': _responsibleName.text.trim(),
        'responsiblePhone': _responsiblePhone.text.trim(),
        'tables': tables,
      };
      if (widget.quotationId == null) {
        await ref.read(apiClientProvider).post('/sales/quotations', body: body);
      } else {
        await ref
            .read(apiClientProvider)
            .put('/sales/quotations/${widget.quotationId}', body: body);
      }
      ref.invalidate(quotationsProvider);
      if (mounted) {
        // From this point only the exact submitted snapshot is clean. If a
        // route transition is delayed, later edits must still be protected.
        setState(() {
          _savedSnapshot = _snapshot();
          _saving = false;
        });
        showMessage(context, l10n.quotationSaved);
        context.go(AppRoutes.quotations);
      }
    } catch (error) {
      if (!mounted) return;
      if (error is ApiFailure && error.fieldErrors.isNotEmpty) {
        final unmatched = <String, String>{};
        _inputErrors.clear();
        for (final entry in error.fieldErrors.entries) {
          final m = RegExp(
            r'^tables\.(\d+)\.(?:lines\.(\d+)\.)?(title|quantity|unitPrice|description|countryOfOrigin|unit)$',
          ).firstMatch(entry.key);
          if (m == null) {
            unmatched[entry.key] = entry.value;
            continue;
          }
          final ti = int.parse(m.group(1)!);
          if (ti >= _tables.length) {
            unmatched[entry.key] = entry.value;
            continue;
          }
          final field = m.group(3)!;
          TextEditingController? target;
          if (m.group(2) == null && field == 'title') {
            target = _tables[ti].title;
          } else if (m.group(2) != null && ti < _sentTableLines.length) {
            final li = int.parse(m.group(2)!);
            if (li < _sentTableLines[ti].length) {
              final line = _sentTableLines[ti][li];
              target = switch (field) {
                'quantity' => line.quantity,
                'unitPrice' => line.unitPrice,
                'description' => line.description,
                'countryOfOrigin' => line.origin,
                'unit' => line.unit,
                _ => null,
              };
            }
          }
          if (target == null) {
            unmatched[entry.key] = entry.value;
          } else {
            _inputErrors[target] = entry.value;
          }
        }
        setState(() {});
        _revealInputError();
        final known = _errorFieldKeys.keys.toSet();
        final here = {
          for (final e in unmatched.entries)
            if (known.contains(e.key)) e.key: e.value,
        };
        final hasOthers = unmatched.keys.any((k) => !known.contains(k));
        if (here.isNotEmpty) _flagFields(here);
        // Errors on table rows or other parts of the offer are listed, with
        // their Arabic labels, instead of being dropped.
        if (hasOthers) showAppError(context, error);
      } else {
        showAppError(context, error);
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final language = Localizations.localeOf(context).languageCode;
    // Inactive records are included so an old quotation can still be opened
    // without the dropdown asserting on a value it no longer offers.
    final customers = ref.watch(customersProvider).value ?? const <Json>[];
    final items = ref.watch(itemsProvider).value ?? const <Json>[];
    final savedTerms =
        ref.watch(quotationTermsProvider).value ?? const <Json>[];

    // The screen lives inside the application shell, which already draws the
    // window chrome. A second AppBar would put two titles on one page, so the
    // editor uses the same header band as every list screen.
    return Scaffold(
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          PageHeader(
            dense: true,
            leading: IconButton(
              key: const Key('quotation-editor-back'),
              tooltip: MaterialLocalizations.of(context).backButtonTooltip,
              icon: const Icon(Icons.arrow_back),
              onPressed: _saving
                  ? null
                  : () {
                      if (context.canPop()) {
                        context.pop();
                      } else {
                        context.go(AppRoutes.quotations);
                      }
                    },
            ),
            title: widget.quotationId == null
                ? l10n.newQuotation
                : l10n.editQuotation,
            actions: [
              FilledButton.icon(
                onPressed: _saving || _loading || _loadFailed ? null : _save,
                icon: const Icon(Icons.save_outlined, size: 17),
                label: Text(l10n.save),
              ),
            ],
          ),
          Container(
            height: 1,
            color: Theme.of(context).colorScheme.outlineVariant,
          ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _loadFailed
                ? Center(
                    child: OutlinedButton(
                      key: const Key('quotation-retry-load'),
                      onPressed: _retryLoad,
                      child: Text(
                        Localizations.localeOf(context).languageCode == 'ar'
                            ? 'إعادة المحاولة'
                            : 'Retry',
                      ),
                    ),
                  )
                : AbsorbPointer(
                    key: const Key('quotation-edit-lock'),
                    absorbing: _saving,
                    child: ListView(
                      padding: const EdgeInsets.all(AppSpacing.xl),
                      children: [
                        Text(
                          l10n.quotationDraftHint,
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                        const SizedBox(height: 12),
                        Card(
                          child: Padding(
                            padding: const EdgeInsets.all(12),
                            child: Column(
                              children: [
                                Wrap(
                                  spacing: 12,
                                  runSpacing: 12,
                                  children: [
                                    SizedBox(
                                      key: _errorFieldKeys['customerId'],
                                      width: 300,
                                      // A shop can have hundreds of customers,
                                      // so this is a search window ready to
                                      // type in, not a dropdown to scroll.
                                      child: SearchPickerFormField(
                                        key: const ValueKey('quotation-customer'),
                                        initialValue: _choice(
                                          customers,
                                          _customerId,
                                        ),
                                        label: l10n.customer,
                                        hint: 'ابحث بالكود أو الاسم / search by code or name',
                                        errorText: _serverErrors['customerId'],
                                        options: [
                                          for (final customer in customers)
                                            SearchPickerOption(
                                              value: text(customer, 'id'),
                                              label:
                                                  '${text(customer, 'code')} — '
                                                  '${text(customer, 'nameEn')}',
                                              subtitle: text(
                                                customer,
                                                'nameAr',
                                              ),
                                              searchText: text(customer, 'phone'),
                                            ),
                                        ],
                                        onChanged: (value) {
                                          _serverErrors.remove('customerId');
                                          setState(() => _customerId = value);
                                        },
                                      ),
                                    ),
                                    SizedBox(
                                      width: 180,
                                      child: Column(
                                        key: _errorFieldKeys['quotationDate'],
                                        crossAxisAlignment:
                                            CrossAxisAlignment.stretch,
                                        children: [
                                          OutlinedButton.icon(
                                            onPressed: () =>
                                                _pickDate(validUntil: false),
                                            icon: const Icon(Icons.event),
                                            label: Text(
                                              '${l10n.quotationDate}: '
                                              '${_dateLabel(context, _date)}',
                                            ),
                                          ),
                                          if (_serverErrors['quotationDate'] !=
                                              null)
                                            Text(
                                              _serverErrors['quotationDate']!,
                                              style: TextStyle(
                                                color: Theme.of(context)
                                                    .colorScheme
                                                    .error,
                                              ),
                                            ),
                                        ],
                                      ),
                                    ),
                                    SizedBox(
                                      width: 200,
                                      child: Column(
                                        key: _errorFieldKeys['validUntil'],
                                        crossAxisAlignment:
                                            CrossAxisAlignment.stretch,
                                        children: [
                                          OutlinedButton.icon(
                                            onPressed: () =>
                                                _pickDate(validUntil: true),
                                            icon: const Icon(
                                              Icons.event_available,
                                            ),
                                            label: Text(
                                              _validUntil == null
                                                  ? l10n.validUntil
                                                  : '${l10n.validUntil}: '
                                                        '${_dateLabel(context, _validUntil!)}',
                                            ),
                                          ),
                                          if (_serverErrors['validUntil'] !=
                                              null)
                                            Text(
                                              _serverErrors['validUntil']!,
                                              style: TextStyle(
                                                color: Theme.of(context)
                                                    .colorScheme
                                                    .error,
                                              ),
                                            ),
                                        ],
                                      ),
                                    ),
                                    SizedBox(
                                      width: 120,
                                      child: TextFormField(
                                        textInputAction: TextInputAction.next,
                                        initialValue: _currency,
                                        decoration: InputDecoration(
                                          labelText: l10n.currency,
                                          border: const OutlineInputBorder(),
                                          isDense: true,
                                        ),
                                        onChanged: (value) => setState(
                                          () => _currency = value.toUpperCase(),
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 12),
                                KeyedSubtree(
                                  key: _errorFieldKeys['subject'],
                                  child: TextField(
                                    textInputAction: TextInputAction.next,
                                    key: const ValueKey('quotation-subject'),
                                    controller: _subject,
                                    onChanged: (_) =>
                                        _clearFieldError('subject'),
                                    maxLength: 200,
                                    decoration: InputDecoration(
                                      errorText: _serverErrors['subject'],
                                      labelText: l10n.subject,
                                      helperText: l10n.subjectHint,
                                      border: const OutlineInputBorder(),
                                      isDense: true,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                        Padding(
                          padding: const EdgeInsets.only(top: 16, bottom: 6),
                          child: Text(
                            Localizations.localeOf(context).languageCode == 'ar'
                                ? 'بنود العرض'
                                : 'Quotation items',
                            style: Theme.of(context).textTheme.titleSmall,
                          ),
                        ),
                        for (var index = 0; index < _tables.length; index++)
                          _tableCard(index, language, items),
                        Center(
                          child: TextButton.icon(
                            onPressed: () =>
                                setState(() => _tables.add(_QTableDraft())),
                            icon: const Icon(Icons.add),
                            label: Text(l10n.addTable),
                          ),
                        ),
                        const SizedBox(height: 8),
                        _summary(context),
                        Padding(
                          padding: const EdgeInsets.only(top: 16, bottom: 6),
                          child: Text(
                            Localizations.localeOf(context).languageCode == 'ar'
                                ? 'الشروط والملاحظات'
                                : 'Terms and notes',
                            style: Theme.of(context).textTheme.titleSmall,
                          ),
                        ),
                        Card(
                          child: Padding(
                            padding: const EdgeInsets.all(12),
                            child: Column(
                              children: [
                                TextField(
                                  key: _errorFieldKeys['terms'],
                                  controller: _terms,
                                  onChanged: (_) => _clearFieldError('terms'),
                                  minLines: 2,
                                  maxLines: 6,
                                  decoration: InputDecoration(
                                    errorText: _serverErrors['terms'],
                                    labelText: l10n.termsAndConditions,
                                    border: const OutlineInputBorder(),
                                  ),
                                ),
                                Wrap(
                                  spacing: 8,
                                  crossAxisAlignment: WrapCrossAlignment.center,
                                  children: [
                                    PopupMenuButton<Json>(
                                      tooltip: l10n.insertSavedTerms,
                                      enabled: savedTerms.isNotEmpty,
                                      onSelected: _insertSavedTerm,
                                      itemBuilder: (context) => [
                                        for (final term in savedTerms)
                                          PopupMenuItem<Json>(
                                            value: term,
                                            child: ListTile(
                                              dense: true,
                                              contentPadding: EdgeInsets.zero,
                                              title: Text(text(term, 'title')),
                                              subtitle: Text(
                                                text(term, 'body'),
                                                maxLines: 2,
                                                overflow: TextOverflow.ellipsis,
                                              ),
                                            ),
                                          ),
                                      ],
                                      child: Padding(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 12,
                                          vertical: 10,
                                        ),
                                        child: Row(
                                          mainAxisSize: MainAxisSize.min,
                                          children: [
                                            const Icon(
                                              Icons.playlist_add,
                                              size: 18,
                                            ),
                                            const SizedBox(width: 6),
                                            Text(l10n.insertSavedTerms),
                                          ],
                                        ),
                                      ),
                                    ),
                                    TextButton.icon(
                                      onPressed: _saveTermsToLibrary,
                                      icon: const Icon(
                                        Icons.bookmark_add_outlined,
                                        size: 18,
                                      ),
                                      label: Text(l10n.saveTermsToLibrary),
                                    ),
                                    TextButton.icon(
                                      onPressed: _openTermsLibrary,
                                      icon: const Icon(
                                        Icons.library_books_outlined,
                                        size: 18,
                                      ),
                                      label: Text(l10n.manageSavedTerms),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 8),
                                TextField(
                                  key: _errorFieldKeys['notes'],
                                  controller: _notes,
                                  onChanged: (_) => _clearFieldError('notes'),
                                  minLines: 1,
                                  maxLines: 4,
                                  decoration: InputDecoration(
                                    errorText: _serverErrors['notes'],
                                    labelText: l10n.notesLabel,
                                    helperText: l10n.optional,
                                    border: const OutlineInputBorder(),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                        Padding(
                          padding: const EdgeInsets.only(top: 16, bottom: 6),
                          child: Text(
                            Localizations.localeOf(context).languageCode == 'ar'
                                ? 'بيانات التوقيع والعرض'
                                : 'Signature and display',
                            style: Theme.of(context).textTheme.titleSmall,
                          ),
                        ),
                        Card(
                          child: Padding(
                            padding: const EdgeInsets.all(12),
                            child: Column(
                              children: [
                                SwitchListTile(
                                  key: const ValueKey(
                                    'quotation-show-tax-number',
                                  ),
                                  contentPadding: EdgeInsets.zero,
                                  value: _showTaxId,
                                  onChanged: (value) =>
                                      setState(() => _showTaxId = value),
                                  title: Text(l10n.showTaxNumberOnOffer),
                                  subtitle: Text(l10n.showTaxNumberOnOfferHint),
                                ),
                                const SizedBox(height: 12),
                                Wrap(
                                  spacing: 12,
                                  runSpacing: 12,
                                  children: [
                                    SizedBox(
                                      width: 220,
                                      child: TextField(
                                        textInputAction: TextInputAction.next,
                                        controller: _managerName,
                                        decoration: InputDecoration(
                                          labelText: l10n.managerName,
                                          border: const OutlineInputBorder(),
                                          isDense: true,
                                        ),
                                      ),
                                    ),
                                    SizedBox(
                                      width: 220,
                                      child: TextField(
                                        textInputAction: TextInputAction.next,
                                        controller: _responsibleName,
                                        decoration: InputDecoration(
                                          labelText: l10n.responsibleName,
                                          border: const OutlineInputBorder(),
                                          isDense: true,
                                        ),
                                      ),
                                    ),
                                    SizedBox(
                                      width: 200,
                                      child: TextField(
                                        textInputAction: TextInputAction.next,
                                        controller: _responsiblePhone,
                                        decoration: InputDecoration(
                                          labelText: l10n.responsiblePhone,
                                          border: const OutlineInputBorder(),
                                          isDense: true,
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        ),
                        const SizedBox(height: 12),
                        _designCard(context),
                      ],
                    ),
                  ),
          ),
        ],
      ),
    );
  }

  Widget _designCard(BuildContext context) {
    final labels = <String, String>{
      'title': 'عنوان العرض',
      'company': 'اسم الشركة',
      'customer': 'بيانات العميل',
      'sectionTitle': 'عناوين الجداول',
      'tableHeader': 'رؤوس الجداول',
      'tableCell': 'خلايا الجداول',
      'totalsLabel': 'عناوين الإجماليات',
      'totalsValue': 'قيم الإجماليات',
      'finalTotal': 'الإجمالي النهائي',
      'header': 'الهيدر',
      'footer': 'الفوتر',
    };
    final enabled = _design.toJson().keys.where(labels.containsKey).length;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          children: [
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'تنسيق عرض السعر',
                        style: Theme.of(context).textTheme.titleSmall,
                      ),
                      const SizedBox(height: 4),
                      Text(
                        'تحكم مستقل في الخط والحجم واللون والمحاذاة والمسافات والخلفية والحدود لكل جزء.',
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                      if (enabled > 0)
                        Text(
                          '$enabled عناصر مخصصة',
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                    ],
                  ),
                ),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    OutlinedButton.icon(
                      key: const ValueKey('quotation-design-editor'),
                      onPressed: _editDesign,
                      icon: const Icon(Icons.palette_outlined, size: 18),
                      label: const Text('تخصيص التصميم'),
                    ),
                    OutlinedButton.icon(
                      onPressed: _saveDesignTemplate,
                      icon: const Icon(Icons.bookmark_add_outlined, size: 18),
                      label: const Text('حفظ كقالب'),
                    ),
                    OutlinedButton.icon(
                      onPressed: _openDesignTemplates,
                      icon: const Icon(Icons.style_outlined, size: 18),
                      label: const Text('القوالب المحفوظة'),
                    ),
                  ],
                ),
              ],
            ),
            const Divider(height: 20),
            _paperOptions(context),
          ],
        ),
      ),
    );
  }

  /// خيارات الورق: إخفاء الهيدر/الفوتر وخلفية PDF.
  Widget _paperOptions(BuildContext context) {
    return Wrap(
      spacing: 16,
      runSpacing: 8,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        FilterChip(
          key: const ValueKey('quotation-hide-header'),
          label: const Text('إخفاء الهيدر'),
          selected: _design.hideHeader,
          onSelected: (v) =>
              setState(() => _design = _design.withLetterhead(hideHeader: v)),
        ),
        FilterChip(
          key: const ValueKey('quotation-hide-footer'),
          label: const Text('إخفاء الفوتر'),
          selected: _design.hideFooter,
          onSelected: (v) =>
              setState(() => _design = _design.withLetterhead(hideFooter: v)),
        ),
        OutlinedButton.icon(
          key: const ValueKey('quotation-pick-background'),
          onPressed: _pickBackground,
          icon: const Icon(Icons.wallpaper_outlined, size: 18),
          label: Text(
            _design.backgroundId == null
                ? 'خلفية العرض (PDF أو صورة)'
                : 'الخلفية: ${_design.backgroundName ?? 'ملف'}',
          ),
        ),
        if (_design.backgroundId != null)
          FilterChip(
            key: const ValueKey('quotation-background-stretch'),
            label: const Text('تمديد لملء الصفحة'),
            tooltip: 'يملأ الورقة كاملة وقد يغيّر شكل الشعارات قليلًا إن لم تكن أبعاد الملف A4',
            selected: _design.backgroundStretch,
            onSelected: (v) => setState(
              () => _design = _design.withLetterhead(backgroundStretch: v),
            ),
          ),
        if (_design.backgroundId != null &&
            (!_design.hideHeader || !_design.hideFooter))
          const Text(
            key: ValueKey('quotation-background-bands-hint'),
            'هيدر وفوتر البرنامج ما زالا ظاهرين فوق الخلفية وقد يغطيان ترويستك.',
            style: TextStyle(fontSize: 12),
          ),
        if (_design.backgroundId != null)
          TextButton(
            onPressed: () => setState(
              () => _design = _design.withLetterhead(clearBackground: true),
            ),
            child: const Text('إزالة الخلفية'),
          ),
      ],
    );
  }

  Future<void> _pickBackground() async {
    final file = await ref.read(quotationBackgroundPickerProvider)(const [
      'pdf',
      'png',
      'jpg',
      'jpeg',
    ]);
    if (file == null || !mounted) return;
    if (file.bytes.length > quotationBackgroundMaxBytes) {
      await showAppError(context, 'الملف أكبر من 4 ميجابايت');
      return;
    }
    final name = file.name.length > 120
        ? file.name.substring(0, 120)
        : file.name;
    final data = base64Encode(file.bytes);
    try {
      Map<String, dynamic> created;
      try {
        created = await ref
            .read(apiClientProvider)
            .post(
              '/sales/quotation-backgrounds',
              body: {'name': name, 'dataBase64': data},
            );
      } on ApiFailure catch (failure) {
        // A PDF with several pages: the server never picks one silently.
        if (failure.code != 'BACKGROUND_PAGE_REQUIRED') rethrow;
        if (!mounted) return;
        final page = await _askBackgroundPage(failure.message);
        if (page == null || !mounted) return;
        created = await ref
            .read(apiClientProvider)
            .post(
              '/sales/quotation-backgrounds',
              body: {'name': name, 'dataBase64': data, 'page': page},
            );
      }
      if (!mounted) return;
      setState(
        () => _design = _design.withLetterhead(
          backgroundId: '${created['id']}',
          backgroundName: '${created['name']}',
        ),
      );
      if (!_design.hideHeader || !_design.hideFooter) await _askHideBands();
    } catch (error) {
      if (!mounted) return;
      await showAppError(context, error);
    }
  }

  /// The program's own header and footer sit on top of the letterhead; the
  /// user decides whether they stay, never the program.
  Future<void> _askHideBands() async {
    final hide = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('إخفاء هيدر وفوتر البرنامج؟'),
        content: const Text(
          'الخلفية تحمل ترويستك. هيدر وفوتر البرنامج قد يغطيان جزءًا منها. هل تريد إخفاءهما؟',
        ),
        actions: [
          TextButton(
            key: const ValueKey('quotation-keep-bands'),
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('إبقاؤهما'),
          ),
          FilledButton(
            key: const ValueKey('quotation-hide-bands'),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('إخفاء'),
          ),
        ],
      ),
    );
    if (hide == true && mounted) {
      setState(
        () => _design = _design.withLetterhead(
          hideHeader: true,
          hideFooter: true,
        ),
      );
    }
  }

  Future<int?> _askBackgroundPage(String message) async {
    final controller = TextEditingController(text: '1');
    // Not disposed here: the dialog is still animating out when this returns.
    return await showDialog<int>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('اختيار صفحة الخلفية'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(message),
            const SizedBox(height: 12),
            TextField(
              key: const ValueKey('quotation-background-page'),
              controller: controller,
              autofocus: true,
              keyboardType: TextInputType.number,
              decoration: const InputDecoration(
                labelText: 'رقم الصفحة',
                border: OutlineInputBorder(),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () {
              final n = int.tryParse(controller.text.trim());
              if (n != null && n >= 1) Navigator.pop(dialogContext, n);
            },
            child: const Text('استخدام هذه الصفحة'),
          ),
        ],
      ),
    );
  }

  Future<String?> _askDesignTemplateName({String initial = ''}) async {
    final controller = TextEditingController(text: initial);
    try {
      return await showDialog<String>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: Text(initial.isEmpty ? 'حفظ قالب تصميم' : 'تحديث اسم القالب'),
          content: TextField(
            controller: controller,
            autofocus: true,
            maxLength: 120,
            decoration: const InputDecoration(
              labelText: 'اسم القالب',
              border: OutlineInputBorder(),
            ),
            onSubmitted: (value) =>
                Navigator.of(dialogContext).pop(value.trim()),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: Text(context.l10n.cancel),
            ),
            FilledButton(
              onPressed: () =>
                  Navigator.of(dialogContext).pop(controller.text.trim()),
              child: Text(context.l10n.save),
            ),
          ],
        ),
      );
    } finally {
      // Disposing the moment showDialog's future completes can beat the
      // exiting route's last rebuild, which then touches the dead
      // controller ("used after being disposed"). One frame later the
      // subtree is gone for good.
      WidgetsBinding.instance.addPostFrameCallback((_) {
        controller.dispose();
      });
    }
  }

  Future<void> _saveDesignTemplate({String? id, String? existingName}) async {
    final name = await _askDesignTemplateName(initial: existingName ?? '');
    if (name == null || name.trim().isEmpty || !mounted) return;
    try {
      final body = <String, dynamic>{
        'name': name.trim(),
        'design': _design.toJson(),
      };
      if (id == null) {
        await ref
            .read(apiClientProvider)
            .post('/sales/quotation-design-templates', body: body);
      } else {
        await ref
            .read(apiClientProvider)
            .put('/sales/quotation-design-templates/$id', body: body);
      }
      ref.invalidate(quotationDesignTemplatesProvider);
      if (mounted) showMessage(context, context.l10n.templateSaved);
    } on Failure catch (error) {
      if (mounted) showMessage(context, error, error: true);
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
    }
  }

  Future<void> _openDesignTemplates() async {
    try {
      final initial = await ref
          .read(apiClientProvider)
          .getList('/sales/quotation-design-templates');
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (dialogContext) => StatefulBuilder(
          builder: (dialogContext, setDialogState) => AlertDialog(
            title: const Text('قوالب تصميم عروض الأسعار'),
            content: SizedBox(
              width: 620,
              child: initial.isEmpty
                  ? const Padding(
                      padding: EdgeInsets.all(20),
                      child: Text(
                        'لا توجد قوالب محفوظة بعد. استخدم «حفظ كقالب» لحفظ التصميم الحالي.',
                      ),
                    )
                  : ListView.separated(
                      shrinkWrap: true,
                      itemCount: initial.length,
                      separatorBuilder: (_, _) => const Divider(height: 1),
                      itemBuilder: (context, index) {
                        final template = initial[index];
                        final id = text(template, 'id');
                        final name = text(template, 'name');
                        return ListTile(
                          title: Text(name),
                          subtitle: const Text(
                            'قالب تصميم الشركة — لا يحتوي بيانات العميل أو الأسعار',
                          ),
                          leading: const Icon(Icons.style_outlined),
                          trailing: Wrap(
                            spacing: 2,
                            children: [
                              IconButton(
                                tooltip: context.l10n.templateApply,
                                icon: const Icon(Icons.check_circle_outline),
                                onPressed: () {
                                  final raw = template['design'];
                                  if (raw is Map) {
                                    setState(() {
                                      final applied =
                                          QuotationDocumentDesign.fromJson(
                                            Map<String, dynamic>.from(raw),
                                          );
                                      // A template that names no letterhead must not
                                      // wipe the background already chosen for this quotation.
                                      _design =
                                          applied.backgroundId == null &&
                                              _design.backgroundId != null
                                          ? applied.withLetterhead(
                                              backgroundId:
                                                  _design.backgroundId,
                                              backgroundName:
                                                  _design.backgroundName,
                                              backgroundStretch:
                                                  _design.backgroundStretch,
                                            )
                                          : applied;
                                    });
                                    Navigator.of(dialogContext).pop();
                                    showMessage(
                                      context,
                                      context.l10n.templateApplied,
                                    );
                                  }
                                },
                              ),
                              IconButton(
                                tooltip: context.l10n.templateRefresh,
                                icon: const Icon(Icons.save_outlined),
                                onPressed: () async {
                                  Navigator.of(dialogContext).pop();
                                  await _saveDesignTemplate(
                                    id: id,
                                    existingName: name,
                                  );
                                },
                              ),
                              IconButton(
                                tooltip: context.l10n.templateDelete,
                                icon: const Icon(
                                  Icons.delete_outline,
                                  color: Colors.red,
                                ),
                                onPressed: () async {
                                  try {
                                    await ref
                                        .read(apiClientProvider)
                                        .delete(
                                          '/sales/quotation-design-templates/$id',
                                        );
                                    if (!dialogContext.mounted) return;
                                    initial.removeAt(index);
                                    ref.invalidate(
                                      quotationDesignTemplatesProvider,
                                    );
                                    setDialogState(() {});
                                    if (initial.isEmpty) {
                                      Navigator.of(dialogContext).pop();
                                    }
                                  } on Failure catch (error) {
                                    if (dialogContext.mounted) {
                                      showMessage(
                                        dialogContext,
                                        error,
                                        error: true,
                                      );
                                    }
                                  }
                                },
                              ),
                            ],
                          ),
                        );
                      },
                    ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(dialogContext).pop(),
                child: Text(context.l10n.close),
              ),
            ],
          ),
        ),
      );
    } on Failure catch (error) {
      if (mounted) showMessage(context, error, error: true);
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
    }
  }

  Future<void> _editDesign() async {
    const keys = [
      'title',
      'company',
      'customer',
      'sectionTitle',
      'tableHeader',
      'tableCell',
      'totalsLabel',
      'totalsValue',
      'finalTotal',
      'header',
      'footer',
    ];
    const labels = {
      'title': 'عنوان العرض',
      'company': 'اسم الشركة',
      'customer': 'بيانات العميل',
      'sectionTitle': 'عناوين الجداول',
      'tableHeader': 'رؤوس الجداول',
      'tableCell': 'خلايا الجداول',
      'totalsLabel': 'عناوين الإجماليات',
      'totalsValue': 'قيم الإجماليات',
      'finalTotal': 'الإجمالي النهائي',
      'header': 'الهيدر',
      'footer': 'الفوتر',
    };
    String selected = 'title';
    final family = TextEditingController();
    final size = TextEditingController(text: '1.0');
    final color = TextEditingController();
    final background = TextEditingController();
    final border = TextEditingController();
    final borderWidth = TextEditingController(text: '0');
    final lineHeight = TextEditingController();
    final customText = TextEditingController();
    var weight = FontWeight.w400;
    var align = TextAlign.start;
    var visible = true;
    void load() {
      final j = _design.toJson()[selected];
      if (j is Map) {
        family.text = '${j['fontFamily'] ?? ''}';
        size.text = '${j['fontSizeMultiplier'] ?? 1.0}';
        color.text = '${j['color'] ?? ''}';
        background.text = '${j['backgroundColor'] ?? ''}';
        border.text = '${j['borderColor'] ?? ''}';
        borderWidth.text = '${j['borderWidth'] ?? 0}';
        lineHeight.text = '${j['lineHeight'] ?? ''}';
        customText.text = '${j['customText'] ?? ''}';
        weight = switch ('${j['fontWeight'] ?? 'w400'}') {
          'w500' => FontWeight.w500,
          'w600' => FontWeight.w600,
          'w700' => FontWeight.w700,
          'w800' => FontWeight.w800,
          _ => FontWeight.w400,
        };
        final a = '${j['textAlign'] ?? 'start'}';
        align = switch (a) {
          'left' => TextAlign.left,
          'right' => TextAlign.right,
          'center' => TextAlign.center,
          'justify' => TextAlign.justify,
          _ => TextAlign.start,
        };
        visible = j['visible'] != false;
      } else {
        family.clear();
        size.text = '1.0';
        color.clear();
        background.clear();
        border.clear();
        borderWidth.text = '0';
        lineHeight.clear();
        customText.clear();
        visible = true;
        align = TextAlign.start;
        weight = FontWeight.w400;
      }
    }

    load();
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) {
          final current = _design.toJson()[selected];
          if (current is Map && family.text.isEmpty && size.text == '1.0') {
            load();
          }
          return AlertDialog(
            title: const Text('تخصيص عنصر العرض'),
            content: SizedBox(
              width: 720,
              child: SingleChildScrollView(
                child: Column(
                  children: [
                    DropdownButtonFormField<String>(
                      initialValue: selected,
                      decoration: const InputDecoration(
                        labelText: 'العنصر',
                        border: OutlineInputBorder(),
                      ),
                      items: [
                        for (final k in keys)
                          DropdownMenuItem(value: k, child: Text(labels[k]!)),
                      ],
                      onChanged: (v) {
                        if (v == null) return;
                        setDialogState(() {
                          selected = v;
                          load();
                        });
                      },
                    ),
                    const SizedBox(height: 10),
                    Wrap(
                      spacing: 10,
                      runSpacing: 10,
                      children: [
                        SizedBox(
                          width: 180,
                          child: TextField(
                            controller: family,
                            decoration: const InputDecoration(
                              labelText: 'نوع الخط',
                              hintText: 'Tahoma / Arial / Segoe UI',
                              border: OutlineInputBorder(),
                            ),
                          ),
                        ),
                        SizedBox(
                          width: 130,
                          child: TextField(
                            controller: size,
                            keyboardType: const TextInputType.numberWithOptions(
                              decimal: true,
                            ),
                            decoration: const InputDecoration(
                              labelText: 'حجم الخط',
                              border: OutlineInputBorder(),
                            ),
                          ),
                        ),
                        SizedBox(
                          width: 160,
                          child: TextField(
                            controller: lineHeight,
                            keyboardType: const TextInputType.numberWithOptions(
                              decimal: true,
                            ),
                            decoration: const InputDecoration(
                              labelText: 'ارتفاع السطر',
                              border: OutlineInputBorder(),
                            ),
                          ),
                        ),
                        SizedBox(
                          width: 150,
                          child: DropdownButtonFormField<FontWeight>(
                            initialValue: weight,
                            decoration: const InputDecoration(
                              labelText: 'السمك',
                              border: OutlineInputBorder(),
                            ),
                            items: [
                              for (final w in [
                                FontWeight.w400,
                                FontWeight.w500,
                                FontWeight.w600,
                                FontWeight.w700,
                                FontWeight.w800,
                              ])
                                DropdownMenuItem(
                                  value: w,
                                  child: Text(
                                    w == FontWeight.w400
                                        ? 'عادي'
                                        : w == FontWeight.w500
                                        ? 'متوسط'
                                        : w == FontWeight.w600
                                        ? 'شبه عريض'
                                        : w == FontWeight.w700
                                        ? 'عريض'
                                        : 'عريض جدًا',
                                  ),
                                ),
                            ],
                            onChanged: (v) => setDialogState(
                              () => weight = v ?? FontWeight.w400,
                            ),
                          ),
                        ),
                        SizedBox(
                          width: 150,
                          child: DropdownButtonFormField<TextAlign>(
                            initialValue: align,
                            decoration: const InputDecoration(
                              labelText: 'المحاذاة',
                              border: OutlineInputBorder(),
                            ),
                            items: [
                              for (final a in [
                                TextAlign.start,
                                TextAlign.center,
                                TextAlign.end,
                                TextAlign.justify,
                              ])
                                DropdownMenuItem(
                                  value: a,
                                  child: Text(
                                    a == TextAlign.center
                                        ? 'وسط'
                                        : a == TextAlign.justify
                                        ? 'ضبط'
                                        : a == TextAlign.end
                                        ? 'نهاية'
                                        : 'بداية',
                                  ),
                                ),
                            ],
                            onChanged: (v) => setDialogState(
                              () => align = v ?? TextAlign.start,
                            ),
                          ),
                        ),
                        SizedBox(
                          width: 150,
                          child: TextField(
                            controller: color,
                            decoration: const InputDecoration(
                              labelText: 'لون النص',
                              hintText: '#1E60AA',
                              border: OutlineInputBorder(),
                            ),
                          ),
                        ),
                        SizedBox(
                          width: 150,
                          child: TextField(
                            controller: background,
                            decoration: const InputDecoration(
                              labelText: 'لون الخلفية',
                              hintText: '#FFFFFF',
                              border: OutlineInputBorder(),
                            ),
                          ),
                        ),
                        SizedBox(
                          width: 150,
                          child: TextField(
                            controller: border,
                            decoration: const InputDecoration(
                              labelText: 'لون الحدود',
                              hintText: '#D3E4FE',
                              border: OutlineInputBorder(),
                            ),
                          ),
                        ),
                        SizedBox(
                          width: 130,
                          child: TextField(
                            controller: borderWidth,
                            keyboardType: const TextInputType.numberWithOptions(
                              decimal: true,
                            ),
                            decoration: const InputDecoration(
                              labelText: 'سمك الحدود',
                              border: OutlineInputBorder(),
                            ),
                          ),
                        ),
                        SizedBox(
                          width: 320,
                          child: TextField(
                            controller: customText,
                            decoration: const InputDecoration(
                              labelText: 'نص مخصص للهيدر/الفوتر',
                              border: OutlineInputBorder(),
                            ),
                          ),
                        ),
                        Switch(
                          value: visible,
                          onChanged: (v) => setDialogState(() => visible = v),
                        ),
                        const Text('إظهار العنصر'),
                      ],
                    ),
                  ],
                ),
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(dialogContext).pop(),
                child: const Text('إلغاء'),
              ),
              FilledButton(
                onPressed: () {
                  QuotationDocumentElementStyle make() {
                    return QuotationDocumentElementStyle(
                      fontSizeMultiplier:
                          double.tryParse(size.text.trim()) ?? 1,
                      fontWeight: weight,
                      color: color.text.trim().isEmpty
                          ? null
                          : color.text.trim(),
                      fontFamily: family.text.trim().isEmpty
                          ? null
                          : family.text.trim(),
                      textAlign: align,
                      lineHeight: double.tryParse(lineHeight.text.trim()),
                      backgroundColor: background.text.trim().isEmpty
                          ? null
                          : background.text.trim(),
                      borderColor: border.text.trim().isEmpty
                          ? null
                          : border.text.trim(),
                      borderWidth:
                          double.tryParse(borderWidth.text.trim()) ?? 0,
                      visible: visible,
                      customText: customText.text.trim().isEmpty
                          ? null
                          : customText.text.trim(),
                    );
                  }

                  final s = make();
                  setState(() {
                    _design = _replaceDesign(_design, selected, s);
                  });
                  Navigator.of(dialogContext).pop();
                },
                child: const Text('حفظ'),
              ),
            ],
          );
        },
      ),
    );
    // Deferred past the exiting route's last rebuild — see
    // _askDesignTemplateName for why immediate disposal is unsafe here.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      family.dispose();
      size.dispose();
      color.dispose();
      background.dispose();
      border.dispose();
      borderWidth.dispose();
      lineHeight.dispose();
      customText.dispose();
    });
  }

  QuotationDocumentDesign _replaceDesign(
    QuotationDocumentDesign d,
    String key,
    QuotationDocumentElementStyle s,
  ) => d.withStyle(key, s);

  /// One table's column summary and the button that edits *its* layout.
  /// Columns live on the table now, so the control lives on the table too:
  /// what the person changes here is visibly scoped to this section.
  Widget _tableColumnsRow(int index, _QTableDraft table, String language) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final visible = table.columns.where((column) => column.visible).toList();
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            Icons.view_column_outlined,
            size: 18,
            color: theme.colorScheme.primary,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(l10n.tableColumns, style: theme.textTheme.titleSmall),
                const SizedBox(height: 2),
                Text(
                  visible.isEmpty
                      ? l10n.keepOneColumnVisible
                      : visible
                            .map(
                              (column) =>
                                  '${_columnLabel(column, language)} '
                                  '(${column.width})',
                            )
                            .join(' · '),
                  style: theme.textTheme.bodySmall,
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          OutlinedButton.icon(
            key: ValueKey('edit-columns-$index'),
            onPressed: () => _editColumns(table),
            icon: const Icon(Icons.view_column_outlined, size: 18),
            label: Text(l10n.columnLayout),
          ),
        ],
      ),
    );
  }

  /// The heading the offer prints for a column: the person's own text when
  /// set, the built-in translation for a built-in field, and for a
  /// user-defined column the name they typed — never a built-in's name.
  String _columnLabel(_QColumnDraft column, String language) {
    final override = language == 'ar'
        ? column.labelAr.text
        : column.labelEn.text;
    if (override.trim().isNotEmpty) return override.trim();
    return _columnDisplayName(column, language);
  }

  /// What a column is called before any per-offer rename: the translated
  /// field name for a built-in, the typed name (either language) for a
  /// user-defined column.
  String _columnDisplayName(_QColumnDraft column, String language) {
    if (column.isBuiltIn) return _columnName(column.key);
    final ar = column.labelAr.text.trim();
    final en = column.labelEn.text.trim();
    if (language == 'ar') {
      return ar.isNotEmpty ? ar : (en.isNotEmpty ? en : column.key);
    }
    return en.isNotEmpty ? en : (ar.isNotEmpty ? ar : column.key);
  }

  /// The table as a grid, from the drafts themselves. This is what adding
  /// a column visibly does here: the editor's line forms are fields, not a
  /// spreadsheet, so without this preview a new column could not be seen
  /// as a column until the document preview — which is exactly how the old
  /// mechanism read as "it added a row".
  Widget _tableGridPreview(_QTableDraft table, String language) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final visible = table.columns.where((c) => c.visible).toList();
    if (visible.isEmpty) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(l10n.tablePreview, style: theme.textTheme.titleSmall),
        const SizedBox(height: 6),
        HorizontalScrollFrame(
          child: DataTable(
            key: ValueKey('quotation-grid-${identityHashCode(table)}'),
            headingRowHeight: 36,
            dataRowMinHeight: 32,
            dataRowMaxHeight: 40,
            columns: [
              for (final column in visible)
                DataColumn(
                  label: Text(_columnLabel(column, language)),
                  numeric: column.numeric,
                ),
            ],
            rows: TableRowTint.rows(context, [
              for (final line in table.lines)
                DataRow(
                  cells: [
                    for (final column in visible)
                      DataCell(Text(_draftCellText(column, line))),
                  ],
                ),
            ]),
          ),
        ),
      ],
    );
  }

  /// The preview cell for one column of one draft line.
  String _draftCellText(_QColumnDraft column, _QLineDraft line) {
    return switch (column.key) {
      'description' => line.description.text,
      'itemCode' => line.itemId == null ? '' : '—',
      'countryOfOrigin' => line.origin.text,
      'unit' => line.unit.text,
      'quantity' => line.quantity.text,
      'unitPrice' => line.unitPrice.text,
      'lineTotal' => formatAmount(line.lineTotal.toString()),
      _ => line.customValues[column.key] ?? '',
    };
  }

  /// A built-in column draft with the kind its field carries.
  _QColumnDraft _builtinDraft(String key) {
    final kind = switch (key) {
      'quantity' => 'quantity',
      'unitPrice' || 'lineTotal' => 'price',
      _ => 'text',
    };
    return _QColumnDraft(key: key, kind: kind, numeric: kind != 'text');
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

  /// Changes the layout on a working copy, so Cancel really cancels. A saved
  /// template is a starting point; the offer keeps its own copy of whatever
  /// was applied.
  Future<void> _editColumns(_QTableDraft table) async {
    final l10n = context.l10n;
    final language = Localizations.localeOf(context).languageCode;
    final available = [...?ref.read(quotationColumnTemplatesProvider).value];
    final working = [for (final column in table.columns) column.copy()];
    final templateName = TextEditingController();
    String? templateId;
    try {
      final saved = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => StatefulBuilder(
          builder: (dialogContext, setDialogState) {
            return AlertDialog(
              title: Text(l10n.columnLayout),
              content: SizedBox(
                width: 760,
                height: 560,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: DropdownButtonFormField<String>(
                            key: const ValueKey('column-template'),
                            initialValue: templateId,
                            isExpanded: true,
                            decoration: InputDecoration(
                              labelText: l10n.columnTemplate,
                              border: const OutlineInputBorder(),
                              isDense: true,
                            ),
                            items: [
                              for (final template in available)
                                DropdownMenuItem(
                                  value: text(template, 'id'),
                                  child: Text(
                                    text(template, 'name'),
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                            ],
                            onChanged: available.isEmpty
                                ? null
                                : (value) {
                                    if (value == null) return;
                                    final template = available.firstWhere(
                                      (row) => text(row, 'id') == value,
                                      orElse: () => const {},
                                    );
                                    if (template.isEmpty) return;
                                    for (final column in working) {
                                      column.dispose();
                                    }
                                    working
                                      ..clear()
                                      ..addAll(
                                        _columnDraftsFrom(template['columns']),
                                      );
                                    setDialogState(() => templateId = value);
                                  },
                          ),
                        ),
                        const SizedBox(width: 8),
                        // «إضافة عمود» means a new column with the name the
                        // person chooses — that is the primary action, and
                        // it opens the naming dialog directly. (The old
                        // menu led with the one unused built-in, «كود
                        // الصنف», which read as the program forcing that
                        // column.) Re-adding a removed built-in is the
                        // secondary menu beside it.
                        FilledButton.icon(
                          key: const ValueKey('add-column'),
                          onPressed: () =>
                              _addCustomColumnDialog(setDialogState, working),
                          icon: const Icon(Icons.add, size: 18),
                          label: Text(l10n.addColumn),
                        ),
                        const SizedBox(width: 8),
                        PopupMenuButton<String>(
                          key: const ValueKey('add-builtin-column'),
                          tooltip: l10n.builtinColumns,
                          onSelected: (key) {
                            setDialogState(() {
                              if (!working.any((c) => c.key == key)) {
                                working.add(_builtinDraft(key));
                              }
                            });
                          },
                          itemBuilder: (context) => [
                            for (final key in _columnKeys)
                              if (!working.any((column) => column.key == key))
                                PopupMenuItem(
                                  value: key,
                                  child: Text(_columnName(key)),
                                ),
                          ],
                          child: Padding(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 12,
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                const Icon(
                                  Icons.view_column_outlined,
                                  size: 18,
                                ),
                                const SizedBox(width: 4),
                                Text(l10n.builtinColumns),
                              ],
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Expanded(
                      child: working.isEmpty
                          ? Center(child: Text(l10n.keepOneColumnVisible))
                          : ListView.separated(
                              itemCount: working.length,
                              separatorBuilder: (_, _) =>
                                  const Divider(height: 12),
                              itemBuilder: (context, index) {
                                final column = working[index];
                                return Row(
                                  children: [
                                    Checkbox(
                                      key: ValueKey(
                                        'column-visible-${column.key}',
                                      ),
                                      value: column.visible,
                                      onChanged: (value) => setDialogState(
                                        () => column.visible = value ?? true,
                                      ),
                                    ),
                                    Expanded(
                                      child: Text(
                                        _columnDisplayName(column, language),
                                        style: Theme.of(context)
                                            .textTheme
                                            .bodyMedium,
                                      ),
                                    ),
                                    SizedBox(
                                      width: 130,
                                      child: TextField(
                                        key: ValueKey(
                                          'column-label-en-${column.key}',
                                        ),
                                        controller: column.labelEn,
                                        decoration: InputDecoration(
                                          labelText: l10n.columnLabelEn,
                                          border: const OutlineInputBorder(),
                                          isDense: true,
                                        ),
                                      ),
                                    ),
                                    const SizedBox(width: 6),
                                    SizedBox(
                                      width: 130,
                                      child: TextField(
                                        key: ValueKey(
                                          'column-label-ar-${column.key}',
                                        ),
                                        controller: column.labelAr,
                                        decoration: InputDecoration(
                                          labelText: l10n.columnLabelAr,
                                          border: const OutlineInputBorder(),
                                          isDense: true,
                                        ),
                                      ),
                                    ),
                                    const SizedBox(width: 6),
                                    SizedBox(
                                      width: 78,
                                      child: DropdownButtonFormField<int>(
                                        key: ValueKey(
                                          'column-width-${column.key}',
                                        ),
                                        initialValue: column.width,
                                        isExpanded: true,
                                        decoration: InputDecoration(
                                          labelText: l10n.columnWidth,
                                          border: const OutlineInputBorder(),
                                          isDense: true,
                                        ),
                                        items: [
                                          for (
                                            var width = 1;
                                            width <= 6;
                                            width++
                                          )
                                            DropdownMenuItem(
                                              value: width,
                                              child: Text('$width'),
                                            ),
                                        ],
                                        onChanged: (value) => setDialogState(
                                          () => column.width = value ?? 2,
                                        ),
                                      ),
                                    ),
                                    const SizedBox(width: 6),
                                    // The kind is the person's choice for a
                                    // column they defined; a built-in field
                                    // already knows what it holds.
                                    SizedBox(
                                      width: 152,
                                      child: column.isBuiltIn
                                          ? Padding(
                                              padding:
                                                  const EdgeInsets.symmetric(
                                                    vertical: 12,
                                                  ),
                                              child: Text(
                                                _kindLabel(column.kind),
                                                style: Theme.of(context)
                                                    .textTheme
                                                    .bodySmall,
                                                overflow: TextOverflow.ellipsis,
                                              ),
                                            )
                                          : DropdownButtonFormField<String>(
                                              key: ValueKey(
                                                'column-kind-${column.key}',
                                              ),
                                              initialValue: column.kind,
                                              // Without this the closed
                                              // dropdown sizes its inner row
                                              // to the widest item and
                                              // overflows the fixed box.
                                              isExpanded: true,
                                              decoration: InputDecoration(
                                                labelText: l10n.columnType,
                                                border:
                                                    const OutlineInputBorder(),
                                                isDense: true,
                                              ),
                                              items: [
                                                for (final kind in _columnKinds)
                                                  DropdownMenuItem(
                                                    value: kind,
                                                    child: Text(
                                                      _kindLabel(kind),
                                                    ),
                                                  ),
                                              ],
                                              onChanged: (value) =>
                                                  setDialogState(
                                                    () => column.applyKind(
                                                      value ?? 'text',
                                                    ),
                                                  ),
                                            ),
                                    ),
                                    IconButton(
                                      key: ValueKey('column-up-${column.key}'),
                                      tooltip: l10n.moveUp,
                                      onPressed: index == 0
                                          ? null
                                          : () => setDialogState(() {
                                              final moved = working.removeAt(
                                                index,
                                              );
                                              working.insert(index - 1, moved);
                                            }),
                                      icon: const Icon(
                                        Icons.arrow_upward,
                                        size: 18,
                                      ),
                                    ),
                                    IconButton(
                                      key: ValueKey(
                                        'column-down-${column.key}',
                                      ),
                                      tooltip: l10n.moveDown,
                                      onPressed: index == working.length - 1
                                          ? null
                                          : () => setDialogState(() {
                                              final moved = working.removeAt(
                                                index,
                                              );
                                              working.insert(index + 1, moved);
                                            }),
                                      icon: const Icon(
                                        Icons.arrow_downward,
                                        size: 18,
                                      ),
                                    ),
                                    IconButton(
                                      key: ValueKey(
                                        'column-delete-${column.key}',
                                      ),
                                      tooltip: l10n.removeColumn,
                                      onPressed: working.length == 1
                                          ? null
                                          : () => setDialogState(
                                              () => working
                                                  .removeAt(index)
                                                  .dispose(),
                                            ),
                                      icon: const Icon(
                                        Icons.delete_outline,
                                        size: 18,
                                      ),
                                    ),
                                  ],
                                );
                              },
                            ),
                    ),
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        Expanded(
                          child: TextField(
                            key: const ValueKey('column-template-name'),
                            controller: templateName,
                            decoration: InputDecoration(
                              labelText: l10n.templateName,
                              border: const OutlineInputBorder(),
                              isDense: true,
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        OutlinedButton.icon(
                          key: const ValueKey('save-column-template'),
                          onPressed: () async {
                            final name = templateName.text.trim();
                            if (name.isEmpty) {
                              showMessage(
                                dialogContext,
                                l10n.templateName,
                                error: true,
                              );
                              return;
                            }
                            final saved = await _saveColumnTemplate(
                              name,
                              working,
                            );
                            if (saved != null && dialogContext.mounted) {
                              setDialogState(() {
                                available.add(saved);
                                templateName.clear();
                              });
                            }
                          },
                          icon: const Icon(
                            Icons.bookmark_add_outlined,
                            size: 18,
                          ),
                          label: Text(l10n.saveColumnTemplate),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(dialogContext).pop(false),
                  child: Text(l10n.cancel),
                ),
                FilledButton(
                  key: const ValueKey('save-columns'),
                  onPressed: () => Navigator.of(dialogContext).pop(true),
                  child: Text(l10n.save),
                ),
              ],
            );
          },
        ),
      );
      if (saved != true) return;
      for (final column in table.columns) {
        column.dispose();
      }
      setState(() {
        table.columns
          ..clear()
          ..addAll(working);
      });
      // The copies handed to the screen are now owned by it.
      working.clear();
    } finally {
      for (final column in working) {
        column.dispose();
      }
      templateName.dispose();
    }
  }

  /// «إضافة عمود»: the person gives the new column a name — Arabic,
  /// English, or both — and says what kind of values it holds. There is no
  /// "key" to invent: the internal identifier is generated, because the
  /// name a person reads and the name a database row is keyed by were
  /// never the same question, and asking both at once is what made the
  /// old dialog feel like it forced «كود الصنف» on people.
  Future<void> _addCustomColumnDialog(
    void Function(void Function()) setDialogState,
    List<_QColumnDraft> working,
  ) async {
    final draft = await showDialog<_QColumnDraft>(
      context: context,
      builder: (_) => _AddColumnDialog(
        existingKeys: {for (final column in working) column.key},
      ),
    );
    if (draft != null) {
      setDialogState(() => working.add(draft));
    }
  }

  Future<Json?> _saveColumnTemplate(
    String name,
    List<_QColumnDraft> columns,
  ) async {
    final l10n = context.l10n;
    try {
      final created = await ref
          .read(apiClientProvider)
          .post(
            '/sales/quotation-column-templates',
            body: {
              'name': name,
              'columns': [
                for (final column in columns)
                  {
                    'key': column.key,
                    if (column.labelEn.text.trim().isNotEmpty)
                      'labelEn': column.labelEn.text.trim(),
                    if (column.labelAr.text.trim().isNotEmpty)
                      'labelAr': column.labelAr.text.trim(),
                    'visible': column.visible,
                    'width': column.width,
                    if (column.numeric) 'numeric': true,
                    if (!column.isBuiltIn) 'kind': column.kind,
                  },
              ],
            },
          );
      ref.invalidate(quotationColumnTemplatesProvider);
      if (mounted) showMessage(context, l10n.templateSaved);
      return created;
    } on Failure catch (error) {
      if (mounted) showMessage(context, error, error: true);
      return null;
    }
  }

  Widget _tableCard(int index, String language, List<Json> items) {
    final l10n = context.l10n;
    final table = _tables[index];
    return Card(
      key: ValueKey('quotation-table-$index'),
      margin: const EdgeInsets.only(bottom: 12),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  key: _inputKey(table.title),
                  flex: 2,
                  child: TextField(
                    key: ValueKey('quotation-table-title-$index'),
                    controller: table.title,
                    decoration: InputDecoration(
                      errorText: _inputErrors[table.title],
                      errorMaxLines: 3,
                      labelText: l10n.tableTitle,
                      border: const OutlineInputBorder(),
                      isDense: true,
                    ),
                    onChanged: (_) => setState(() {
                      _inputErrors.remove(table.title);
                    }),
                  ),
                ),
                IconButton(
                  tooltip: l10n.moveUp,
                  onPressed: index == 0
                      ? null
                      : () => setState(() {
                          final moved = _tables.removeAt(index);
                          _tables.insert(index - 1, moved);
                        }),
                  icon: const Icon(Icons.arrow_upward, size: 18),
                ),
                IconButton(
                  tooltip: l10n.moveDown,
                  onPressed: index == _tables.length - 1
                      ? null
                      : () => setState(() {
                          final moved = _tables.removeAt(index);
                          _tables.insert(index + 1, moved);
                        }),
                  icon: const Icon(Icons.arrow_downward, size: 18),
                ),
                IconButton(
                  tooltip: l10n.removeTable,
                  onPressed: _tables.length == 1
                      ? null
                      : () => setState(() => _tables.removeAt(index).dispose()),
                  icon: const Icon(Icons.delete_outline, size: 18),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                SizedBox(
                  width: 180,
                  child: DropdownButtonFormField<DiscountKind>(
                    key: ValueKey('quotation-table-discount-$index'),
                    initialValue: table.discountKind,
                    isExpanded: true,
                    decoration: InputDecoration(
                      labelText: l10n.tableDiscount,
                      border: const OutlineInputBorder(),
                      isDense: true,
                    ),
                    items: [
                      for (final kind in DiscountKind.values)
                        DropdownMenuItem(
                          value: kind,
                          child: Text(discountKindLabel(context, kind)),
                        ),
                    ],
                    onChanged: (value) => setState(() {
                      table.discountKind = value ?? DiscountKind.none;
                      _inputErrors.remove(table.discountValue);
                      if (table.discountKind == DiscountKind.none) {
                        table.discountValue.clear();
                      }
                    }),
                  ),
                ),
                const SizedBox(width: 8),
                SizedBox(
                  key: _inputKey(table.discountValue),
                  width: 160,
                  child: TextField(
                    key: ValueKey('quotation-table-discount-value-$index'),
                    controller: table.discountValue,
                    enabled: table.discountKind != DiscountKind.none,
                    keyboardType: const TextInputType.numberWithOptions(
                      decimal: true,
                    ),
                    decoration: InputDecoration(
                      errorText: _inputErrors[table.discountValue],
                      errorMaxLines: 5,
                      labelText: table.discountKind == DiscountKind.percent
                          ? l10n.discountPercentValue
                          : l10n.discountAmountValue,
                      border: const OutlineInputBorder(),
                      isDense: true,
                    ),
                    onChanged: (_) => setState(() {
                      _inputErrors.remove(table.discountValue);
                    }),
                  ),
                ),
                const SizedBox(width: 16),
                Text(
                  '${l10n.tableSubtotal}: '
                  '${formatAmount(table.gross.toString())}  •  '
                  '${l10n.netValue}: ${formatAmount(table.net.toString())}',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ],
            ),
            _tableColumnsRow(index, table, language),
            const Divider(height: 24),
            for (var lineIndex = 0; lineIndex < table.lines.length; lineIndex++)
              _lineRow(
                index,
                table,
                table.lines[lineIndex],
                lineIndex,
                language,
                items,
              ),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton.icon(
                onPressed: () => setState(() => table.lines.add(_QLineDraft())),
                icon: const Icon(Icons.add, size: 18),
                label: Text(l10n.addQuotationLine),
              ),
            ),
            const SizedBox(height: 8),
            _tableGridPreview(table, language),
          ],
        ),
      ),
    );
  }

  Widget _lineRow(
    int tableIndex,
    _QTableDraft table,
    _QLineDraft line,
    int index,
    String language,
    List<Json> items,
  ) {
    final l10n = context.l10n;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                flex: 3,
                child: Row(
                  children: [
                    Expanded(
                      // The catalogue is long, so the line's item is chosen in
                      // a search window ready to type in.
                      child: SearchPickerFormField(
                        key: ValueKey(
                          'quotation-item-${line.itemId ?? 'null'}',
                        ),
                        initialValue: line.itemId,
                        label: l10n.item,
                        hint: 'ابحث بالكود أو الاسم / search by code or name',
                        options: [
                          for (final item in items)
                            SearchPickerOption(
                              value: text(item, 'id'),
                              label:
                                  '${text(item, 'code')} — '
                                  '${text(item, 'nameEn')}',
                              subtitle: text(item, 'nameAr'),
                              searchText: text(item, 'barcode'),
                            ),
                        ],
                        onChanged: (value) {
                          setState(() {
                            line.itemId = value;
                            final item = items.firstWhere(
                              (row) => text(row, 'id') == value,
                              orElse: () => const {},
                            );
                            if (item.isNotEmpty) {
                              _applyItem(line, item, language);
                            }
                          });
                        },
                      ),
                    ),
                    IconButton(
                      tooltip: l10n.selectItem,
                      visualDensity: VisualDensity.compact,
                      icon: const Icon(Icons.search, size: 18),
                      onPressed: () async {
                        final picked = await showItemPicker(
                          context,
                          title: l10n.selectItem,
                        );
                        if (picked == null || !mounted) return;
                        setState(() {
                          line.itemId = text(picked, 'id');
                          _applyItem(line, picked, language);
                        });
                      },
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                key: _inputKey(line.description),
                flex: 3,
                child: TextField(
                  controller: line.description,
                  decoration: InputDecoration(
                    errorText: _inputErrors[line.description],
                    errorMaxLines: 3,
                    labelText: l10n.description,
                    border: const OutlineInputBorder(),
                    isDense: true,
                  ),
                  onChanged: (_) => setState(() {
                    _inputErrors.remove(line.description);
                  }),
                ),
              ),
              IconButton(
                tooltip: l10n.removeLine,
                onPressed: table.lines.length == 1
                    ? null
                    : () =>
                          setState(() => table.lines.removeAt(index).dispose()),
                icon: const Icon(Icons.delete_outline, size: 18),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Row(
            children: [
              _smallField(line.origin, l10n.countryOfOrigin, width: 140),
              const SizedBox(width: 8),
              _smallField(line.unit, l10n.unit, width: 90),
              const SizedBox(width: 8),
              _smallField(
                line.quantity,
                l10n.quantity,
                width: 100,
                numeric: true,
                fieldKey: ValueKey('quotation-qty-$tableIndex-$index'),
              ),
              const SizedBox(width: 8),
              _smallField(
                line.unitPrice,
                l10n.unitPrice,
                width: 130,
                numeric: true,
                fieldKey: ValueKey('quotation-price-$tableIndex-$index'),
              ),
              const SizedBox(width: 16),
              Text(
                '${l10n.lineTotal}: '
                '${formatAmount(line.lineTotal.toString())}',
                style: Theme.of(context).textTheme.bodyMedium,
              ),
            ],
          ),
          // حقول قيم أعمدة هذا الجدول التي عرّفها المستخدم.
          if (_customColumnsOf(table).isNotEmpty) ...[
            const SizedBox(height: 6),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              children: [
                for (final column in _customColumnsOf(table))
                  SizedBox(
                    width: 150,
                    child: TextField(
                      key: ValueKey(
                        'quotation-custom-${column.key}-$tableIndex-$index',
                      ),
                      controller: _customValueController(line, column.key),
                      keyboardType: column.numeric
                          ? const TextInputType.numberWithOptions(decimal: true)
                          : null,
                      decoration: InputDecoration(
                        labelText: _columnLabel(column, language),
                        border: const OutlineInputBorder(),
                        isDense: true,
                      ),
                      onChanged: (value) {
                        line.customValues[column.key] = value;
                        setState(() {});
                      },
                    ),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  /// الأعمدة الظاهرة التي عرّفها المستخدم داخل جدول بعينه.
  List<_QColumnDraft> _customColumnsOf(_QTableDraft table) =>
      table.columns.where((c) => c.visible && !c.isBuiltIn).toList();

  /// يعيد المتحكم في حقل قيمة العمود المخصص لسطر معين، ينشئه عند الحاجة.
  TextEditingController _customValueController(_QLineDraft line, String key) {
    final initial = line.customValues[key] ?? '';
    return line.customValueController(key, initial);
  }

  Widget _smallField(
    TextEditingController controller,
    String label, {
    required double width,
    bool numeric = false,
    Key? fieldKey,
  }) {
    return SizedBox(
      key: _inputKey(controller),
      width: width,
      child: TextField(
        key: fieldKey,
        controller: controller,
        textInputAction: TextInputAction.next,
        keyboardType: numeric
            ? const TextInputType.numberWithOptions(decimal: true)
            : null,
        decoration: InputDecoration(
          labelText: label,
          errorText: _inputErrors[controller],
          errorMaxLines: 8,
          border: const OutlineInputBorder(),
          isDense: true,
        ),
        onChanged: (_) => setState(() {
          _inputErrors.remove(controller);
        }),
      ),
    );
  }

  Widget _summary(BuildContext context) {
    final l10n = context.l10n;
    final document = _documentDiscount;
    final shares = allocateByWeight(_tableNets, document.amount);
    final gross = _tables.fold(Decimal.zero, (sum, table) => sum + table.gross);
    final tableDiscounts = _tables.fold(
      Decimal.zero,
      (sum, table) => sum + table.discount.amount,
    );
    final finalTotal = document.net;
    final theme = Theme.of(context);

    Widget row(List<String> cells, {bool strong = false, bool header = false}) {
      final style = header
          ? theme.textTheme.labelLarge
          : strong
          ? theme.textTheme.titleMedium
          : theme.textTheme.bodyMedium;
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(
          children: [
            for (var index = 0; index < cells.length; index++)
              Expanded(
                flex: index == 0 ? 3 : 2,
                child: Text(
                  cells[index],
                  textAlign: index == 0 ? TextAlign.start : TextAlign.end,
                  style: style,
                ),
              ),
          ],
        ),
      );
    }

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(l10n.quotationSummary, style: theme.textTheme.titleMedium),
            const SizedBox(height: 8),
            row([
              l10n.quotationTables,
              l10n.grossValue,
              l10n.tableDiscount,
              l10n.netValue,
            ], header: true),
            const Divider(height: 8),
            for (var index = 0; index < _tables.length; index++)
              row([
                '${index + 1}. ${_tables[index].title.text.trim().isEmpty ? l10n.tableTitle : _tables[index].title.text.trim()}',
                formatAmount(_tables[index].gross.toString()),
                formatAmount(_tables[index].discount.amount.toString()),
                formatAmount(_tables[index].net.toString()),
              ]),
            const Divider(),
            row([
              l10n.subtotalBeforeDiscount,
              '',
              '',
              formatAmount(gross.toString()),
            ]),
            row([
              l10n.totalDiscounts,
              '',
              '',
              formatAmount((tableDiscounts + document.amount).toString()),
            ]),
            if (document.amount > Decimal.zero)
              row([
                l10n.quotationDiscount,
                document.kind == DiscountKind.percent
                    ? '${l10n.discountPercent} ${document.percent}%'
                    : l10n.discountAmount,
                '',
                '− ${formatAmount(document.amount.toString())}',
              ]),
            const Divider(),
            row([
              l10n.finalTotal,
              '',
              '',
              formatAmount(finalTotal.toString()),
            ], strong: true),
            if (shares.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text(
                  l10n.discountBeforeTaxHint,
                  style: theme.textTheme.bodySmall,
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// The saved-terms manager. Deleting an entry only removes it from the picker:
/// every quotation keeps its own copy of the text it was issued with.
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
