import { Transform, Type } from 'class-transformer';
import {
  Allow,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateItemDto {
  @IsString() @MaxLength(30) code!: string;
  @IsOptional() @IsString() @MaxLength(200) nameEn?: string;
  @IsOptional() @IsString() @MaxLength(200) nameAr?: string;

  @IsOptional() @IsString() @MaxLength(20) unit?: string;
  @IsOptional() @IsString() @MaxLength(60) barcode?: string;

  /// Amounts travel as strings so no precision is lost before the database.
  @IsOptional() @IsString() salePrice?: string;

  /// What the item costs to buy. It is the default on a purchase line, so a
  /// buyer does not retype last month's price, and it is what the reorder
  /// report prices a suggested order at.
  @IsOptional() @IsString() purchasePrice?: string;

  /// At or below this quantity the item needs reordering. 0 means "not
  /// watched", which is different from "order when stock runs out".
  @IsOptional() @IsString() reorderLevel?: string;

  /// How many days the supplier takes to deliver this item, 1 to 180. Empty
  /// means "use the supplier's own lead time, then the company default", which
  /// is a different statement from a zero.
  @IsOptional() @IsString() leadTimeDays?: string;

  @IsOptional() @IsString() categoryId?: string;

  /// Percent, e.g. "14" for 14%.
  /// REQUIRES BUSINESS DECISION: the statutory rate.
  @IsOptional() @Transform(({ value }) => typeof value === 'number' && Number.isFinite(value) ? String(value) : value) @IsString() taxRate?: string;

  @IsOptional() @IsBoolean() isStockTracked?: boolean;

  /// Whether every movement on this item has to name the lot it came from.
  /// Optional, and off when it is left out, so a caller that never heard of
  /// lots creates an item that behaves exactly as it did before.
  @IsOptional() @IsBoolean() requiresBatch?: boolean;
  /// Where the item was made, printed on quotations. Optional: the program
  /// never guesses a country.
  @IsOptional() @IsString() @MaxLength(80) countryOfOrigin?: string;

  @IsOptional() @IsString() @MaxLength(1000) notes?: string;

  /// Opening stock for a newly created item. Both must be given together;
  /// the pair posts inventory / opening equity and writes the stock movement,
  /// so the item is visible in the stock screen immediately. Entering opening
  /// stock here is refused once the branch has an opening-balance document -
  /// then the item belongs in that document instead.
  @IsOptional() @IsString() openingQuantity?: string;
  @IsOptional() @IsString() openingUnitCost?: string;
  @IsOptional() @IsString() openingStorageLocationId?: string;
  /// The warehouse the form named as the target; the save refuses if it is no longer the target.
  @IsOptional() @IsString() openingWarehouseId?: string;

  /// The packing table: one row per unit, each carrying its own factor back
  /// to the base unit, barcode and prices. Left `undefined` the catalogue is
  /// not touched; an empty list is a statement that the form showed none.
  ///
  /// Rows are deliberately loose here and validated in `unit-input.ts`, so
  /// the messages that reach an operator come from one place with the numbers
  /// they typed quoted back at them, not from a decorator.
  @IsOptional() @IsArray() @Allow() units?: ItemUnitRowDto[];
}

export class ItemUnitRowDto {
  /// Present when the row already exists; the server then edits that row
  /// instead of matching on a name that may have just changed.
  @IsOptional() @IsString() id?: string;

  @IsString() @MaxLength(40) unit!: string;

  /// How many base units one of these is, e.g. "12" for a carton of 12.
  @IsOptional() @IsString() factor?: string;

  @IsOptional() @IsString() @MaxLength(60) barcode?: string;

  @IsOptional() @IsString() salePrice?: string;
  @IsOptional() @IsString() purchasePrice?: string;

  @IsOptional() @IsString() @MaxLength(20) abbreviation?: string;
  @IsOptional() @IsBoolean() allowFraction?: boolean;
  @IsOptional() @IsBoolean() usedInSales?: boolean;
  @IsOptional() @IsBoolean() usedInPurchases?: boolean;
  @IsOptional() @IsNumber() sortOrder?: number;
}

export class UpdateItemDto {
  /// The item's `updatedAt` as the editor loaded it. A save whose token no
  /// longer matches is refused, so one user's save cannot overwrite another
  /// user's newer edit. Older clients that omit it keep the old behaviour.
  @IsOptional() @IsString() @MaxLength(40) expectedUpdatedAt?: string;
  @IsOptional() @IsString() @MaxLength(200) nameEn?: string;
  @IsOptional() @IsString() @MaxLength(200) nameAr?: string;
  @IsOptional() @IsString() @MaxLength(20) unit?: string;
  @IsOptional() @IsString() @MaxLength(60) barcode?: string;
  @IsOptional() @IsString() salePrice?: string;
  @IsOptional() @IsString() purchasePrice?: string;
  @IsOptional() @IsString() reorderLevel?: string;
  @IsOptional() @IsString() leadTimeDays?: string;
  @IsOptional() @IsString() categoryId?: string;
  @IsOptional() @Transform(({ value }) => typeof value === 'number' && Number.isFinite(value) ? String(value) : value) @IsString() taxRate?: string;
  @IsOptional() @IsBoolean() isStockTracked?: boolean;
  /// Turning lot tracking on or off for an existing item. Left out, the flag
  /// keeps whatever it had, so an older editor cannot clear it by omission.
  @IsOptional() @IsBoolean() requiresBatch?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsString() @MaxLength(80) countryOfOrigin?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;

  /// The full packing table as the form currently shows it. Omitting it
  /// leaves the existing units alone; sending it makes the item match it.
  @IsOptional() @IsArray() @Allow() units?: ItemUnitRowDto[];
}

export class ListItemsDto {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsBoolean() @Type(() => Boolean) includeInactive?: boolean;
  @IsOptional() @IsNumber() @Min(1) @Type(() => Number) page?: number = 1;
  @IsOptional() @IsNumber() @Min(1) @Type(() => Number) pageSize?: number = 50;
  /// `balance` orders the catalogue by its on-hand total over every warehouse
  /// of the company; anything else keeps the catalogue's own order (code).
  @IsOptional() @IsIn(['balance']) sort?: string;
  @IsOptional() @IsIn(['asc', 'desc']) dir?: string;
}
