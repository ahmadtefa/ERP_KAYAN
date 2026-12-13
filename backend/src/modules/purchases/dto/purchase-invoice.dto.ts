import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class PurchaseInvoiceLineDto {
  /// Purchases post into stock, so the item is required. Service purchases
  /// that do not touch stock belong in a journal entry instead.
  /// REQUIRES BUSINESS DECISION: whether service bills should be supported here.
  @IsUUID() itemId!: string;

  @IsOptional() @IsString() @MaxLength(300) description?: string;

  /// Quantity in the CHOSEN unit (e.g. 5 cartons). The server converts it into
  /// the base-unit quantity that stock actually receives.
  @IsString() quantity!: string;

  /// Chosen unit label or ItemUnit id. Omit for a legacy/base-unit line.
  @IsOptional() @IsString() @MaxLength(40) unitName?: string;
  @IsOptional() @IsUUID() unitId?: string;

  /// When omitted, the supplier's price list (or the item's own purchase
  /// price) decides.
  @IsOptional() @IsString() unitPrice?: string;

  @IsOptional() @Transform(({ value }) => typeof value === 'number' && Number.isFinite(value) ? String(value) : value) @IsString() taxRate?: string;

  /// The company may not claim this line's tax back. It is part of what the
  /// goods cost, so it goes into their value instead of the VAT account.
  @IsOptional() @IsBoolean() nonDeductibleTax?: boolean;

  /// The department, administrative unit or project the cost was incurred for.
  @IsOptional() @IsUUID() costCenterId?: string;

  /// The shelf the goods are put on. It must belong to the invoice warehouse.
  @IsOptional() @IsUUID() storageLocationId?: string;

  /// The lot these goods arrive in. A lot-controlled item needs a lot number at posting.
  @IsOptional() @IsString() @MaxLength(60) batchNumber?: string;
  @IsOptional() @IsDateString() batchProductionDate?: string;
  @IsOptional() @IsDateString() batchExpiryDate?: string;

  /// PERCENT or AMOUNT for this line's discount, applied before tax.
  @IsOptional() @IsIn(['PERCENT', 'AMOUNT']) discountType?: string;
  @IsOptional() @IsString() discountPercent?: string;
  @IsOptional() @IsString() discountAmount?: string;
}

export class PurchaseLandedCostChargeDto {
  @IsString() @MinLength(1) @MaxLength(120) description!: string;
  @IsString() amount!: string;
  @IsOptional() @IsString() taxRate?: string;
}

export class CreatePurchaseInvoiceDto {
  @IsDateString() invoiceDate!: string;
  @IsOptional() @IsDateString() dueDate?: string;
  @IsUUID() supplierId!: string;
  @IsOptional() @IsString() @MaxLength(60) supplierReference?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  /// The version of the invoice the page opened; required when a draft is edited.
  @IsOptional() @IsString() @MaxLength(40) expectedUpdatedAt?: string;

  /// Named freight, shipping, duties, and other acquisition costs. Each charge
  /// is retained for editing and reporting; their sum is allocated across
  /// stock lines in exact proportion to line value.
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true })
  @Type(() => PurchaseLandedCostChargeDto)
  landedCostCharges?: PurchaseLandedCostChargeDto[];

  /// Legacy aggregate accepted for older clients. When both fields are sent,
  /// it must equal the sum of `landedCostCharges`.
  @IsOptional() @IsString() landedCostAmount?: string;

  /// The warehouse the goods arrive in. Omit to use the branch's default.
  @IsOptional() @IsUUID() warehouseId?: string;

  /// Paid out of a box or bank as the bill is entered. Posting then writes the
  /// settlement into the invoice's own journal entry - supplier debited, box
  /// credited - instead of leaving the supplier owed and needing a payment
  /// voucher afterwards.
  @IsOptional() @IsBoolean() isCash?: boolean;

  /// Which box or bank. Omit to use the company's default cash account, set
  /// once in the settings; when neither is given the save is refused with the
  /// reason and the fix.
  @IsOptional() @IsUUID() cashAccountId?: string;

  /// A discount on the document as a whole, applied before tax and allocated
  /// across the lines in exact proportion to their net value.
  @IsOptional() @IsIn(['PERCENT', 'AMOUNT']) discountType?: string;
  @IsOptional() @IsString() discountPercent?: string;
  @IsOptional() @IsString() discountAmount?: string;

  /// A foreign currency code (for example USD). Omit for the company currency. When given,
  /// every line price and any amount discount is typed in that currency.
  @IsOptional() @IsString() @MaxLength(3) currency?: string;
  /// Company-currency units for one unit of `currency`. Omit to use the saved rate on or before the invoice date.
  @IsOptional() @Transform(({ value }) => typeof value === 'number' && Number.isFinite(value) ? String(value) : value) @IsString() @MaxLength(30) exchangeRate?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => PurchaseInvoiceLineDto)
  lines!: PurchaseInvoiceLineDto[];
}

export class ListPurchaseInvoicesDto {
  @IsOptional() @IsUUID() supplierId?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsNumber() @Min(1) @Type(() => Number) page?: number = 1;
  @IsOptional() @IsNumber() @Min(1) @Type(() => Number) pageSize?: number = 50;
}
