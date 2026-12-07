import 'dart:convert';

import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/shared/widgets/authorized_company_logo.dart';
import 'package:erp_kayan/shared/widgets/company_brand_mark.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

/// The company's own mark, and the emblem when there is none.
///
/// The bug these cover: the server stored and served the logo, the client even
/// refreshed the branding after an upload, and no screen ever asked for it -
/// so a company that chose a logo still saw the built-in emblem.
void main() {
  final mark = base64Decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARwzEcQCukw/x0F8jngAAAABJRU5ErkJggg==',
  );

  Future<void> pumpMark(
    WidgetTester tester, {
    Map<String, dynamic>? branding,
    Widget fallback = const Text('emblem'),
  }) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          companyBrandingProvider.overrideWith((ref) async => branding),
          if (branding != null)
            companyLogoBytesProvider.overrideWith((ref, key) async => mark),
        ],
        child: MaterialApp(
          home: Scaffold(
            body: Center(
              child: CompanyBrandMark(height: 48, fallback: fallback),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('draws the company mark when the branding carries one', (tester) async {
    await pumpMark(tester, branding: const {
      'nameAr': 'شركة النور للتجارة',
      'logoUrl': '/companies/logo?v=1',
    });

    final image = tester.widget<Image>(find.byType(Image));
    expect((image.image as MemoryImage).bytes, mark);
    expect(find.text('emblem'), findsNothing);
  });

  testWidgets('draws the fallback when no logo is saved', (tester) async {
    await pumpMark(tester, branding: const {
      'nameAr': 'شركة النور للتجارة',
      'logoUrl': null,
    });

    expect(find.byType(Image), findsNothing);
    expect(find.text('emblem'), findsOneWidget);
  });

  testWidgets('draws the fallback when the branding cannot be read', (tester) async {
    await pumpMark(tester);

    expect(find.byType(Image), findsNothing);
    expect(find.text('emblem'), findsOneWidget);
  });

  testWidgets('the company name comes from the server, with the shipped name as fallback', (tester) async {
    late String name;
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          companyBrandingProvider.overrideWith((ref) async => const {
            'nameAr': 'شركة النور للتجارة',
            'nameEn': 'Noor Trading',
          }),
        ],
        child: Consumer(
          builder: (context, ref, _) {
            name = companyBrandName(ref, fallback: 'المروه', arabic: true);
            return const SizedBox.shrink();
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(name, 'شركة النور للتجارة');
  });
}
