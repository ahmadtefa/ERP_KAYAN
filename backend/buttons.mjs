#!/usr/bin/env node
/**
 * Every button an add-on offers, checked against the code that must answer it.
 *
 * A manifest declares screens; a screen names the endpoint it reads and the
 * actions it offers; the code declares routes. A button whose action has no
 * screen, a screen whose endpoint has no route, or a route no screen ever calls
 * is a dead or missing button - visible here without opening the program.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);

const ADDON_ROOT = join(new URL('.', import.meta.url).pathname, '..', 'addons');
const ADDONS = {
  agriculture: join(ADDON_ROOT, 'agriculture'),
  manufacturing: join(ADDON_ROOT, 'manufacturing'),
  'manufacturing-pro': join(ADDON_ROOT, 'manufacturing-pro'),
  maintenance: join(ADDON_ROOT, 'maintenance'),
  brick: join(ADDON_ROOT, 'brick'),
  'feed-mill': join(ADDON_ROOT, 'feed-mill'),
  dairy: join(ADDON_ROOT, 'dairy'),
};

function load(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const code = require(join(dir, 'plugin.js'));
  const activation = code.activate({
    pluginId: manifest.id,
    schema: `plugin_${manifest.id.replace(/-/g, '_')}`,
    logger: { log: () => undefined },
  });
  return { manifest, routes: activation.routes ?? [] };
}

const report = [];
for (const [name, dir] of Object.entries(ADDONS)) {
  let addon;
  try {
    addon = load(dir);
  } catch (error) {
    report.push({ addon: name, problem: `does not load: ${error.message}` });
    continue;
  }
  const { manifest, routes } = addon;
  const screens = manifest.screens ?? [];
  const byId = new Map(screens.map((screen) => [screen.id, screen]));
  // A screen writes its path with {name}, the code with :name: the same route.
  const routeKey = (path, method) => `${method} ${path.replace(/\{(\w+)\}/g, ':$1')}`;
  const routeSet = new Set(routes.map((route) => routeKey(route.path, route.method)));

  const problems = [];
  // 1. every action opens a screen that exists
  for (const screen of screens) {
    for (const action of screen.actions ?? []) {
      if (!byId.has(action)) problems.push(`screen ${screen.id}: action "${action}" has no screen`);
    }
    for (const rowAction of screen.rowActions ?? []) {
      if (!byId.has(rowAction.screen)) {
        problems.push(`screen ${screen.id}: row action "${rowAction.screen}" has no screen`);
      }
    }
  }
  // 2. every screen that reads data has a route to read it
  for (const screen of screens) {
    if (!screen.endpoint) continue;
    const method =
      screen.method ?? (screen.type === 'form' ? 'POST' : 'GET');
    if (!routeSet.has(routeKey(screen.endpoint, method))) {
      problems.push(`screen ${screen.id}: no ${method} ${screen.endpoint}`);
    }
  }
  // 3. every route is reachable from some screen (a route nobody calls is a
  //    button that was never drawn, or one drawn under another name)
  const used = new Set();
  for (const screen of screens) {
    if (!screen.endpoint) continue;
    for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
      if (routeSet.has(routeKey(screen.endpoint, method))) used.add(routeKey(screen.endpoint, method));
    }
  }
  // A field can name a route of its own: that is how a picker is filled.
  for (const screen of screens) {
    for (const field of screen.fields ?? []) {
      const route = field && field.route;
      if (typeof route === 'string' && routeSet.has(routeKey(route, 'GET'))) used.add(routeKey(route, 'GET'));
    }
  }
  for (const route of routes) {
    const key = routeKey(route.path, route.method);
    if (!used.has(key) && !/^(reports|screens|settings|pick)/.test(route.path)) {
      problems.push(`route ${key} is not opened by any screen`);
    }
  }
  // 4. a list screen with no columns shows an empty table
  for (const screen of screens) {
    if (screen.type === 'list' && (screen.columns ?? []).length === 0) {
      problems.push(`screen ${screen.id}: list with no columns`);
    }
  }

  const listScreens = screens.filter((s) => s.type === 'list').length;
  const forms = screens.filter((s) => s.type === 'form').length;
  const reports = screens.filter((s) => s.type === 'report').length;
  report.push({
    addon: name,
    screens: screens.length,
    list: listScreens,
    forms,
    reports,
    actions: screens.reduce((sum, s) => sum + (s.actions ?? []).length, 0),
    routes: routes.length,
    problems,
  });
}

for (const entry of report) {
  if (entry.problem) {
    console.log(`\n== ${entry.addon}: ${entry.problem}`);
    continue;
  }
  console.log(
    `\n== ${entry.addon}: ${entry.screens} screens (${entry.list} list, ${entry.forms} form, ${entry.reports} report), ${entry.actions} actions, ${entry.routes} routes, ${entry.problems.length} problems`,
  );
  for (const problem of entry.problems) console.log(`   - ${problem}`);
}
