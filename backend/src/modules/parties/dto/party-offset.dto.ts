import { IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

/// One settlement of a firm's debt to the shop against the shop's debt to it.
/// The amount is a string so the decimal it carries is the one the shop typed.
export class CreatePartyOffsetDto {
  @IsUUID() customerId!: string;
  @IsUUID() supplierId!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}/) offsetDate!: string;
  @IsString() @MaxLength(30) amount!: string;
  @IsOptional() @IsString() @MaxLength(120) reference?: string | null;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string | null;
  @IsOptional() @IsUUID() branchId?: string | null;
}

export class ListPartyOffsetsDto {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}/) to?: string;
  @IsOptional() @IsUUID() customerId?: string;
  @IsOptional() @IsUUID() supplierId?: string;
}

export class PreviewPartyOffsetDto {
  @IsUUID() customerId!: string;
  @IsUUID() supplierId!: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}/) asOf?: string;
}

export class ReversePartyOffsetDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string | null;
}
