import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/error/failure.dart';
import '../../../core/json/json_utils.dart';
import '../../auth/presentation/providers/auth_providers.dart';

/// The branch chosen on the reports screen; null means "all my branches".
class ReportBranchController extends Notifier<String?> {
  @override
  String? build() {
    // A different person (or company) signing in starts again on the default.
    ref.watch(currentUserProvider.select((u) => u?.id));
    return null;
  }
  void choose(String? id) => state = id;
}

final reportBranchProvider = NotifierProvider<ReportBranchController, String?>(
  ReportBranchController.new,
);

/// The customer a report dive is narrowed to: pressing a customer on the
/// customer-profit report opens that customer's invoices on the sales report.
/// Held apart from the report itself so the sales tab can be opened directly
/// with nothing chosen.
class ReportCustomerFilter {
  const ReportCustomerFilter({
    this.id,
    this.name,
    this.documents,
    this.revenue,
  });
  final String? id;
  final String? name;
  /// What the profit report said about this customer: how many documents it
  /// counted and the revenue it reached after discounts and returns. The
  /// sales list shows invoices with their own totals, which include tax, so
  /// the two figures can only be read together if both are on the screen.
  final int? documents;
  final String? revenue;
}

class ReportCustomerController extends Notifier<ReportCustomerFilter> {
  @override
  ReportCustomerFilter build() {
    // A different person signing in starts again with no customer chosen.
    ref.watch(currentUserProvider.select((u) => u?.id));
    return const ReportCustomerFilter();
  }

  void choose(
    String id,
    String name, {
    int? documents,
    String? revenue,
  }) => state = ReportCustomerFilter(
    id: id,
    name: name,
    documents: documents,
    revenue: revenue,
  );
  void clear() => state = const ReportCustomerFilter();
}

final reportCustomerProvider =
    NotifierProvider<ReportCustomerController, ReportCustomerFilter>(
      ReportCustomerController.new,
    );

/// Cached by endpoint and filters. Financial mutations invalidate the whole
/// family, including previously visited reports that are not currently visible.
final reportProvider = FutureProvider.family<Json, String>((ref, path) async {
  // A cached report belongs to a principal, never merely an endpoint.
  if (ref.watch(currentUserProvider) == null) return <String, dynamic>{};
  final branch = ref.watch(reportBranchProvider);
  final scoped = branch == null || branch.isEmpty || path.contains('branchId=')
      ? path
      : '$path${path.contains('?') ? '&' : '?'}branchId=${Uri.encodeQueryComponent(branch)}';
  final api = ref.read(apiClientProvider);
  try {
    return await api.getObject(scoped);
  } on PermissionFailure catch (e) {
    // A person with several branches must name one. Rather than show an
    // error, open the report on their own first branch; the picker above
    // the tabs changes it.
    final own = ref.read(currentUserProvider)?.branchId;
    if (e.code == 'REPORT_SELECT_BRANCH' && own != null && own.isNotEmpty) {
      final sep = path.contains('?') ? '&' : '?';
      return api.getObject('$path${sep}branchId=${Uri.encodeQueryComponent(own)}');
    }
    rethrow;
  }
});
