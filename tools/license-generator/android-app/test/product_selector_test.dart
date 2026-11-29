import 'package:flutter_test/flutter_test.dart';
import 'package:kayan_key_generator/src/generator.dart';
import 'package:kayan_key_generator/src/keys.dart';
import 'package:kayan_key_generator/src/register.dart';

void main() {
  tearDown(() => currentProduct = LicenceProduct.kayan);

  test('KAYAN stays the default and keeps its prefixes', () {
    expect(currentProduct, LicenceProduct.kayan);
    expect(keyPrefix, 'KYN1');
    expect(requestPrefix, 'KYNREQ1');
    expect(keyPrefixV2, 'KYN2');
  });

  test('Almarwa uses ALM1 and ALMREQ1 and refuses KAYAN keys and requests', () async {
    currentProduct = LicenceProduct.almarwa;
    expect(keyPrefix, 'ALM1');
    expect(requestPrefix, 'ALMREQ1');
    await expectLater(readPayload('KYN1.e30.AAAA', const []), throwsA(isA<Refusal>()));
    expect(() => parseRequestCode('KYNREQ1.e30.AAAA'), throwsA(isA<Refusal>()));
  });
}
