import 'package:erp_kayan/shared/widgets/company_logo.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

/// The company mark in the corner of the program.
///
/// When there is no mark the program still has to show something that belongs
/// there: an empty box reads as a broken screen, and a shop with no logo is the
/// normal case on the first day.
void main() {
  Future<void> pumpLogo(WidgetTester tester, String? url) {
    return tester.pumpWidget(
      ProviderScope(
        child: MaterialApp(
          home: Scaffold(body: CompanyLogo(url: url, size: 42)),
        ),
      ),
    );
  }

  testWidgets('shows the mark that belongs there when no logo was set',
      (tester) async {
    await pumpLogo(tester, null);

    expect(find.byIcon(Icons.account_balance), findsOneWidget);
  });

  testWidgets('treats an empty address as no logo', (tester) async {
    await pumpLogo(tester, '');

    expect(find.byIcon(Icons.account_balance), findsOneWidget);
  });

  testWidgets('uses the size it was given', (tester) async {
    await pumpLogo(tester, null);

    final icon = tester.widget<Icon>(find.byIcon(Icons.account_balance));
    expect(icon.size, 42);
  });
}
