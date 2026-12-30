import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';

import { AuthUser } from '../common/decorators/current-user.decorator';
import type { PluginCoreApi } from './plugin-core';
import { PluginCore } from './plugin-core';
import { PluginDatabase, PluginQuery } from './plugin-db.service';
import { pickerPermissionsByRoute } from './plugin-manifest';
import { pluginDirectory } from './plugin-paths';
import { PLUGIN_CODE_FILE } from './plugin-package';
import { InstalledPlugin, PluginStore } from './plugin-store';

/** What a route handler is given. Everything it can reach is scoped to its own schema. */
export interface PluginHandlerContext {
  user: AuthUser;
  companyId: string;
  params: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
  /** Queries against the add-on's own schema, inside one transaction. */
  db: PluginQuery;
  /**
   * The core operations this add-on declared, performed by the program under
   * the signed-in person's own permissions. Anything it did not declare is
   * absent, not merely refused.
   */
  core: PluginCoreApi;
  /** Refuses with an Arabic message the shell shows as it is. */
  fail: (messageAr: string, status?: number) => never;
  logger: Logger;
}

export interface PluginRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Relative to `/api/v1/plugins/<id>/`; `:name` marks a parameter. */
  path: string;
  /** A permission the add-on declared in its manifest. */
  permission: string;
  handler: (context: PluginHandlerContext) => unknown | Promise<unknown>;
}

export interface PluginActivation {
  routes: PluginRoute[];
}

/** A refusal an add-on raised on purpose, with the words the person should read. */
export class PluginFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'PluginFailure';
  }
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Runs installed add-ons inside the program's own process.
 *
 * This is the same trade every on-premise ERP makes: an add-on is trusted code
 * the administrator installed deliberately, and it gets the machine's
 * privileges. What it does *not* get is the rest of the database by accident -
 * its queries run with its own schema first on `search_path`, and its routes
 * only exist while it is enabled for the company making the request.
 */
@Injectable()
export class PluginRuntime implements OnModuleInit {
  private readonly logger = new Logger('Plugins');
  private readonly loaded = new Map<string, PluginRoute[]>();
  /// The permissions that may read each picker route, per add-on: a dropdown
  /// on a form must be readable by whoever may open that form.
  private readonly pickers = new Map<string, Map<string, string[]>>();

  constructor(
    private readonly store: PluginStore,
    private readonly database: PluginDatabase,
    private readonly core: PluginCore,
  ) {}

  async onModuleInit(): Promise<void> {
    const installed = await this.store.list().catch((error: Error) => {
      this.logger.error(`Add-ons could not be read at startup: ${error.message}`);
      return [] as InstalledPlugin[];
    });
    for (const plugin of installed) {
      if (!plugin.isActive) continue;
      try {
        this.load(plugin);
      } catch (error) {
        this.logger.error(`Add-on ${plugin.id} failed to load and is not running: ${(error as Error).message}`);
      }
    }

    // An add-on the registry recorded as stopped, but that a company is still
    // paying for, is tried once more on every start: the build that refused its
    // code is often not the build running now. If it loads, it is marked active
    // again and its menus come back without anybody switching it off and on -
    // which is exactly what a shop that upgraded the program expects. If it
    // still cannot load, nothing changes and the log says why.
    for (const plugin of installed) {
      if (plugin.isActive) continue;
      if (!plugin.companies.some((company) => company.enabled)) continue;
      try {
        this.load(plugin);
        await this.store.setActive(plugin.id, true);
        this.logger.log(`Add-on ${plugin.id} was stopped and its code loads on this build: running again`);
      } catch (error) {
        this.logger.error(
          `Add-on ${plugin.id} is still stopped: ${(error as Error).message}`,
        );
      }
    }
    if (this.loaded.size > 0) {
      this.logger.log(`Add-ons running: ${[...this.loaded.keys()].join(', ')}`);
    }
  }

  /** Loads (or reloads) one add-on from its folder. */
  load(plugin: InstalledPlugin): PluginRoute[] {
    const file = join(pluginDirectory(plugin.id), PLUGIN_CODE_FILE);
    if (!existsSync(file)) {
      throw new Error(`ملف كود الإضافة «${plugin.id}» غير موجود في مجلد الإضافات. أعد تركيب الإضافة.`);
    }
    // Re-read from disk on every load: an update replaces the file and must not
    // leave the previous copy running from Node's require cache.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    delete require.cache[require.resolve(file)];
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const entry = require(file) as { activate?: (context: unknown) => PluginActivation };
    if (!entry || typeof entry.activate !== 'function') {
      throw new Error(
        `الإضافة «${plugin.id}» لا تحتوي على دالة activate في ${PLUGIN_CODE_FILE}. الحزمة غير صالحة: اطلب من المورّد نسخة سليمة.`,
      );
    }
    const activation = entry.activate({
      pluginId: plugin.id,
      schema: `plugin_${plugin.id.replace(/-/g, '_')}`,
      logger: this.logger,
    });
    const routes = this.validate(plugin, activation);
    this.loaded.set(plugin.id, routes);
    this.pickers.set(plugin.id, pickerPermissionsByRoute(plugin.manifest));
    return routes;
  }

