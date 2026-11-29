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
