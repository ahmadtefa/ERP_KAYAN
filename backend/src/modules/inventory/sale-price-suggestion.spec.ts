import { SalePriceSuggestionService } from './sale-price-suggestion.service';

/// The specification's own example, plus the edges it names: a cost the books
/// never knew, a margin nobody has chosen yet, and the middle of a rounding
/// step, which goes up.
function service(rows: unknown[], settings: Record<string, unknown> | null) {
  const prisma = { $queryRaw: jest.fn().mockResolvedValue(rows) };
  const audit = { recordRequired: jest.fn() };
  const companySettings = settings
    ? { get: jest.fn().mockResolvedValue(settings) }
    : undefined;
  const instance = new SalePriceSuggestionService(
    prisma as never,
    audit as never,
    companySettings as never,
  );
  return { instance, audit };
}

const row = (over: Record<string, unknown> = {}) => ({
  id: 'item-1',
  code: '2001',
  nameAr: 'صنف تجريبي ج',
  nameEn: 'Item C',
  unit: 'علبة',
  sale_price: '21.0000',
  purchase_price: null,
  quantity: '10.0000',
  value: '184.0000',
  ...over,
});

describe('sale price suggestion', () => {
  it('puts the specification example on the shelf and shows the real margin', async () => {
    const { instance } = service(
      [
        row(),
        row({
          id: 'item-2',
          code: '2002',
          unit: 'كيس',
          sale_price: '9.5000',
          quantity: '5.0000',
          value: '38.0000',
        }),
      ],
      {
        salePriceSuggestionEnabled: true,
        salePriceTargetMargin: '25.00',
        salePriceRounding: '0.50',
        salePriceShowActualMargin: true,
      },
    );

    const report = await instance.report('company-1');

    expect(report.targetMarginPercent).toBe(25);
    expect(report.rounding).toBe('0.50');
    const first = report.rows[0];
    expect(first.averageCost).toBe('18.4000');
    expect(first.suggestedPrice).toBe('23.00');
    expect(first.currentPrice).toBe('21.0000');
    expect(first.difference).toBe('2.00');
    expect(first.actualMarginPercent).toBe('12.38');
    expect(first.status).toBe('OK');

    const second = report.rows[1];
    expect(second.averageCost).toBe('7.6000');
    expect(second.suggestedPrice).toBe('9.50');
    expect(second.difference).toBe('0.00');
    expect(second.actualMarginPercent).toBe('20.00');
  });

  it('rounds to the step with the middle going up', async () => {
    const { instance } = service(
      [
        // 10.20 x 1.25 = 12.75, which is exactly half of the 0.50 step.
        row({ sale_price: '12.00', quantity: '1.0000', value: '10.2000' }),
        // 10.10 x 1.25 = 12.625, which falls back to 12.50.
        row({
          id: 'item-2',
          sale_price: '12.00',
          quantity: '1.0000',
          value: '10.1000',
        }),
      ],
      {
        salePriceSuggestionEnabled: true,
        salePriceTargetMargin: '25',
        salePriceRounding: '0.50',
        salePriceShowActualMargin: true,
      },
    );

    const report = await instance.report('company-1');
    expect(report.rows[0].suggestedPrice).toBe('13.00');
    expect(report.rows[1].suggestedPrice).toBe('12.50');
  });

  it('refuses to suggest a price when the cost or the margin is missing', async () => {
    const noCost = service(
      [row({ quantity: '0.0000', value: '0.0000', purchase_price: null })],
      {
        salePriceSuggestionEnabled: true,
        salePriceTargetMargin: '25',
        salePriceRounding: '0.50',
        salePriceShowActualMargin: true,
      },
    );
    const withoutCost = await noCost.instance.report('company-1');
    expect(withoutCost.rows[0].status).toBe('NO_COST');
    expect(withoutCost.rows[0].suggestedPrice).toBeNull();
    expect(withoutCost.rows[0].difference).toBeNull();

    const noMargin = service([row()], {
      salePriceSuggestionEnabled: true,
      salePriceTargetMargin: null,
      salePriceRounding: '0.50',
      salePriceShowActualMargin: true,
    });
    const withoutMargin = await noMargin.instance.report('company-1');
    expect(withoutMargin.rows[0].status).toBe('NO_MARGIN');
    expect(withoutMargin.rows[0].suggestedPrice).toBeNull();
  });

  it('falls back to the last purchase price when the shelf is empty', async () => {
    const { instance } = service(
      [row({ quantity: '0.0000', value: '0.0000', purchase_price: '20.0000' })],
      {
        salePriceSuggestionEnabled: true,
        salePriceTargetMargin: '25',
        salePriceRounding: '0.50',
        salePriceShowActualMargin: true,
      },
    );
    const report = await instance.report('company-1');
    expect(report.rows[0].averageCost).toBe('20.0000');
    expect(report.rows[0].suggestedPrice).toBe('25.00');
  });

  it('shows nothing at all when the shop switched the suggestion off', async () => {
    const { instance } = service([row()], {
      salePriceSuggestionEnabled: false,
      salePriceTargetMargin: '25',
      salePriceRounding: '0.50',
      salePriceShowActualMargin: true,
    });
    const report = await instance.report('company-1');
    expect(report.rows[0].status).toBe('DISABLED');
    expect(report.rows[0].suggestedPrice).toBeNull();
    expect(report.targetMarginPercent).toBeNull();
  });
});
