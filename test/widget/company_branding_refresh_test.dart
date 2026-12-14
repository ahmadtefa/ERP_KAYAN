import 'dart:typed_data';

import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/core/platform/picked_file.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/settings/data/company_data_source.dart';
import 'package:erp_kayan/features/settings/presentation/providers/company_providers.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// A company that saves a logo must see it everywhere at once, not after the
/// next restart.
///
/// The side bar and the sign-in header draw the branding snapshot, which is
/// fetched once and kept. The profile screen draws the profile. Saving a logo
/// refreshed only the profile, so the mark appeared in the card and stayed
/// invisible in the menu - which reads as "the logo I chose never appears".
class _CountingApi extends ApiClient {
  _CountingApi()
    : super(AppConfig.forLocalServer('http://branding.invalid/api/v1'), FakeTokenStore());

  int brandingFetches = 0;

  @override
  Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query}) async {
    if (path.contains('branding')) {
      brandingFetches += 1;
      return {'nameAr': 'كيان', 'nameEn': 'KAYAN', 'logoUrl': '/companies/logo/c1'};
    }
    return {'ok': true};
  }
}

class _CompanySource extends CompanyDataSource {
  _CompanySource(super.client);

  @override
  Future<Map<String, dynamic>> fetchProfile() async => {
    'id': 'c1',
    'code': 'KIS',
    'nameAr': 'كيان',
    'nameEn': 'KAYAN',
    'hasLogo': true,
  };

  @override
  Future<Map<String, dynamic>> uploadLogo(PickedFile file) async => fetchProfile();

  @override
  Future<void> removeLogo() async {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('saving a logo refreshes the branding the menu draws', () async {
    final api = _CountingApi();
    final container = ProviderContainer(overrides: [
      currentUserProvider.overrideWithValue(fullAccessTestUser),
      apiClientProvider.overrideWithValue(api),
      companyDataSourceProvider.overrideWith((ref) => _CompanySource(api)),
    ]);
    addTearDown(container.dispose);

    await container.read(companyBrandingProvider.future);
    expect(api.brandingFetches, 1);

    final error = await container.read(companyProfileProvider.notifier).uploadLogo(
          PickedFile(name: 'logo.png', bytes: Uint8List.fromList([1, 2, 3]), mimeType: 'image/png'),
        );
    expect(error, isNull);

    await container.read(companyBrandingProvider.future);
    expect(api.brandingFetches, 2, reason: 'the menu must read the new mark, not the one from before the upload');
  });
}
