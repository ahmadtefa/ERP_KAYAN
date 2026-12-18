import 'package:erp_kayan/features/admin/presentation/providers/admin_providers.dart';
import 'package:erp_kayan/features/cash/presentation/providers/cash_providers.dart';
import 'package:flutter_test/flutter_test.dart';

/// The address each list screen asks the server for.
///
/// A wrong path here is silent: the screen loads, shows nothing, and looks like
/// an empty company instead of a broken request. The include-inactive flag is
/// the same kind of quiet mistake in reverse - a stopped cash box that still
/// holds a balance would disappear from the screen and from every total.
void main() {
  test('the people screen asks for every user, active or not', () {
    final controller = UsersController();

    expect(controller.resourcePath, '/admin/users');
    expect(controller.resourceQuery, {'includeInactive': 'true'});
  });

  test('the roles screen asks for the roles', () {
    expect(RolesController().resourcePath, '/admin/roles');
  });

  test('the cash screen asks for boxes, vouchers and transfers', () {
    final accounts = CashAccountsController();
    expect(accounts.resourcePath, '/cash/accounts');
    expect(accounts.resourceQuery, {'includeInactive': 'true'});

    expect(CashVouchersController().resourcePath, '/cash/vouchers');
    expect(CashTransfersController().resourcePath, '/cash/transfers');
  });

  test('these lists are whole lists, not pages', () {
    expect(UsersController().paged, isFalse);
    expect(RolesController().paged, isFalse);
    expect(CashAccountsController().paged, isFalse);
    expect(CashVouchersController().paged, isFalse);
    expect(CashTransfersController().paged, isFalse);
  });
}
