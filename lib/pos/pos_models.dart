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
    this.creditAmount,
    this.customerPhone,
  });

  factory PosSale.fromJson(Map<String, dynamic> json) => PosSale(
        clientKey: '${json['clientKey']}',
        receiptNumber: '${json['receiptNumber'] ?? ''}',
        invoiceDate: '${json['invoiceDate']}',
        soldAt: '${json['soldAt'] ?? ''}',
        notes: json['notes'] as String?,
        cashAmount: json['cashAmount'] as String?,
        cardAmount: json['cardAmount'] as String?,
        creditAmount: json['creditAmount'] as String?,
        customerPhone: json['customerPhone'] as String?,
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
  /// [total]. Both go to the server, which posts a receipt for each part:
  /// the card part to the till's bank account, the rest to its cash account.
  final String? cashAmount;
  final String? cardAmount;

  /// The part the customer still owes. A till works offline, so this is rung
  /// and saved here with the rest of the sale; the customer's credit limit is
  /// checked on the server when the sale syncs, and a sale over the limit comes
  /// back HELD for a person to approve rather than silently booking credit.
  final String? creditAmount;

  /// Optional. The customer's phone number as the cashier typed it, kept with
  /// the sale so a sale made offline still lands on the right customer when it
  /// syncs. Null or empty: the till's walk-in customer. It never blocks a sale.
  final String? customerPhone;

  Decimal get total => lines.fold(Decimal.zero, (sum, line) => sum + line.lineTotal);

  /// The shape the server's `PosSaleDto` takes.
  Map<String, dynamic> toRequest() => {
        'clientKey': clientKey,
        if (receiptNumber.isNotEmpty) 'receiptNumber': receiptNumber,
        'invoiceDate': invoiceDate,
        if (soldAt.isNotEmpty) 'soldAt': soldAt,
        'lines': lines.map((line) => line.toRequest()).toList(growable: false),
        if (notes != null && notes!.isNotEmpty) 'notes': notes,
        if (cashAmount != null) 'cashAmount': cashAmount,
        if (cardAmount != null) 'cardAmount': cardAmount,
        if (creditAmount != null) 'creditAmount': creditAmount,
        if (customerPhone != null && customerPhone!.trim().isNotEmpty) 'customerPhone': customerPhone!.trim(),
      };

  Map<String, dynamic> toJson() => {
        ...toRequest(),
        'lines': lines.map((line) => line.toJson()).toList(growable: false),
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
