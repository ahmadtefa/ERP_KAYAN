import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../auth/presentation/providers/auth_providers.dart';
import 'edition_build.dart';

/// Which edition this company runs. The server decides (and closes the routes
/// that are not part of the edition); the app only hides what would be refused.
enum EditionMode { full, warehouseOnly, contractingOnly, agricultureOnly }

/// Where a warehouse-only company lands instead of the dashboard.
const String warehouseOnlyHome = '/inventory/stock';

/// Where a contracting company lands: the contracts it works on, not a
/// dashboard of shops and sales it does not have.
const String contractingOnlyHome = '/sales/contracts';

/// The edition to draw by, before the server's answer has arrived.
///
/// The edition is the server's to give, per company. But the answer comes after
/// sign-in, and until it does the program would draw the full menu and land on
/// the trading dashboard - a flash of screens the farm build cannot use. A
/// build made as one edition answers for itself until the server does.
EditionMode? effectiveEdition(EditionMode? fromServer) =>
    fromServer ??
    (builtAsAgriculture ? EditionMode.agricultureOnly : null);

/// The program's own name, as this build shows it.
///
/// The farm build is «المروه للزراعة» wherever the plain core says «المروه»:
/// the title bar, the sign-in screen and the About text belong to the edition,
/// not to the core it was cut from.
String programName(EditionMode? edition, {required bool arabic}) {
  // Before sign-in there is no company to ask, so a farm build answers from
  // the define it was compiled with.
  final effective = builtAsAgriculture ? EditionMode.agricultureOnly : edition;
  return switch (effective) {
    EditionMode.agricultureOnly => arabic ? 'المروه للزراعة' : 'Almarwa Farming',
    _ => arabic ? 'المروه' : 'Al-Marwa',
  };
}

/// Where an agriculture company lands: its farms and the crop cycles running
/// on them, not a dashboard of shops and sales it does not have.
const String agricultureOnlyHome = '/agriculture';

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

/// The screens an agriculture company keeps: the farm itself (its own screen),
/// the store the harvest goes into and the supplies come out of, suppliers and
/// customers, purchases, the sales invoices the crop is sold on, cash and
/// cheques, the accounting core and its reports, data, administration and
/// settings.
///
/// Not in the list, and so not in the menu: the point of sale, payroll,
/// instalments, commissions, contracting, withholding, fixed assets,
/// quotations, orders, the trading dashboard and the cross-module search. The
/// server closes the same routes, so a screen that is not offered here would
/// be refused anyway.
const List<String> _agricultureOnlyPrefixes = [
  agricultureOnlyHome,
  '/inventory',
  '/parties',
  '/purchases/invoices',
  '/purchases/returns',
  '/sales/invoices',
  '/sales/returns',
  '/cash',
  '/cheques',
  '/accounting',
  '/reports',
  '/data',
  '/administration',
  '/settings',
  '/notifications',
  // The farm program carries its own add-on, so its screens keep their door.
  '/addons',
];

/// The add-ons screen is not part of the agriculture program: the build
/// carries one add-on and offers nobody a screen to install or remove one.
bool _isAddonsScreen(String path) =>
    path == '/settings/addons' || path.startsWith('/settings/addons/');

bool isAgricultureOnlyPath(String path) {
  if (_isAddonsScreen(path)) return false;
  return _agricultureOnlyPrefixes.any(
    (prefix) => path == prefix || path.startsWith('$prefix/'),
  );
}

EditionMode editionFromServer(Object? value) => switch (value) {
      'WAREHOUSE_ONLY' => EditionMode.warehouseOnly,
      'CONTRACTING_ONLY' => EditionMode.contractingOnly,
      'AGRICULTURE_ONLY' => EditionMode.agricultureOnly,
      _ => EditionMode.full,
    };

/// What the server says about this company's edition: which one, and whether
/// it can be changed here at all.
///
/// A program built as one edition («المروه للزراعة») answers `locked: true`,
/// because it does not carry the other modules' screens: the settings screen
/// then hides the switch instead of offering a choice the server refuses.
class EditionInfo {
  const EditionInfo({required this.mode, required this.locked});

  final EditionMode mode;
  final bool locked;

  static const full = EditionInfo(mode: EditionMode.full, locked: false);
}

/// Read after sign-in and again whenever the person or the company changes.
/// While it loads (or if it cannot be read) the full menu is shown: the server
/// stays the authority either way.
final editionInfoProvider = FutureProvider<EditionInfo>((ref) async {
  final user = ref.watch(currentUserProvider);
  if (user == null) return EditionInfo.full;
  final data = await ref.read(apiClientProvider).getObject('/companies/my-edition');
  return EditionInfo(
    mode: editionFromServer(data['editionMode']),
    locked: data['editionLocked'] == true,
  );
});

/// The edition alone, for the menu and the router: the same answer as
/// [editionInfoProvider], read through it so there is one request.
final editionModeProvider = FutureProvider<EditionMode>((ref) async {
  final info = await ref.watch(editionInfoProvider.future);
  return info.mode;
});

/// Whether this build is that one edition for good.
final editionLockedProvider = Provider<bool>(
  (ref) => ref.watch(editionInfoProvider).value?.locked ?? false,
);
