import { BadRequestException, ConflictException, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';

const MONEY_SCALE = 4;
const DISPLAY_SCALE = 2;

export type RepriceDirection = 'increase' | 'decrease';

export interface RepriceScope {
  /** Every active item in the company. */
  all?: boolean;
  /** Items in these categories. */
  categoryIds?: string[];
  /** These items, chosen from the list. */
  itemIds?: string[];
}

export interface RepriceRequest {
  /** How much, in percent of the current sale price: `12.5` is twelve and a half. */
  percent: string | number;
  direction: RepriceDirection;
  scope: RepriceScope;
}

export interface RepriceRow {
  itemId: string;
  code: string;
  nameAr: string;
  unit: string;
  currentPrice: string;
  newPrice: string;
  /** What the stock on hand actually cost per unit, when the books know it. */
  averageCost: string | null;
  /** The margin the new price earns, on the new price. */
  newMarginPercent: string | null;
  /** Everything a person should look at before pressing apply. */
  warnings: RepriceWarning[];
}

export type RepriceWarning =
  /** The new price does not cover what the shelf cost. */
  | 'BELOW_COST'
  /** The new price would be zero or below, which a sale cannot use. */
  | 'NOT_POSITIVE'
  /** The shop's rounding step leaves the price exactly where it was. */
  | 'UNCHANGED'
  /** No cost is known, so no margin can be shown for the new price. */
  | 'NO_COST';

export interface RepricePreview {
  percent: string;
  direction: RepriceDirection;
  rounding: string;
  rows: RepriceRow[];
  /** Counts for the dialog's own sentence: how many move, and why the rest do not. */
  counts: { total: number; changing: number; belowCost: number; unchanged: number };
  /**
   * What the person saw, in one string. Applying requires it back, so a price
   * that moved in another window between the preview and the press is refused
   * instead of being overwritten by a number nobody read.
   */
  fingerprint: string;
}

interface RawItem {
  id: string;
  code: string;
  name_ar: string;
  unit: string;
  sale_price: string;
  purchase_price: string | null;
  quantity: string;
  value: string;
  category_id: string | null;
}

/**
 * Moving every sale price by one percentage, and showing what that does before
 * it does it.
 *
 * The shop asked for one thing: raise or lower the selling price of everything
 * by a fixed percent. Two rules shape how it is done here. The price is rounded
 * to the shop's own step - the same setting the per-item suggestion uses - so a
 * bulk pass produces the prices the program already suggests rather than a
 * column of fractions. And nothing is written until the person has seen the
 * preview and the preview still matches: the apply carries the fingerprint of
 * what was read, and a price that moved in between is refused rather than
 * quietly overwritten.
 *
 * What this does not do: it never touches cost, quantity or anything else, and
 * it never invents a price for an item whose new price would be zero or below -
 * it refuses the whole pass and names the codes.
 */
@Injectable()
export class ItemRepriceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly settings?: CompanySettingsService,
  ) {}

  async preview(companyId: string, request: RepriceRequest): Promise<RepricePreview> {
    const percent = this.percent(request.percent);
    const direction = this.direction(request.direction);
    const rounding = await this.roundingFor(companyId);
    const items = await this.items(companyId, request.scope);
    if (items.length === 0) {
      throw new BadRequestException({
        code: 'REPRICE_EMPTY_SCOPE',
        message: 'مفيش أصناف في النطاق المختار، فمفيش حاجة تتعدل.',
      });
    }
    const rows = items.map((item) => this.row(item, percent, direction, rounding));
    return {
      percent: percent.toFixed(DISPLAY_SCALE),
      direction,
      rounding: rounding.toFixed(DISPLAY_SCALE),
      rows,
      counts: {
        total: rows.length,
        changing: rows.filter((row) => row.warnings.includes('UNCHANGED') === false).length,
        belowCost: rows.filter((row) => row.warnings.includes('BELOW_COST')).length,
        unchanged: rows.filter((row) => row.warnings.includes('UNCHANGED')).length,
      },
      fingerprint: this.fingerprint(rows, percent, direction),
    };
  }

  /**
   * The same preview, written. One transaction: either every price in the scope
   * moves or none does, and every moved item leaves an audit entry carrying the
   * old price, the new one, the percent and the batch number.
   */
  async apply(
    companyId: string,
    userId: string,
    request: RepriceRequest & { fingerprint: string },
  ): Promise<{ batchNumber: string; changed: number; skipped: number; rows: RepriceRow[] }> {
    const percent = this.percent(request.percent);
    const direction = this.direction(request.direction);
    const rounding = await this.roundingFor(companyId);
    const items = await this.items(companyId, request.scope);
    const rows = items.map((item) => this.row(item, percent, direction, rounding));
    if (this.fingerprint(rows, percent, direction) !== String(request.fingerprint ?? '')) {
      throw new ConflictException({
        code: 'REPRICE_PREVIEW_STALE',
        message: 'الأسعار اتغيرت بعد المعاينة. اعمل معاينة جديدة وشوف الأرقام تاني قبل التطبيق.',
      });
    }
    const notPositive = rows.filter((row) => new Prisma.Decimal(row.newPrice).lessThanOrEqualTo(0));
    if (notPositive.length > 0) {
      throw new BadRequestException({
        code: 'REPRICE_NOT_POSITIVE',
        message: `النسبة دي بتخلي سعر ${notPositive.length} صنف صفر أو أقل (${notPositive
          .slice(0, 5)
          .map((row) => row.code)
          .join('، ')}). عدّل النسبة أو استبعدهم، ومفيش حاجة اتغيرت.`,
      });
    }
    const moving = rows.filter((row) => row.warnings.includes('UNCHANGED') === false);
    if (moving.length === 0) {
      return { batchNumber: '', changed: 0, skipped: rows.length, rows };
    }
    const batchNumber = `RP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${randomBytes(3)
      .toString('hex')
      .toUpperCase()}`;
    await this.prisma.$transaction(async (tx) => {
      for (const row of moving) {
        const before = await tx.item.findFirst({
          where: { id: row.itemId, companyId },
          select: { salePrice: true, code: true },
        });
        if (!before) continue;
        await tx.item.update({
          where: { id: row.itemId },
          data: { salePrice: new Prisma.Decimal(row.newPrice) },
        });
        await this.audit.recordRequired(
          {
            companyId,
            userId,
            action: 'UPDATE',
            entity: 'items',
            entityId: row.itemId,
            before: { salePrice: before.salePrice.toFixed(MONEY_SCALE) },
            after: {
              salePrice: new Prisma.Decimal(row.newPrice).toFixed(MONEY_SCALE),
              appliedFrom: 'bulk-reprice',
              batchNumber,
              percent: percent.toFixed(DISPLAY_SCALE),
              direction,
              rounding: rounding.toFixed(DISPLAY_SCALE),
            },
          },
          tx,
        );
      }
    });
    return { batchNumber, changed: moving.length, skipped: rows.length - moving.length, rows };
  }

  private row(
    item: RawItem,
    percent: Prisma.Decimal,
    direction: RepriceDirection,
    rounding: Prisma.Decimal,
  ): RepriceRow {
    const current = new Prisma.Decimal(item.sale_price);
    const factor =
      direction === 'increase'
        ? new Prisma.Decimal(1).plus(percent.div(100))
        : new Prisma.Decimal(1).minus(percent.div(100));
    const newPrice = this.round(current.times(factor), rounding);
    const quantity = new Prisma.Decimal(item.quantity);
    const value = new Prisma.Decimal(item.value);
    const purchase = item.purchase_price === null ? null : new Prisma.Decimal(item.purchase_price);
    const cost =
      quantity.greaterThan(0)
        ? value.div(quantity)
        : purchase !== null && purchase.greaterThan(0)
          ? purchase
          : null;
    const warnings: RepriceWarning[] = [];
    if (newPrice.lessThanOrEqualTo(0)) warnings.push('NOT_POSITIVE');
    if (newPrice.equals(current)) warnings.push('UNCHANGED');
    if (cost === null) warnings.push('NO_COST');
    else if (newPrice.lessThan(cost)) warnings.push('BELOW_COST');
    const newMarginPercent =
      cost !== null && newPrice.greaterThan(0)
        ? newPrice.minus(cost).div(newPrice).times(100).toDecimalPlaces(DISPLAY_SCALE).toFixed(DISPLAY_SCALE)
        : null;
    return {
      itemId: item.id,
      code: item.code,
      nameAr: item.name_ar,
      unit: item.unit,
      currentPrice: current.toDecimalPlaces(DISPLAY_SCALE).toFixed(DISPLAY_SCALE),
      newPrice: newPrice.toFixed(DISPLAY_SCALE),
      averageCost: cost === null ? null : cost.toDecimalPlaces(MONEY_SCALE).toFixed(MONEY_SCALE),
      newMarginPercent,
      warnings,
    };
  }

  /// To the shop's own step, with the middle going up - the same rule the
  /// per-item suggestion uses, so both produce the same shelf.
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

  private percent(raw: string | number): Prisma.Decimal {
    // A percent that is not a number at all is refused with the same sentence
    // as one out of range: a DecimalError from the arithmetic would reach the
    // screen as a stack trace instead of a reason.
    const text = String(raw ?? '').trim();
    if (!/^\d+(\.\d+)?$/.test(text)) {
      throw new BadRequestException({
        code: 'REPRICE_PERCENT',
        message: 'النسبة لازم تكون رقم أكبر من صفر وأقل من ١٠٠. مفيش حاجة اتغيرت.',
      });
    }
    const value = new Prisma.Decimal(text);
    if (!value.isFinite() || value.lessThanOrEqualTo(0)) {
      throw new BadRequestException({
        code: 'REPRICE_PERCENT',
        message: 'النسبة لازم تكون رقم أكبر من صفر. مفيش حاجة اتغيرت.',
      });
    }
    if (value.greaterThanOrEqualTo(100)) {
      throw new BadRequestException({
        code: 'REPRICE_PERCENT',
        message: 'النسبة لازم تكون أقل من ١٠٠٪. مفيش حاجة اتغيرت.',
      });
    }
    return value;
  }

  private direction(raw: string): RepriceDirection {
    if (raw !== 'increase' && raw !== 'decrease') {
      throw new BadRequestException({
        code: 'REPRICE_DIRECTION',
        message: 'حدد زيادة ولا خصم. مفيش حاجة اتغيرت.',
      });
    }
    return raw;
  }

  private async roundingFor(companyId: string): Promise<Prisma.Decimal> {
    const config = this.settings ? await this.settings.get(companyId) : null;
    const raw = (config as { salePriceRounding?: Prisma.Decimal | number | string | null } | null)
      ?.salePriceRounding;
    return new Prisma.Decimal(raw ?? 0.5);
  }

  private fingerprint(rows: RepriceRow[], percent: Prisma.Decimal, direction: RepriceDirection): string {
    const material = rows
      .map((row) => `${row.itemId}:${row.currentPrice}:${row.newPrice}`)
      .sort()
      .join('|');
    return createHash('sha256')
      .update(`${percent.toFixed(DISPLAY_SCALE)}|${direction}|${material}`)
      .digest('hex');
  }

  private async items(companyId: string, scope: RepriceScope): Promise<RawItem[]> {
    const all = scope?.all === true;
    const categories = (scope?.categoryIds ?? []).filter((id) => typeof id === 'string' && id.length > 0);
    const ids = (scope?.itemIds ?? []).filter((id) => typeof id === 'string' && id.length > 0);
    if (!all && categories.length === 0 && ids.length === 0) {
      throw new BadRequestException({
        code: 'REPRICE_SCOPE',
        message: 'حدد النطاق: كل الأصناف، أو فئة، أو أصناف مختارة. مفيش حاجة اتغيرت.',
      });
    }
    return this.prisma.$queryRaw<RawItem[]>(Prisma.sql`
      SELECT i.id,
             i.code,
             i."nameAr" AS name_ar,
             i.unit,
             i."salePrice"::text AS sale_price,
             i."purchasePrice"::text AS purchase_price,
             COALESCE(SUM(b.quantity), 0)::text AS quantity,
             COALESCE(SUM(b.value), 0)::text AS value,
             i."categoryId" AS category_id
        FROM items i
        LEFT JOIN stock_balances b
               ON b."itemId" = i.id AND b."companyId" = i."companyId"
       WHERE i."companyId" = ${companyId}::uuid
         AND i."isActive" = true
         AND i."deletedAt" IS NULL
         AND (
           ${all}
           OR (${categories.length} > 0 AND i."categoryId" = ANY(${categories}::uuid[]))
           OR (${ids.length} > 0 AND i.id = ANY(${ids}::uuid[]))
         )
       GROUP BY i.id
       ORDER BY i.code ASC
    `);
  }
}
