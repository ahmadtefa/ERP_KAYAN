import { ItemRepriceService } from './item-reprice.service';

/// One percentage over a set of items, and the two things that must not happen:
/// a price that lands on zero, and a pass written over prices nobody read.
function service(
  rows: unknown[],
  settings: Record<string, unknown> | null = { salePriceRounding: '0.50' },
) {
  const audit = { recordRequired: jest.fn().mockResolvedValue(undefined) };
  const updates: Array<{ id: string; salePrice: string }> = [];
  const tx = {
    item: {
      findFirst: jest.fn(async ({ where }: { where: { id: string } }) => {
        const row = (rows as Array<{ id: string; sale_price: string }>).find((r) => r.id === where.id);
        if (!row) return null;
        return { code: 'x', salePrice: { toFixed: () => row.sale_price } };
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: { salePrice: { toString: () => string } } }) => {
        updates.push({ id: where.id, salePrice: String(data.salePrice) });
        return {};
      }),
    },
  };
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue(rows),
    $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx)),
  };
  const instance = new ItemRepriceService(
    prisma as never,
    audit as never,
    settings ? ({ get: jest.fn().mockResolvedValue(settings) } as never) : undefined,
  );
  return { instance, audit, updates, prisma };
}

const row = (over: Record<string, unknown> = {}) => ({
  id: 'item-1',
  code: '2001',
  name_ar: 'صنف تجريبي',
  unit: 'علبة',
  sale_price: '21.0000',
  purchase_price: null,
  quantity: '10.0000',
  value: '184.0000',
  category_id: null,
  ...over,
});

