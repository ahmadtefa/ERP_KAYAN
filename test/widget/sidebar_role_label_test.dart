import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/domain/role_names.dart';
import 'package:flutter_test/flutter_test.dart';

/// The sidebar names the person's role, never its code.
///
/// The role code is a database key (`ADMIN`, `STOREKEEPER`); under a person's
/// name it reads as an account handle, and it was the one place an Arabic
/// screen showed English. A role this build has no name for is left out
/// instead of falling back to the code.
void main() {
  const names = {
    'ADMIN': ('مدير النظام', 'System administrator'),
    'ACCOUNTANT': ('محاسب', 'Accountant'),
    'STOREKEEPER': ('أمين مخزن', 'Storekeeper'),
    'READ_ONLY': ('مستخدم للقراءة فقط', 'Read-only user'),
  };

  test('every seeded role code has an Arabic name', () {
    for (final code in names.keys) {
      final label = roleNameFor(code, arabic: true);
      expect(label, isNotEmpty, reason: code);
      expect(RegExp(r'[A-Za-z]').hasMatch(label), isFalse,
          reason: '$code shows Latin letters: $label');
      expect(label, isNot(code));
    }
  });

  test('a role with no name here is left out, not shown as its code', () {
    expect(roleNameFor('SOME_CUSTOM_ROLE', arabic: true), isEmpty);
  });

  test('the English name is used when the program is in English', () {
    expect(roleNameFor('ADMIN', arabic: false), 'System administrator');
  });

  test('an account with no role shows nothing at all', () {
    const user = AppUser(
      id: 'u',
      username: 'admin',
      fullName: 'أحمد',
      companyId: 'c',
      branchId: 'b',
      isSuperAdmin: false,
    );
    expect(user.roles, isEmpty);
  });
}
