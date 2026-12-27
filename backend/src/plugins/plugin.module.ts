import { Module } from '@nestjs/common';

import { AccountingModule } from '../modules/accounting/accounting.module';
import { InventoryModule } from '../modules/inventory/inventory.module';
import { SalesModule } from '../modules/sales/sales.module';
import { PluginController } from './plugin.controller';
import { PluginCore } from './plugin-core';
import { PluginDatabase } from './plugin-db.service';
import { PluginMonthlyScheduler } from './plugin-monthly.scheduler';
import { PluginRuntime } from './plugin-runtime';
import { PluginService } from './plugin.service';
import { PluginStore } from './plugin-store';

/**
 * The add-on frame.
 *
 * Everything an add-on needs in order to exist, and nothing about any
 * particular add-on: the registry of what is installed, the code loader, the
 * schema database, and the routes. An installation with no add-ons still loads
 * this module - it is the frame, not an add-on.
 */
@Module({
  controllers: [PluginController],
  // The frame needs the ledger because an add-on may ask it to post; the
  // accounting module stays the only place that knows how a journal entry is
  // written. The same holds for stock and sales: an add-on that moves goods or
  // raises an invoice asks those modules, and never writes their tables itself.
  imports: [AccountingModule, InventoryModule, SalesModule],
  providers: [PluginStore, PluginDatabase, PluginRuntime, PluginService, PluginCore, PluginMonthlyScheduler],
  exports: [PluginService, PluginStore, PluginRuntime],
})
export class PluginsModule {}
