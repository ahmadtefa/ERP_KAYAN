/// The authenticated principal.
///
/// Permissions are carried as opaque strings (e.g. `sales.invoice.create`)
/// and are treated as UI hints only — the server remains the authority.
class AppUser {
  const AppUser({
    required this.id,
    required this.username,
    required this.fullName,
    required this.companyId,
    this.fullNameEn = '',
    this.fullNameAr = '',
    this.branchId,
    this.roles = const [],
    this.permissions = const [],
    this.isActive = true,
    this.isSuperAdmin = false,
  });

  final String id;
  final String username;
  final String fullName;

  /// The same person's name in each language. The screen shows the name of the
  /// language it is reading in, so an Arabic screen never carries an English
  /// name beside it. Empty on a server that only sends one name, and then
  /// [fullName] is the one shown.
  final String fullNameEn;
  final String fullNameAr;

  /// The name to show on a screen written in [arabic].
  String displayName({required bool arabic}) {
    final wanted = arabic ? fullNameAr : fullNameEn;
    if (wanted.trim().isNotEmpty) return wanted;
    return fullName.trim().isNotEmpty ? fullName : username;
  }

  final String companyId;
  final String? branchId;
  final List<String> roles;
  final List<String> permissions;
  final bool isActive;

  /// Whether the server lets this account past the permission check without
  /// any permission at all. Shown to the client because it decides what to
  /// offer: a screen that hides an action the server would allow is as wrong
  /// as one that offers something the server will refuse.
  final bool isSuperAdmin;

  /// The server decides; this only keeps the screen from offering a button
  /// that would be refused the moment it was pressed.
  bool can(String permission) => isSuperAdmin || permissions.contains(permission);

  bool get canReadPurchasePrice => can('purchases.price.read');
  bool get canReadSalePrice => can('sales.price.read');
  bool get canReadCost => can('inventory.cost.read');
  bool get canManagePurchasePrice =>
      isSuperAdmin || can('inventory.items.purchaseprice.manage');
  bool get canManageSalePrice => can('inventory.items.saleprice.manage');
  bool get canManageInventoryCost => can('inventory.cost.manage');

  bool hasRole(String role) => roles.contains(role);

  @override
  String toString() => 'AppUser($username, company: $companyId)';
}
