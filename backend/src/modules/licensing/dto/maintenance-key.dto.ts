import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { MAINTENANCE_ACTIONS, MaintenanceAction } from '../license-maintenance';

/// A repair, asked for by name, with the key the issuer signed for it.
///
/// The action is a closed list: a key can authorise a repair, but the product
/// decides what that repair does, so a name outside this list is refused before
/// anything is read.
export class MaintenanceKeyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(8000)
  key!: string;

  @IsIn(MAINTENANCE_ACTIONS as unknown as string[])
  action!: MaintenanceAction;
}
