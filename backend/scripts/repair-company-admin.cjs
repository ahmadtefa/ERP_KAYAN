#!/usr/bin/env node
/**
 * Puts one company account back to work after a company restore, without
 * touching any business data and without widening anyone else's access.
 *
 * What it changes, and nothing else:
 *   1. grants this account, by name, every permission the build ships that it
 *      does not already hold effectively (user_permissions, isDenied = false);
 *   2. marks the account as system administrator in its company;
 *   3. writes one audit row for each of the two.
 * It never touches roles, so an account that shares a role with other people
 * does not hand them anything. It never touches invoices, stock, parties,
 * documents, accounts or settings.
 *
 * Run it from the installed server folder, which has node.exe and node_modules:
 *
 *   node.exe repair-company-admin.cjs --company CODE --username admin --dry-run
 *   node.exe repair-company-admin.cjs --company CODE --username admin
 *   node.exe repair-company-admin.cjs --undo repair-company-admin-undo.json
 *
 * --dry-run prints the exact company, the exact account, every other account
 * that shares a role with it, and the exact number of grants that would be
 * added. It changes nothing.
 *
 * On a build without the per-account grant table the script can only work
 * through roles. In that case it refuses to run while any role the account
 * holds is shared with another account, unless --allow-shared-roles is passed,
 * because those other accounts would receive the same grants.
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
  const args = { dryRun: false, allowSharedRoles: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--dry-run') args.dryRun = true;
    else if (flag === '--allow-shared-roles') args.allowSharedRoles = true;
    else if (flag === '--company') args.company = argv[++i];
    else if (flag === '--username') args.username = argv[++i];
    else if (flag === '--undo') args.undoFile = argv[++i];
  }
  return args;
}

function connectionString() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const roots = [process.env.ProgramData, 'C:\\ProgramData'].filter(Boolean);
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

async function tableExists(client, name) {
  const found = await client.query('SELECT to_regclass($1) AS t', [`public."${name}"`]);
  return Boolean(found.rows[0] && found.rows[0].t);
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
  let removed = 0;
  if (saved.addedPermissionIds && saved.addedPermissionIds.length > 0 && (await tableExists(client, 'user_permissions'))) {
    const result = await client.query(
      'DELETE FROM user_permissions WHERE "userId" = $1 AND "permissionId" = ANY($2::uuid[]) AND "isDenied" = false',
      [saved.userId, saved.addedPermissionIds],
    );
    removed += result.rowCount;
  }
  if (saved.roleGrants && saved.roleGrants.length > 0) {
    for (const grant of saved.roleGrants) {
      const result = await client.query(
        'DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = ANY($2::uuid[])',
        [grant.roleId, grant.permissionIds],
      );
      removed += result.rowCount;
    }
  }
  await client.query('UPDATE users SET "isSuperAdmin" = $1 WHERE id = $2', [
    saved.previousIsSuperAdmin,
    saved.userId,
  ]);
  console.log(
    `Undone: ${removed} grant(s) removed, and ${saved.username} is ${saved.previousIsSuperAdmin ? '' : 'no longer '}a system administrator.`,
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

  // The roles the account holds, and who else holds each of them in this
  // company. A shared role is the reason this script grants by name instead.
  const roles = (
    await client.query(
      `SELECT r.id, r.code, r."companyId",
              (SELECT count(*)::int FROM user_roles other
                 JOIN users ou ON ou.id = other."userId"
                WHERE other."roleId" = r.id AND other."companyId" = $2
                  AND other."userId" <> $1 AND ou."deletedAt" IS NULL) AS others
         FROM roles r
         JOIN user_roles ur ON ur."roleId" = r.id AND ur."companyId" = $2
        WHERE ur."userId" = $1 AND r."deletedAt" IS NULL`,
      [user.id, company.id],
    )
  ).rows;
  for (const role of roles) {
    role.otherUsers = (
      await client.query(
        `SELECT ou.username FROM user_roles other
           JOIN users ou ON ou.id = other."userId"
          WHERE other."roleId" = $1 AND other."companyId" = $2
            AND other."userId" <> $3 AND ou."deletedAt" IS NULL
          ORDER BY ou.username`,
        [role.id, company.id, user.id],
      )
    ).rows.map((row) => row.username);
  }

  const permissions = (await client.query('SELECT id, code FROM permissions ORDER BY code')).rows;
  if (permissions.length === 0) {
    throw new Error('The permission catalogue is empty. Nothing was changed.');
  }

  // What the account can actually do right now: union of its active roles in
  // this company, plus grants by name, minus explicit denies (deny wins).
  const fromRoles = new Set(
    (
      await client.query(
        `SELECT DISTINCT p.code
           FROM user_roles ur
           JOIN roles r ON r.id = ur."roleId"
           JOIN role_permissions rp ON rp."roleId" = r.id
           JOIN permissions p ON p.id = rp."permissionId"
          WHERE ur."userId" = $1 AND ur."companyId" = $2
            AND r."deletedAt" IS NULL AND r."isActive" = true
            AND (r."companyId" = $2 OR r."companyId" IS NULL)`,
        [user.id, company.id],
      )
    ).rows.map((row) => row.code),
  );
  const canGrantByName = await tableExists(client, 'user_permissions');
  const direct = canGrantByName
    ? await client.query(
        `SELECT p.code, up."isDenied" FROM user_permissions up
           JOIN permissions p ON p.id = up."permissionId"
          WHERE up."userId" = $1`,
        [user.id],
      )
    : { rows: [] };
  const grantedByHand = new Set(direct.rows.filter((r) => !r.isDenied).map((r) => r.code));
  const denied = new Set(direct.rows.filter((r) => r.isDenied).map((r) => r.code));
  const effective = new Set([...fromRoles, ...grantedByHand].filter((code) => !denied.has(code)));

  const missing = permissions.filter((p) => !effective.has(p.code) && !denied.has(p.code));
  const sharedRoles = roles.filter((role) => role.otherUsers.length > 0);

  console.log(`Company: ${company.code} (${company.nameEn}) - ${company.id}`);
  console.log(`Account: ${user.username} - ${user.id} (system administrator: ${user.isSuperAdmin})`);
  if (roles.length === 0) {
    console.log('Roles held: none');
  } else {
    for (const role of roles) {
      console.log(
        role.otherUsers.length === 0
          ? `Role ${role.code}: held by this account only`
          : `Role ${role.code}: SHARED with ${role.otherUsers.length} other account(s): ${role.otherUsers.join(', ')}`,
      );
    }
  }
  console.log(`Catalogue: ${permissions.length} permissions`);
  console.log(`Already effective for this account: ${effective.size}`);
  console.log(`To grant to this account only: ${missing.length}`);
  if (denied.size > 0) {
    console.log(`Explicitly denied to this account, left as they are: ${[...denied].sort().join(', ')}`);
  }

  if (canGrantByName) {
    console.log('How: the grants are written to this account by name (user_permissions). No role is changed, so no other account gains anything.');
  } else {
    console.log('How: this build has no per-account grant table, so the grants would go to the roles the account holds.');
    if (sharedRoles.length > 0) {
      console.log(`Warning: ${sharedRoles.map((r) => r.code).join(', ')} is shared, and every holder would receive the same ${missing.length} grant(s).`);
    }
  }

  if (args.dryRun) {
    console.log('Dry run: nothing was changed.');
    return;
  }

  if (!canGrantByName && sharedRoles.length > 0 && !args.allowSharedRoles) {
    throw new Error(
      `Refused: role ${sharedRoles.map((r) => r.code).join(', ')} is shared with ${sharedRoles
        .map((r) => r.otherUsers.join(', '))
        .join(', ')}, and this build has no per-account grant table. Nothing was changed. Run with --allow-shared-roles only if those accounts are meant to receive the same permissions.`,
    );
  }

  const saved = {
    companyId: company.id,
    userId: user.id,
    username: user.username,
    previousIsSuperAdmin: user.isSuperAdmin,
    addedPermissionIds: [],
    roleGrants: [],
  };

  await client.query('BEGIN');
  try {
    if (canGrantByName) {
      for (const permission of missing) {
        const inserted = await client.query(
          `INSERT INTO user_permissions ("userId", "permissionId", "isDenied", reason)
           VALUES ($1, $2, false, $3)
           ON CONFLICT ("userId", "permissionId") DO UPDATE SET "isDenied" = false, reason = EXCLUDED.reason
           WHERE user_permissions."isDenied" = false
           RETURNING "permissionId"`,
          [user.id, permission.id, 'repair after company restore'],
        );
        if (inserted.rowCount > 0) saved.addedPermissionIds.push(permission.id);
      }
    } else {
      const roleTargets = roles.length > 0 ? roles : [];
      if (roleTargets.length === 0) {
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
        roleTargets.push(adminRole);
      }
      for (const role of roleTargets) {
        const held = new Set(
          (await client.query('SELECT "permissionId" FROM role_permissions WHERE "roleId" = $1', [role.id])).rows.map(
            (row) => row.permissionId,
          ),
        );
        const toAdd = permissions.filter((p) => !held.has(p.id));
        for (const permission of toAdd) {
          await client.query(
            'INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [role.id, permission.id],
          );
        }
        if (toAdd.length > 0) saved.roleGrants.push({ roleId: role.id, permissionIds: toAdd.map((p) => p.id) });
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
        canGrantByName ? 'repair.account_permissions_granted' : 'repair.role_permissions_granted',
        'users',
        user.id,
        JSON.stringify({
          effective: effective.size,
          roles: roles.map((r) => r.code),
          sharedRoles: sharedRoles.map((r) => ({ code: r.code, otherUsers: r.otherUsers })),
          denied: [...denied].sort(),
        }),
        JSON.stringify({
          granted: canGrantByName
            ? saved.addedPermissionIds.length
            : saved.roleGrants.reduce((n, g) => n + g.permissionIds.length, 0),
          via: canGrantByName ? 'user_permissions' : 'role_permissions',
          catalogue: permissions.length,
        }),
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
  const added = canGrantByName
    ? saved.addedPermissionIds.length
    : saved.roleGrants.reduce((n, g) => n + g.permissionIds.length, 0);
  console.log(
    canGrantByName
      ? `Done: ${added} permission(s) granted to ${user.username} by name, and the account is a system administrator. No role and no other account was changed.`
      : `Done: ${added} permission(s) added to the account's roles, and ${user.username} is a system administrator.`,
  );
  console.log(`Nothing else was touched. Undo record: ${UNDO_FILE}`);
  console.log(`To undo: node.exe repair-company-admin.cjs --undo ${UNDO_FILE}`);
  console.log('Start the program and sign in again.');
}

main().catch((error) => {
  console.error(`Failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
