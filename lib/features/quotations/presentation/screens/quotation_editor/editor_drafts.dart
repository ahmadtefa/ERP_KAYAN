part of '../quotation_editor_screen.dart';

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
