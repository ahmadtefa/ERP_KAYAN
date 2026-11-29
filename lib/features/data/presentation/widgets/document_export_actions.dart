import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/download_feedback.dart';
import '../providers/data_providers.dart';
import 'price_visibility_dialog.dart';
import '../../../auth/presentation/providers/auth_providers.dart';

/// Print and download one saved document (invoice, voucher, order, entry).
class DocumentExportActions extends ConsumerWidget {
  const DocumentExportActions({
    super.key,
    required this.kind,
    required this.id,
  });

  final String kind;
  final String id;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final language = Localizations.localeOf(context).languageCode;
    final links = ref.read(reportLinkProvider);
    final capabilities = ref.watch(exportCapabilitiesProvider);
    final pdfReady = capabilities.asData?.value.pdfOnTheServer ?? false;
    final ready = id.isNotEmpty;
    final currentUser = ref.watch(currentUserProvider);
    final canSeeCost = currentUser?.canReadCost ?? false;
    final canSeePurchasePrice = currentUser?.canReadPurchasePrice ?? false;
    final canSeeSalePrice = currentUser?.canReadSalePrice ?? false;

    Future<void> printDocument() async {
      final visibility = await _visibilityFor(
        context,
        kind: kind,
        language: language,
        canSeeCost: canSeeCost,
        canSeePurchasePrice: canSeePurchasePrice,
        canSeeSalePrice: canSeeSalePrice,
      );
      if (visibility == null || !context.mounted) return;
      await runPrint(context, links.documentPrint(
        kind: kind,
        id: id,
        language: language,
        showSalePrice: visibility['showSalePrice'],
        showPurchasePrice: visibility['showPurchasePrice'],
        showCost: visibility['showCost'],
      ));
    }

    Future<void> downloadPdf() async {
      final visibility = await _visibilityFor(
        context,
        kind: kind,
        language: language,
        canSeeCost: canSeeCost,
        canSeePurchasePrice: canSeePurchasePrice,
        canSeeSalePrice: canSeeSalePrice,
      );
      if (visibility == null || !context.mounted) return;
      await runDownload(context, links.documentPdf(
        kind: kind,
        id: id,
        language: language,
        showSalePrice: visibility['showSalePrice'],
        showPurchasePrice: visibility['showPurchasePrice'],
        showCost: visibility['showCost'],
      ));
    }

    return Wrap(
      spacing: 8,
      children: [
        OutlinedButton.icon(
          onPressed: ready ? printDocument : null,
          icon: const Icon(Icons.print_outlined, size: 18),
          label: Text(l10n.print),
        ),
        if (pdfReady)
          OutlinedButton.icon(
            onPressed: ready ? downloadPdf : null,
            icon: const Icon(Icons.picture_as_pdf_outlined, size: 18),
            label: Text(l10n.exportPdf),
          ),
        OutlinedButton.icon(
          onPressed: ready
              ? () => runDownload(
                    context,
                    links.documentFile(
                      kind: kind,
                      id: id,
                      format: 'xlsx',
                      language: language,
                    ),
                  )
              : null,
          icon: const Icon(Icons.table_view_outlined, size: 18),
          label: Text(l10n.exportExcel),
        ),
        // CSV is written by the program itself, so it is offered even when no
        // browser is installed for PDF; the two files are separate requests.
        OutlinedButton.icon(
          onPressed: ready
              ? () => runDownload(
                    context,
                    links.documentFile(
                      kind: kind,
                      id: id,
                      format: 'csv',
                      language: language,
                    ),
                  )
              : null,
          icon: const Icon(Icons.description_outlined, size: 18),
          label: Text(l10n.exportCsv),
        ),
      ],
    );
  }
}

/// Vouchers and journal entries carry no prices, so asking which prices to print would only confuse.
const _documentsWithoutPrices = {'cash-voucher', 'journal-entry'};

Future<Map<String, bool>?> _visibilityFor(
  BuildContext context, {
  required String kind,
  required String language,
  required bool canSeeCost,
  required bool canSeePurchasePrice,
  required bool canSeeSalePrice,
}) {
  if (_documentsWithoutPrices.contains(kind)) {
    return Future.value(
      {'showSalePrice': false, 'showPurchasePrice': false, 'showCost': false},
    );
  }
  return choosePriceVisibility(
    context,
    arabic: language == 'ar',
    canSeeCost: canSeeCost,
    canSeePurchasePrice: canSeePurchasePrice,
    canSeeSalePrice: canSeeSalePrice,
  );
}