  unload(pluginId: string): void {
    this.loaded.delete(pluginId);
    this.pickers.delete(pluginId);
  }

  /**
   * The permissions that may read one of the add-on's picker routes.
   *
   * The route's own permission is checked by the caller; this adds the screens
   * whose forms are filled from it, so a person who may open the form is not
   * handed an empty dropdown.
   */
  pickerPermissionsFor(pluginId: string, routePath: string): string[] {
    return this.pickers.get(pluginId)?.get(routePath) ?? [];
  }

  isLoaded(pluginId: string): boolean {
    return this.loaded.has(pluginId);
  }

  routesFor(pluginId: string): PluginRoute[] {
    return this.loaded.get(pluginId) ?? [];
  }

  /** Finds the route that answers a request, or null. */
  match(pluginId: string, method: string, segments: string[]): { route: PluginRoute; params: Record<string, string> } | null {
    const wanted = method.toUpperCase();
    for (const route of this.routesFor(pluginId)) {
      if (route.method !== wanted) continue;
      const parts = route.path.split('/').filter(Boolean);
      if (parts.length !== segments.length) continue;
      const params: Record<string, string> = {};
      let matched = true;
      for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index];
        if (part.startsWith(':')) {
          params[part.slice(1)] = decodeURIComponent(segments[index]);
          continue;
        }
        if (part !== segments[index]) {
          matched = false;
          break;
        }
      }
      if (matched) return { route, params };
    }
    return null;
  }

  /** Runs a matched route inside the add-on's own schema. */
  async invoke(
    pluginId: string,
    route: PluginRoute,
    context: Omit<PluginHandlerContext, 'db' | 'fail' | 'logger' | 'core'>,
  ): Promise<unknown> {
    const plugin = await this.store.get(pluginId);
    if (!plugin) {
      throw new PluginFailure(404, `الإضافة «${pluginId}» مش مركبة على البرنامج.`);
    }
    return this.database.withSchema(pluginId, context.companyId, async (db) =>
      route.handler({
        ...context,
        db,
        core: this.core.apiFor(plugin, context.user),
        logger: this.logger,
        fail: (messageAr: string, status = 400): never => {
          throw new PluginFailure(status, messageAr);
        },
      }),
    );
  }

  /**
   * A route is refused at load time, not at request time, when it could reach
   * a permission it never declared or a method the frame does not serve: a
   * broken add-on must fail loudly during installation, while the
   * administrator is still looking at the screen.
   */
  private validate(plugin: InstalledPlugin, activation: PluginActivation): PluginRoute[] {
    const declared = new Set((plugin.manifest.permissions ?? []).map((permission) => permission.code));
    const routes = Array.isArray(activation?.routes) ? activation.routes : [];
    if (routes.length === 0) {
      throw new Error(
        `الإضافة «${plugin.id}» لا توفر أي مسار. الحزمة غير صالحة: اطلب من المورّد نسخة سليمة.`,
      );
    }
    const seen = new Set<string>();
    return routes.map((route) => {
      const method = String(route.method ?? '').toUpperCase();
      if (!METHODS.has(method)) {
        throw new Error(`الإضافة «${plugin.id}» تعرّف مساراً بطريقة غير مدعومة: ${String(route.method)}.`);
      }
      const path = String(route.path ?? '').replace(/^\/+/, '');
      if (!path || path.includes('..') || path.includes('?')) {
        throw new Error(`الإضافة «${plugin.id}» تعرّف مساراً غير صالح: «${String(route.path)}».`);
      }
      const permission = String(route.permission ?? '');
      if (!declared.has(permission)) {
        throw new Error(
          `الإضافة «${plugin.id}» تطلب صلاحية «${permission}» في مسار ${method} ${path} وهي غير معلنة في ملف تعريف الإضافة.`,
        );
      }
      const key = `${method} ${path}`;
      if (seen.has(key)) {
        throw new Error(`الإضافة «${plugin.id}» تعرّف المسار ${key} مرتين.`);
      }
      seen.add(key);
      if (typeof route.handler !== 'function') {
        throw new Error(`الإضافة «${plugin.id}» تعرّف المسار ${key} بدون دالة معالجة.`);
      }
      return { ...route, method: method as PluginRoute['method'], path, permission };
    });
  }
}
