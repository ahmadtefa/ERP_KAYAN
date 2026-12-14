import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/platform/picked_file.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../data/company_data_source.dart';

final companyDataSourceProvider = Provider<CompanyDataSource>(
  (ref) => CompanyDataSource(ref.watch(apiClientProvider)),
);

/// The company profile: names, code, contact details, logo flag.
class CompanyProfileController extends AsyncNotifier<Map<String, dynamic>> {
  @override
  Future<Map<String, dynamic>> build() {
    final user = ref.watch(currentUserProvider);
    if (user == null) return Future.value(const <String, dynamic>{});
    return ref.read(companyDataSourceProvider).fetchProfile();
  }

  Future<void> refresh() async {
    state = const AsyncValue.loading();
    state = await AsyncValue.guard(
      () => ref.read(companyDataSourceProvider).fetchProfile(),
    );
  }

  /// The side bar, the sign-in header and every other place that draws who
  /// this program belongs to read the branding snapshot, not this profile.
  /// That snapshot is fetched once and kept, so a saved name or logo stays
  /// invisible everywhere else until the program is restarted - which is
  /// exactly what a person reads as "the logo I chose never appears". Every
  /// write that changes the identity refreshes it here, once, for all callers.
  void _refreshBranding() {
    ref.invalidate(companyBrandingProvider);
  }

  /// Returns the original failure, or null on success.
  Future<Object?> updateProfile(Map<String, dynamic> patch) async {
    try {
      final updated = await ref
          .read(companyDataSourceProvider)
          .updateProfile(patch);
      state = AsyncValue.data(updated);
      _refreshBranding();
      return null;
    } catch (error) {
      return error;
    }
  }

  Future<Object?> uploadLogo(PickedFile file) async {
    try {
      await ref.read(companyDataSourceProvider).uploadLogo(file);
      await refresh();
      _refreshBranding();
      return null;
    } catch (error) {
      return error;
    }
  }

  Future<Object?> removeLogo() async {
    try {
      await ref.read(companyDataSourceProvider).removeLogo();
      await refresh();
      _refreshBranding();
      return null;
    } catch (error) {
      return error;
    }
  }
}

final companyProfileProvider =
    AsyncNotifierProvider<CompanyProfileController, Map<String, dynamic>>(
      CompanyProfileController.new,
    );

/// The units: the headquarters and every branch.
class BranchesController extends AsyncNotifier<List<Map<String, dynamic>>> {
  @override
  Future<List<Map<String, dynamic>>> build() {
    final user = ref.watch(currentUserProvider);
    if (user == null) return Future.value(const <Map<String, dynamic>>[]);
    return ref.read(companyDataSourceProvider).fetchBranches();
  }

  Future<void> refresh() async {
    state = const AsyncValue.loading();
    state = await AsyncValue.guard(
      () => ref.read(companyDataSourceProvider).fetchBranches(),
    );
  }

  Future<Object?> create(Map<String, dynamic> body) =>
      _mutate(() => ref.read(companyDataSourceProvider).createBranch(body));

  Future<Object?> updateBranch(String id, Map<String, dynamic> body) =>
      _mutate(() => ref.read(companyDataSourceProvider).updateBranch(id, body));

  Future<Object?> remove(String id) => _mutate(() async {
    await ref.read(companyDataSourceProvider).deleteBranch(id);
    return <String, dynamic>{};
  });

  Future<Object?> _mutate(
    Future<Map<String, dynamic>> Function() action,
  ) async {
    try {
      await action();
      ref.invalidateSelf();
      return null;
    } catch (error) {
      return error;
    }
  }
}

final branchesProvider =
    AsyncNotifierProvider<BranchesController, List<Map<String, dynamic>>>(
      BranchesController.new,
    );
