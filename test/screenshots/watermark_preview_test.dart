import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/settings/presentation/providers/appearance_provider.dart';
import 'package:erp_kayan/features/settings/presentation/providers/company_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../widget/test_harness.dart';
import 'screenshot_fixtures.dart';

/// Previews of the MROWA emblem as a faint watermark behind the screens.
///
/// Ahmed asked for the logo as a light watermark in the background and said he
/// wants to see it before it is built into the program. This test draws it on
/// top of the real shell at three strengths and writes one picture each, so the
/// choice is made from pixels and nothing in the program changes until it is
/// chosen.
///
/// Run with the path to write to:
///   KAYAN_WATERMARK_DIR=/downloads/watermark flutter test \
///     test/screenshots/watermark_preview_test.dart
const _emblem = 'assets/branding/almarwa-emblem.png';

final _frame = GlobalKey();

Future<void> _loadFonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    final bytes = await File('assets/fonts/IBMPlexSansArabic-$weight.ttf').readAsBytes();
    loader.addFont(Future.value(ByteData.sublistView(bytes)));
  }
  await loader.load();
  // The icons are part of what a person sees on these screens; a preview with
  // empty squares where the icons are is not a preview of the program.
  final roots = <String>{
    ?Platform.environment['FLUTTER_ROOT'],
    for (final part in (Platform.environment['PATH'] ?? '').split(':'))
      if (part.isNotEmpty) File(part).parent.path,
  };
  for (final root in roots) {
    final candidate = File('$root/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (candidate.existsSync()) {
      final icons = FontLoader('MaterialIcons')
        ..addFont(Future.value(ByteData.sublistView(await candidate.readAsBytes())));
      await icons.load();
      break;
    }
  }
}

/// The emblem, decoded once: an image widget in a test draws nothing until its
/// bytes are decoded, and a preview that silently lost the logo would be worse
/// than no preview.
Future<ui.Image> _decodeEmblem() async {
  final bytes = await File(_emblem).readAsBytes();
  final codec = await ui.instantiateImageCodec(bytes);
  final frame = await codec.getNextFrame();
  return frame.image;
}

class _ShellApi extends ApiClient {
  _ShellApi()
      : super(AppConfig.forLocalServer('http://watermark.invalid/api/v1'), FakeTokenStore());

  @override
  Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query}) async => const {};

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async => const {};
}

/// One watermark treatment: how strong, how big, and where.
class _Watermark {
  const _Watermark(this.name, this.opacity, this.width, this.alignment, {this.repeat = 1});

  final String name;
  final double opacity;
  final double width;
  final Alignment alignment;
  final int repeat;
}

const _variants = <_Watermark>[
  // A single large emblem in the middle of the work area, the way a letterhead
  // sits behind a page.
  _Watermark('a-centre-5pct', 0.05, 560, Alignment.center),
  // The same emblem, fainter, so it never competes with a table's numbers.
  _Watermark('b-centre-3pct', 0.03, 700, Alignment.center),
  // Repeating small marks, like bank paper, for a shop that prints its screens.
  _Watermark('c-tile-2pct', 0.02, 260, Alignment.center, repeat: 6),
  // Out of the way: one mark in the bottom corner, slightly stronger.
  _Watermark('d-corner-6pct', 0.06, 300, Alignment.bottomLeft),
];

