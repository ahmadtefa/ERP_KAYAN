import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/features/common/presentation/screens/module_scaffold.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// The page header on a narrow window, drawn with the same controls a list
/// screen puts in it: a search box, an export menu and a primary button.
///
/// The question these pictures answer is not "is it pretty" but "did the
/// controls stack on top of each other". Under 720 pixels the title takes the
/// first line and the controls share one horizontal line under it; the buttons
/// never sit one under another.
Future<void> _fonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    loader.addFont(Future.value(ByteData.sublistView(
        File('assets/fonts/IBMPlexSansArabic-$weight.ttf').readAsBytesSync())));
  }
  await loader.load();
  // The icons, so the picture shows the buttons a person sees rather than the
  // boxes a font-less test draws.
  var dir = File(Platform.resolvedExecutable).parent;
  while (dir.path != dir.parent.path) {
    final file = File(
        '${dir.path}/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (file.existsSync()) {
      await (FontLoader('MaterialIcons')
            ..addFont(Future.value(ByteData.sublistView(file.readAsBytesSync()))))
          .load();
      break;
    }
    dir = dir.parent;
  }
}

Widget _screen({required bool wide}) => ModuleScaffold(
      title: 'الأصناف',
      eyebrow: 'المخزون',
      subtitle: 'كل الأصناف وأرصدتها',
      trailing: Wrap(
        spacing: 12,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          SizedBox(
            width: wide ? 260 : 200,
            child: const TextField(
              decoration: InputDecoration(
                isDense: true,
                hintText: 'ابحث في الأصناف',
                prefixIcon: Icon(Icons.search, size: 18),
                border: OutlineInputBorder(),
              ),
            ),
          ),
          OutlinedButton.icon(
            onPressed: () {},
            icon: const Icon(Icons.ios_share, size: 18),
            label: const Text('تصدير'),
          ),
          FilledButton.icon(
            onPressed: () {},
            icon: const Icon(Icons.add, size: 18),
            label: const Text('صنف جديد'),
          ),
        ],
      ),
      body: const SizedBox.shrink(),
    );

void main() {
  for (final width in [700.0, 1000.0]) {
    testWidgets('header at ${width.toInt()}', (tester) async {
      await _fonts();
      tester.view.physicalSize = Size(width, 420);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final key = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(
          key: key,
          child: ProviderScope(
            child: MaterialApp(
              theme: AppTheme.light(),
              locale: const Locale('ar'),
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              supportedLocales: AppLocalizations.supportedLocales,
              home: _screen(wide: width >= 1000),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // The controls share one line: their tops agree, and no two of them sit
      // one above the other.
      final export = tester.getTopLeft(find.text('تصدير'));
      final create = tester.getTopLeft(find.text('صنف جديد'));
      expect((export.dy - create.dy).abs(), lessThan(8));
      expect(tester.takeException(), isNull);

      final boundary =
          key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      await tester.runAsync(() async {
        final image = await boundary.toImage();
        final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
        await screenshotFile('header-${width.toInt()}.png')
            .writeAsBytes(bytes!.buffer.asUint8List());
        image.dispose();
      });
    });
  }
}
