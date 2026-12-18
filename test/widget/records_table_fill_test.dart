import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/shared/widgets/records_table.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

/// The shared table fills the screen when it fits and scrolls when it does not.
///
/// Both halves matter: a catalogue that stops at 900 pixels on a 1366 screen
/// leaves a band of empty surface beside it, and a table squeezed below its
/// columns cuts headings and values. The choice is made from the width that is
/// actually available, so no screen has to set anything.
class _Row {
  const _Row(this.code, this.name);
  final String code;
  final String name;
}

Future<void> _pumpTable(
  WidgetTester tester, {
  required Size size,
  required List<ColumnSpec> columns,
  List<_Row> rows = const [_Row('SCN-0001', 'أسمنت بورتلاندي')],
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final json = [
    for (final row in rows) {'code': row.code, 'name': row.name},
  ];

  await tester.pumpWidget(
    MaterialApp(
      theme: AppTheme.light(),
      home: Scaffold(
        body: RecordsTable(
          rows: json,
          columns: columns,
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

/// The widest word in a heading, measured the way the table measures it.
double _widestWord(String label, TextStyle style) {
  var widest = 0.0;
  for (final word in label.split(' ')) {
    final painter = TextPainter(
      text: TextSpan(text: word, style: style),
      maxLines: 1,
      textDirection: TextDirection.rtl,
    )..layout();
    if (painter.width > widest) widest = painter.width;
  }
  return widest;
}

void main() {
  testWidgets('on a desk screen the table reaches the edge, with no empty band',
      (tester) async {
    await _pumpTable(
      tester,
      size: const Size(1366, 768),
      columns: [
        ColumnSpec('الرمز', value: (row) => '${row['code']}'),
        ColumnSpec('الاسم', value: (row) => '${row['name']}'),
        ColumnSpec('الوحدة', value: (row) => 'كرتونة'),
        ColumnSpec('الحالة', value: (row) => 'نشط'),
      ],
    );

    final table = tester.getSize(find.byType(DataTable));
    // The frame keeps 16 pixels for its own bar; everything else is the table.
    expect(table.width, greaterThan(1366 - 40));
  });

  testWidgets('a narrow screen with many columns keeps its width and scrolls',
      (tester) async {
    await _pumpTable(
      tester,
      size: const Size(900, 700),
      columns: [
        for (final label in [
          'الرمز',
          'الاسم العربي',
          'الاسم الإنجليزي',
          'الوحدة',
          'سعر البيع',
          'سعر الشراء',
          'الكمية',
          'المخزن',
          'الحالة',
          'آخر حركة',
          'المورد',
          'إجراءات',
        ])
          ColumnSpec(label, value: (row) => 'قيمة $label'),
      ],
    );

    final table = tester.getSize(find.byType(DataTable));
    // Wider than the screen it sits in: the person scrolls sideways, which is
    // the honest answer instead of cutting the columns.
    expect(table.width, greaterThan(900));

    final scrollables = tester.widgetList<SingleChildScrollView>(
      find.byType(SingleChildScrollView),
    );
    expect(
      scrollables.any((view) => view.scrollDirection == Axis.horizontal),
      isTrue,
    );
  });

  testWidgets('no heading loses a letter: every column fits its longest word',
      (tester) async {
    const headings = ['الرمز', 'حد الائتمان', 'الرصيد', 'سعر البيع', 'الحالة'];
    await _pumpTable(
      tester,
      size: const Size(1366, 768),
      columns: [
        for (final label in headings)
          ColumnSpec(label, value: (row) => 'قيمة'),
      ],
    );

    final style = AppTheme.light().textTheme.labelSmall!.copyWith(
      fontWeight: FontWeight.w700,
      letterSpacing: 0.4,
    );
    for (final label in headings) {
      final paragraph = tester.renderObject<RenderParagraph>(find.text(label));
      // A column narrower than its longest word cuts the word instead of
      // wrapping it - "حد الائتمان" came out as "حد الائتمن".
      expect(
        paragraph.size.width,
        greaterThanOrEqualTo(_widestWord(label, style)),
        reason: 'column for "$label" is narrower than its longest word',
      );
    }
  });

  testWidgets('the same table fills again as soon as the screen is wide enough',
      (tester) async {
    const columns = [
      ColumnSpec('الرمز', value: _code),
      ColumnSpec('الاسم', value: _name),
    ];

    await _pumpTable(tester, size: const Size(700, 600), columns: columns);
    // Below the card breakpoint the table is a list of cards, not a table.
    expect(find.byType(DataTable), findsNothing);
    expect(find.text('SCN-0001'), findsOneWidget);

    await _pumpTable(tester, size: const Size(1366, 768), columns: columns);
    expect(find.byType(DataTable), findsOneWidget);
    expect(tester.getSize(find.byType(DataTable)).width, greaterThan(1366 - 40));
  });
}

String _code(Map<String, dynamic> row) => '${row['code']}';
String _name(Map<String, dynamic> row) => '${row['name']}';
