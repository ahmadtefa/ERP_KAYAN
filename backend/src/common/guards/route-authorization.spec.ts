import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * Every route must say who may call it.
 *
 * The permission guard allows a route that declares nothing, which is the right
 * default for the framework and the wrong default for a product: a new endpoint
 * that forgets its decorator is open to every signed-in user. This test walks
 * the controllers and fails when a route declares neither `@Public()`,
 * `@RequirePermissions()`, a guard, nor a permission check inside its handler.
 *
 * Routes that were already like this before the rule are listed below with the
 * reason they are acceptable. The list is a baseline, not a permission: it may
 * shrink, never grow.
 */
const ROOT = join(__dirname, '..', '..');
const ALLOWED = new Set<string>([
  'modules/auth/auth.controller.ts Post download-ticket', // self-service: the principal is the subject of the call
  'modules/auth/auth.controller.ts Post logout', // self-service: the principal is the subject of the call
  'modules/company/companies.controller.ts Get logo/:companyId', // the caller reads their own company record and branding
  'modules/company/companies.controller.ts Get my-branding', // the caller reads their own company record and branding
  'modules/company/companies.controller.ts Get my-edition', // the caller reads their own company record and branding
  'modules/company/company.controller.ts Get branches', // the caller reads their own company record and branding
  'modules/company/company.controller.ts Get logo', // the caller reads their own company record and branding
  'modules/company/company.controller.ts Get profile', // the caller reads their own company record and branding
  'modules/export/export.controller.ts Get capabilities', // the catalogue of exports, no document data
  'modules/export/export.controller.ts Get lists', // the catalogue of exports, no document data
  'modules/inventory/inventory-print.controller.ts Get reports/reorder/pdf', // BASELINE: read-only report print, permission review pending
  'modules/inventory/inventory-print.controller.ts Get reports/reorder/print', // BASELINE: read-only report print, permission review pending
  'modules/inventory/inventory-print.controller.ts Get reports/slow-moving/pdf', // BASELINE: read-only report print, permission review pending
  'modules/inventory/inventory-print.controller.ts Get reports/slow-moving/print', // BASELINE: read-only report print, permission review pending
  'modules/inventory/inventory-print.controller.ts Get reports/stock-take-variance/print', // BASELINE: read-only report print, permission review pending
  'modules/inventory/inventory-print.controller.ts Get reports/valuation/pdf', // BASELINE: read-only report print, permission review pending
  'modules/inventory/inventory-print.controller.ts Get reports/valuation/print', // BASELINE: read-only report print, permission review pending
  'modules/licensing/licensing.controller.ts Get /', // licence calls: verified by signature, no business data
  'modules/licensing/licensing.controller.ts Get events', // licence calls: verified by signature, no business data
  'modules/licensing/licensing.controller.ts Get request-code', // licence calls: verified by signature, no business data
  'modules/licensing/licensing.controller.ts Get status', // licence calls: verified by signature, no business data
  'modules/licensing/licensing.controller.ts Post activate', // licence calls: verified by signature, no business data
  'modules/licensing/licensing.controller.ts Post company', // licence calls: verified by signature, no business data
  'modules/licensing/licensing.controller.ts Post renew', // licence calls: verified by signature, no business data
  'modules/licensing/licensing.controller.ts Post seats', // licence calls: verified by signature, no business data
  'modules/licensing/licensing.controller.ts Post transfer', // licence calls: verified by signature, no business data
  'plugins/plugin.controller.ts Get screens', // what the shell may draw for this company, no add-on data
]);

const DECLARED = /@Public\(|@RequirePermissions\(|@UseGuards\(/;
// A handler that asks the caller's own permission set, or a helper that does.
const CHECKED = /RequirePermissions|require[A-Z]\w*\(|allowed[A-Z]?\w*\(|isSuperAdmin|permissions\.includes|canRead|assert[A-Z]\w*\(/;

function controllers(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      found.push(...controllers(path));
    } else if (name.endsWith('.controller.ts') && !name.endsWith('.spec.ts')) {
      found.push(path);
    }
  }
  return found;
}

function routesIn(file: string): string[] {
  const lines = readFileSync(file, 'utf8').split('\n');
  const classAt = lines.findIndex((line) => /^export class \w+Controller/.test(line));
  if (classAt < 0) return [];
  const controllerAt = lines.findLastIndex((line, index) => index < classAt && line.includes('@Controller('));
  const classBlock = lines.slice(controllerAt < 0 ? 0 : controllerAt, classAt).join('\n');
  if (DECLARED.test(classBlock)) return [];

  const unguarded: string[] = [];
  lines.forEach((line, index) => {
    const match = /^\s*@(Get|Post|Put|Patch|Delete)\((.*)\)/.exec(line);
    if (!match) return;
    const above = lines.slice(Math.max(0, index - 4), index).join('\n');
    let end = index + 1;
    const below: string[] = [];
    while (end < lines.length && end < index + 14) {
      const next = lines[end];
      if (!next.trimStart().startsWith('@') && /^\s*(async\s+)?[A-Za-z_]\w*\s*\(/.test(next)) break;
      below.push(next);
      end += 1;
    }
    if (DECLARED.test(above + '\n' + below.join('\n'))) return;

    const body: string[] = [];
    let cursor = end + 1;
    while (cursor < lines.length && !/^\s{2}@/.test(lines[cursor])) {
      body.push(lines[cursor]);
      cursor += 1;
    }
    if (CHECKED.test(body.join('\n'))) return;

    const path = match[2].replace(/^['"]|['"]$/g, '');
    const name = relative(ROOT, file).split(sep).join('/').replace(/^\.\//, '');
    unguarded.push(`${name} ${match[1]} ${path || '/'}`);
  });
  return unguarded;
}

describe('route authorization', () => {
  const routes = controllers(ROOT).flatMap((file) => routesIn(file));

  it('has no route that is open because it declares nothing', () => {
    const unexplained = routes.filter((route) => !ALLOWED.has(route));
    expect(unexplained).toEqual([]);
  });

  it('does not keep an allowlist entry for a route that no longer exists', () => {
    const present = new Set(routes);
    const stale = [...ALLOWED].filter((route) => !present.has(route));
    // A stale entry is how a baseline turns into a hiding place.
    expect(stale).toEqual([]);
  });
});
