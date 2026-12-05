import 'package:decimal/decimal.dart';

/// One line on the till, exactly as the server expects it.
///
/// Quantities and prices are strings, like every other figure this program
/// sends: a binary floating point number would round a price before the server
/// ever sees it, and the money on a receipt is not a place to round twice.
class PosLine {
  const PosLine({
    required this.itemId,
    required this.code,
    required this.nameAr,
    required this.quantity,
    required this.unitPrice,
    this.unitName,
  });

  factory PosLine.fromJson(Map<String, dynamic> json) => PosLine(
        itemId: '${json['itemId']}',
        code: '${json['code'] ?? ''}',
        nameAr: '${json['nameAr'] ?? ''}',
        quantity: '${json['quantity']}',
        unitPrice: '${json['unitPrice']}',
        unitName: json['unitName'] as String?,
      );

  final String itemId;
  final String code;
  final String nameAr;
  final String quantity;
  final String unitPrice;
  final String? unitName;

  /// The price of this line, exact.
  Decimal get lineTotal => Decimal.parse(quantity) * Decimal.parse(unitPrice);

  /// The shape the server's `PosSaleLineDto` takes.
  Map<String, dynamic> toRequest() => {
        'itemId': itemId,
        'quantity': quantity,
        'unitPrice': unitPrice,
        if (unitName != null) 'unitName': unitName,
      };

  Map<String, dynamic> toJson() => {
        ...toRequest(),
        'code': code,
        'nameAr': nameAr,
      };
}

/// A sale the till has rung and not yet handed to the server.
///
/// [clientKey] is chosen here, before printing, and never changes: it is what
/// makes sending the same sale twice book one invoice.
class PosSale {
  const PosSale({
    required this.clientKey,
    required this.receiptNumber,
    required this.invoiceDate,
    required this.soldAt,
    required this.lines,
    this.notes,
    this.cashAmount,
    this.cardAmount,
  });

  factory PosSale.fromJson(Map<String, dynamic> json) => PosSale(
        clientKey: '${json['clientKey']}',
        receiptNumber: '${json['receiptNumber'] ?? ''}',
        invoiceDate: '${json['invoiceDate']}',
        soldAt: '${json['soldAt'] ?? ''}',
        notes: json['notes'] as String?,
        cashAmount: json['cashAmount'] as String?,
        cardAmount: json['cardAmount'] as String?,
        lines: ((json['lines'] as List<dynamic>?) ?? const <dynamic>[])
            .map((line) => PosLine.fromJson(line as Map<String, dynamic>))
            .toList(growable: false),
      );

  final String clientKey;
  final String receiptNumber;
  final String invoiceDate;
  final String soldAt;
  final List<PosLine> lines;
  final String? notes;

  /// How the customer paid, kept on the till: the cash that stays in the
  /// drawer and the amount that went through the card machine. They add up to
  /// [total]. These are NOT in [toRequest] yet: the server does not take them
  /// until it learns to book card sales on the bank account, and sending a
  /// field it does not know would make it refuse the sale.
  final String? cashAmount;
  final String? cardAmount;

  Decimal get total => lines.fold(Decimal.zero, (sum, line) => sum + line.lineTotal);

  /// The shape the server's `PosSaleDto` takes.
  Map<String, dynamic> toRequest() => {
        'clientKey': clientKey,
        if (receiptNumber.isNotEmpty) 'receiptNumber': receiptNumber,
        'invoiceDate': invoiceDate,
        if (soldAt.isNotEmpty) 'soldAt': soldAt,
        'lines': lines.map((line) => line.toRequest()).toList(growable: false),
        if (notes != null && notes!.isNotEmpty) 'notes': notes,
      };

  Map<String, dynamic> toJson() => {
        ...toRequest(),
        'lines': lines.map((line) => line.toJson()).toList(growable: false),
        if (cashAmount != null) 'cashAmount': cashAmount,
        if (cardAmount != null) 'cardAmount': cardAmount,
      };
}

/// What the server said about one sale.
///
/// `SYNCED` became an invoice. `HELD` is real money waiting for a person: it
/// stays on the till until someone decides. `REFUSED` will never become an
/// invoice as sent, and the till must show why.
class PosSaleResult {
  const PosSaleResult({
    required this.clientKey,
    required this.status,
    this.invoiceId,
    this.invoiceNumber,
    this.reason,
    this.message,
  });

  factory PosSaleResult.fromJson(Map<String, dynamic> json) => PosSaleResult(
        clientKey: '${json['clientKey']}',
        status: '${json['status']}',
        invoiceId: json['invoiceId'] as String?,
        invoiceNumber: json['invoiceNumber'] as String?,
        reason: json['reason'] as String?,
        message: json['message'] as String?,
      );

  final String clientKey;
  final String status;
  final String? invoiceId;
  final String? invoiceNumber;
  final String? reason;
  final String? message;

  bool get isSettled => status == 'SYNCED';
  bool get needsPerson => status == 'HELD' || status == 'REFUSED';
}
