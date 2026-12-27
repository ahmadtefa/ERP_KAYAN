import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/json/json_utils.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../accounting/presentation/screens/journal_entries_screen.dart';
import '../../../common/presentation/providers/resource_providers.dart';
import '../../../dashboard/presentation/providers/dashboard_providers.dart';
import '../../../invoicing/presentation/providers/invoice_providers.dart';
import '../../../parties/presentation/providers/party_providers.dart';

/// Cash boxes and bank accounts, and the money that moves through them.
///
/// Every list here is the same [JsonListController] the other screens use, so
/// loading, refreshing, retrying and failing behave the way they do in the
/// rest of the program.

class CashAccountsController extends JsonListController {
  @override
  String get resourcePath => '/cash/accounts';

  @override
  Map<String, dynamic> get resourceQuery => const {'includeInactive': 'true'};
}

class CashVouchersController extends JsonListController {
  @override
  String get resourcePath => '/cash/vouchers';
}

class CashTransfersController extends JsonListController {
  @override
  String get resourcePath => '/cash/transfers';
}

final cashAccountsProvider =
    AsyncNotifierProvider<JsonListController, List<Json>>(
      CashAccountsController.new,
    );

final cashVouchersProvider =
    AsyncNotifierProvider<JsonListController, List<Json>>(
      CashVouchersController.new,
    );

final cashTransfersProvider =
    AsyncNotifierProvider<JsonListController, List<Json>>(
      CashTransfersController.new,
    );

/// One voucher with the invoices it settled and the journal entries it wrote.
/// The list is a table; this is the chain behind one row of it: receipt ->
/// invoice -> entry, which is the question an auditor actually asks.
final cashVoucherProvider = FutureProvider.family<Json, String>((ref, id) async {
  return ref.read(apiClientProvider).getObject('/cash/vouchers/$id');
});

/// What each box and bank holds, read from the ledger rather than from a
/// stored total that could drift away from it.
final cashBalancesProvider = FutureProvider<List<Json>>((ref) async {
  final data = await ref
      .read(apiClientProvider)
      .getObject('/cash/accounts/balances');
  return listOf(data['rows']);
});

/// The invoices a party still owes, or is still owed, so a receipt or a
/// payment can be pointed at the documents it settles.
final openInvoicesProvider =
    FutureProvider.family<List<Json>, ({String kind, String partyId})>((
      ref,
      key,
    ) async {
      final data = await ref
          .read(apiClientProvider)
          .getObject('/cash/open-invoices/${key.kind}/${key.partyId}');
      return listOf(data['items']);
    });

/// The whole statement of one box for a period: the rows, the opening balance
/// it started from and the balance it closed on.
///
/// The period is part of the key, so changing the dates reads a new statement
/// instead of filtering an old one on the screen - the opening balance depends
/// on the period and can only come from the server.
final cashStatementDetailProvider =
    FutureProvider.family<Json, ({String id, String from, String to})>((
  ref,
  key,
) async {
  return ref.read(apiClientProvider).getObject(
    '/cash/accounts/${key.id}/statement',
    query: {'from': key.from, 'to': key.to},
  );
});

/// Everything a saved receipt or payment changes, in one place.
///
/// A voucher is not a cash-screen fact only. The moment it is saved it moves
/// the partner's balance, settles the invoices it names, and writes the
/// journal entry the dashboard and the statements read. Invalidating only the
/// cash lists left an open statement, the partner list and the invoice list
/// showing the figures they had read before the money moved, until the program
/// was restarted.
void invalidateMoneyViews(WidgetRef ref) {
  // The cash screen itself.
  ref.invalidate(cashAccountsProvider);
  ref.invalidate(cashBalancesProvider);
  ref.invalidate(cashVouchersProvider);
  ref.invalidate(cashTransfersProvider);
  ref.invalidate(cashVoucherProvider);
  // The invoices the money settled, and the picker that lists what is open.
  ref.invalidate(openInvoicesProvider);
  ref.invalidate(salesInvoicesProvider);
  ref.invalidate(purchaseInvoicesProvider);
  // The partner: list, card and statement.
  ref.invalidate(customersListProvider);
  ref.invalidate(suppliersListProvider);
  ref.invalidate(customersProvider);
  ref.invalidate(suppliersProvider);
  ref.invalidate(partySummaryProvider);
  ref.invalidate(partyStatementProvider);
  // Cash postings affect journal entries, dashboard figures and reports.
  ref.invalidate(journalEntriesProvider);
  invalidateDashboardAndReports(ref);
}
