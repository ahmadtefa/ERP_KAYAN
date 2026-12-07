import { Module } from '@nestjs/common';

import { PluginController } from './plugin.controller';
import { PluginDatabase } from './plugin-db.service';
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
  providers: [PluginStore, PluginDatabase, PluginRuntime, PluginService],
  exports: [PluginService, PluginStore, PluginRuntime],
})
export class PluginsModule {}
