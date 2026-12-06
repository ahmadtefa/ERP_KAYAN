import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/// A route without @RequirePermissions is open to every signed-in user: the
/// permissions guard lets it through and relies on the handler to check.
/// That is a fine arrangement while the check is really there, and a silent
/// hole the day somebody adds a route and forgets it. This test walks the
/// inventory and purchasing controllers and fails on any route that declares
/// no permission and shows no internal permission check, naming the route so
/// the person who added it knows what to fix.
const MODULES = ['inventory', 'purchases'];
const ROOT = join(__dirname, '..');

interface Route {
  file: string;
  line: number;
  method: string;
  path: string;
  window: string;
}

function controllers(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.controller.ts'))
    .map((name) => join(dir, name));
}

function routesOf(file: string): Route[] {
  const lines = readFileSync(file, 'utf8').split('\n');
  const found: Route[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s*@(Get|Post|Put|Patch|Delete)\(([^)]*)\)/.exec(lines[index]);
    if (!match) continue;
    // The handler runs until the next route decorator: everything in between
    // is either its decorators or its body.
    let end = index + 1;
    while (end < lines.length && !/^\s*@(Get|Post|Put|Patch|Delete)\(/.test(lines[end])) end += 1;
    found.push({
      // Always with forward slashes: the guard table below is keyed that way,
      // and on Windows the separator is a backslash, which made every entry in
      // it miss and the test fail on a route that is really guarded.
      file: file.slice(ROOT.length + 1).replaceAll('\\', '/'),
      line: index + 1,
      method: match[1].toUpperCase(),
      path: match[2].replace(/['"]/g, '').trim(),
      window: lines.slice(index, end).join('\n'),
    });
  }
  return found;
}

/// Routes whose permission check lives in a private helper the handler calls.
/// Each entry names the helper, so the next person can read the check instead
/// of trusting the entry.
const GUARDED_IN_HELPER: Record<string, string> = {
  'inventory/inventory-analysis.controller.ts:56 GET ': 'hasReportPermission per report + resolveInventoryReportAccess',
  'inventory/inventory-print.controller.ts:87 GET reports/valuation/print': 'valuationFor -> reportAccess(user, ...)',
  'inventory/inventory-print.controller.ts:98 GET reports/valuation/pdf': 'valuationFor -> reportAccess(user, ...)',
  'inventory/inventory-print.controller.ts:109 GET reports/slow-moving/print': 'slowMovingFor -> reportAccess(user, ...)',
  'inventory/inventory-print.controller.ts:120 GET reports/slow-moving/pdf': 'slowMovingFor -> reportAccess(user, ...)',
  'inventory/inventory-print.controller.ts:131 GET reports/reorder/print': 'reorderFor -> reportAccess(user, ...)',
  'inventory/inventory-print.controller.ts:142 GET reports/reorder/pdf': 'reorderFor -> reportAccess(user, ...)',
  'inventory/inventory-print.controller.ts:153 GET reports/stock-take-variance/print': 'varianceFor -> reportAccess(user, ...)',
};

const routeKey = (route: Route) => `${route.file}:${route.line} ${route.method} ${route.path}`;

describe('inventory and purchasing routes declare how they are guarded', () => {
  const all = MODULES.flatMap((name) => controllers(join(ROOT, name)).flatMap(routesOf));

  it('finds the routes it is meant to check', () => {
    expect(all.length).toBeGreaterThan(100);
  });

  it('every route either requires a permission or checks one inside the handler', () => {
    const open = all.filter(
      (route) =>
        !route.window.includes('@RequirePermissions') &&
        !route.window.includes('@UseGuards') &&
        // An internal check is either a direct permission test or a call to
        // an assert/ensure/require helper that performs one (assertDocumentAccess,
        // assertReportPermission, ...). The test names the route when it is
        // neither, so a helper cannot hide a route that checks nothing.
        !/permissions\.includes\(|hasReportPermission\(|reportAccess\(|this\.(assert|ensure|require)[A-Z]\w*\(/.test(
          route.window,
        ) &&
        !(routeKey(route) in GUARDED_IN_HELPER),
    );
    expect(open.map(routeKey)).toEqual([]);
  });
});
