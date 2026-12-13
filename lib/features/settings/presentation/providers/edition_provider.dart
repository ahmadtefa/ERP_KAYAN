import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../auth/presentation/providers/auth_providers.dart';

/// Which edition this company runs. The server decides (and closes the routes
/// that are not part of the edition); the app only hides what would be refused.
enum EditionMode { full, warehouseOnly, contractingOnly }

/// Where a warehouse-only company lands instead of the dashboard.
const String warehouseOnlyHome = '/inventory/stock';

/// Where a contracting company lands: the contracts it works on, not a
/// dashboard of shops and sales it does not have.
const String contractingOnlyHome = '/sales/contracts';

/// The screens a warehouse-only company keeps: inventory, suppliers, data
/// (import and backup), administration, settings, notifications, currencies.
/// Everything else is hidden in the menu and redirected here. This list mirrors
/// the server's allow-list, so a screen is never shown that the server refuses.
const List<String> _warehouseOnlyPrefixes = [
  '/inventory',
  '/parties/suppliers',
  '/data',
  '/administration',
  '/settings',
  '/notifications',
  '/accounting/currencies',
  // An add-on's screens are the company's own choice, not a module of the
  // edition: the owner installed it and turned it on, so a narrow edition
  // must not hide it.
  '/addons',
];

bool isWarehouseOnlyPath(String path) => _warehouseOnlyPrefixes.any(
      (prefix) => path == prefix || path.startsWith('$prefix/'),
    );

/// The screens a contracting company keeps: contracts and their claims, the
/// store the claims draw from, suppliers and customers, the accounting core,
/// the cash and bank accounts, purchases, reports, data (import and backup),
/// administration, settings, notifications and currencies. This mirrors the
/// server's allow-list.
const List<String> _contractingOnlyPrefixes = [
  '/sales/contracts',
  '/inventory',
  '/parties',
  '/accounting',
  '/cash',
  '/cheques',
  '/purchases',
  '/reports',
  '/data',
  '/administration',
  '/settings',
  '/notifications',
  '/accounting/currencies',
  '/addons',
];

bool isContractingOnlyPath(String path) => _contractingOnlyPrefixes.any(
      (prefix) => path == prefix || path.startsWith('$prefix/'),
    );

EditionMode editionFromServer(Object? value) => switch (value) {
      'WAREHOUSE_ONLY' => EditionMode.warehouseOnly,
      'CONTRACTING_ONLY' => EditionMode.contractingOnly,
      _ => EditionMode.full,
    };

/// Read after sign-in and again whenever the person or the company changes.
/// While it loads (or if it cannot be read) the full menu is shown: the server
/// stays the authority either way.
final editionModeProvider = FutureProvider<EditionMode>((ref) async {
  final user = ref.watch(currentUserProvider);
  if (user == null) return EditionMode.full;
  final data = await ref.read(apiClientProvider).getObject('/companies/my-edition');
  return editionFromServer(data['editionMode']);
});
