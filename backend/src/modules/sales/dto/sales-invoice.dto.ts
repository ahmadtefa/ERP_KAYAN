import { Transform, Type } from 'class-transformer';
import {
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
  ValidateNested,
} from 'class-validator';

export class LineLocationAllocationDto {
  @IsUUID() storageLocationId!: string;
  /// In the same unit as the line's own `quantity`.
  @IsString() quantity!: string;
}

export class SalesInvoiceLineDto {
  @IsOptional() @IsUUID() itemId?: string;
  @IsOptional() @IsBoolean() isAdditionalCharge?: boolean;

  /// Optional: when an item is given the item's name is used instead, so a
  /// quick invoice does not force the user to retype what the item already says.
  @IsOptional() @IsString() @MaxLength(300) description?: string;

  /// Quantities and prices are strings so no binary floating-point rounding
  /// happens before the value reaches the server. This is the quantity in the
  /// CHOSEN unit (e.g. 1 carton); the server converts it to the base unit for
  /// stock using the item's factor.
  @IsString() quantity!: string;

  /// The unit the quantity is expressed in. Omit for legacy/base-unit lines.
  /// Either the ItemUnit id or its label may be sent; the resolved factor and
  /// label are frozen onto the document.
  @IsOptional() @IsString() @MaxLength(40) unitName?: string;
  @IsOptional() @IsUUID() unitId?: string;

  /// When omitted, the customer's price list (or the item's own price)
  /// decides, so the same list is not retyped on every invoice.
  @IsOptional() @IsString() unitPrice?: string;

  /// Percent. Omitted, null, blank and whitespace-only values mean zero.
  @IsOptional() @Transform(({ value }) => typeof value === 'number' && Number.isFinite(value) ? String(value) : value) @IsString() taxRate?: string;

  /// The department, administrative unit or project this revenue belongs to.
  /// Optional: an invoice that does not need cost analysis stays as it was.
  @IsOptional() @IsUUID() costCenterId?: string;

  /// PERCENT or AMOUNT. When omitted, a percent is assumed if one is given,
  /// which is the shape older clients send.
  @IsOptional() @IsIn(['PERCENT', 'AMOUNT']) discountType?: string;

  /// The line discount. Percent is 0-100; amount is money and may not exceed
  /// the line value. The server resolves the other representation itself.
  @IsOptional() @IsString() discountPercent?: string;
  @IsOptional() @IsString() discountAmount?: string;

  /// Where the goods come from, picked by the seller; may split the line over
  /// several locations. The quantities must add up to `quantity`.
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => LineLocationAllocationDto)
  locationAllocations?: LineLocationAllocationDto[];
}

export class CreateSalesInvoiceDto {
  @IsDateString() invoiceDate!: string;
  @IsOptional() @IsDateString() dueDate?: string;
  /// When the goods were delivered or received; the delivery-date payment term counts from it.
  @IsOptional() @IsDateString() deliveryDate?: string;
  @IsUUID() customerId!: string;
  /// A foreign currency code (for example USD). Omit for the company currency. When given,
  /// every line price and any amount discount is typed in that currency.
  @IsOptional() @IsString() @MaxLength(3) currency?: string;
  /// Company-currency units for one unit of `currency`. Omit to use the saved rate on or before the invoice date.
  @IsOptional() @Transform(({ value }) => typeof value === 'number' && Number.isFinite(value) ? String(value) : value) @IsString() @MaxLength(30) exchangeRate?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;

  /// Editing a draft: the `updatedAt` the editor loaded. When it no longer matches, someone else saved
  /// in between and the edit is refused instead of silently overwriting their work.
  @IsOptional() @IsString() @MaxLength(40) expectedUpdatedAt?: string;

  /// The key this creation carries. A retry after a dropped connection sends
  /// the same key and gets the invoice it already created, instead of a second
  /// one. A new invoice always carries a new key.
  @IsOptional() @IsString() @MaxLength(120) idempotencyKey?: string;

  /// The warehouse the goods leave. Omit to use the branch's default.
  @IsOptional() @IsUUID() warehouseId?: string;

  /// Paid into a box or bank as the invoice is issued. Posting then writes the
  /// settlement into the invoice's own journal entry - box debited, customer
  /// credited - instead of leaving the customer owing and needing a receipt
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

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SalesInvoiceLineDto)
  lines!: SalesInvoiceLineDto[];
}

export class ListInvoicesDto {
  @IsOptional() @IsUUID() customerId?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsNumber() @Min(1) @Type(() => Number) page?: number = 1;
  @IsOptional() @IsNumber() @Min(1) @Type(() => Number) pageSize?: number = 50;
}
