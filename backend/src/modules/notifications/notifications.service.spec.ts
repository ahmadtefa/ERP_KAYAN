import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  NOTIFICATION_KINDS,
  STOCK_ABOVE_MAXIMUM,
  STOCK_BELOW_MINIMUM,
  STOCK_EXPIRED,
  STOCK_EXPIRED_WRITE_OFF_PENDING,
  STOCK_EXPIRY_SOON,
  STOCK_OUT_OF_STOCK,
  STOCK_TRANSFER_RECEIPT_REQUIRED,
} from './notification-kinds';
import { NotificationsService } from './notifications.service';

const D = (value: string | number) => new Prisma.Decimal(value);
const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE = '33333333-3333-4333-8333-333333333333';
const ITEM = '44444444-4444-4444-8444-444444444444';
const LOT = '55555555-5555-4555-8555-555555555555';
const TODAY = new Date('2026-03-01T00:00:00.000Z');
const days = (offset: number) => new Date(TODAY.getTime() + offset * 86_400_000);

/// The notification centre: what it shows, to whom, and how often it repeats.
///
/// The centre is the one screen that can leak a fact a person is not allowed to
/// know, so the filters are the point: a row is visible only to somebody who
/// holds its permission, whose branch it belongs to, whose role it was
/// addressed to, and whose shelves it sits on. The scanner half is about
/// telling the truth once - the same lot does not shout every hour, and an
/// alert that stopped being true is closed rather than left standing.
describe('notifications', () => {
  type Row = Record<string, any>;

  function fieldMatches(actual: unknown, condition: unknown): boolean {
    if (condition === undefined) return true;
    if (condition === null) return actual === null || actual === undefined;
    if (
      typeof condition !== 'object' ||
      condition instanceof Date ||
      condition instanceof Prisma.Decimal
    ) {
      return actual === condition;
    }
    return Object.entries(condition as Record<string, any>).every(([operator, value]) => {
      switch (operator) {
        case 'in':
          return (value as unknown[]).includes(actual as never);
        case 'notIn':
          return !(value as unknown[]).includes(actual as never);
        case 'not':
          return value === null ? actual !== null && actual !== undefined : actual !== value;
        case 'gt':
          return Number(actual) > Number(value);
        case 'gte':
          return Number(actual) >= Number(value);
        case 'lt':
          return Number(actual) < Number(value);
        case 'lte':
          return Number(actual) <= Number(value);
        case 'has':
          return Array.isArray(actual) && actual.includes(value);
        case 'hasSome':
          return Array.isArray(actual) && (value as unknown[]).some((one) => actual.includes(one));
        case 'isEmpty': {
          const rows = (actual ?? []) as unknown[];
          return value === true ? rows.length === 0 : rows.length > 0;
        }
        default:
          return true;
      }
    });
  }

  function matches(row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([key, condition]) => {
      if (key === 'AND') return (condition as Row[]).every((part) => matches(row, part));
      if (key === 'OR') return (condition as Row[]).some((part) => matches(row, part));
      return fieldMatches(row[key], condition);
    });
  }

  function makeHarness(seed: { notifications?: Row[]; settings?: Row[]; userStates?: Row[] } = {}) {
    const state = {
      notifications: (seed.notifications ?? []) as Row[],
      settings: (seed.settings ?? []) as Row[],
      userStates: (seed.userStates ?? []) as Row[],
      lots: [] as Row[],
      thresholds: [] as Row[],
      onHand: [] as Array<{ warehouseId: string; itemId: string; quantity: string }>,
      audits: [] as Row[],
      // The business scanners read these; empty means "nothing to say", which
      // is also what a fresh company looks like.
      salesOrders: [] as Row[],
      purchaseOrders: [] as Row[],
      journalEntries: [] as Row[],
      stockTakes: [] as Row[],
      stockDocuments: [] as Row[],
      salesInvoices: [] as Row[],
      purchaseInvoices: [] as Row[],
      balances: [] as Row[],
      auditLogs: [] as Row[],
    };
    let nextId = 1;

    const findNotification = (where: Row): Row | undefined => {
      if (where.companyId_dedupeKey) {
        const key = where.companyId_dedupeKey;
        return state.notifications.find(
          (row) => row.companyId === key.companyId && row.dedupeKey === key.dedupeKey,
        );
      }
      if (where.id) return state.notifications.find((row) => row.id === where.id);
      return state.notifications.find((row) => matches(row, where));
    };

    const sortRows = (rows: Row[], orderBy?: Row[] | Row) => {
      const keys = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
      if (keys.length === 0) return rows;
      return [...rows].sort((left, right) => {
        for (const key of keys) {
          const [field, direction] = Object.entries(key)[0];
          const a = left[field];
          const b = right[field];
          if (a === b) continue;
          const numeric = field === 'severityRank';
          const one = numeric ? Number(a) : new Date(a as string).getTime();
          const two = numeric ? Number(b) : new Date(b as string).getTime();
          return direction === 'desc' ? two - one : one - two;
        }
        return 0;
      });
    };

    const prisma: Record<string, any> = {
      notification: {
        findMany: jest.fn(async (args: Row = {}) => {
          const rows = sortRows(
            state.notifications.filter((row) => matches(row, args.where)),
            args.orderBy,
          );
          const skip = args.skip ?? 0;
          const take = args.take ?? rows.length;
          return rows.slice(skip, skip + take).map((row) => ({ ...row }));
        }),
        count: jest.fn(
          async (args: Row = {}) =>
            state.notifications.filter((row) => matches(row, args.where)).length,
        ),
        findFirst: jest.fn(async (args: Row = {}) => {
          const found = state.notifications.find((row) => matches(row, args.where));
          return found ? { ...found } : null;
        }),
        findUnique: jest.fn(async (args: Row = {}) => {
          const found = findNotification(args.where ?? {});
          return found ? { ...found } : null;
        }),
        upsert: jest.fn(async (args: Row) => {
          const found = findNotification(args.where);
          if (!found) {
            const created = { id: `notification-${nextId++}`, ...args.create };
            state.notifications.push(created);
            return { ...created };
          }
          if (state.notifications.filter((row) => row.dedupeKey === found.dedupeKey).length > 1) {
            throw new Error('duplicate key');
          }
          Object.assign(found, args.update);
          return { ...found };
        }),
        update: jest.fn(async (args: Row) => {
          const found = findNotification(args.where);
          if (!found) throw new Error('missing notification');
          Object.assign(found, args.data);
          return { ...found };
        }),
        updateMany: jest.fn(async (args: Row) => {
          const rows = state.notifications.filter((row) => matches(row, args.where));
          for (const row of rows) Object.assign(row, args.data);
          return { count: rows.length };
        }),
      },
      notificationSetting: {
        findMany: jest.fn(async (args: Row = {}) =>
          state.settings.filter((row) => matches(row, args.where)).map((row) => ({ ...row })),
        ),
        findUnique: jest.fn(async (args: Row = {}) => {
          const key = args.where?.companyId_type;
          const found = state.settings.find(
            (row) => row.companyId === key?.companyId && row.type === key?.type,
          );
          return found ? { ...found } : null;
        }),
        upsert: jest.fn(async (args: Row) => {
          const found = state.settings.find(
            (row) =>
              row.companyId === args.where.companyId_type.companyId &&
              row.type === args.where.companyId_type.type,
          );
          if (found) {
            Object.assign(found, args.update);
            return { ...found };
          }
          const created = { id: `setting-${nextId++}`, ...args.create };
          state.settings.push(created);
          return { ...created };
        }),
      },
      notificationUserState: {
        findMany: jest.fn(async (args: Row = {}) =>
          state.userStates
            .filter((row) => matches(row, args.where))
            .map((row) => ({ ...row })),
        ),
        upsert: jest.fn(async (args: Row) => {
          const key = args.where.notificationId_userId;
          const found = state.userStates.find(
            (row) =>
              row.notificationId === key.notificationId && row.userId === key.userId,
          );
          if (found) {
            Object.assign(found, args.update);
            return { ...found };
          }
          const created = {
            id: `user-state-${nextId++}`,
            createdAt: new Date(),
            dismissedAt: null,
            ...args.create,
          };
          state.userStates.push(created);
          return { ...created };
        }),
        updateMany: jest.fn(async (args: Row) => {
          const rows = state.userStates.filter((row) => matches(row, args.where));
          for (const row of rows) Object.assign(row, args.data);
          return { count: rows.length };
        }),
        createMany: jest.fn(async (args: Row) => {
          for (const data of args.data as Row[]) {
            state.userStates.push({
              id: `user-state-${nextId++}`,
              createdAt: new Date(),
              dismissedAt: null,
              ...data,
            });
          }
          return { count: args.data.length };
        }),
      },
      itemBatch: {
        findMany: jest.fn(async (args: Row = {}) =>
          state.lots.filter((row) => matches(row, args.where)),
        ),
      },
      salesOrder: {
        findMany: jest.fn(async (args: Row = {}) =>
          state.salesOrders.filter((row) => matches(row, args.where)),
        ),
      },
      purchaseOrder: {
        findMany: jest.fn(async (args: Row = {}) =>
          state.purchaseOrders.filter((row) => matches(row, args.where)),
        ),
      },
      stockTakeSession: {
        findMany: jest.fn(async (args: Row = {}) =>
          state.stockTakes.filter((row) => matches(row, args.where)),
        ),
      },
      stockDocument: {
        findMany: jest.fn(async (args: Row = {}) =>
          state.stockDocuments.filter((row) => matches(row, args.where)),
        ),
      },
      journalEntry: {
        findMany: jest.fn(async (args: Row = {}) =>
          state.journalEntries.filter((row) => matches(row, args.where)),
        ),
      },
      salesInvoice: {
        findMany: jest.fn(async (args: Row = {}) =>
          state.salesInvoices.filter((row) => matches(row, args.where)),
        ),
      },
      purchaseInvoice: {
        findMany: jest.fn(async (args: Row = {}) =>
          state.purchaseInvoices.filter((row) => matches(row, args.where)),
        ),
      },
      warehouseStockBalance: {
        findMany: jest.fn(async (args: Row = {}) =>
          state.balances.filter((row) => matches(row, args.where)),
        ),
      },
      auditLog: {
        findMany: jest.fn(async (args: Row = {}) =>
          state.auditLogs.filter((row) => matches(row, args.where)),
        ),
      },
      itemWarehouseSetting: {
        findMany: jest.fn(async (args: Row = {}) =>
          state.thresholds.filter((row) => matches(row, args.where)),
        ),
      },
      $queryRaw: jest.fn(async () => state.onHand),
    };

    const service = new NotificationsService(prisma as never);
    return { service, prisma, state };
  }

  const notification = (overrides: Row = {}): Row => ({
    id: 'notification-1',
    companyId: COMPANY,
    branchId: BRANCH,
    warehouseId: WAREHOUSE,
    type: STOCK_EXPIRED,
    severity: 'CRITICAL',
    severityRank: 3,
    status: 'OPEN',
    audienceRoles: [],
    permission: 'inventory.stock.read',
    dedupeKey: 'STOCK_EXPIRED:lot-1',
    titleEn: 'Expired lot',
    titleAr: 'دفعة منتهية',
    bodyEn: null,
    bodyAr: null,
    entityType: 'ItemBatch',
    entityId: LOT,
    entityRef: 'LOT-1',
    actionPath: '/inventory/batches?batch=x',
    dueAt: null,
    lastRaisedAt: TODAY,
    raisedCount: 1,
    readAt: null,
    archivedAt: null,
    createdAt: TODAY,
    ...overrides,
  });

  const user = (overrides: Row = {}): Row => ({
    userId: 'user-1',
    companyId: COMPANY,
    permissions: ['inventory.stock.read'],
    branchIds: [BRANCH],
    roles: [],
    ...overrides,
  });

  // ──────────────────────────────────────────────────────────── reading

  it('shows open and read alerts by default, newest and loudest first', async () => {
    const { service, prisma } = makeHarness({
      notifications: [
        notification({ id: 'a', severityRank: 1, severity: 'INFO', createdAt: days(-3) }),
        notification({ id: 'b', severityRank: 3, createdAt: days(-2) }),
        notification({ id: 'c', severityRank: 2, severity: 'WARNING', createdAt: days(-1) }),
        notification({ id: 'd', status: 'CLOSED', createdAt: days(-4) }),
      ],
    });

    const answer = await service.list(user() as never);

    expect(answer.items.map((row) => row.id)).toEqual(['b', 'c', 'a']);
    expect(answer.total).toBe(3);
    const where = prisma.notification.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: ['OPEN', 'READ'] });
    expect(where.archivedAt).toBeNull();
    expect(prisma.notification.findMany.mock.calls[0][0].orderBy).toEqual([
      { severityRank: 'desc' },
      { createdAt: 'desc' },
    ]);
  });

  it('keeps the page size sane whatever the caller asks for', async () => {
    const { service } = makeHarness({ notifications: [notification()] });

    const first = await service.list(user() as never, { page: 0, pageSize: 5000 });
    expect(first.page).toBe(1);
    expect(first.pageSize).toBe(200);

    const second = await service.list(user() as never, { page: 3, pageSize: 0 });
    expect(second.pageSize).toBe(1);
    expect(second.page).toBe(3);
    expect(second.total).toBe(1);
    expect(second.items).toHaveLength(0);
  });

  it('filters by type and severity when the screen asks', async () => {
    const { service, prisma } = makeHarness({ notifications: [notification()] });

    await service.list(user() as never, { type: 'stock_expired', severity: 'critical' });

    const where = prisma.notification.findMany.mock.calls[0][0].where;
    expect(where.type).toBe('STOCK_EXPIRED');
    expect(where.severity).toBe('CRITICAL');
  });

  it('shows everything when the caller asks for ALL', async () => {
    const { service, prisma } = makeHarness({
      notifications: [notification(), notification({ id: 'archived', status: 'ARCHIVED' })],
    });

    const answer = await service.list(user() as never, { status: 'all' });

    expect(answer.total).toBe(2);
    expect(prisma.notification.findMany.mock.calls[0][0].where.status).toBeUndefined();
  });

  it('hides a row written for a permission the person does not hold', async () => {
    const { service } = makeHarness({
      notifications: [
        notification({ id: 'stock', permission: 'inventory.stock.read' }),
        notification({ id: 'cost', permission: 'inventory.cost.read' }),
        notification({ id: 'public', permission: null }),
      ],
    });

    const answer = await service.list(user() as never);

    expect(answer.items.map((row) => row.id)).toEqual(['stock', 'public']);
  });

  it('hides a row addressed to a role the person does not hold', async () => {
    const { service } = makeHarness({
      notifications: [
        notification({ id: 'everyone', audienceRoles: [] }),
        notification({ id: 'accountants', audienceRoles: ['ACCOUNTANT'] }),
        notification({ id: 'managers', audienceRoles: ['MANAGER', 'OWNER'] }),
      ],
    });

    const answer = await service.list(user({ roles: ['MANAGER'] }) as never);

    expect(answer.items.map((row) => row.id)).toEqual(['everyone', 'managers']);
  });

  it('restricts the list to the branches and shelves the person works in', async () => {
    const otherBranch = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const otherWarehouse = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const { service } = makeHarness({
      notifications: [
        notification({ id: 'mine' }),
        notification({ id: 'other-branch', branchId: otherBranch }),
        notification({ id: 'other-shelf', warehouseId: otherWarehouse }),
        notification({ id: 'company-wide', branchId: null, warehouseId: null }),
      ],
    });

    const answer = await service.list(
      user({ warehouseAccess: [{ warehouseId: WAREHOUSE, canView: true }] }) as never,
    );

    expect(answer.items.map((row) => row.id)).toEqual(['mine', 'company-wide']);
  });

  it('shows receipt tasks only to users who may receive at that warehouse', async () => {
    const { service } = makeHarness({
      notifications: [
        notification({
          id: 'receipt',
          type: STOCK_TRANSFER_RECEIPT_REQUIRED,
          permission: 'inventory.transfer.receive',
          entityType: 'StockTransfer',
          entityId: 'transfer-1',
        }),
        notification({ id: 'ordinary' }),
      ],
    });
    const base = {
      permissions: ['inventory.stock.read', 'inventory.transfer.receive'],
      warehouseAccess: [{ warehouseId: WAREHOUSE, canView: true, canReceive: false }],
    };
    expect((await service.list(user(base) as never)).items.map((row) => row.id)).toEqual(['ordinary']);
    expect((await service.list(user({
      ...base,
      warehouseAccess: [{ warehouseId: WAREHOUSE, canView: true, canReceive: true }],
    }) as never)).items.map((row) => row.id)).toContain('receipt');
  });

  it('does not reveal or mutate a receipt alert outside the assigned warehouse', async () => {
    const { service } = makeHarness({
      notifications: [notification({
        id: 'private-receipt',
        type: STOCK_TRANSFER_RECEIPT_REQUIRED,
        permission: 'inventory.transfer.receive',
        entityType: 'StockTransfer',
        entityId: 'transfer-private',
      })],
    });
    await expect(service.markRead(user({
      permissions: ['inventory.transfer.receive'],
      warehouseAccess: [{ warehouseId: 'different-warehouse', canView: true, canReceive: true }],
    }) as never, 'private-receipt')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('closes an obsolete workflow stage while preserving the current task', async () => {
    const { service, state } = makeHarness({
      notifications: [
        notification({ type: 'STOCK_TRANSFER_DISPATCH_REQUIRED', entityType: 'StockTransfer', entityId: 'transfer-1' }),
        notification({ type: STOCK_TRANSFER_RECEIPT_REQUIRED, entityType: 'StockTransfer', entityId: 'transfer-1', dedupeKey: `${STOCK_TRANSFER_RECEIPT_REQUIRED}:transfer-1` }),
        notification({ type: STOCK_TRANSFER_RECEIPT_REQUIRED, entityType: 'StockTransfer', entityId: 'transfer-1', dedupeKey: `${STOCK_TRANSFER_RECEIPT_REQUIRED}:transfer-1:v2` }),
        notification({ type: STOCK_TRANSFER_RECEIPT_REQUIRED, entityType: 'StockTransfer', entityId: 'other-transfer' }),
      ],
    });
    await service.resolveEntity(COMPANY, 'StockTransfer', 'transfer-1', [STOCK_TRANSFER_RECEIPT_REQUIRED]);
    expect(state.notifications.map((row) => [row.entityId, row.type, row.status])).toEqual([
      ['transfer-1', 'STOCK_TRANSFER_DISPATCH_REQUIRED', 'CLOSED'],
      ['transfer-1', STOCK_TRANSFER_RECEIPT_REQUIRED, 'OPEN'],
      ['transfer-1', STOCK_TRANSFER_RECEIPT_REQUIRED, 'CLOSED'],
      ['other-transfer', STOCK_TRANSFER_RECEIPT_REQUIRED, 'OPEN'],
    ]);
  });

  it('gives a super administrator the whole centre', async () => {
    const { service } = makeHarness({
      notifications: [
        notification({ id: 'mine' }),
        notification({ id: 'elsewhere', branchId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }),
      ],
    });

    const answer = await service.list(user({ isSuperAdmin: true, branchIds: [] }) as never);

    expect(answer.total).toBe(2);
  });

  it('counts only what the person could open', async () => {
    const { service } = makeHarness({
      notifications: [
        notification({ id: 'open' }),
        notification({ id: 'read', status: 'READ', readAt: TODAY }),
        notification({ id: 'hidden', permission: 'inventory.cost.read' }),
      ],
    });

    expect(await service.unreadCount(user() as never)).toEqual({ unread: 1 });
  });

  it('marks one alert read and keeps the first time it was read', async () => {
    const firstRead = days(-1);
    const { service, state } = makeHarness({
      notifications: [notification({ status: 'READ', readAt: firstRead })],
    });

    const answer = await service.markRead(user() as never, 'notification-1');

    expect(answer.status).toBe('READ');
    expect(answer.isRead).toBe(true);
    expect(state.notifications[0].readAt).toEqual(firstRead);
  });

  it('does not resurrect an archived alert when it is marked read', async () => {
    const { service, state } = makeHarness({
      notifications: [notification({ status: 'ARCHIVED', archivedAt: TODAY })],
    });

    const answer = await service.markRead(user() as never, 'notification-1');

    expect(answer.status).toBe('ARCHIVED');
    expect(state.notifications[0].status).toBe('ARCHIVED');
  });

  it('archives an alert and stamps it', async () => {
    const { service, state } = makeHarness({ notifications: [notification()] });

    const answer = await service.archive(user() as never, 'notification-1');

    expect(answer.status).toBe('ARCHIVED');
    expect(answer.archivedAt).toBeInstanceOf(Date);
    expect(state.notifications[0].archivedAt).toBeInstanceOf(Date);
  });

  it('marks everything visible read, and nothing else', async () => {
    const { service, state } = makeHarness({
      notifications: [
        notification({ id: 'one' }),
        notification({ id: 'two', dedupeKey: 'other' }),
        notification({ id: 'hidden', permission: 'inventory.cost.read' }),
        notification({ id: 'archived', status: 'ARCHIVED' }),
      ],
    });

    const answer = await service.markAllRead(user() as never);

    expect(answer).toEqual({ updated: 2 });
    expect(state.notifications.find((row) => row.id === 'hidden')?.status).toBe('OPEN');
    expect(state.notifications.find((row) => row.id === 'archived')?.status).toBe('ARCHIVED');
  });

  it('reports somebody else’s alert as missing, not as forbidden', async () => {
    // Saying "forbidden" would confirm the alert exists, which is the leak.
    const { service } = makeHarness({
      notifications: [notification({ permission: 'inventory.cost.read' })],
    });

    await expect(service.markRead(user() as never, 'notification-1')).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.markRead(user() as never, 'nope')).rejects.toThrow(NotFoundException);
  });

  // ─────────────────────────────────────────────────────────── settings

  it('renders every kind of alert with the default it ships with', async () => {
    const { service } = makeHarness();

    const answer = await service.settings(COMPANY);

    expect(answer.items).toHaveLength(NOTIFICATION_KINDS.length);
    const expired = answer.items.find((row) => row.type === STOCK_EXPIRED);
    expect(expired).toMatchObject({
      module: 'inventory',
      severity: 'CRITICAL',
      defaultSeverity: 'CRITICAL',
      isEnabled: true,
      repeatAfterHours: 24,
      expiryDays: [90, 60, 30, 7, 0],
    });
    const above = answer.items.find((row) => row.type === STOCK_ABOVE_MAXIMUM);
    expect(above?.repeatAfterHours).toBe(72);
    expect(above?.expiryDays).toEqual([]);
  });

  it('shows a saved setting instead of the default', async () => {
    const { service } = makeHarness({
      settings: [
        {
          companyId: COMPANY,
          type: STOCK_EXPIRY_SOON,
          isEnabled: false,
          severity: 'critical',
          expiryDays: [30, 7],
          repeatAfterHours: 6,
          roles: ['MANAGER'],
          warehouseIds: [WAREHOUSE],
        },
      ],
    });

    const item = (await service.settings(COMPANY)).items.find(
      (row) => row.type === STOCK_EXPIRY_SOON,
    );

    expect(item).toMatchObject({
      isEnabled: false,
      severity: 'critical',
      expiryDays: [30, 7],
      repeatAfterHours: 6,
      roles: ['MANAGER'],
      warehouseIds: [WAREHOUSE],
    });
  });

  it('saves the ranges, the audience and the repeat interval', async () => {
    const { service, prisma } = makeHarness();

    const saved = await service.updateSetting(COMPANY, 'user-1', STOCK_EXPIRY_SOON, {
      isEnabled: true,
      severity: 'warning',
      expiryDays: [7, 30, 30, -4, 4000],
      repeatAfterHours: 12,
      roles: ['MANAGER', '', 'CASHIER'],
      warehouseIds: [WAREHOUSE],
    });

    expect(saved).toMatchObject({
      type: STOCK_EXPIRY_SOON,
      severity: 'WARNING',
      expiryDays: [30, 7],
      repeatAfterHours: 12,
      roles: ['MANAGER', 'CASHIER'],
      warehouseIds: [WAREHOUSE],
    });
    const written = prisma.notificationSetting.upsert.mock.calls[0][0];
    expect(written.where).toEqual({
      companyId_type: { companyId: COMPANY, type: STOCK_EXPIRY_SOON },
    });
    expect(written.create.updatedBy).toBe('user-1');
  });

  it('a partial save keeps what it does not name (a disabled alert stays disabled)', async () => {
    const { service } = makeHarness();
    await service.updateSetting(COMPANY, 'user-1', STOCK_BELOW_MINIMUM, {
      isEnabled: false,
      roles: ['MANAGER'],
      warehouseIds: [WAREHOUSE],
    });

    const after = await service.updateSetting(COMPANY, 'user-1', STOCK_BELOW_MINIMUM, { severity: 'CRITICAL' });

    expect(after).toMatchObject({ isEnabled: false, severity: 'CRITICAL', roles: ['MANAGER'], warehouseIds: [WAREHOUSE] });
  });

  it('keeps the repeat interval inside a sensible range', async () => {
    const { service } = makeHarness();

    const tooSoon = await service.updateSetting(COMPANY, 'user-1', STOCK_BELOW_MINIMUM, {
      repeatAfterHours: 0,
    });
    const tooLate = await service.updateSetting(COMPANY, 'user-1', STOCK_BELOW_MINIMUM, {
      repeatAfterHours: 100_000,
    });

    expect(tooSoon?.repeatAfterHours).toBe(1);
    expect(tooLate?.repeatAfterHours).toBe(720);
  });

  it('refuses an unknown alert type or severity', async () => {
    const { service, prisma } = makeHarness();

    await expect(
      service.updateSetting(COMPANY, 'user-1', 'STOCK_IMAGINARY', { isEnabled: true }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.updateSetting(COMPANY, 'user-1', STOCK_EXPIRED, { severity: 'SHOUTING' }),
    ).rejects.toThrow(NotFoundException);
    expect(prisma.notificationSetting.upsert).not.toHaveBeenCalled();
  });

  it('does not pretend a non-expiry alert has expiry ranges', async () => {
    const { service } = makeHarness();

    const saved = await service.updateSetting(COMPANY, 'user-1', STOCK_OUT_OF_STOCK, {
      expiryDays: [30],
    });

    expect(saved?.expiryDays).toEqual([]);
  });

  // ──────────────────────────────────────────────────────────── raising

  it('writes one fact once, with the kind’s own permission and loudness', async () => {
    const { service, state } = makeHarness();

    const answer = await service.raise({
      companyId: COMPANY,
      type: STOCK_EXPIRED_WRITE_OFF_PENDING,
      titleEn: 'Write-off needed',
      titleAr: 'إعدام مطلوب',
      branchId: BRANCH,
      warehouseId: WAREHOUSE,
      entityId: LOT,
      dedupe: `STOCK_EXPIRED_WRITE_OFF_PENDING:${LOT}`,
    });

    expect(answer).toEqual({ id: expect.any(String) });
    expect(state.notifications).toHaveLength(1);
    expect(state.notifications[0]).toMatchObject({
      type: STOCK_EXPIRED_WRITE_OFF_PENDING,
      severity: 'CRITICAL',
      severityRank: 3,
      permission: 'inventory.batches.writeoff',
      status: 'OPEN',
      raisedCount: 1,
      entityType: 'ItemBatch',
    });
  });

  it('says nothing when the company switched the kind off', async () => {
    const { service, state } = makeHarness({
      settings: [
        { companyId: COMPANY, type: STOCK_EXPIRED, isEnabled: false, warehouseIds: [], roles: [] },
      ],
    });

    const answer = await service.raise({
      companyId: COMPANY,
      type: STOCK_EXPIRED,
      titleEn: 'Expired',
      titleAr: 'منتهية',
      dedupe: 'STOCK_EXPIRED:x',
    });

    expect(answer).toBeNull();
    expect(state.notifications).toHaveLength(0);
  });

  it('says nothing about a warehouse the setting excludes', async () => {
    const other = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const { service, state } = makeHarness({
      settings: [
        { companyId: COMPANY, type: STOCK_EXPIRED, isEnabled: true, warehouseIds: [other], roles: [] },
      ],
    });

    const answer = await service.raise({
      companyId: COMPANY,
      type: STOCK_EXPIRED,
      titleEn: 'Expired',
      titleAr: 'منتهية',
      warehouseId: WAREHOUSE,
      dedupe: 'STOCK_EXPIRED:x',
    });

    expect(answer).toBeNull();
    expect(state.notifications).toHaveLength(0);
  });

  it('keeps a still-true alert quiet until its repeat interval passes', async () => {
    // Ten minutes later, the same lot: the wording may improve, the row must
    // not look new, and the person must not be woken again.
    const stamp = Date.now() - 600_000;
    const { service, state } = makeHarness({
      notifications: [
        notification({
          status: 'READ',
          readAt: new Date(Date.now() - 600_000),
          lastRaisedAt: new Date(Date.now() - 600_000),
          raisedCount: 1,
        }),
      ],
    });

    await service.raise({
      companyId: COMPANY,
      type: STOCK_EXPIRED,
      titleEn: 'Expired lot (better wording)',
      titleAr: 'دفعة منتهية',
      dedupe: 'STOCK_EXPIRED:lot-1',
    });

    expect(state.notifications).toHaveLength(1);
    expect(state.notifications[0].status).toBe('READ');
    expect(state.notifications[0].raisedCount).toBe(1);
    expect(state.notifications[0].titleEn).toBe('Expired lot (better wording)');
    // The scan runs every 30 minutes: it must not restart the repeat clock.
    expect(new Date(state.notifications[0].lastRaisedAt as Date).getTime()).toBeLessThanOrEqual(stamp + 1000);
  });

  it('re-opens an alert nobody acted on once the interval has passed', async () => {
    const { service, state } = makeHarness({
      notifications: [
        notification({
          status: 'READ',
          readAt: new Date(Date.now() - 30 * 3_600_000),
          lastRaisedAt: new Date(Date.now() - 30 * 3_600_000),
          raisedCount: 2,
        }),
      ],
      userStates: [
        {
          notificationId: 'notification-1',
          userId: 'user-1',
          readAt: new Date(Date.now() - 30 * 3_600_000),
          dismissedAt: null,
        },
        {
          notificationId: 'notification-1',
          userId: 'dismissed-it',
          readAt: days(-3),
          dismissedAt: days(-3),
        },
      ],
    });

    await service.raise({
      companyId: COMPANY,
      type: STOCK_EXPIRED,
      titleEn: 'Expired lot again',
      titleAr: 'دفعة منتهية',
      dedupe: 'STOCK_EXPIRED:lot-1',
    });

    expect(state.notifications[0].status).toBe('OPEN');
    expect(state.notifications[0].raisedCount).toBe(3);
    // The repeat is a fresh prompt, so it clears read state — but only for
    // people who did not delete the alert. A deleted alert stays deleted.
    const mine = state.userStates.find((row) => row.userId === 'user-1');
    expect(mine?.readAt).toBeNull();
    const theirs = state.userStates.find((row) => row.userId === 'dismissed-it');
    expect(theirs?.readAt).toEqual(days(-3));
    expect(theirs?.dismissedAt).toEqual(days(-3));
    expect((await service.unreadCount(user() as never)).unread).toBe(1);
    expect((await service.unreadCount(user({ userId: 'dismissed-it' }) as never)).unread).toBe(0);
  });

  it('immediately reopens a resolved task when the underlying condition recurs', async () => {
    const { service, state } = makeHarness({
      notifications: [notification({ status: 'CLOSED', lastRaisedAt: new Date(), raisedCount: 1 })],
      userStates: [{ notificationId: 'notification-1', userId: 'user-1', readAt: new Date(), dismissedAt: null }],
    });
    await service.raise({ companyId: COMPANY, type: STOCK_EXPIRED, titleEn: 'Expired again', titleAr: 'منتهية مجدداً', dedupe: 'STOCK_EXPIRED:lot-1' });
    expect(state.notifications).toHaveLength(1);
    expect(state.notifications[0].status).toBe('OPEN');
    expect(state.notifications[0].raisedCount).toBe(2);
    expect(state.userStates[0].readAt).toBeNull();
  });

  it('does not re-open an archived alert', async () => {
    const { service, state } = makeHarness({
      notifications: [
        notification({
          status: 'ARCHIVED',
          archivedAt: days(-5),
          lastRaisedAt: days(-5),
          raisedCount: 4,
        }),
      ],
    });

    await service.raise({
      companyId: COMPANY,
      type: STOCK_EXPIRED,
      titleEn: 'Expired lot',
      titleAr: 'دفعة منتهية',
      dedupe: 'STOCK_EXPIRED:lot-1',
    });

    expect(state.notifications[0].status).toBe('ARCHIVED');
    expect(state.notifications[0].raisedCount).toBe(4);
  });

  it('treats a lost race with another scanner as nothing to do', async () => {
    const { service, prisma } = makeHarness();
    prisma.notification.upsert.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'test',
        meta: {},
      }),
    );

    const answer = await service.raise({
      companyId: COMPANY,
      type: STOCK_EXPIRED,
      titleEn: 'Expired',
      titleAr: 'منتهية',
      dedupe: 'STOCK_EXPIRED:x',
    });

    expect(answer).toBeNull();
  });

  // ──────────────────────────────────────────────────────────── scanning

  const lot = (overrides: Row = {}): Row => ({
    id: LOT,
    companyId: COMPANY,
    batchNumber: 'LOT-1',
    expiryDate: days(5),
    remainingQuantity: D('10'),
    unitCost: D('2'),
    status: 'OPEN',
    branchId: BRANCH,
    warehouseId: WAREHOUSE,
    item: { id: ITEM, code: 'MILK', nameEn: 'Milk', nameAr: 'حليب' },
    ...overrides,
  });

  it('warns about a lot that is close to expiry, once per band', async () => {
    const { service, state } = makeHarness();
    state.lots = [lot({ expiryDate: days(5) })];

    const first = await service.scanStock(COMPANY, TODAY);
    const second = await service.scanStock(COMPANY, TODAY);

    expect(first.raised).toBe(1);
    expect(second.raised).toBe(1);
    expect(state.notifications).toHaveLength(1);
    expect(state.notifications[0].type).toBe(STOCK_EXPIRY_SOON);
    expect(state.notifications[0].dedupeKey).toBe(`STOCK_EXPIRY_SOON:${LOT}:IN_7`);
    expect(state.notifications[0].dueAt).toEqual(days(5));
  });

  it('tells both the storekeeper and the accountant that a lot has expired', async () => {
    const { service, state } = makeHarness();
    state.lots = [lot({ expiryDate: days(-2) })];

    const answer = await service.scanStock(COMPANY, TODAY);

    expect(answer.raised).toBe(2);
    expect(state.notifications.map((row) => row.type).sort()).toEqual([
      STOCK_EXPIRED,
      STOCK_EXPIRED_WRITE_OFF_PENDING,
    ]);
    // The two rows are addressed to different permissions on purpose.
    expect(state.notifications.map((row) => row.permission).sort()).toEqual([
      'inventory.batches.writeoff',
      'inventory.stock.read',
    ]);
  });

  it('states the rule the program applies to an expired lot, not an absolute ban', async () => {
    // The item allows expired stock to be issued only with a recorded
    // approval: the alert must say that, because "may not be sold" is a rule
    // the issue path does not apply and the keeper cannot plan around.
    const { service, state } = makeHarness();
    state.lots = [lot({
      expiryDate: days(-2),
      item: { id: ITEM, code: 'MILK', nameEn: 'Milk', nameAr: 'حليب', expiredIssueNeedsApproval: true },
    })];

    await service.scanStock(COMPANY, TODAY);

    const expired = state.notifications.find((row) => row.type === STOCK_EXPIRED)!;
    expect(expired.bodyEn).toContain('recorded approval');
    expect(expired.bodyEn).not.toContain('may not be sold until it is written off');
    expect(expired.bodyAr).toContain('اعتماد');
  });

  it('says an expired lot may be written off when the item allows no issue at all', async () => {
    const { service, state } = makeHarness();
    state.lots = [lot({ expiryDate: days(-2) })];

    await service.scanStock(COMPANY, TODAY);

    const expired = state.notifications.find((row) => row.type === STOCK_EXPIRED)!;
    expect(expired.bodyEn).toContain('It may not be sold. Write it off.');
    expect(expired.bodyAr).toContain('أعدم الدفعة');
  });

  it('closes the expiry warning once the lot has expired', async () => {
    const { service, state } = makeHarness({
      notifications: [
        notification({
          id: 'warning',
          type: STOCK_EXPIRY_SOON,
          severity: 'WARNING',
          severityRank: 2,
          permission: 'inventory.stock.read',
          dedupeKey: `STOCK_EXPIRY_SOON:${LOT}:IN_7`,
        }),
      ],
    });
    state.lots = [lot({ expiryDate: days(-2) })];

    const answer = await service.scanStock(COMPANY, TODAY);

    expect(answer.closed).toBe(1);
    expect(state.notifications.find((row) => row.id === 'warning')?.status).toBe('CLOSED');
  });

  it('raises an out-of-stock alert and does not also call it below minimum', async () => {
    const { service, state } = makeHarness();
    state.lots = [];
    state.thresholds = [
      {
        companyId: COMPANY,
        warehouseId: WAREHOUSE,
        minQuantity: D('5'),
        reorderQuantity: D('8'),
        maxQuantity: D('20'),
        item: { id: ITEM, code: 'MILK', nameEn: 'Milk', nameAr: 'حليب', isActive: true, deletedAt: null },
        warehouse: { branchId: BRANCH, isActive: true, deletedAt: null },
      },
    ];
    state.onHand = [{ warehouseId: WAREHOUSE, itemId: ITEM, quantity: '0' }];

    const answer = await service.scanStock(COMPANY, TODAY);

    expect(answer.raised).toBe(1);
    expect(state.notifications[0].type).toBe(STOCK_OUT_OF_STOCK);
    expect(state.notifications[0].entityRef).toBe('MILK');
  });

  it('raises below-minimum and above-maximum against the shelf’s own figures', async () => {
    const { service, state } = makeHarness();
    state.lots = [];
    state.thresholds = [
      {
        companyId: COMPANY,
        warehouseId: WAREHOUSE,
        minQuantity: D('5'),
        reorderQuantity: D('8'),
        maxQuantity: D('20'),
        item: { id: ITEM, code: 'MILK', nameEn: 'Milk', nameAr: 'حليب', isActive: true, deletedAt: null },
        warehouse: { branchId: BRANCH, isActive: true, deletedAt: null },
      },
      {
        companyId: COMPANY,
        warehouseId: WAREHOUSE,
        minQuantity: D('5'),
        reorderQuantity: D('8'),
        maxQuantity: D('20'),
        item: { id: 'item-2', code: 'TEA', nameEn: 'Tea', nameAr: 'شاي', isActive: true, deletedAt: null },
        warehouse: { branchId: BRANCH, isActive: true, deletedAt: null },
      },
    ];
    state.onHand = [
      { warehouseId: WAREHOUSE, itemId: ITEM, quantity: '3' },
      { warehouseId: WAREHOUSE, itemId: 'item-2', quantity: '40' },
    ];

    const answer = await service.scanStock(COMPANY, TODAY);

    expect(answer.raised).toBe(2);
    expect(state.notifications.map((row) => row.type).sort()).toEqual([
      STOCK_ABOVE_MAXIMUM,
      STOCK_BELOW_MINIMUM,
    ]);
  });

  it('leaves a discontinued item and a closed warehouse alone', async () => {
    const { service, state } = makeHarness();
    state.lots = [];
    state.thresholds = [
      {
        companyId: COMPANY,
        warehouseId: WAREHOUSE,
        minQuantity: D('5'),
        reorderQuantity: D('0'),
        maxQuantity: D('0'),
        item: { id: ITEM, code: 'OLD', nameEn: 'Old', nameAr: 'قديم', isActive: false, deletedAt: null },
        warehouse: { branchId: BRANCH, isActive: true, deletedAt: null },
      },
      {
        companyId: COMPANY,
        warehouseId: WAREHOUSE,
        minQuantity: D('5'),
        reorderQuantity: D('0'),
        maxQuantity: D('0'),
        item: { id: 'item-3', code: 'X', nameEn: 'X', nameAr: 'س', isActive: true, deletedAt: null },
        warehouse: { branchId: BRANCH, isActive: false, deletedAt: null },
      },
    ];
    state.onHand = [];

    const answer = await service.scanStock(COMPANY, TODAY);

    expect(answer.raised).toBe(0);
    expect(state.notifications).toHaveLength(0);
  });

  it('respects a switched-off kind while still closing what it used to say', async () => {
    const { service, state } = makeHarness({
      settings: [
        {
          companyId: COMPANY,
          type: STOCK_EXPIRY_SOON,
          isEnabled: false,
          warehouseIds: [],
          roles: [],
          expiryDays: [30],
        },
      ],
      notifications: [
        notification({
          id: 'old-warning',
          type: STOCK_EXPIRY_SOON,
          dedupeKey: `STOCK_EXPIRY_SOON:${LOT}:IN_30`,
          severity: 'WARNING',
          severityRank: 2,
        }),
      ],
    });
    state.lots = [lot({ expiryDate: days(5) })];

    const answer = await service.scanStock(COMPANY, TODAY);

    expect(answer.raised).toBe(0);
    expect(state.notifications.find((row) => row.id === 'old-warning')?.status).toBe('CLOSED');
  });

  it('reads the expiry horizons from the saved setting', async () => {
    const { service, state } = makeHarness({
      settings: [
        {
          companyId: COMPANY,
          type: STOCK_EXPIRY_SOON,
          isEnabled: true,
          warehouseIds: [],
          roles: [],
          expiryDays: [365],
        },
      ],
    });
    state.lots = [lot({ expiryDate: days(200) })];

    const answer = await service.scanStock(COMPANY, TODAY);

    expect(answer.raised).toBe(1);
    expect(state.notifications[0].dedupeKey).toBe(`STOCK_EXPIRY_SOON:${LOT}:LATER`);
  });

  it('reports how many kinds of alert the program knows', async () => {
    const { service } = makeHarness();

    const answer = await service.scanStock(COMPANY, TODAY);

    // Every kind the program knows, stock and business alike.
    expect(answer).toEqual({ raised: 0, closed: 0, types: NOTIFICATION_KINDS.length });
  });

  // ───────────────────────────────────────── the rest of the business

  it('tells a collection clerk about an invoice that is past its date, once per age band', async () => {
    const { service, state } = makeHarness();
    state.salesInvoices = [
      {
        id: 'inv-1',
        companyId: COMPANY,
        branchId: BRANCH,
        invoiceNumber: 'SI-1',
        status: 'POSTED',
        documentType: 'INVOICE',
        dueDate: days(-3),
        totalAmount: D(1000),
        paidAmount: D(400),
        customer: { nameEn: 'Nile Retail', nameAr: 'نايل' },
      },
      // Fully paid: keeping an old due date is not a reason to chase anybody.
      {
        id: 'inv-2',
        companyId: COMPANY,
        branchId: BRANCH,
        invoiceNumber: 'SI-2',
        status: 'POSTED',
        documentType: 'INVOICE',
        dueDate: days(-9),
        totalAmount: D(500),
        paidAmount: D(500),
        customer: { nameEn: 'Delta', nameAr: 'دلتا' },
      },
    ];

    const answer = await service.scanBusiness(COMPANY, TODAY);

    expect(answer.raised).toBe(1);
    const row = state.notifications.find((one) => one.type === 'INVOICE_OVERDUE');
    expect(row?.permission).toBe('sales.invoices.read');
    expect(row?.dedupeKey).toBe('INVOICE_OVERDUE:inv-1:1w');
    expect(row?.bodyEn).toContain('600');
    expect(row?.actionPath).toBe('/sales/invoices?invoice=inv-1');

    // The same fact on the next day is the same row, not a second one.
    state.salesInvoices[0].dueDate = days(-4);
    await service.scanBusiness(COMPANY, TODAY);
    expect(state.notifications.filter((one) => one.type === 'INVOICE_OVERDUE')).toHaveLength(1);
  });

  it('raises the orders and journal entries that are waiting for a person', async () => {
    const { service, state } = makeHarness();
    state.salesOrders = [
      {
        id: 'so-1',
        companyId: COMPANY,
        branchId: BRANCH,
        orderNumber: 'SO-1',
        status: 'DRAFT',
        approvedAt: null,
        deletedAt: null,
        orderDate: days(-2),
        totalAmount: D(750),
        customer: { nameEn: 'Nile Retail', nameAr: 'نايل' },
      },
    ];
    state.purchaseOrders = [
      {
        id: 'po-1',
        companyId: COMPANY,
        branchId: BRANCH,
        orderNumber: 'PO-1',
        status: 'DRAFT',
        approvedAt: null,
        deletedAt: null,
        orderDate: days(-1),
        totalAmount: D(900),
        supplier: { nameEn: 'Cairo Supply', nameAr: 'القاهرة' },
      },
    ];
    state.journalEntries = [
      {
        id: 'je-1',
        companyId: COMPANY,
        branchId: BRANCH,
        entryNumber: 'JE-1',
        status: 'PENDING_APPROVAL',
        entryDate: days(-1),
        description: 'Accrual',
        totalDebit: D(300),
      },
    ];

    const answer = await service.scanBusiness(COMPANY, TODAY);

    expect(answer.raised).toBe(3);
    // Each order kind is addressed to the permission that can approve it.
    const salesAlert = state.notifications.filter((one) => one.type === 'SALES_ORDER_PENDING_APPROVAL');
    const purchaseAlert = state.notifications.filter((one) => one.type === 'PURCHASE_ORDER_PENDING_APPROVAL');
    expect(salesAlert).toHaveLength(1);
    expect(salesAlert[0].permission).toBe('sales.orders.approve');
    expect(purchaseAlert).toHaveLength(1);
    expect(purchaseAlert[0].permission).toBe('purchases.orders.approve');
    expect(
      state.notifications.filter((one) => one.type === 'STOCK_VOUCHER_PENDING_APPROVAL'),
    ).toHaveLength(0);
    const journal = state.notifications.find((one) => one.type === 'JOURNAL_PENDING_APPROVAL');
    expect(journal?.permission).toBe('accounting.journal.approve');
    expect(journal?.severity).toBe('WARNING');
  });

  it('raises a stock count in review and a reviewed voucher for their own approvers, and closes them once decided', async () => {
    const { service, state } = makeHarness();
    state.stockTakes = [{ id: 'st-1', companyId: COMPANY, branchId: BRANCH, code: 'ST-1', status: 'REVIEW' }];
    state.stockDocuments = [];
    await service.scanBusiness(COMPANY, TODAY);
    const count = state.notifications.filter((one) => one.type === 'STOCKTAKE_PENDING_APPROVAL');
    expect(count).toHaveLength(1);
    expect(count[0].permission).toBe('inventory.stocktake.approve');
    expect(count[0].branchId).toBe(BRANCH);
    // Approved: the count leaves the review state and the next pass closes the alert.
    state.stockTakes = [];
    await service.scanBusiness(COMPANY, TODAY);
    expect(
      state.notifications.filter((one) => one.type === 'STOCKTAKE_PENDING_APPROVAL' && one.status === 'OPEN'),
    ).toHaveLength(0);
  });

  it('tells the manager about a count left open past the threshold, and nothing about a fresh one', async () => {
    const { service, state, prisma } = makeHarness();
    const now = Date.now();
    state.stockTakes = [
      { id: 'st-old', companyId: COMPANY, branchId: BRANCH, code: 'ST-OLD', status: 'COUNTING', createdAt: new Date(now - 30 * 3_600_000) },
      { id: 'st-fresh', companyId: COMPANY, branchId: BRANCH, code: 'ST-NEW', status: 'COUNTING', createdAt: new Date(now - 3_600_000) },
    ];
    await service.scanBusiness(COMPANY, TODAY);
    const stale = state.notifications.filter((one) => one.type === 'STOCKTAKE_STALE_COUNTING');
    expect(stale).toHaveLength(1);
    expect(stale[0].entityId).toBe('st-old');
    expect(stale[0].permission).toBe('inventory.stocktake.approve');
    expect(stale[0].severity).toBe('WARNING');
    expect(stale[0].actionPath).toBe('/inventory/stock-takes?session=st-old');

    // Nothing is unfrozen or cancelled by the notice: both counts are still open.
    expect(state.stockTakes).toHaveLength(2);

    // The company may switch the notice off, or widen the threshold.
    const off = new NotificationsService(prisma as never, { get: async () => ({ staleStockCountHours: 0 }) } as never);
    state.notifications = [];
    await off.scanBusiness(COMPANY, TODAY);
    expect(state.notifications.filter((one) => one.type === 'STOCKTAKE_STALE_COUNTING')).toHaveLength(0);

    const wide = new NotificationsService(prisma as never, { get: async () => ({ staleStockCountHours: 72 }) } as never);
    await wide.scanBusiness(COMPANY, TODAY);
    expect(state.notifications.filter((one) => one.type === 'STOCKTAKE_STALE_COUNTING')).toHaveLength(0);
  });

  it('separates a bill falling due from a bill that is overdue', async () => {
    const { service, state } = makeHarness();
    state.purchaseInvoices = [
      {
        id: 'b-1',
        companyId: COMPANY,
        branchId: BRANCH,
        invoiceNumber: 'PI-1',
        status: 'POSTED',
        documentType: 'INVOICE',
        dueDate: days(3),
        totalAmount: D(200),
        paidAmount: D(0),
        supplier: { nameEn: 'Cairo Supply', nameAr: 'القاهرة' },
      },
      {
        id: 'b-2',
        companyId: COMPANY,
        branchId: BRANCH,
        invoiceNumber: 'PI-2',
        status: 'POSTED',
        documentType: 'INVOICE',
        dueDate: days(-2),
        totalAmount: D(500),
        paidAmount: D(100),
        supplier: { nameEn: 'Alex Trade', nameAr: 'الإسكندرية' },
      },
    ];

    await service.scanBusiness(COMPANY, TODAY);

    const types = state.notifications.map((row) => row.type).sort();
    expect(types).toEqual(['PAYABLE_DUE', 'PAYABLE_OVERDUE']);
    expect(state.notifications.every((row) => row.permission === 'purchases.invoices.read')).toBe(true);
  });

  it('shouts about a shelf with an impossible balance and closes the alarm when it is fixed', async () => {
    const { service, state } = makeHarness();
    state.balances = [
      {
        companyId: COMPANY,
        branchId: BRANCH,
        warehouseId: WAREHOUSE,
        itemId: ITEM,
        quantity: D(-4),
        value: D(-120),
        item: { code: 'IT-1', nameEn: 'Carton', nameAr: 'كرتونة' },
        warehouse: { code: 'WH-1', nameEn: 'Main store', nameAr: 'المخزن الرئيسي' },
      },
    ];

    const first = await service.scanBusiness(COMPANY, TODAY);
    expect(first.raised).toBe(1);
    const row = state.notifications.find((one) => one.type === 'STOCK_ABNORMAL');
    expect(row?.severity).toBe('CRITICAL');
    expect(row?.status).toBe('OPEN');

    // The balance is corrected: the next pass closes the alarm instead of
    // letting it stand in the centre next to news that contradicts it.
    state.balances = [];
    const second = await service.scanBusiness(COMPANY, TODAY);
    expect(second.closed).toBe(1);
    expect(state.notifications.find((one) => one.type === 'STOCK_ABNORMAL')?.status).toBe('CLOSED');
  });

  it('does not alert for access changes or sign-ins: the administration screen owns them', async () => {
    const { service, state } = makeHarness();
    const base = { companyId: COMPANY, entity: 'roles', entityId: 'x', createdAt: days(0), user: { username: 'admin', fullNameEn: 'System Administrator', fullNameAr: 'مدير النظام' } };
    state.auditLogs = [
      { ...base, id: 'audit-1', action: 'role.permissions_set' },
      { ...base, id: 'audit-2', action: 'role.update' },
      { ...base, id: 'audit-3', action: 'user.update' },
      { ...base, id: 'audit-4', action: 'user.password' },
      { ...base, id: 'audit-5', action: 'auth.login' },
      { ...base, id: 'audit-6', action: 'auth.logout' },
    ];

    await service.scanBusiness(COMPANY, TODAY);

    expect(state.notifications.filter((one) => one.type === 'ADMIN_ALERT')).toHaveLength(0);
  });

  it('closes access-change alerts raised before this change, keeps the audit rows, and drops them from the unread count', async () => {
    const old = (id: string, audit: string) =>
      notification({
        id,
        type: 'ADMIN_ALERT',
        severity: 'WARNING',
        severityRank: 2,
        permission: 'admin.audit.read',
        dedupeKey: `ADMIN_ALERT:${audit}`,
        entityType: 'AuditLog',
        entityId: audit,
        warehouseId: null,
        branchId: null,
      });
    const { service, state } = makeHarness({
      notifications: [old('n-role', 'audit-role'), old('n-pass', 'audit-pass'), old('n-restore', 'audit-restore')],
    });
    const who = { username: 'admin', fullNameEn: 'System Administrator', fullNameAr: 'مدير النظام' };
    const base = { companyId: COMPANY, entity: 'x', entityId: 'x', createdAt: days(0), user: who };
    state.auditLogs = [
      { ...base, id: 'audit-role', action: 'role.permissions_set' },
      { ...base, id: 'audit-pass', action: 'user.password' },
      { ...base, id: 'audit-restore', action: 'admin.backup.restore' },
    ];
    const auditor = user({ permissions: ['admin.audit.read'], branchIds: [] });
    expect((await service.unreadCount(auditor as never)).unread).toBe(3);

    await service.scanBusiness(COMPANY, TODAY);

    const byId = (id: string) => state.notifications.find((one) => one.id === id);
    expect(byId('n-role')?.status).toBe('CLOSED');
    expect(byId('n-pass')?.status).toBe('CLOSED');
    expect(byId('n-restore')?.status).toBe('OPEN');
    expect((await service.unreadCount(auditor as never)).unread).toBe(1);
    expect(state.auditLogs).toHaveLength(3);
  });

  it('raises an alert for the audit actions that restores really write', async () => {
    const { service, state } = makeHarness();
    const who = { username: 'admin', fullNameEn: 'System Administrator', fullNameAr: 'مدير النظام' };
    state.auditLogs = ['RESTORE', 'RESTORE_DATABASE_ARCHIVE', 'RESTORE_ROLLBACK'].map((action, i) => ({
      id: `audit-real-${i}`, companyId: COMPANY, action, entity: 'company', entityId: 'c-1', createdAt: days(0), user: who,
    }));

    await service.scanBusiness(COMPANY, TODAY);

    await service.scanBusiness(COMPANY, TODAY);

    const raised = state.notifications.filter((one) => one.type === 'ADMIN_ALERT');
    expect(raised).toHaveLength(3);
    const auditor = user({ permissions: ['admin.audit.read'], branchIds: [] });
    const other = user({ permissions: ['inventory.stock.read'], branchIds: [] });
    expect((await service.unreadCount(auditor as never)).unread).toBe(3);
    expect((await service.unreadCount(other as never)).unread).toBe(0);
  });

  it('still tells an auditor about a restore or reset of the company, keyed by the audit row', async () => {
    const { service, state } = makeHarness();
    state.auditLogs = [
      {
        id: 'audit-1',
        companyId: COMPANY,
        action: 'admin.backup.restore',
        entity: 'company',
        entityId: 'c-1',
        createdAt: days(0),
        user: { username: 'admin', fullNameEn: 'System Administrator', fullNameAr: 'مدير النظام' },
      },
    ];

    await service.scanBusiness(COMPANY, TODAY);

    const row = state.notifications.find((one) => one.type === 'ADMIN_ALERT');
    expect(row?.permission).toBe('admin.audit.read');
    expect(row?.dedupeKey).toBe('ADMIN_ALERT:audit-1');
    expect(row?.bodyAr).toContain('مدير النظام');
  });

  it('words a company operation for a person instead of printing its audit code', async () => {
    const { service, state } = makeHarness();
    state.auditLogs = [
      {
        id: 'audit-words',
        companyId: COMPANY,
        action: 'RESTORE_REPLACE',
        entity: 'company_json_backup',
        entityId: 'c-1',
        createdAt: days(0),
        user: { username: 'admin', fullNameEn: 'System Administrator', fullNameAr: 'مدير النظام' },
      },
    ];

    await service.scanBusiness(COMPANY, TODAY);

    const row = state.notifications.find((one) => one.type === 'ADMIN_ALERT');
    // The person reading the alert gets a sentence, not the two codes the
    // audit trail stores.
    expect(row?.titleAr).toContain('استعادة بالاستبدال');
    expect(row?.titleAr).not.toContain('RESTORE_REPLACE');
    expect(row?.bodyAr).toContain('ملف نسخة الشركة');
    expect(row?.bodyAr).not.toContain('company_json_backup');
    expect(row?.titleEn).toContain('restored and replaced');
  });

  it('says nothing when a business kind is switched off, and still closes nothing it did not evaluate', async () => {
    const { service, state } = makeHarness({
      settings: [{ companyId: COMPANY, type: 'INVOICE_OVERDUE', isEnabled: false }],
    });
    state.salesInvoices = [
      {
        id: 'inv-1',
        companyId: COMPANY,
        branchId: BRANCH,
        invoiceNumber: 'SI-1',
        status: 'POSTED',
        documentType: 'INVOICE',
        dueDate: days(-3),
        totalAmount: D(100),
        paidAmount: D(0),
        customer: { nameEn: 'Nile Retail', nameAr: 'نايل' },
      },
    ];

    const answer = await service.scanBusiness(COMPANY, TODAY);

    expect(answer.raised).toBe(0);
    expect(state.notifications.filter((one) => one.type === 'INVOICE_OVERDUE')).toHaveLength(0);
  });

  it('puts an alert back to unread without inventing a second one', async () => {
    const { service, state } = makeHarness({
      notifications: [notification({ status: 'READ', readAt: days(-1) })],
    });

    const answer = await service.markUnread(user() as never, 'notification-1');

    expect(answer.isRead).toBe(false);
    expect(answer.readAt).toBeNull();
    expect(state.notifications).toHaveLength(1);
  });

  it('refuses to resurrect a closed alert by marking it unread', async () => {
    const { service, state } = makeHarness({
      notifications: [notification({ status: 'CLOSED', readAt: days(-2) })],
    });

    const answer = await service.markUnread(user() as never, 'notification-1');

    expect(answer.status).toBe('CLOSED');
    expect(state.notifications[0].readAt).toEqual(days(-2));
  });

  // ─────────────────────────── the Windows bug report, as a scenario ──────

  it('drops the badge one at a time as the person reads, and the list alone reads nothing', async () => {
    const alerts = Array.from({ length: 10 }, (_unused: unknown, index: number) =>
      notification({ id: `alert-${index}`, dedupeKey: `dedupe-${index}` }),
    );
    const { service } = makeHarness({ notifications: alerts });

    expect((await service.unreadCount(user() as never)).unread).toBe(10);

    // Opening the centre is not reading.
    await service.list(user() as never);
    expect((await service.unreadCount(user() as never)).unread).toBe(10);

    await service.markRead(user() as never, 'alert-0');
    expect((await service.unreadCount(user() as never)).unread).toBe(9);
    await service.markRead(user() as never, 'alert-1');
    expect((await service.unreadCount(user() as never)).unread).toBe(8);

    // Reading is personal: a colleague's badge is not moved by mine.
    const colleague = user({ userId: 'user-2' });
    expect((await service.unreadCount(colleague as never)).unread).toBe(10);

    await service.markAllRead(user() as never);
    expect((await service.unreadCount(user() as never)).unread).toBe(0);
    expect((await service.unreadCount(colleague as never)).unread).toBe(10);

    // And a new alert arrives on top of the zero.
    await service.raise({
      companyId: COMPANY,
      type: STOCK_EXPIRED,
      titleEn: 'A new fact',
      titleAr: 'واقعة جديدة',
      dedupe: 'STOCK_EXPIRED:lot-new',
    });
    expect((await service.unreadCount(user() as never)).unread).toBe(1);
    expect((await service.unreadCount(colleague as never)).unread).toBe(11);
  });

  it('deletes for one person only and never destroys the alert or its documents', async () => {
    const { service, state } = makeHarness({
      notifications: [notification({ id: 'alert-0', dedupeKey: 'dedupe-0' })],
    });

    await service.dismiss(user() as never, 'alert-0');

    expect((await service.unreadCount(user() as never)).unread).toBe(0);
    const mine = await service.list(user() as never, { status: 'ALL' });
    expect(mine.items).toHaveLength(0);
    // A colleague still sees it...
    expect((await service.unreadCount(user({ userId: 'user-2' }) as never)).unread).toBe(1);
    // ...and the alert itself — its status, its dedupe key, its history — is
    // untouched: nothing here may reach the invoice or the stock behind it.
    expect(state.notifications).toHaveLength(1);
    expect(state.notifications[0].status).toBe('OPEN');
    expect(state.notifications[0].dedupeKey).toBe('dedupe-0');
  });

  it('clears only what I have read when I delete the read ones', async () => {
    const { service } = makeHarness({
      notifications: [
        notification({ id: 'read-1', dedupeKey: 'd1' }),
        notification({ id: 'unread-1', dedupeKey: 'd2' }),
      ],
    });
    await service.markRead(user() as never, 'read-1');

    const result = await service.dismissRead(user() as never);

    expect(result).toEqual({ deleted: 1 });
    expect((await service.unreadCount(user() as never)).unread).toBe(1);
  });

  it('protects unread alerts in an old-age cleanup unless asked, and shows the count first', async () => {
    const age = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000);
    const { service } = makeHarness({
      notifications: [
        notification({ id: 'old-read', dedupeKey: 'd1', createdAt: age(40) }),
        notification({ id: 'old-unread', dedupeKey: 'd2', createdAt: age(40) }),
        notification({ id: 'new-read', dedupeKey: 'd3', createdAt: age(2) }),
      ],
    });
    await service.markRead(user() as never, 'old-read');
    await service.markRead(user() as never, 'new-read');

    expect(await service.cleanupPreview(user() as never, 30, false)).toEqual({
      count: 1,
      days: 30,
      includeUnread: false,
    });
    expect(await service.cleanupPreview(user() as never, 30, true)).toEqual({
      count: 2,
      days: 30,
      includeUnread: true,
    });

    const result = await service.dismissOlderThan(user() as never, 30, false);
    expect(result).toEqual({ deleted: 1, days: 30, includeUnread: false });
    // The unread one survived; the one read two days ago was too young.
    expect((await service.unreadCount(user() as never)).unread).toBe(1);
    const all = await service.list(user() as never, { status: 'ALL' });
    expect(all.items.map((row: Row) => row.id)).toEqual(['new-read', 'old-unread']);
  });

  it('deletes everything for this person when they confirm, and nothing for anyone else', async () => {
    const { service, state } = makeHarness({
      notifications: [
        notification({ id: 'alert-0', dedupeKey: 'd0' }),
        notification({ id: 'alert-1', dedupeKey: 'd1' }),
      ],
    });

    const result = await service.dismissAll(user() as never);

    expect(result).toEqual({ deleted: 2 });
    expect((await service.unreadCount(user() as never)).unread).toBe(0);
    expect((await service.unreadCount(user({ userId: 'user-2' }) as never)).unread).toBe(2);
    expect(state.notifications).toHaveLength(2);
  });

  it('does not bring a dismissed alert back when the scanner repeats the fact', async () => {
    const { service } = makeHarness({
      notifications: [
        notification({
          id: 'alert-0',
          dedupeKey: 'STOCK_EXPIRED:lot-1',
          status: 'READ',
          readAt: days(-2),
          lastRaisedAt: new Date(Date.now() - 30 * 3_600_000),
          raisedCount: 2,
        }),
      ],
    });
    await service.dismiss(user() as never, 'alert-0');

    await service.raise({
      companyId: COMPANY,
      type: STOCK_EXPIRED,
      titleEn: 'Expired lot again',
      titleAr: 'دفعة منتهية',
      dedupe: 'STOCK_EXPIRED:lot-1',
    });

    expect((await service.unreadCount(user() as never)).unread).toBe(0);
    const all = await service.list(user() as never, { status: 'ALL' });
    expect(all.items).toHaveLength(0);
  });
});