Future<void> _pump(WidgetTester tester, _Watermark variant, ui.Image emblem) async {
  tester.view.physicalSize = const Size(1440, 900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final router = GoRouter(
    initialLocation: AppRoutes.dashboard,
    routes: [
      GoRoute(
        path: AppRoutes.dashboard,
        builder: (context, state) => ErpShell(
          currentPath: AppRoutes.dashboard,
          child: _Watermarked(variant: variant, emblem: emblem),
        ),
      ),
    ],
  );
  addTearDown(router.dispose);

  await tester.pumpWidget(
    RepaintBoundary(
      key: _frame,
      child: ProviderScope(
        overrides: [
          appearanceProvider.overrideWith(_FixedAppearance.new),
          tokenStoreProvider.overrideWithValue(FakeTokenStore()),
          authRepositoryProvider.overrideWithValue(FakeAuthRepository()),
          apiClientProvider.overrideWithValue(_ShellApi()),
          currentUserProvider.overrideWithValue(screenshotAdmin),
          chartOfAccountsProvider.overrideWith(FakeChartOfAccountsController.new),
          companyProfileProvider.overrideWith(FakeCompanyProfileController.new),
          branchesProvider.overrideWith(FakeBranchesController.new),
        ],
        child: MaterialApp.router(
          debugShowCheckedModeBanner: false,
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          theme: AppTheme.light(),
          routerConfig: router,
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

class _FixedAppearance extends AppearanceController {
  @override
  Future<Appearance> build() async => const Appearance(topNavigation: false);
}

/// The work area with the emblem behind it: a plain dashboard stand-in drawn in
/// the same colours the real screens use, so the preview shows the contrast a
/// person would actually see.
class _Watermarked extends StatelessWidget {
  const _Watermarked({required this.variant, required this.emblem});

  final _Watermark variant;
  final ui.Image emblem;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final marks = <Widget>[
      Align(
        alignment: variant.alignment,
        child: Opacity(
          opacity: variant.opacity,
          child: RawImage(image: emblem, width: variant.width),
        ),
      ),
    ];
    if (variant.repeat > 1) {
      marks
        ..clear()
        ..add(
          Wrap(
            alignment: WrapAlignment.center,
            runAlignment: WrapAlignment.center,
            spacing: 40,
            runSpacing: 40,
            children: [
              for (var i = 0; i < variant.repeat; i++)
                Opacity(opacity: variant.opacity, child: RawImage(image: emblem, width: variant.width)),
            ],
          ),
        );
    }
    return Stack(
      children: [
        Positioned.fill(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('لوحة التحكم', style: theme.textTheme.headlineSmall),
                const SizedBox(height: 16),
                Row(
                  children: [
                    for (final figure in const [
                      ('المبيعات اليوم', '12,450.00'),
                      ('المشتريات اليوم', '8,300.00'),
                      ('النقدية', '46,120.00'),
                      ('أصناف تحت الحد', '7'),
                    ])
                      Expanded(
                        child: Card(
                          child: Padding(
                            padding: const EdgeInsets.all(16),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(figure.$1, style: theme.textTheme.labelLarge),
                                const SizedBox(height: 8),
                                Text(figure.$2, style: theme.textTheme.headlineSmall),
                              ],
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
                const SizedBox(height: 16),
                Expanded(
                  child: Card(
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text('آخر الحركات', style: theme.textTheme.titleMedium),
                          const SizedBox(height: 12),
                          for (final row in const [
                            ('INV-00124', 'شركة النور للتجارة', '1,250.00'),
                            ('INV-00125', 'دلتا للهندسة', '640.00'),
                            ('PUR-00088', 'مورد الأسمدة', '3,900.00'),
                            ('INV-00126', 'محمد عبد الله', '215.00'),
                          ])
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: 6),
                              child: Row(
                                children: [
                                  Expanded(child: Text(row.$1)),
                                  Expanded(child: Text(row.$2)),
                                  Text(row.$3),
                                ],
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
        // The marks sit above the content, which is what a watermark printed
        // on the page does: it never hides a number, it is simply there.
        Positioned.fill(child: IgnorePointer(child: Center(child: Column(mainAxisSize: MainAxisSize.min, children: marks)))),
      ],
    );
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(_loadFonts);

  testWidgets('the emblem as a watermark, at four strengths', (tester) async {
    final dir = Platform.environment['KAYAN_WATERMARK_DIR'];
    if (dir == null) return;
    Directory(dir).createSync(recursive: true);
    final emblem = (await tester.runAsync(_decodeEmblem))!;
    for (final variant in _variants) {
      await _pump(tester, variant, emblem);
      await tester.runAsync(() async {
        final boundary = _frame.currentContext!.findRenderObject()! as RenderRepaintBoundary;
        final image = await boundary.toImage();
        final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
        File('$dir/${variant.name}.png').writeAsBytesSync(bytes!.buffer.asUint8List());
      });
    }
  });
}
