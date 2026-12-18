import 'dart:typed_data';

import 'package:erp_kayan/core/backend/company_setup_data.dart';
import 'package:flutter_test/flutter_test.dart';

/// What the first-run setup hands to the seed through the environment.
///
/// The seed reads these names and nothing else, so an empty optional field must
/// not arrive as an empty string (it would overwrite a default with nothing),
/// and the logo must never travel here: images go through their own file.
void main() {
  CompanySetupData build({
    String? phone,
    String? email,
    String? address,
    String? hqCode,
    String? hqNameAr,
    String? hqNameEn,
    Uint8List? logoBytes,
  }) => CompanySetupData(
    companyCode: 'KAYAN',
    companyNameAr: 'محل المروه',
    companyNameEn: 'Al Marwa',
    phone: phone,
    email: email,
    address: address,
    hqCode: hqCode,
    hqNameAr: hqNameAr,
    hqNameEn: hqNameEn,
    logoBytes: logoBytes,
    logoMime: logoBytes == null ? null : 'image/png',
    adminUsername: 'admin',
    adminPassword: 'Admin@12345',
  );

  test('carries the required company fields', () {
    final environment = build().environment;

    expect(environment['KAYAN_COMPANY_CODE'], 'KAYAN');
    expect(environment['KAYAN_COMPANY_NAME_AR'], 'محل المروه');
    expect(environment['KAYAN_COMPANY_NAME_EN'], 'Al Marwa');
    expect(environment['KAYAN_FACILITY_KIND'], 'HEADQUARTERS');
  });

  test('leaves out a field that was not filled in', () {
    final environment = build().environment;

    expect(environment.containsKey('KAYAN_COMPANY_PHONE'), isFalse);
    expect(environment.containsKey('KAYAN_COMPANY_EMAIL'), isFalse);
    expect(environment.containsKey('KAYAN_COMPANY_ADDRESS'), isFalse);
    expect(environment.containsKey('KAYAN_HQ_CODE'), isFalse);
  });

  test('treats an empty string the same as a missing field', () {
    final environment = build(phone: '', email: '', address: '').environment;

    expect(environment.containsKey('KAYAN_COMPANY_PHONE'), isFalse);
    expect(environment.containsKey('KAYAN_COMPANY_EMAIL'), isFalse);
    expect(environment.containsKey('KAYAN_COMPANY_ADDRESS'), isFalse);
  });

  test('carries every field that was filled in, unit included', () {
    final environment = build(
      phone: '01000000000',
      email: 'shop@example.com',
      address: 'شارع ١',
      hqCode: 'HQ',
      hqNameAr: 'المركز الرئيسي',
      hqNameEn: 'Head office',
    ).environment;

    expect(environment['KAYAN_COMPANY_PHONE'], '01000000000');
    expect(environment['KAYAN_COMPANY_EMAIL'], 'shop@example.com');
    expect(environment['KAYAN_COMPANY_ADDRESS'], 'شارع ١');
    expect(environment['KAYAN_HQ_CODE'], 'HQ');
    expect(environment['KAYAN_HQ_NAME_AR'], 'المركز الرئيسي');
    expect(environment['KAYAN_HQ_NAME_EN'], 'Head office');
  });

  test('never puts the logo in the environment', () {
    final environment = build(
      logoBytes: Uint8List.fromList(const [0x89, 0x50, 0x4e, 0x47]),
    ).environment;

    for (final key in environment.keys) {
      expect(key.contains('LOGO'), isFalse, reason: 'logo must travel as a file');
    }
  });

  test('never puts the administrator password in the environment', () {
    final environment = build().environment;

    expect(
      environment.values.contains('Admin@12345'),
      isFalse,
      reason: 'the password is not an environment value here',
    );
  });
}
