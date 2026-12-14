import 'dart:io';

import 'package:erp_kayan/core/error/app_error_text.dart';
import 'package:flutter_test/flutter_test.dart';

/// The backend files whose refusals reach the error dialog on the document
/// screens: sales and purchase invoices, stock documents and cash vouchers.
///
/// A refusal code with no reviewed sentence is exactly what hands the person
/// the catch-all "the submitted data is not valid" line with no field, no
/// reason and no way forward, so every code the server can refuse with on
/// these paths must be worded here.
const List<String> _refusingFiles = [
  'backend/src/modules/sales/sales-invoices.service.ts',
  'backend/src/modules/sales/customer-credit.service.ts',
  'backend/src/modules/purchases/purchase-invoices.service.ts',
  'backend/src/modules/inventory/stock-documents.service.ts',
  'backend/src/modules/inventory/batches.service.ts',
  'backend/src/modules/inventory/cost-adjustments.service.ts',
  'backend/src/common/warehouse/warehouse.service.ts',
  'backend/src/common/warehouse/warehouse-access.ts',
  'backend/src/modules/cash/cash-vouchers.service.ts',
  'backend/src/modules/cash/invoice-cash-settlement.ts',
];

/// Codes that look like refusals but never reach the dialog. Each needs a
/// reason, so the next person knows it was a decision and not an oversight.
const Map<String, String> _notDialogRefusals = {
  'PURCHASE_BACKDATED':
      'Returned as a warning object beside a successful posting, not thrown, '
      'so the purchase screen shows it in its own place.',
};

void main() {
  test('every refusal code on the document paths has a reviewed sentence', () {
    final pattern = RegExp(r"code: '([A-Z0-9_]{3,64})'");
    final missing = <String, Set<String>>{};
    var seen = 0;

    for (final path in _refusingFiles) {
      final file = File(path);
      expect(file.existsSync(), isTrue, reason: '$path is missing');
      for (final match in pattern.allMatches(file.readAsStringSync())) {
        final code = match.group(1)!;
        seen++;
        if (_notDialogRefusals.containsKey(code)) continue;
        if (!hasRefusalSentence(code)) {
          missing.putIfAbsent(code, () => <String>{}).add(path);
        }
      }
    }

    expect(seen, greaterThan(200), reason: 'the scan found almost no codes; the paths or the pattern are wrong');
    expect(
      missing,
      isEmpty,
      reason:
          'These refusal codes have no reviewed sentence, so the person gets the catch-all dialog instead: $missing',
    );
  });

  test('a code the app knows is worded, an unknown one is not', () {
    expect(hasRefusalSentence('SALES_ZERO_COST_ITEM'), isTrue);
    expect(hasRefusalSentence('SALES_POST_BRANCH_STOCK'), isTrue);
    expect(hasRefusalSentence('VOUCHER_SELF_APPROVAL'), isTrue);
    expect(hasRefusalSentence('NO_SUCH_REFUSAL_CODE_AT_ALL'), isFalse);
  });
}
