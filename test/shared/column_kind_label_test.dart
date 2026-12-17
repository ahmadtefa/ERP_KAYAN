import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:erp_kayan/shared/l10n/column_kind_label.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

/// The two dialogs on the quotation editor show the same column kinds. They had
/// a copy of this mapping each; now they share it.
void main() {
  test('each kind maps to its own label and anything else reads as text', () async {
    final ar = await AppLocalizations.delegate.load(const Locale('ar'));

    expect(columnKindLabel(ar, 'number'), ar.columnTypeNumber);
    expect(columnKindLabel(ar, 'quantity'), ar.columnTypeQuantity);
    expect(columnKindLabel(ar, 'price'), ar.columnTypePrice);
    expect(columnKindLabel(ar, 'percent'), ar.columnTypePercent);
    expect(columnKindLabel(ar, 'text'), ar.columnTypeText);
    expect(columnKindLabel(ar, 'something-new'), ar.columnTypeText);
  });
}
