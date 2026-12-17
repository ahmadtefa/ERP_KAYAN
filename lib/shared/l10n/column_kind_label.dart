import '../../l10n/generated/app_localizations.dart';

/// The label of a quotation column kind. Two dialogs on the editor screen show
/// the same list, so the mapping lives here once.
String columnKindLabel(AppLocalizations l10n, String kind) => switch (kind) {
  'number' => l10n.columnTypeNumber,
  'quantity' => l10n.columnTypeQuantity,
  'price' => l10n.columnTypePrice,
  'percent' => l10n.columnTypePercent,
  _ => l10n.columnTypeText,
};
