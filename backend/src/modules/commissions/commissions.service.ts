import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { PostingService } from '../accounting/posting.service';
import {
  achievementScaled,
  CommissionError,
  commissionPiasters,
  invoiceBasis,
  money,
  parseRate,
  parseTierFrom,
  payoutTotal,
  rateToPercent,
  tierRate,
} from './commission-rules';

function fail(field: string, message: string, code = 'VALIDATION'): never {
  throw new BadRequestException({ code, message, field });
}

function rules<T>(field: string, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof CommissionError) fail(field, e.message, e.code);
    throw e;
  }
}

const dateOf = (field: string, v: unknown): string => {
  const s = String(v ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) fail(field, 'Enter a date as YYYY-MM-DD');
  return s;
};

type Rep = { id: string; nameEn: string; nameAr: string; ratePercent: Prisma.Decimal; monthlyTarget: Prisma.Decimal; active: boolean; customerCount?: number };
type Tier = { id: string; fromPercent: Prisma.Decimal; ratePercent: Prisma.Decimal };

/** A target in pounds, as the numeric the column stores: 0 or more, up to 4 decimals. */
function targetOf(field: string, value: unknown): string {
  const text = String(value ?? '').trim();
  const s = text === '' ? '0' : text;
  if (!/^\d{1,15}(\.\d{1,4})?$/.test(s)) fail(field, 'Enter a monthly target of 0 or more');
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) fail(field, 'Enter a monthly target of 0 or more');
  return n.toFixed(4);
}

