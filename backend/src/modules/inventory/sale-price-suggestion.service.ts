import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';

const MONEY_SCALE = 4;
const DISPLAY_SCALE = 2;

export type SalePriceSuggestionStatus = 'OK' | 'NO_COST' | 'NO_MARGIN' | 'DISABLED';

export interface SalePriceSuggestion {
  itemId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  unit: string;
  /** What the stock on hand actually cost, per unit. */
  averageCost: string;
  targetMarginPercent: number | null;
  suggestedPrice: string | null;
  currentPrice: string;
  /** Suggested minus current: negative when the shelf is priced above it. */
  difference: string | null;
  /** The margin the current price really earns, on the sale price. */
  actualMarginPercent: string | null;
  status: SalePriceSuggestionStatus;
}

interface RawItem {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  unit: string;
  sale_price: string;
  purchase_price: string | null;
  quantity: string;
  value: string;
}

/**
 * What the shop's own margin would put on the shelf, beside what is there now.
 *
 * The margin is a percentage on the cost, not on the sale price, and the price
 * it produces is rounded to the shop's step with the half going up. Nothing
 * here changes a price: the suggestion is read, and applying it is a separate
 * act by a person who holds the pricing permission, recorded in the audit log.
 */
@Injectable()
export class SalePriceSuggestionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly settings?: CompanySettingsService,
  ) {}

  /// Every active item with what the suggestion would make of it.
  async report(companyId: string): Promise<{
    targetMarginPercent: number | null;
    rounding: string;
    showActualMargin: boolean;
    rows: SalePriceSuggestion[];
  }> {
    const config = this.config(await this.settingsFor(companyId));
    const items = await this.items(companyId);
    return {
      targetMarginPercent: config.margin,
      rounding: config.rounding.toFixed(2),
      showActualMargin: config.showActualMargin,
      rows: items.map((item) => this.suggest(item, config)),
    };
  }

  /// The suggestion for one item, for the item screen.
  async suggestionFor(companyId: string, itemId: string): Promise<SalePriceSuggestion> {
    const config = this.config(await this.settingsFor(companyId));
    const items = await this.items(companyId, itemId);
    if (items.length === 0) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'الصنف غير موجود. / Item not found' });
    return this.suggest(items[0], config);
  }

  /// The suggestion for a set of items, keyed by id, for the profit report's
  /// two columns. Items without a suggestion are simply absent.
  async forItems(companyId: string, itemIds: string[]): Promise<Map<string, SalePriceSuggestion>> {
    const wanted = new Set(itemIds);
    const config = this.config(await this.settingsFor(companyId));
    const rows = await this.items(companyId);
    const byId = new Map<string, SalePriceSuggestion>();
    for (const item of rows) {
      if (!wanted.has(item.id)) continue;
      byId.set(item.id, this.suggest(item, config));
    }
    return byId;
  }

  /// Put the suggested price on the shelf, as the person who asked for it.
  async apply(companyId: string, userId: string, itemId: string): Promise<SalePriceSuggestion> {
    const suggestion = await this.suggestionFor(companyId, itemId);
    if (suggestion.status !== 'OK' || suggestion.suggestedPrice === null) {
      throw new BadRequestException({
        code: 'NO_SUGGESTION',
        message:
          suggestion.status === 'NO_MARGIN'
            ? 'الهامش المستهدف غير محدد. / No target margin is set.'
            : suggestion.status === 'DISABLED'
              ? 'اقتراح سعر البيع متوقف من الإعدادات. / Sale price suggestions are switched off.'
              : 'متوسط تكلفة الوحدة غير محدد، مفيش اقتراح. / The average unit cost is not known, so there is no suggestion.',
      });
    }
    const price = new Prisma.Decimal(suggestion.suggestedPrice);
    const updated = await this.prisma.$transaction(async (tx) => {
      const before = await tx.item.findFirst({
        where: { id: itemId, companyId },
        select: { salePrice: true, code: true },
      });
      if (!before) throw new NotFoundException({ code: 'ITEM_NOT_FOUND', message: 'الصنف غير موجود. / Item not found' });
      const after = await tx.item.update({ where: { id: itemId }, data: { salePrice: price } });
      await this.audit.recordRequired(
        {
          companyId,
          userId,
          action: 'UPDATE',
          entity: 'items',
          entityId: itemId,
          before: { salePrice: before.salePrice.toFixed(MONEY_SCALE) },
          after: {
            salePrice: after.salePrice.toFixed(MONEY_SCALE),
            appliedFrom: 'sale-price-suggestion',
            targetMarginPercent: suggestion.targetMarginPercent,
            averageCost: suggestion.averageCost,
          },
        },
        tx,
      );
      return after;
    });
    return { ...suggestion, currentPrice: updated.salePrice.toFixed(MONEY_SCALE), difference: '0.00' };
  }

  private async settingsFor(companyId: string) {
    return this.settings ? this.settings.get(companyId) : null;
  }

  private config(config: Awaited<ReturnType<CompanySettingsService['get']>> | null) {
    const raw = config as
      | {
          salePriceSuggestionEnabled?: boolean;
          salePriceTargetMargin?: Prisma.Decimal | number | string | null;
          salePriceRounding?: Prisma.Decimal | number | string | null;
          salePriceShowActualMargin?: boolean;
        }
      | null;
    const enabled = raw?.salePriceSuggestionEnabled ?? true;
    const margin =
      raw?.salePriceTargetMargin === null || raw?.salePriceTargetMargin === undefined
        ? null
        : Number(raw.salePriceTargetMargin);
    const rounding = new Prisma.Decimal(raw?.salePriceRounding ?? 0.5);
    return {
      enabled,
      margin: enabled ? margin : null,
      rounding,
      showActualMargin: raw?.salePriceShowActualMargin ?? true,
    };
  }

  private async items(companyId: string, itemId?: string): Promise<RawItem[]> {
    return this.prisma.$queryRaw<RawItem[]>(Prisma.sql`
      SELECT i.id,
             i.code,
             i."nameAr",
             i."nameEn",
             i.unit,
             i."salePrice"::text AS sale_price,
             i."purchasePrice"::text AS purchase_price,
             COALESCE(SUM(b.quantity), 0)::text AS quantity,
             COALESCE(SUM(b.value), 0)::text AS value
        FROM items i
        LEFT JOIN stock_balances b
               ON b."itemId" = i.id AND b."companyId" = i."companyId"
       WHERE i."companyId" = ${companyId}::uuid
         AND i."isActive" = true
         AND (${itemId ?? null}::uuid IS NULL OR i.id = ${itemId ?? null}::uuid)
       GROUP BY i.id
       ORDER BY i.code ASC
    `);
  }

  private suggest(
    item: RawItem,
    config: { enabled: boolean; margin: number | null; rounding: Prisma.Decimal; showActualMargin: boolean },
  ): SalePriceSuggestion {
    const quantity = new Prisma.Decimal(item.quantity);
    const value = new Prisma.Decimal(item.value);
    const purchase = item.purchase_price === null ? null : new Prisma.Decimal(item.purchase_price);
    // The stock on hand is the cost the books actually carry. With nothing on
    // the shelf there is no average to divide, so the last purchase price is
    // used while the shop has one; with neither, the cost is not known and
    // there is no honest price to suggest.
    const cost = quantity.greaterThan(0)
      ? value.div(quantity)
      : purchase !== null && purchase.greaterThan(0)
        ? purchase
        : new Prisma.Decimal(0);
    const current = new Prisma.Decimal(item.sale_price);
    const base = {
      itemId: item.id,
      code: item.code,
      nameAr: item.nameAr,
      nameEn: item.nameEn,
      unit: item.unit,
      averageCost: cost.toDecimalPlaces(MONEY_SCALE).toFixed(MONEY_SCALE),
      targetMarginPercent: config.margin,
      currentPrice: current.toDecimalPlaces(MONEY_SCALE).toFixed(MONEY_SCALE),
    };
    const actualMarginPercent =
      config.showActualMargin && current.greaterThan(0)
        ? current.minus(cost).div(current).times(100).toDecimalPlaces(DISPLAY_SCALE).toFixed(DISPLAY_SCALE)
        : null;

    if (!config.enabled) {
      return { ...base, suggestedPrice: null, difference: null, actualMarginPercent, status: 'DISABLED' };
    }
    if (cost.isZero()) {
      return { ...base, suggestedPrice: null, difference: null, actualMarginPercent, status: 'NO_COST' };
    }
    if (config.margin === null) {
      return { ...base, suggestedPrice: null, difference: null, actualMarginPercent, status: 'NO_MARGIN' };
    }
    const raw = cost.times(new Prisma.Decimal(1).plus(new Prisma.Decimal(config.margin).div(100)));
    const suggested = this.round(raw, config.rounding);
    return {
      ...base,
      suggestedPrice: suggested.toFixed(DISPLAY_SCALE),
      difference: suggested.minus(current.toDecimalPlaces(DISPLAY_SCALE)).toFixed(DISPLAY_SCALE),
      actualMarginPercent,
      status: 'OK',
    };
  }

  /// To the shop's own step, with the middle going up.
  private round(price: Prisma.Decimal, step: Prisma.Decimal): Prisma.Decimal {
    if (step.isZero()) {
      return price.toDecimalPlaces(DISPLAY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
    }
    return price
      .div(step)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
      .times(step)
      .toDecimalPlaces(DISPLAY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
  }
}
