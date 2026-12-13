import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/// A till is configured once, by a person, from the KAYAN screen.
export class RegisterPosDeviceDto {
  /// What the person reads on the machine and types when pairing: POS-01.
  @IsString() @Length(2, 24) @Matches(/^[A-Za-z0-9-]+$/) code!: string;
  @IsString() @Length(1, 80) nameAr!: string;
  @IsString() @Length(1, 80) nameEn!: string;
  /// The shelf this till sells from. One till per shelf. Omitted: KAYAN
  /// creates the till its own store ("مخزن <name>") and binds it here, so
  /// registering a till is one step and no shop can be pointed at the office's
  /// warehouse by mistake.
  @IsOptional() @IsUUID() warehouseId?: string;
  /// The box its cash lands in at the end of the shift.
  @IsUUID() cashAccountId!: string;
  /// Omitted: the branch the person registering is working in.
  @IsOptional() @IsUUID() branchId?: string;
  /// A sale larger than the shelf holds: true posts it and books the
  /// difference, false holds it for a person. Omitted means true.
  @IsOptional() @IsBoolean() allowOverIssue?: boolean;
  /// Where the card part of a sale lands: a bank cash account. Omitted means
  /// this till takes cash only, and a sale with a card part waits until one
  /// is set.
  @IsOptional() @IsUUID() bankAccountId?: string;
}

/// Moving a registered till to another shelf. The documents it already sent
/// stay where they were booked; only what it sells next lands on the new shelf.
export class ChangePosDeviceWarehouseDto {
  /// The shelf the till sells from now. Active, in the till's own branch, and
  /// not the shelf another machine already sells from.
  @IsUUID() warehouseId!: string;
}

export class PairPosDeviceDto {
  @IsString() @Length(2, 24) deviceCode!: string;
  /// The one-time code the administrator read off the KAYAN screen.
  @IsString() @Length(6, 64) pairingCode!: string;
}

export class PosSaleLineDto {
  @IsUUID() itemId!: string;
  /// A string, like every other quantity in this program: no binary floating
  /// point rounding happens before the server sees the figure.
  @IsString() quantity!: string;
  /// Omitted: the item's own selling price decides.
  @IsOptional() @IsString() unitPrice?: string;
  @IsOptional() @IsString() taxRate?: string;
  @IsOptional() @IsString() unitName?: string;
  @IsOptional() @IsString() discountPercent?: string;
  @IsOptional() @IsString() discountAmount?: string;
}

export class PosSaleDto {
  /// `<device code>-<till sequence>`, chosen on the machine before printing.
  /// This is what makes a resent batch safe.
  @IsString() @Length(1, 120) clientKey!: string;
  /// The number printed on the customer's receipt.
  @IsOptional() @IsString() @MaxLength(40) receiptNumber?: string;
  /// The business day the sale belongs to.
  @IsDateString() invoiceDate!: string;
  /// The till's own clock, kept beside the invoice date.
  @IsOptional() @IsDateString() soldAt?: string;
  /// The till's prices are the price the customer pays, VAT inside them.
  ///
  /// Lite works that way: the rate is taken out of the total and printed as
  /// its own line on the receipt. KAYAN has to record the same split - net,
  /// tax, total - instead of adding tax on top of a price that already had it.
  @IsOptional() @IsBoolean() pricesIncludeTax?: boolean;
  /// A till sells from its own store and no other. Sent only to be refused:
  /// naming a different warehouse is an error, never a silent redirect.
  @IsOptional() @IsUUID() warehouseId?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PosSaleLineDto)
  lines!: PosSaleLineDto[];
  @IsOptional() @IsIn(['PERCENT', 'AMOUNT']) discountType?: string;
  @IsOptional() @IsString() discountPercent?: string;
  @IsOptional() @IsString() discountAmount?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  /// Optional. The customer's phone number, kept with the sale so a sale made
  /// offline lands on the right customer when it syncs. Empty: the till's
  /// walk-in customer.
  @IsOptional() @IsString() @MaxLength(40) customerPhone?: string;
  /// Who rang the sale and the shift it was made in, as the till recorded
  /// them at the time. Both are optional: a sale is never refused for them.
  @IsOptional() @IsUUID() cashierUserId?: string;
  @IsOptional() @IsString() @Length(1, 64) shiftId?: string;
  /// How the customer paid: the card part, as the card machine charged it.
  /// The cash part is whatever the invoice total leaves, so the two always
  /// settle exactly the invoice.
  @IsOptional() @IsString() @Matches(/^\d{1,12}(\.\d{1,4})?$/) cardAmount?: string;
  /// What the till kept in the drawer. Informational: the server settles the
  /// invoice total minus the card part in cash.
  @IsOptional() @IsString() @Matches(/^\d{1,12}(\.\d{1,4})?$/) cashAmount?: string;
  /// The part of the bill left unpaid on the customer's account. It is neither
  /// cash nor card: no receipt is posted for it and it stays open on the invoice.
  @IsOptional() @IsString() @Matches(/^\d{1,12}(\.\d{1,4})?$/) creditAmount?: string;
}

export class SyncPosSalesDto {
  /// One key per sync request, so a request replayed after a timeout is
  /// recognised instead of counted twice.
  @IsString() @Length(1, 120) batchKey!: string;
  /// The till program's own version. A machine older than the minimum this
  /// company accepts is refused here as well as on the machine itself.
  @IsOptional() @IsString() @Length(1, 20) clientVersion?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PosSaleDto)
  sales!: PosSaleDto[];
}

/// One line of a return: the goods coming back, in the unit the receipt sold
/// them in. The server matches it to the invoice line it came from, so the
/// till never has to know the office's own line ids.
export class PosReturnLineDto {
  @IsUUID() itemId!: string;
  /// The quantity being returned, in the sale's own unit.
  @IsString() quantity!: string;
}

export class PosReturnDto {
  /// `<device code>-R<till sequence>`, chosen on the machine before printing.
  @IsString() @Length(1, 120) clientKey!: string;
  /// The sale's own key, as printed on the receipt it returns.
  @IsString() @Length(1, 120) saleClientKey!: string;
  /// The till's clock, kept beside the office's document date.
  @IsDateString() returnedAt!: string;
  @IsOptional() @IsString() @MaxLength(200) reason?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  /// What the till handed back, as it handed it back. Recorded with the
  /// return; the credit note itself is the office's document.
  @IsOptional() @IsString() @Matches(/^\d{1,12}(\.\d{1,4})?$/) cashAmount?: string;
  @IsOptional() @IsString() @Matches(/^\d{1,12}(\.\d{1,4})?$/) cardAmount?: string;
  /// As on a sale: a return goes back to the warehouse of the invoice it
  /// returns, and naming another one is refused rather than obeyed.
  @IsOptional() @IsUUID() warehouseId?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PosReturnLineDto)
  lines!: PosReturnLineDto[];
}

export class SyncPosReturnsDto {
  @IsString() @Length(1, 120) batchKey!: string;
  /// The till program's own version, as on a sale sync.
  @IsOptional() @IsString() @Length(1, 20) clientVersion?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PosReturnDto)
  returns!: PosReturnDto[];
}

/// A cashier signs in on a till with a real KAYAN account.
export class PosCashierSignInDto {
  @IsString() @Length(1, 120) username!: string;
  @IsString() @Length(1, 200) password!: string;
}

/// ... or scans a badge.
export class PosCashierBadgeDto {
  @IsString() @Length(1, 80) code!: string;
}