@Injectable()
export class CommissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly posting: PostingService,
  ) {}

  private repView(r: Rep) {
    return {
      id: r.id,
      nameEn: r.nameEn,
      nameAr: r.nameAr,
      ratePercent: Number(r.ratePercent),
      monthlyTarget: Number(r.monthlyTarget ?? 0),
      customerCount: r.customerCount ?? 0,
      active: r.active,
    };
  }

  async listReps(companyId: string) {
    const rows = await this.prisma.$queryRaw<Rep[]>(Prisma.sql`
      SELECT r.id, r."nameEn", r."nameAr", r."ratePercent", r."monthlyTarget", r.active,
             (SELECT count(*) FROM customers c
               WHERE c."companyId" = r."companyId" AND c."salesRepId" = r.id AND c."deletedAt" IS NULL)::int AS "customerCount"
        FROM sales_reps r WHERE r."companyId" = ${companyId}::uuid ORDER BY r.active DESC, r."nameEn"`);
    return { items: rows.map((r) => this.repView(r)) };
  }

  private names(input: { nameEn?: string; nameAr?: string }) {
    const nameEn = String(input.nameEn ?? '').trim();
    const nameAr = String(input.nameAr ?? '').trim();
    if (!nameEn) fail('nameEn', 'Enter the rep name in English');
    if (!nameAr) fail('nameAr', 'Enter the rep name in Arabic');
    if (nameEn.length > 120 || nameAr.length > 120) fail('nameEn', 'A name can be up to 120 characters');
    return { nameEn, nameAr };
  }

  async createRep(companyId: string, userId: string, input: { nameEn?: string; nameAr?: string; ratePercent?: unknown; monthlyTarget?: unknown }) {
    const { nameEn, nameAr } = this.names(input);
    const rate = rules('ratePercent', () => parseRate(input.ratePercent));
    const target = targetOf('monthlyTarget', input.monthlyTarget);
    const id = randomUUID();
    try {
      await this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO sales_reps (id,"companyId","nameEn","nameAr","ratePercent","monthlyTarget") VALUES (${id}::uuid, ${companyId}::uuid, ${nameEn}, ${nameAr}, ${rateToPercent(rate)}, ${target}::numeric)`);
    } catch (error) {
      if (String((error as Error).message).includes('sales_reps_name')) {
        throw new ConflictException({ code: 'REP_DUPLICATE', message: 'A rep with that name already exists', field: 'nameEn' });
      }
      throw error;
    }
    await this.audit.record({ companyId, userId, action: 'REP_CREATE', entity: 'sales_reps', entityId: id, after: { nameEn, ratePercent: rateToPercent(rate), monthlyTarget: Number(target) } });
    return { id };
  }

  /** A new rate applies to documents assigned from now on. Entries already made keep the rate they were made with. */
  async updateRep(companyId: string, userId: string, id: string, input: { nameEn?: string; nameAr?: string; ratePercent?: unknown; monthlyTarget?: unknown; active?: boolean }) {
    const [cur] = await this.prisma.$queryRaw<Rep[]>(Prisma.sql`
      SELECT id, "nameEn", "nameAr", "ratePercent", "monthlyTarget", active FROM sales_reps WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid`);
    if (!cur) throw new NotFoundException({ code: 'REP_NOT_FOUND', message: 'That rep does not exist' });
    const { nameEn, nameAr } = this.names({ nameEn: input.nameEn ?? cur.nameEn, nameAr: input.nameAr ?? cur.nameAr });
    const rate = input.ratePercent === undefined ? rateToPercent(parseRate(String(cur.ratePercent))) : rateToPercent(rules('ratePercent', () => parseRate(input.ratePercent)));
    const target = input.monthlyTarget === undefined ? Number(cur.monthlyTarget ?? 0).toFixed(4) : targetOf('monthlyTarget', input.monthlyTarget);
    const active = input.active === undefined ? cur.active : !!input.active;
    try {
      await this.prisma.$executeRaw(Prisma.sql`
        UPDATE sales_reps SET "nameEn" = ${nameEn}, "nameAr" = ${nameAr}, "ratePercent" = ${rate}, "monthlyTarget" = ${target}::numeric, active = ${active}, "updatedAt" = now() WHERE id = ${id}::uuid`);
    } catch (error) {
      if (String((error as Error).message).includes('sales_reps_name')) {
        throw new ConflictException({ code: 'REP_DUPLICATE', message: 'A rep with that name already exists', field: 'nameEn' });
      }
      throw error;
    }
    // A target or a flat rate change re-prices what is still unpaid, so the
    // bands apply to the whole period the way the screen shows them.
    if (target !== Number(cur.monthlyTarget ?? 0).toFixed(4) || rate !== rateToPercent(parseRate(String(cur.ratePercent)))) {
      await this.repriceRep(this.prisma, companyId, id);
    }
    await this.audit.record({ companyId, userId, action: 'REP_UPDATE', entity: 'sales_reps', entityId: id, after: { nameEn, ratePercent: rate, monthlyTarget: Number(target), active } });
    return { id };
  }

  // ---------------------------------------------------------------- bands

  private tierView(t: Tier) {
    return { id: t.id, fromPercent: Number(t.fromPercent), ratePercent: Number(t.ratePercent) };
  }

  async listTiers(companyId: string) {
    const rows = await this.prisma.$queryRaw<Tier[]>(Prisma.sql`
      SELECT id, "fromPercent", "ratePercent" FROM commission_tiers WHERE "companyId" = ${companyId}::uuid ORDER BY "fromPercent"`);
    return { items: rows.map((t) => this.tierView(t)) };
  }

  async createTier(companyId: string, userId: string, input: { fromPercent?: unknown; ratePercent?: unknown }) {
    const from = rules('fromPercent', () => parseTierFrom(input.fromPercent));
    const rate = rules('ratePercent', () => parseRate(input.ratePercent));
    const id = randomUUID();
    try {
      await this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO commission_tiers (id,"companyId","fromPercent","ratePercent") VALUES (${id}::uuid, ${companyId}::uuid, ${rateToPercent(from)}, ${rateToPercent(rate)})`);
    } catch (error) {
      if (String((error as Error).message).includes('commission_tiers_from')) {
        throw new ConflictException({ code: 'TIER_DUPLICATE', message: 'فيه شريحة بنفس نسبة الإنجاز بالفعل. عدّل الشريحة الموجودة أو غيّر البداية. لم يُحفظ شيء. / A band with that achievement already exists', field: 'fromPercent' });
      }
      throw error;
    }
    await this.audit.record({ companyId, userId, action: 'COMMISSION_TIER_CREATE', entity: 'commission_tiers', entityId: id, after: { fromPercent: rateToPercent(from), ratePercent: rateToPercent(rate) } });
    return { id };
  }

  async updateTier(companyId: string, userId: string, id: string, input: { fromPercent?: unknown; ratePercent?: unknown }) {
    const [cur] = await this.prisma.$queryRaw<Tier[]>(Prisma.sql`
      SELECT id, "fromPercent", "ratePercent" FROM commission_tiers WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid`);
    if (!cur) throw new NotFoundException({ code: 'TIER_NOT_FOUND', message: 'الشريحة دي مش موجودة. حدّث الشاشة واختار شريحة من القائمة. لم يُحفظ شيء. / That band does not exist' });
    const from = input.fromPercent === undefined ? Number(cur.fromPercent) : rateToPercent(rules('fromPercent', () => parseTierFrom(input.fromPercent)));
    const rate = input.ratePercent === undefined ? Number(cur.ratePercent) : rateToPercent(rules('ratePercent', () => parseRate(input.ratePercent)));
    try {
      await this.prisma.$executeRaw(Prisma.sql`
        UPDATE commission_tiers SET "fromPercent" = ${from}, "ratePercent" = ${rate}, "updatedAt" = now() WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid`);
    } catch (error) {
      if (String((error as Error).message).includes('commission_tiers_from')) {
        throw new ConflictException({ code: 'TIER_DUPLICATE', message: 'فيه شريحة بنفس نسبة الإنجاز بالفعل. عدّل الشريحة الموجودة أو غيّر البداية. لم يُحفظ شيء. / A band with that achievement already exists', field: 'fromPercent' });
      }
      throw error;
    }
    await this.repriceCompany(companyId);
    await this.audit.record({ companyId, userId, action: 'COMMISSION_TIER_UPDATE', entity: 'commission_tiers', entityId: id, after: { fromPercent: from, ratePercent: rate } });
    return { id };
  }

  async deleteTier(companyId: string, userId: string, id: string) {
    const [cur] = await this.prisma.$queryRaw<Tier[]>(Prisma.sql`
      SELECT id, "fromPercent", "ratePercent" FROM commission_tiers WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid`);
    if (!cur) throw new NotFoundException({ code: 'TIER_NOT_FOUND', message: 'الشريحة دي مش موجودة. حدّث الشاشة واختار شريحة من القائمة. لم يُحفظ شيء. / That band does not exist' });
    await this.prisma.$executeRaw(Prisma.sql`DELETE FROM commission_tiers WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid`);
    await this.repriceCompany(companyId);
    await this.audit.record({ companyId, userId, action: 'COMMISSION_TIER_DELETE', entity: 'commission_tiers', entityId: id, before: this.tierView(cur) });
    return { removed: true };
  }

  // ------------------------------------------------------- accrual and rate

  /**
   * A rep with a monthly target earns by band: the band reached by the month's
   * sales sets the rate, and that rate applies to every sale of the month. So
   * the unpaid entries of the month are re-priced together whenever one of them
   * changes. A rep without a target keeps the flat rate recorded when each
   * entry was made, which is what the earlier behaviour was.
   */
  private async repriceRep(db: Prisma.TransactionClient, companyId: string, repId: string, months?: string[]) {
    const [rep] = await db.$queryRaw<{ monthlyTarget: Prisma.Decimal; ratePercent: Prisma.Decimal }[]>(Prisma.sql`
      SELECT "monthlyTarget", "ratePercent" FROM sales_reps WHERE id = ${repId}::uuid AND "companyId" = ${companyId}::uuid`);
    if (!rep) return;
    const targetP = Math.round(Number(rep.monthlyTarget ?? 0) * 100);
    if (targetP <= 0) return;
    const tiers = await db.$queryRaw<Tier[]>(Prisma.sql`
      SELECT id, "fromPercent", "ratePercent" FROM commission_tiers WHERE "companyId" = ${companyId}::uuid ORDER BY "fromPercent"`);
    const bands = tiers.map((t) => ({ from: Math.round(Number(t.fromPercent) * 10000), rate: Math.round(Number(t.ratePercent) * 10000) }));
    const monthRows = await db.$queryRaw<{ m: string }[]>(Prisma.sql`
      SELECT DISTINCT to_char(date_trunc('month', "documentDate"), 'YYYY-MM') AS m
        FROM commission_entries
       WHERE "companyId" = ${companyId}::uuid AND "repId" = ${repId}::uuid AND status = 'ACCRUED'
       ${months && months.length ? Prisma.sql`AND to_char(date_trunc('month', "documentDate"), 'YYYY-MM') IN (${Prisma.join(months)})` : Prisma.empty}`);
    for (const { m } of monthRows) {
      const rows = await db.$queryRaw<{ id: string; basis: Prisma.Decimal }[]>(Prisma.sql`
        SELECT id, basis FROM commission_entries
         WHERE "companyId" = ${companyId}::uuid AND "repId" = ${repId}::uuid AND status = 'ACCRUED'
           AND date_trunc('month', "documentDate") = ${`${m}-01`}::date`);
      if (rows.length === 0) continue;
      const basisP = rows.reduce((s, r) => s + Math.round(Number(r.basis) * 100), 0);
      const rate = tierRate(bands, achievementScaled(basisP, targetP));
      for (const r of rows) {
        const amountP = commissionPiasters(Math.round(Number(r.basis) * 100), rate);
        await db.$executeRaw(Prisma.sql`
          UPDATE commission_entries SET "ratePercent" = ${rateToPercent(rate)}, amount = ${money(amountP)}::numeric WHERE id = ${r.id}::uuid`);
      }
    }
  }

  private async repriceCompany(companyId: string) {
    const reps = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id FROM sales_reps WHERE "companyId" = ${companyId}::uuid AND "monthlyTarget" > 0`);
    for (const r of reps) await this.repriceRep(this.prisma, companyId, r.id);
  }

  /**
   * Puts every posted document of a rep-linked customer under that rep, and a
   * credit note under the rep of the invoice it returns, without anyone having
   * to assign them. Safe to run on every read: an entry is made once.
   */
  async syncAuto(companyId: string) {
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO commission_entries (id, "companyId", "repId", "salesInvoiceId", kind, "documentDate", basis, "ratePercent", amount)
      SELECT gen_random_uuid(), inv."companyId", c."salesRepId", inv.id, 'SALE', inv."invoiceDate",
             inv."totalAmount" - inv."taxAmount", r."ratePercent",
             round((inv."totalAmount" - inv."taxAmount") * r."ratePercent" / 100, 2)
        FROM sales_invoices inv
        JOIN customers c ON c.id = inv."customerId"
        JOIN sales_reps r ON r.id = c."salesRepId"
       WHERE inv."companyId" = ${companyId}::uuid AND inv."deletedAt" IS NULL AND inv.status = 'POSTED'
         AND inv."documentType" = 'INVOICE' AND c."salesRepId" IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM commission_entries ce WHERE ce."salesInvoiceId" = inv.id)
      ON CONFLICT ("salesInvoiceId") DO NOTHING`);
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO commission_entries (id, "companyId", "repId", "salesInvoiceId", kind, "documentDate", basis, "ratePercent", amount)
      SELECT gen_random_uuid(), inv."companyId", orig."repId", inv.id, 'RETURN', inv."invoiceDate",
             -abs(inv."totalAmount" - inv."taxAmount"), r."ratePercent",
             round(-abs(inv."totalAmount" - inv."taxAmount") * r."ratePercent" / 100, 2)
        FROM sales_invoices inv
        JOIN commission_entries orig ON orig."salesInvoiceId" = inv."originalInvoiceId"
        JOIN sales_reps r ON r.id = orig."repId"
       WHERE inv."companyId" = ${companyId}::uuid AND inv."deletedAt" IS NULL AND inv.status = 'POSTED'
         AND inv."documentType" = 'CREDIT_NOTE'
         AND NOT EXISTS (SELECT 1 FROM commission_entries ce WHERE ce."salesInvoiceId" = inv.id)
      ON CONFLICT ("salesInvoiceId") DO NOTHING`);
    await this.repriceCompany(companyId);
  }

  /**
   * What each rep earned in a month: the target, the month's sales before VAT,
   * how much of the target that is, the band's rate and the commission, split
   * into what is due and what was paid. Sales and commission come from the same
   * entries, so the figures add up with the ledger underneath.
   */
  async summary(companyId: string, monthRaw?: string) {
    const month = String(monthRaw ?? '').trim() || new Date().toISOString().slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail('month', 'Choose a month as YYYY-MM');
    await this.syncAuto(companyId);
    const rows = await this.prisma.$queryRaw<{
      id: string; nameEn: string; nameAr: string; monthlyTarget: Prisma.Decimal; ratePercent: Prisma.Decimal; active: boolean;
      customerCount: number; basis: Prisma.Decimal; due: Prisma.Decimal; paid: Prisma.Decimal; documents: number;
    }[]>(Prisma.sql`
      SELECT r.id, r."nameEn", r."nameAr", r."monthlyTarget", r."ratePercent", r.active,
             (SELECT count(*) FROM customers c
               WHERE c."companyId" = r."companyId" AND c."salesRepId" = r.id AND c."deletedAt" IS NULL)::int AS "customerCount",
             COALESCE((SELECT sum(ce.basis) FROM commission_entries ce
                        WHERE ce."companyId" = r."companyId" AND ce."repId" = r.id AND to_char(ce."documentDate", 'YYYY-MM') = ${month}), 0) AS basis,
             COALESCE((SELECT sum(ce.amount) FROM commission_entries ce
                        WHERE ce."companyId" = r."companyId" AND ce."repId" = r.id AND ce.status = 'ACCRUED' AND to_char(ce."documentDate", 'YYYY-MM') = ${month}), 0) AS due,
             COALESCE((SELECT sum(ce.amount) FROM commission_entries ce
                        WHERE ce."companyId" = r."companyId" AND ce."repId" = r.id AND ce.status = 'PAID' AND to_char(ce."documentDate", 'YYYY-MM') = ${month}), 0) AS paid,
             (SELECT count(*) FROM commission_entries ce
               WHERE ce."companyId" = r."companyId" AND ce."repId" = r.id AND to_char(ce."documentDate", 'YYYY-MM') = ${month})::int AS documents
        FROM sales_reps r WHERE r."companyId" = ${companyId}::uuid ORDER BY r.active DESC, r."nameEn"`);
    const tiers = await this.prisma.$queryRaw<Tier[]>(Prisma.sql`
      SELECT id, "fromPercent", "ratePercent" FROM commission_tiers WHERE "companyId" = ${companyId}::uuid ORDER BY "fromPercent"`);
    const bands = tiers.map((t) => ({ from: Math.round(Number(t.fromPercent) * 10000), rate: Math.round(Number(t.ratePercent) * 10000) }));
    const items = rows.map((r) => {
      const target = Number(r.monthlyTarget ?? 0);
      const basis = Number(r.basis);
      const achievement = target > 0 ? achievementScaled(Math.round(basis * 100), Math.round(target * 100)) / 10000 : null;
      const rate = target > 0 ? tierRate(bands, Math.round((achievement ?? 0) * 10000)) / 10000 : Number(r.ratePercent);
      return {
        repId: r.id, repEn: r.nameEn, repAr: r.nameAr, active: r.active,
        monthlyTarget: target, customerCount: r.customerCount, documents: r.documents,
        basis, achievementPercent: achievement, ratePercent: rate,
        commission: Number(r.due) + Number(r.paid), due: Number(r.due), paid: Number(r.paid),
      };
    });
    const sum = (k: 'basis' | 'commission' | 'due' | 'paid') => Math.round(items.reduce((s, i) => s + i[k], 0) * 100) / 100;
    return { month, items, totals: { basis: sum('basis'), commission: sum('commission'), due: sum('due'), paid: sum('paid') } };
  }

  /** Puts a posted sales invoice under a rep. A credit note takes the rep and rate
   * of the invoice it returns and records a negative entry; its rep cannot be chosen.
   */
  async assign(companyId: string, userId: string, input: { salesInvoiceId?: string; repId?: string }) {
    if (!input.salesInvoiceId) fail('salesInvoiceId', 'Choose the sales invoice');
    const result = await this.prisma.$transaction(async (tx) => {
      const [doc] = await tx.$queryRaw<{ id: string; status: string; documentType: string; originalInvoiceId: string | null; invoiceDate: Date; totalAmount: Prisma.Decimal; taxAmount: Prisma.Decimal; invoiceNumber: string }[]>(Prisma.sql`
        SELECT id, status::text AS status, "documentType"::text AS "documentType", "originalInvoiceId", "invoiceDate", "totalAmount", "taxAmount", "invoiceNumber"
          FROM sales_invoices WHERE id = ${String(input.salesInvoiceId)}::uuid AND "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL FOR UPDATE`);
      if (!doc) fail('salesInvoiceId', 'That sales document does not exist');
      if (doc.status !== 'POSTED') fail('salesInvoiceId', 'Commission is set on a posted document', 'COMMISSION_DOC_NOT_POSTED');
      if (doc.documentType === 'DEBIT_NOTE') fail('salesInvoiceId', 'Debit notes do not carry commission', 'COMMISSION_DEBIT_NOTE');
      const [exists] = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM commission_entries WHERE "salesInvoiceId" = ${doc.id}::uuid`);
      if (exists) throw new ConflictException({ code: 'COMMISSION_EXISTS', message: `${doc.invoiceNumber} already has a commission entry`, field: 'salesInvoiceId' });
      const basisP = invoiceBasis(doc.totalAmount.toString(), doc.taxAmount.toString());
      let repId: string; let rate: number; let kind: 'SALE' | 'RETURN';
      if (doc.documentType === 'CREDIT_NOTE') {
        if (!doc.originalInvoiceId) fail('salesInvoiceId', 'This credit note does not name the invoice it returns', 'COMMISSION_CREDIT_NO_ORIGINAL');
        const [orig] = await tx.$queryRaw<{ repId: string; ratePercent: Prisma.Decimal }[]>(Prisma.sql`
          SELECT "repId", "ratePercent" FROM commission_entries WHERE "salesInvoiceId" = ${doc.originalInvoiceId}::uuid`);
        if (!orig) fail('salesInvoiceId', 'The invoice it returns has no commission entry, so there is nothing to take back', 'COMMISSION_ORIGINAL_UNASSIGNED');
        repId = orig.repId; rate = parseRate(String(orig.ratePercent)); kind = 'RETURN';
      } else {
        if (!input.repId) fail('repId', 'Choose the rep');
        const [rep] = await tx.$queryRaw<Rep[]>(Prisma.sql`
          SELECT id, "nameEn", "nameAr", "ratePercent", active FROM sales_reps WHERE id = ${String(input.repId)}::uuid AND "companyId" = ${companyId}::uuid`);
        if (!rep) fail('repId', 'That rep does not exist');
        if (!rep.active) fail('repId', 'That rep is not active', 'REP_INACTIVE');
        repId = rep.id; rate = parseRate(String(rep.ratePercent)); kind = 'SALE';
      }
      const amountP = (kind === 'RETURN' ? -1 : 1) * commissionPiasters(Math.abs(basisP), rate);
      const basis = (kind === 'RETURN' ? -1 : 1) * Math.abs(basisP);
      const id = randomUUID();
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO commission_entries (id,"companyId","repId","salesInvoiceId",kind,"documentDate",basis,"ratePercent",amount,"createdBy")
        VALUES (${id}::uuid, ${companyId}::uuid, ${repId}::uuid, ${doc.id}::uuid, ${kind}, ${doc.invoiceDate}, ${money(basis)}::numeric, ${rateToPercent(rate)}, ${money(amountP)}::numeric, ${userId}::uuid)`);
      // A rep on a target earns by band, so this document can change the rate of
      // every unpaid document of the same month. Re-price them together.
      await this.repriceRep(tx, companyId, repId, [doc.invoiceDate.toISOString().slice(0, 7)]);
      const [saved] = await tx.$queryRaw<{ ratePercent: Prisma.Decimal; amount: Prisma.Decimal }[]>(Prisma.sql`
        SELECT "ratePercent", amount FROM commission_entries WHERE id = ${id}::uuid`);
      return { id, kind, amount: money(Math.round(Number(saved.amount) * 100)), basis: money(basis), ratePercent: Number(saved.ratePercent) };
    });
    await this.audit.record({ companyId, userId, action: 'COMMISSION_ASSIGN', entity: 'sales_invoices', entityId: String(input.salesInvoiceId), after: result });
    return result;
  }

  /** An entry can be taken off only while it is unpaid. A sale cannot go while its credit note's entry stands. */
  async removeEntry(companyId: string, userId: string, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const [e] = await tx.$queryRaw<{ id: string; status: string; kind: string; salesInvoiceId: string; repId: string; documentDate: Date }[]>(Prisma.sql`
        SELECT id, status, kind, "salesInvoiceId", "repId", "documentDate" FROM commission_entries WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid FOR UPDATE`);
      if (!e) throw new NotFoundException({ code: 'COMMISSION_NOT_FOUND', message: 'That commission entry does not exist' });
      if (e.status === 'PAID') throw new ConflictException({ code: 'COMMISSION_PAID', message: 'This commission was already paid out and cannot be removed' });
      if (e.kind === 'SALE') {
        const [ret] = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
          SELECT ce.id FROM commission_entries ce JOIN sales_invoices cn ON cn.id = ce."salesInvoiceId" WHERE cn."originalInvoiceId" = ${e.salesInvoiceId}::uuid LIMIT 1`);
        if (ret) throw new ConflictException({ code: 'COMMISSION_HAS_RETURN', message: 'A return of this invoice carries commission. Remove that entry first.' });
      }
      await tx.$executeRaw(Prisma.sql`DELETE FROM commission_entries WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid`);
      await this.repriceRep(tx, companyId, e.repId, [e.documentDate.toISOString().slice(0, 7)]);
    });
    await this.audit.record({ companyId, userId, action: 'COMMISSION_REMOVE', entity: 'commission_entries', entityId: id });
    return { removed: true };
  }

  async listEntries(companyId: string, query: { repId?: string; status?: string; from?: string; to?: string }) {
    await this.syncAuto(companyId);
    const parts: Prisma.Sql[] = [Prisma.sql`WHERE ce."companyId" = ${companyId}::uuid`];
    if (query.repId) parts.push(Prisma.sql`AND ce."repId" = ${query.repId}::uuid`);
    if (query.status) {
      const st = query.status.toUpperCase();
      if (!['ACCRUED', 'PAID'].includes(st)) fail('status', 'Unknown status');
      parts.push(Prisma.sql`AND ce.status = ${st}`);
    }
    if (query.from) parts.push(Prisma.sql`AND ce."documentDate" >= ${dateOf('from', query.from)}::date`);
    if (query.to) parts.push(Prisma.sql`AND ce."documentDate" <= ${dateOf('to', query.to)}::date`);
    const rows = await this.prisma.$queryRaw<{ id: string; repId: string; repEn: string; repAr: string; salesInvoiceId: string; invoiceNumber: string; kind: string; documentDate: Date; basis: Prisma.Decimal; ratePercent: Prisma.Decimal; amount: Prisma.Decimal; status: string; payoutId: string | null }[]>(Prisma.sql`
      SELECT ce.id, ce."repId", r."nameEn" AS "repEn", r."nameAr" AS "repAr", ce."salesInvoiceId", inv."invoiceNumber", ce.kind, ce."documentDate",
             ce.basis, ce."ratePercent", ce.amount, ce.status, ce."payoutId"
        FROM commission_entries ce JOIN sales_reps r ON r.id = ce."repId" JOIN sales_invoices inv ON inv.id = ce."salesInvoiceId"
       ${Prisma.join(parts, ' ')} ORDER BY ce."documentDate" DESC, inv."invoiceNumber" LIMIT 1000`);
    const items = rows.map((r) => ({
      id: r.id, repId: r.repId, repEn: r.repEn, repAr: r.repAr, salesInvoiceId: r.salesInvoiceId, invoiceNumber: r.invoiceNumber, kind: r.kind,
      documentDate: r.documentDate.toISOString().slice(0, 10), basis: Number(r.basis), ratePercent: Number(r.ratePercent), amount: Number(r.amount), status: r.status, payoutId: r.payoutId,
    }));
    const sum = (st: string) => items.filter((i) => i.status === st).reduce((s, i) => s + Math.round(i.amount * 100), 0) / 100;
    return { items, totals: { accrued: sum('ACCRUED'), paid: sum('PAID') } };
  }

  /** Posted invoices and credit notes in the range that carry no commission entry yet. */
  async unassigned(companyId: string, query: { from?: string; to?: string }) {
    const parts: Prisma.Sql[] = [Prisma.sql`WHERE inv."companyId" = ${companyId}::uuid AND inv."deletedAt" IS NULL AND inv.status = 'POSTED' AND inv."documentType" IN ('INVOICE','CREDIT_NOTE') AND ce.id IS NULL`];
    if (query.from) parts.push(Prisma.sql`AND inv."invoiceDate" >= ${dateOf('from', query.from)}::date`);
    if (query.to) parts.push(Prisma.sql`AND inv."invoiceDate" <= ${dateOf('to', query.to)}::date`);
    const rows = await this.prisma.$queryRaw<{ id: string; invoiceNumber: string; invoiceDate: Date; documentType: string; totalAmount: Prisma.Decimal; taxAmount: Prisma.Decimal; customerEn: string | null; customerAr: string | null }[]>(Prisma.sql`
      SELECT inv.id, inv."invoiceNumber", inv."invoiceDate", inv."documentType"::text AS "documentType", inv."totalAmount", inv."taxAmount", cu."nameEn" AS "customerEn", cu."nameAr" AS "customerAr"
        FROM sales_invoices inv LEFT JOIN commission_entries ce ON ce."salesInvoiceId" = inv.id LEFT JOIN customers cu ON cu.id = inv."customerId"
       ${Prisma.join(parts, ' ')} ORDER BY inv."invoiceDate" DESC, inv."invoiceNumber" LIMIT 1000`);
    return {
      items: rows.map((r) => ({
        id: r.id, invoiceNumber: r.invoiceNumber, invoiceDate: r.invoiceDate.toISOString().slice(0, 10), documentType: r.documentType,
        basis: Number(money(invoiceBasis(r.totalAmount.toString(), r.taxAmount.toString()))), customerEn: r.customerEn, customerAr: r.customerAr,
      })),
    };
  }

  /**
   * Pays every unpaid entry of one rep dated in the range, sales net of returns,
   * and posts the journal entry in the same transaction: the commission expense
   * is debited and the account the money comes from (cash, bank or a payable) is
   * credited. A payout without its entry, or an entry without its payout, is a
   * ledger nobody can reconcile.
   */
  async payout(companyId: string, userId: string, branchId: string | null | undefined, input: { repId?: string; from?: string; to?: string; note?: string; expenseAccountId?: string; fundingAccountId?: string }) {
    if (!branchId) fail('branchId', 'The signed-in user is not assigned to a branch', 'USER_NO_BRANCH');
    if (!input.repId) fail('repId', 'Choose the rep');
    const from = dateOf('from', input.from);
    const to = dateOf('to', input.to);
    if (from > to) fail('from', 'The start date is after the end date');
    const note = input.note?.trim() ? input.note.trim().slice(0, 240) : null;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!input.expenseAccountId || !uuid.test(input.expenseAccountId)) fail('expenseAccountId', 'Choose the commission expense account', 'COMMISSION_ACCOUNT_REQUIRED');
    if (!input.fundingAccountId || !uuid.test(input.fundingAccountId)) fail('fundingAccountId', 'Choose the account the commission is paid from', 'COMMISSION_ACCOUNT_REQUIRED');
    if (input.expenseAccountId === input.fundingAccountId) fail('fundingAccountId', 'The two accounts must be different', 'COMMISSION_ACCOUNT_SAME');
    const expenseAccountId = input.expenseAccountId;
    const fundingAccountId = input.fundingAccountId;
    await this.syncAuto(companyId);
    const out = await this.prisma.$transaction(async (tx) => {
      const accounts = await tx.$queryRaw<{ id: string; type: string; code: string; nameEn: string; isPostable: boolean; isActive: boolean }[]>(Prisma.sql`
        SELECT id, type::text AS type, code, "nameEn", "isPostable", "isActive" FROM accounts
         WHERE "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL AND id IN (${expenseAccountId}::uuid, ${fundingAccountId}::uuid)`);
      const expense = accounts.find((a) => a.id === expenseAccountId);
      const funding = accounts.find((a) => a.id === fundingAccountId);
      if (!expense || expense.type !== 'EXPENSE' || !expense.isPostable || !expense.isActive) fail('expenseAccountId', 'The expense account must be an active, postable expense account', 'COMMISSION_ACCOUNT_INVALID');
      if (!funding || !['ASSET', 'LIABILITY'].includes(funding.type) || !funding.isPostable || !funding.isActive) fail('fundingAccountId', 'The paying account must be an active, postable cash, bank or payable account', 'COMMISSION_ACCOUNT_INVALID');
      const [rep] = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM sales_reps WHERE id = ${String(input.repId)}::uuid AND "companyId" = ${companyId}::uuid FOR UPDATE`);
      if (!rep) fail('repId', 'That rep does not exist');
      const rows = await tx.$queryRaw<{ id: string; amount: Prisma.Decimal }[]>(Prisma.sql`
        SELECT id, amount FROM commission_entries
         WHERE "companyId" = ${companyId}::uuid AND "repId" = ${rep.id}::uuid AND status = 'ACCRUED' AND "documentDate" BETWEEN ${from}::date AND ${to}::date FOR UPDATE`);
      const total = rules('from', () => payoutTotal(rows.map((r) => ({ id: r.id, amountPiasters: Math.round(Number(r.amount) * 100) }))));
      const payoutId = randomUUID();
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO commission_payouts (id,"companyId","repId","fromDate","toDate",amount,"entryCount",note,"paidBy")
        VALUES (${payoutId}::uuid, ${companyId}::uuid, ${rep.id}::uuid, ${from}::date, ${to}::date, ${money(total)}::numeric, ${rows.length}, ${note}, ${userId}::uuid)`);
      await tx.$executeRaw(Prisma.sql`
        UPDATE commission_entries SET status = 'PAID', "payoutId" = ${payoutId}::uuid WHERE id IN (${Prisma.join(rows.map((r) => Prisma.sql`${r.id}::uuid`))})`);
      const sourceNumber = `COMM-${payoutId.slice(0, 8).toUpperCase()}`;
      const posted = await this.posting.post(tx, {
        companyId, branchId, userId,
        entryDate: new Date(),
        description: `Sales commission payout ${from} to ${to}`,
        sourceType: 'COMMISSION_PAYOUT',
        sourceId: payoutId,
        sourceNumber,
        lines: [
          { accountId: expenseAccountId, debit: money(total), description: 'Sales commission' },
          { accountId: fundingAccountId, credit: money(total), description: 'Sales commission' },
        ],
      });
      await tx.$executeRaw(Prisma.sql`UPDATE commission_payouts SET "journalEntryId" = ${posted.id}::uuid WHERE id = ${payoutId}::uuid`);
      return { id: payoutId, amount: money(total), entries: rows.length, journalEntryId: posted.id, entryNumber: posted.entryNumber };
    });
    await this.audit.record({ companyId, userId, action: 'COMMISSION_PAYOUT', entity: 'commission_payouts', entityId: out.id, after: { ...out, repId: input.repId, from, to } });
    return out;
  }

  async listPayouts(companyId: string, repId?: string) {
    const rows = await this.prisma.$queryRaw<{ id: string; repId: string; repEn: string; repAr: string; fromDate: Date; toDate: Date; amount: Prisma.Decimal; entryCount: number; note: string | null; paidAt: Date }[]>(Prisma.sql`
      SELECT p.id, p."repId", r."nameEn" AS "repEn", r."nameAr" AS "repAr", p."fromDate", p."toDate", p.amount, p."entryCount", p.note, p."paidAt"
        FROM commission_payouts p JOIN sales_reps r ON r.id = p."repId"
       WHERE p."companyId" = ${companyId}::uuid ${repId ? Prisma.sql`AND p."repId" = ${repId}::uuid` : Prisma.empty}
       ORDER BY p."paidAt" DESC LIMIT 500`);
    return {
      items: rows.map((r) => ({
        id: r.id, repId: r.repId, repEn: r.repEn, repAr: r.repAr, from: r.fromDate.toISOString().slice(0, 10), to: r.toDate.toISOString().slice(0, 10),
        amount: Number(r.amount), entryCount: r.entryCount, note: r.note, paidAt: r.paidAt.toISOString(),
      })),
    };
  }
}
