import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/json/json_utils.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/providers/resource_providers.dart';

/// What a settlement between one firm as customer and the same firm as supplier
/// can take: the two open balances, the part of each that sits on an invoice,
/// the most that may be settled, and the open documents on both sides.
///
/// The key is `customerId|supplierId|asOf`, so the screen re-reads only when the
/// pair or the date changes.
final partyOffsetPreviewProvider = FutureProvider.family<Json, String>((
  ref,
  key,
) async {
  final parts = key.split('|');
  return ref
      .read(apiClientProvider)
      .getObject(
        '/parties/offsets/preview',
        query: {
          'customerId': parts[0],
          'supplierId': parts[1],
          if (parts.length > 2 && parts[2].isNotEmpty) 'asOf': parts[2],
        },
      );
});

/// The settlements already made, newest first.
class PartyOffsetsController extends JsonListController {
  @override
  String get resourcePath => '/parties/offsets';
}

final partyOffsetsListProvider =
    AsyncNotifierProvider<JsonListController, List<Json>>(
      PartyOffsetsController.new,
    );

/// The two pickers. Both read the whole list once: a settlement is chosen by
/// name, and a shop with a thousand customers still needs to find the one it
/// is settling with.
final offsetCustomersProvider = FutureProvider<List<Json>>((ref) async {
  return ref
      .read(apiClientProvider)
      .getListAll('/parties/customers', query: const {'includeInactive': 'false'});
});

final offsetSuppliersProvider = FutureProvider<List<Json>>((ref) async {
  return ref
      .read(apiClientProvider)
      .getListAll('/parties/suppliers', query: const {'includeInactive': 'false'});
});
