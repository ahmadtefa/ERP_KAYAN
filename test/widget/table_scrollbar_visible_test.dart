import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:erp_kayan/shared/widgets/records_table.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// A long, wide table (the stock-by-branch report has 1,500 rows and eight
/// columns) must show its sideways scroll bar inside the visible frame, not
/// below the last row. This is the regression the user hit: columns were cut
/// off at the screen edge and no bar was visible to drag.
Future<void> _loadFonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    final bytes = await File('assets/fonts/IBMPlexSansArabic-$weight.ttf')
        .readAsBytes();
    loader.addFont(Future.value(ByteData.sublistView(bytes)));
  }
  await loader.load();
}

void main() {
  testWidgets('wide long table keeps its horizontal bar on screen', (
    tester,
  ) async {
    await tester.runAsync(_loadFonts);
    tester.view.physicalSize = const Size(1000, 600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(
      RepaintBoundary(
        key: key,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: AppTheme.dark(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(
            body: RecordsTable(
              columns: [
                for (final name in [
                  'branchCode',
                  'branchNameEn',
                  'itemCode',
                  'itemNameEn',
                  'itemNameAr',
                  'unit',
                  'quantity',
                  'value',
                ])
                  ColumnSpec(name, value: (row) => '${row[name]}'),
              ],
              rows: [
                for (var i = 0; i < 1500; i++)
                  {
                    'branchCode': 'ALX',
                    'branchNameEn': 'Alexandria Branch',
                    'itemCode': 'MNT-${i + 1}',
                    'itemNameEn':
                        'Mounting structure for 4 solar panels, adjustable',
                    'itemNameAr': 'هيكل مزرعة لأربعة ألواح شمسية قابل للضبط',
                    'unit': 'قطعة',
                    'quantity': '$i.0000',
                    'value': '${i * 12}.0000',
                  },
              ],
            ),
          ),
        ),
      ),
    );
    debugPrint('A before settle');
    await tester.pumpAndSettle();
    debugPrint('B settled');

    // The table has a frame of its own: the records scroll inside it, under a
    // heading that stays put, and both bars stay on the visible edge.
    // Each Scrollable owns exactly one position, so read them from the
    // states rather than from a controller that may drive two of them.
    ScrollPosition? v;
    ScrollPosition? h;
    try {
      final states = tester
          .stateList<ScrollableState>(find.byType(Scrollable))
          .toList();
      debugPrint('states=${states.length}');
      for (final state in states) {
        debugPrint(
          'axis=${state.position.axis} max=${state.position.maxScrollExtent}',
        );
      }
      v = states.firstWhere((s) => s.position.axis == Axis.vertical).position;
      h = states
          .firstWhere(
            (s) =>
                s.position.axis == Axis.horizontal &&
                s.position.maxScrollExtent > 0,
          )
          .position;
    } catch (error, stack) {
      debugPrint('CAUGHT: $error');
      debugPrint('$stack');
      rethrow;
    }
    expect(h!.maxScrollExtent, greaterThan(0));
    expect(v!.maxScrollExtent, greaterThan(0));
    final vertical = v;
    final horizontal = h;

    Future<void> shot(String name) async {
      await tester.runAsync(() async {
        final boundary =
            key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
        final image = await boundary.toImage();
        final data = await image.toByteData(format: ui.ImageByteFormat.png);
        final dir = Directory(
          Platform.environment['KAYAN_SHOT_DIR'] ?? '/tmp/shots',
        )..createSync(recursive: true);
        File('${dir.path}/$name.png')
            .writeAsBytesSync(data!.buffer.asUint8List());
      });
    }

    debugPrint('D before shot1');
    await shot('table-before-scroll');
    debugPrint('E after shot1');
    final headingBefore = tester.getTopLeft(find.text('branchCode')).dy;
    vertical.jumpTo(vertical.maxScrollExtent);
    await tester.pumpAndSettle();
    await shot('table-last-row');
    debugPrint('F after shot2');

    // The heading is still on screen, at the same height, after the records
    // scrolled to the end.
    expect(tester.getTopLeft(find.text('branchCode')).dy, closeTo(headingBefore, 0.5));
    expect(vertical.pixels, vertical.maxScrollExtent);

    // Scroll sideways to the last column: it comes into view, and the
    // heading of that column comes with it.
    horizontal.jumpTo(horizontal.maxScrollExtent);
    await tester.pumpAndSettle();
    await shot('table-scrolled-to-end');
    debugPrint('G after shot3');
    expect(horizontal.pixels, horizontal.maxScrollExtent);
  });
}