describe('bulk reprice', () => {
  it('moves the price by the percent and rounds it to the shop step', async () => {
    const { instance } = service([row()]);
    const preview = await instance.preview('company-1', {
      percent: '10',
      direction: 'increase',
      scope: { all: true },
    });

    expect(preview.rounding).toBe('0.50');
    // 21.00 + 10% = 23.10, and the shop's step is 0.50 with the middle going up.
    expect(preview.rows[0].currentPrice).toBe('21.00');
    expect(preview.rows[0].newPrice).toBe('23.00');
    expect(preview.counts.changing).toBe(1);
  });

  it('says which items would sell under their own cost', async () => {
    const { instance } = service([
      // 10 on the shelf for 184: cost 18.40. A 20% cut lands under it.
      row({ sale_price: '21.0000' }),
      // 10 for 300: cost 30.00, a 20% cut from 40 is 32, still above it.
      row({ id: 'item-2', code: '2002', sale_price: '40.0000', value: '300.0000' }),
    ]);
    const preview = await instance.preview('company-1', {
      percent: '20',
      direction: 'decrease',
      scope: { all: true },
    });

    const first = preview.rows.find((r) => r.code === '2001')!;
    const second = preview.rows.find((r) => r.code === '2002')!;
    expect(first.newPrice).toBe('17.00');
    expect(first.warnings).toContain('BELOW_COST');
    expect(first.newMarginPercent).toBe('-8.24');
    expect(second.newPrice).toBe('32.00');
    expect(second.warnings).not.toContain('BELOW_COST');
    expect(preview.counts.belowCost).toBe(1);
  });

  it('says when the rounding step leaves a price exactly where it was', async () => {
    const { instance } = service([row({ sale_price: '21.0000' })]);
    const preview = await instance.preview('company-1', {
      percent: '1',
      direction: 'increase',
      scope: { all: true },
    });

    // 21.00 + 1% = 21.21, which the 0.50 step brings back to 21.00.
    expect(preview.rows[0].newPrice).toBe('21.00');
    expect(preview.rows[0].warnings).toContain('UNCHANGED');
    expect(preview.counts.changing).toBe(0);
  });

  it('refuses to write over prices that moved after the preview was read', async () => {
    const { instance } = service([row()]);
    const preview = await instance.preview('company-1', {
      percent: '10',
      direction: 'increase',
      scope: { all: true },
    });

    await expect(
      instance.apply('company-1', 'user-1', {
        percent: '10',
        direction: 'increase',
        scope: { all: true },
        fingerprint: `${preview.fingerprint.slice(0, -1)}0`,
      }),
    ).rejects.toMatchObject({ response: { code: 'REPRICE_PREVIEW_STALE' } });
  });

  it('refuses the whole pass when a price would land on zero or below', async () => {
    const { instance, updates } = service([row({ sale_price: '1.0000' })]);
    const preview = await instance.preview('company-1', {
      percent: '99',
      direction: 'decrease',
      scope: { all: true },
    });
    // 1.00 - 99% = 0.01, which the 0.50 step brings to 0.00.
    expect(preview.rows[0].newPrice).toBe('0.00');
    expect(preview.rows[0].warnings).toContain('NOT_POSITIVE');

    await expect(
      instance.apply('company-1', 'user-1', {
        percent: '99',
        direction: 'decrease',
        scope: { all: true },
        fingerprint: preview.fingerprint,
      }),
    ).rejects.toMatchObject({ response: { code: 'REPRICE_NOT_POSITIVE' } });
    expect(updates).toHaveLength(0);
  });

  it('writes every moving price with its own audit entry and one batch number', async () => {
    const { instance, audit, updates } = service([
      row(),
      row({ id: 'item-2', code: '2002', sale_price: '40.0000' }),
      row({ id: 'item-3', code: '2003', sale_price: '10.0000' }),
    ]);
    const preview = await instance.preview('company-1', {
      percent: '10',
      direction: 'increase',
      scope: { all: true },
    });
    const result = await instance.apply('company-1', 'user-1', {
      percent: '10',
      direction: 'increase',
      scope: { all: true },
      fingerprint: preview.fingerprint,
    });

    expect(result.changed).toBe(3);
    expect(result.batchNumber).toMatch(/^RP-\d{8}-[0-9A-F]{6}$/);
    expect(updates.map((u) => u.id).sort()).toEqual(['item-1', 'item-2', 'item-3']);
    expect(audit.recordRequired).toHaveBeenCalledTimes(3);
    const first = audit.recordRequired.mock.calls[0][0];
    expect(first.after.batchNumber).toBe(result.batchNumber);
    expect(first.after.percent).toBe('10.00');
    expect(first.after.direction).toBe('increase');
    expect(first.after.appliedFrom).toBe('bulk-reprice');
    expect(first.before.salePrice).toBe('21.0000');
    expect(first.after.salePrice).toBe('23.0000');
  });

  it('writes nothing when the rounding step leaves every price alone', async () => {
    const { instance, audit, updates } = service([row({ sale_price: '21.0000' })]);
    const preview = await instance.preview('company-1', {
      percent: '1',
      direction: 'increase',
      scope: { all: true },
    });
    const result = await instance.apply('company-1', 'user-1', {
      percent: '1',
      direction: 'increase',
      scope: { all: true },
      fingerprint: preview.fingerprint,
    });

    expect(result.changed).toBe(0);
    expect(result.skipped).toBe(1);
    expect(updates).toHaveLength(0);
    expect(audit.recordRequired).not.toHaveBeenCalled();
  });

  it('refuses a percent that is not a positive number below 100', async () => {
    const { instance } = service([row()]);
    for (const percent of ['0', '-5', '100', 'abc', '']) {
      await expect(
        instance.preview('company-1', { percent, direction: 'increase', scope: { all: true } }),
      ).rejects.toMatchObject({ response: { code: 'REPRICE_PERCENT' } });
    }
  });

  it('refuses a request with no scope instead of repricing the whole catalogue', async () => {
    const { instance } = service([row()]);
    await expect(
      instance.preview('company-1', { percent: '10', direction: 'increase', scope: {} }),
    ).rejects.toMatchObject({ response: { code: 'REPRICE_SCOPE' } });
  });

  it('refuses a scope that holds no items rather than reporting a silent success', async () => {
    const { instance } = service([]);
    await expect(
      instance.preview('company-1', { percent: '10', direction: 'increase', scope: { all: true } }),
    ).rejects.toMatchObject({ response: { code: 'REPRICE_EMPTY_SCOPE' } });
  });
});
