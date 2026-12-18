import 'package:erp_kayan/features/accounting/data/models/account_dto.dart';
import 'package:erp_kayan/features/accounting/domain/entities/account_type.dart';
import 'package:flutter_test/flutter_test.dart';

/// The account payload, in both spellings the server has used.
///
/// A wrong reading here is invisible until a report is wrong: an account filed
/// under the wrong type lands in the wrong part of the balance sheet, and a
/// postable account read as a heading refuses entries the shop should be able
/// to make.
void main() {
  test('reads a camelCase payload', () {
    final account = const AccountDto({
      'id': 'a1',
      'companyId': 'c1',
      'code': '1101',
      'name': 'الصندوق',
      'nameEn': 'Cash',
      'type': 'asset',
      'parentId': 'p1',
      'isPostable': false,
      'currency': 'EGP',
      'codeScheme': 'EIGHT_DIGIT',
    }).toDomain();

    expect(account.id, 'a1');
    expect(account.companyId, 'c1');
    expect(account.code, '1101');
    expect(account.name, 'الصندوق');
    expect(account.type, AccountType.asset);
    expect(account.parentId, 'p1');
    expect(account.isPostable, isFalse);
    expect(account.currency, 'EGP');
    expect(account.codeScheme, 'eight_digit');
  });

  test('reads a snake_case payload', () {
    final account = const AccountDto({
      'id': 'a2',
      'company_id': 'c2',
      'code': '2101',
      'nameEn': 'Suppliers',
      'accountType': 'liability',
      'parent_id': 'p2',
      'is_postable': true,
      'is_active': false,
    }).toDomain();

    expect(account.companyId, 'c2');
    expect(account.name, 'Suppliers');
    expect(account.type, AccountType.liability);
    expect(account.parentId, 'p2');
    expect(account.isPostable, isTrue);
    expect(account.isActive, isFalse);
  });

  test('defaults to a postable, active account when the payload is silent', () {
    final account = const AccountDto({
      'id': 'a3',
      'code': '3101',
      'name': 'رأس المال',
    }).toDomain();

    expect(account.isPostable, isTrue);
    expect(account.isActive, isTrue);
    expect(account.parentId, isNull);
    expect(account.codeScheme, 'legacy');
  });

  test('refuses a payload that cannot name the account', () {
    expect(
      () => const AccountDto({'code': '1101', 'name': 'بلا معرّف'}).toDomain(),
      throwsA(isA<FormatException>()),
    );
    expect(
      () => const AccountDto({'id': 'a4', 'name': 'بلا كود'}).toDomain(),
      throwsA(isA<FormatException>()),
    );
  });

  test('maps every type name the server may send', () {
    expect(AccountDto.parseType('ASSET'), AccountType.asset);
    expect(AccountDto.parseType('assets'), AccountType.asset);
    expect(AccountDto.parseType('liability'), AccountType.liability);
    expect(AccountDto.parseType('equity'), AccountType.equity);
    expect(AccountDto.parseType('income'), AccountType.revenue);
    expect(AccountDto.parseType('expenses'), AccountType.expense);
    expect(AccountDto.parseType(null), AccountType.asset);
    expect(AccountDto.parseType('something-else'), AccountType.asset);
  });

  test('reads a list and skips anything that is not an object', () {
    final accounts = AccountDto.listFrom([
      {'id': 'a5', 'code': '4101', 'name': 'مبيعات'},
      'not an object',
      {'id': 'a6', 'code': '5101', 'name': 'مصروفات', 'type': 'expense'},
    ]);

    expect(accounts.map((account) => account.code), ['4101', '5101']);
    expect(accounts.last.type, AccountType.expense);
  });
}
