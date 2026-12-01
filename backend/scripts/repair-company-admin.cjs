#!/usr/bin/env node
/**
 * Puts a company's administrator back to work after a company restore, without
 * touching any business data.
 *
 * What it changes, and nothing else:
 *   1. grants the account's roles every permission this build ships;
 *   2. marks the account as system administrator in its company;
 *   3. writes one audit row for each of the two.
 * It never touches invoices, stock, parties, documents, accounts or settings.
 *
 * Run it from the installed server folder, which has node.exe and node_modules:
 *
 *   node.exe repair-company-admin.cjs --company CODE --username admin
 *   node.exe repair-company-admin.cjs --company CODE --username admin --dry-run
 *   node.exe repair-company-admin.cjs --undo repair-company-admin-undo.json
 *
 * It reads DATABASE_URL from %ProgramData%\KAYAN-ERP\kayan.env when it is not
 * already in the environment.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');

const UNDO_FILE = 'repair-company-admin-undo.json';

function parseArgs(argv) {
  const args = { dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--dry-run') args.dryRun = true;
    else if (flag === '--company') args.company = argv[++i];
    else if (flag === '--username') args.username = argv[++i];
    else if (flag === '--undo') args.undoFile = argv[++i];
  }
  return args;
}

function connectionString() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const roots = [
    process.env.ProgramData,
    'C:\\ProgramData',
  ].filter(Boolean);
  for (const root of roots) {
    const file = path.join(root, 'KAYAN-ERP', 'kayan.env');
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = /^\s*DATABASE_URL\s*=\s*(.+?)\s*$/.exec(line);
      if (match) return match[1].replace(/^"|"$/g, '');
    }
  }
  throw new Error('DATABASE_URL was not found. Set it, or pass it in the environment.');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const client = new Client({ connectionString: connectionString() });
  await client.connect();
  try {
    if (args.undoFile) await undo(client, args.undoFile);
    else await repair(client, args);
  } finally {
    await client.end();
  }
}

async function undo(client, file) {
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  const removed = await client.query(
    'DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = ANY($2::uuid[])',
    [saved.roleId, saved.addedPermissionIds],
  );
  await client.query('UPDATE users SET "isSuperAdmin" = $1 WHERE id = $2', [
    saved.previousIsSuperAdmin,
    saved.userId,
  ]);
  console.log(
    `Undone: ${removed.rowCount} grant(s) removed, and ${saved.username} is ${saved.previousIsSuperAdmin ? '' : 'no longer '}a system administrator.`,
  );
}

async function repair(client, args) {
  const companies = (
    await client.query(
      `SELECT id, code, "nameEn" FROM companies
        WHERE "deletedAt" IS NULL ${args.company ? 'AND code = $1' : ''}
        ORDER BY "createdAt"`,
      args.company ? [args.company] : [],
    )
  ).rows;
  if (companies.length === 0) throw new Error('No company matched.');
  if (companies.length > 1) {
    throw new Error(
      `More than one company matched (${companies.map((c) => c.code).join(', ')}); pass --company CODE.`,
    );
  }
  const company = companies[0];

  const users = (
    await client.query(
      `SELECT id, username, "isSuperAdmin" FROM users
        WHERE "companyId" = $1 AND "deletedAt" IS NULL ${args.username ? 'AND username = $2' : ''}
        ORDER BY "createdAt"`,
      args.username ? [company.id, args.username] : [company.id],
    )
  ).rows;
  if (users.length === 0) throw new Error(`No account matched in ${company.code}.`);
  if (users.length > 1) {
    throw new Error(
      `More than one account matched (${users.map((u) => u.username).join(', ')}); pass --username.`,
    );
  }
  const user = users[0];

  // The roles the account actually holds; the company's ADMIN role is the
  // fallback when the restore left no assignment behind.
  const roles = (
    await client.query(
      `SELECT DISTINCT r.id, r.code FROM roles r
         JOIN user_roles ur ON ur."roleId" = r.id
        WHERE ur."userId" = $1 AND r."deletedAt" IS NULL`,
      [user.id],
    )
  ).rows;
  if (roles.length === 0) {
    const adminRole = (
      await client.query(
        `SELECT id, code FROM roles
          WHERE code = 'ADMIN' AND "deletedAt" IS NULL
            AND ("companyId" = $1 OR "companyId" IS NULL)
          ORDER BY ("companyId" IS NULL) LIMIT 1`,
        [company.id],
      )
    ).rows[0];
    if (!adminRole) {
      throw new Error(
        `The account holds no role and ${company.code} has no ADMIN role. Run the role catalogue pass, then this again.`,
      );
    }
    roles.push(adminRole);
  }

  const permissions = (await client.query('SELECT id, code FROM permissions')).rows;
  if (permissions.length === 0) {
    throw new Error('The permission catalogue is empty. Nothing was changed.');
  }

  const plan = [];
  for (const role of roles) {
    const held = new Set(
      (
        await client.query('SELECT "permissionId" FROM role_permissions WHERE "roleId" = $1', [
          role.id,
        ])
      ).rows.map((row) => row.permissionId),
    );
    const missing = permissions.filter((permission) => !held.has(permission.id));
    plan.push({ role, missing });
  }

  console.log(`Company: ${company.code} (${company.nameEn})`);
  console.log(`Account: ${user.username} (system administrator: ${user.isSuperAdmin})`);
  for (const entry of plan) {
    console.log(`Role ${entry.role.code}: ${entry.missing.length} grant(s) to add`);
  }
  console.log(`Catalogue: ${permissions.length} permissions`);

  if (args.dryRun) {
    console.log('Dry run: nothing was changed.');
    return;
  }

  const saved = {
    companyId: company.id,
    userId: user.id,
    username: user.username,
    roleId: plan[0].role.id,
    previousIsSuperAdmin: user.isSuperAdmin,
    addedPermissionIds: [],
  };

  await client.query('BEGIN');
  try {
    for (const entry of plan) {
      for (const permission of entry.missing) {
        await client.query(
          'INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [entry.role.id, permission.id],
        );
        if (entry.role.id === saved.roleId) saved.addedPermissionIds.push(permission.id);
      }
    }
    await client.query('UPDATE users SET "isSuperAdmin" = true WHERE id = $1', [user.id]);
    await client.query(
      `INSERT INTO audit_logs ("id", "companyId", "userId", action, entity, "entityId", "beforeJson", "afterJson", "ipAddress", "userAgent", "createdAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,NULL,$9,NOW())`,
      [
        randomUUID(),
        company.id,
        user.id,
        'repair.role_permissions_granted',
        'roles',
        saved.roleId,
        JSON.stringify({ roles: roles.map((r) => r.code), granted: plan.reduce((n, e) => n + e.missing.length, 0) }),
        JSON.stringify({ permissions: permissions.length }),
        'scripts/repair-company-admin.cjs',
      ],
    );
    await client.query(
      `INSERT INTO audit_logs ("id", "companyId", "userId", action, entity, "entityId", "beforeJson", "afterJson", "ipAddress", "userAgent", "createdAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,NULL,$9,NOW())`,
      [
        randomUUID(),
        company.id,
        user.id,
        user.isSuperAdmin ? 'repair.super_admin_kept' : 'repair.super_admin_granted',
        'users',
        user.id,
        JSON.stringify({ isSuperAdmin: user.isSuperAdmin }),
        JSON.stringify({ isSuperAdmin: true }),
        'scripts/repair-company-admin.cjs',
      ],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }

  fs.writeFileSync(UNDO_FILE, `${JSON.stringify(saved, null, 2)}\n`);
  console.log(
    `Done: ${saved.addedPermissionIds.length} grant(s) added to ${plan[0].role.code}, and ${user.username} is a system administrator.`,
  );
  console.log(`Nothing else was touched. Undo record: ${UNDO_FILE}`);
  console.log(`To undo: node.exe repair-company-admin.cjs --undo ${UNDO_FILE}`);
  console.log('Start the program and sign in again.');
}

main().catch((error) => {
  console.error(`Failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
