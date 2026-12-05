import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

/// REQUIRES BUSINESS DECISION: the password policy below is a placeholder
/// chosen for safety, not a company rule. Length beats complexity, so the
/// requirement is twelve characters rather than a character-class mixture.
export class CreateUserDto {
  @IsString() @MaxLength(60) username!: string;
  @IsString() @MaxLength(200) fullNameEn!: string;
  @IsString() @MaxLength(200) fullNameAr!: string;
  @IsOptional() @IsEmail() @MaxLength(200) email?: string;
  @IsString() @MinLength(12) @MaxLength(200) password!: string;
  @IsOptional() @IsBoolean() isSuperAdmin?: boolean;
  @IsOptional() @IsArray() @ArrayUnique() @IsUUID('4', { each: true })
  roleIds?: string[];
  @IsOptional() @IsArray() @ArrayUnique() @IsUUID('4', { each: true })
  branchIds?: string[];
  /// Grant one user extra permissions on top of their roles. Codes come from
  /// the permission catalogue; the server checks each one before saving.
  @IsOptional() @IsArray() @ArrayUnique() @IsString({ each: true })
  @MaxLength(120, { each: true })
  extraPermissions?: string[];
  /// Permissions explicitly withheld from this one person. A deny beats every
  /// role, so this is the only way to stop a finance role posting for one
  /// clerk without forking the role.
  @IsOptional() @IsArray() @ArrayUnique() @IsString({ each: true })
  @MaxLength(120, { each: true })
  deniedPermissions?: string[];
}

export class UpdateUserDto {
  @IsOptional() @IsString() @MaxLength(200) fullNameEn?: string;
  @IsOptional() @IsString() @MaxLength(200) fullNameAr?: string;
  @IsOptional() @IsEmail() @MaxLength(200) email?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsArray() @ArrayUnique() @IsUUID('4', { each: true })
  roleIds?: string[];
  @IsOptional() @IsArray() @ArrayUnique() @IsUUID('4', { each: true })
  branchIds?: string[];
  /// Optimistic checks for callers replacing role or direct-grant sets.
  @ValidateIf((_, value) => value !== undefined) @IsArray() @ArrayUnique() @IsUUID('4', { each: true })
  expectedRoleIds?: string[];
  @ValidateIf((_, value) => value !== undefined) @IsArray() @ArrayUnique() @IsString({ each: true })
  @MaxLength(120, { each: true })
  expectedExtraPermissions?: string[];
  /// Replaces the user's extra permission grants. Omit to leave them alone;
  /// send [] to remove them all.
  @ValidateIf((_, value) => value !== undefined) @IsArray() @ArrayUnique() @IsString({ each: true })
  @MaxLength(120, { each: true })
  extraPermissions?: string[];
  @ValidateIf((_, value) => value !== undefined) @IsArray() @ArrayUnique() @IsString({ each: true })
  @MaxLength(120, { each: true })
  expectedDeniedPermissions?: string[];
  /// Replaces the denied set. Omit to leave it alone; send [] to clear it.
  @ValidateIf((_, value) => value !== undefined) @IsArray() @ArrayUnique() @IsString({ each: true })
  @MaxLength(120, { each: true })
  deniedPermissions?: string[];
}

/// What the user form asks before saving: "if I tick these, what will the
/// person actually be able to do?". Nothing is written.
export class PreviewUserPermissionsDto {
  @IsOptional() @IsUUID('4')
  userId?: string;
  @IsOptional() @IsArray() @ArrayUnique() @IsUUID('4', { each: true })
  roleIds?: string[];
  @IsOptional() @IsArray() @ArrayUnique() @IsString({ each: true })
  @MaxLength(120, { each: true })
  extraPermissions?: string[];
  @IsOptional() @IsArray() @ArrayUnique() @IsString({ each: true })
  @MaxLength(120, { each: true })
  deniedPermissions?: string[];
}

export class ChangePasswordDto {
  @IsString() @MinLength(12) @MaxLength(200) password!: string;
}

/// The badge code a scanner types, or null to remove the badge.
export class SetBadgeDto {
  @IsOptional() @ValidateIf((_o, value) => value !== null) @IsString() @MaxLength(80) code?: string | null;
}

export class ListUsersDto {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsBoolean() @Type(() => Boolean) includeInactive?: boolean;
}
