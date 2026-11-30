import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../auth/presentation/providers/auth_providers.dart';

/// Which edition this company runs. The server decides (and closes the routes
/// that are not part of the edition); the app only hides what would be refused.
enum EditionMode { full, warehouseOnly }

/// Where a warehouse-only company lands instead of the dashboard.
const String warehouseOnlyHome = '/inventory/stock';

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
];

bool isWarehouseOnlyPath(String path) => _warehouseOnlyPrefixes.any(
      (prefix) => path == prefix || path.startsWith('$prefix/'),
    );

EditionMode editionFromServer(Object? value) =>
    value == 'WAREHOUSE_ONLY' ? EditionMode.warehouseOnly : EditionMode.full;

/// Read after sign-in and again whenever the person or the company changes.
/// While it loads (or if it cannot be read) the full menu is shown: the server
/// stays the authority either way.
final editionModeProvider = FutureProvider<EditionMode>((ref) async {
  final user = ref.watch(currentUserProvider);
  if (user == null) return EditionMode.full;
  final data = await ref.read(apiClientProvider).getObject('/companies/my-edition');
  return editionFromServer(data['editionMode']);
});
