import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/json/json_utils.dart';
import '../../../reports/presentation/report_providers.dart';

/// The four states the specification names, in its own order.
const customerClassCodes = <String>[
  'REGULAR',
  'OVERDUE',
  'DORMANT',
  'UNCLASSIFIED',
];

String customerClassLabel(String code, bool arabic) => switch (code) {
      'REGULAR' => arabic ? 'منتظم' : 'Regular',
      'OVERDUE' => arabic ? 'متأخر' : 'Overdue',
      'DORMANT' => arabic ? 'وقف عن الشراء' : 'Dormant',
      _ => arabic ? 'من غير تصنيف' : 'Unclassified',
    };

/// Every customer's state, with the numbers behind it.
///
/// The server works the classification out from the invoices and balances the
/// company already holds; the screens only read it. A person without the
/// report permission gets nothing here and sees no classification at all,
/// rather than a guess made in the client.
class CustomerClassification {
  const CustomerClassification({
    required this.asOf,
    required this.overdueDays,
    required this.dormantDays,
    required this.showReason,
    required this.byCustomer,
    required this.counts,
  });

  final String asOf;
  final int overdueDays;
  final int dormantDays;
  final bool showReason;
  final Map<String, Json> byCustomer;
  final Map<String, int> counts;

  bool get isEmpty => byCustomer.isEmpty;

  String classOf(String customerId) =>
      text(byCustomer[customerId] ?? const <String, dynamic>{}, 'classification');

  int daysOverdueOf(String customerId) =>
      asNum((byCustomer[customerId] ?? const <String, dynamic>{})['daysOverdue'])
          ?.toInt() ??
      0;

  String reasonOf(String customerId, bool arabic) => text(
        byCustomer[customerId] ?? const <String, dynamic>{},
        arabic ? 'reasonAr' : 'reasonEn',
      );
}

final customerClassificationProvider = FutureProvider<CustomerClassification>(
  // A person without the report permission is the normal case here, not a
  // fault to hammer the server about: one refusal is the answer, and the
  // screens already show no classification when it comes back empty. Without
  // this the refused read keeps a retry timer alive after the screen closes.
  retry: (retryCount, error) => null,
  (ref) async {
  final data =
      await ref.watch(reportProvider('/reports/customer-classification').future);
  final byCustomer = <String, Json>{};
  for (final row in listOf(data['rows'])) {
    final id = text(row, 'customerId');
    if (id.isNotEmpty) byCustomer[id] = row;
  }
  final rawCounts = data['counts'];
  final counts = <String, int>{};
  for (final code in customerClassCodes) {
    counts[code] =
        (rawCounts is Map ? asNum(rawCounts[code])?.toInt() : null) ?? 0;
  }
  return CustomerClassification(
    asOf: text(data, 'asOf'),
    overdueDays: asNum(data['overdueDays'])?.toInt() ?? 30,
    dormantDays: asNum(data['dormantDays'])?.toInt() ?? 90,
    showReason: flag(data, 'showReason', fallback: true),
    byCustomer: byCustomer,
    counts: counts,
  );
});
