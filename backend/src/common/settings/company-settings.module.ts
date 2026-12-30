import { BadRequestException, Global, Injectable, Module, Optional } from '@nestjs/common';
import { fieldError } from '../validation/field-errors';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { EDITION_MODES, EditionModeService, type EditionMode } from './edition-mode';
import { BUILD_EDITION } from './edition-build';
import {
  parseInputVatAccounts,
  type InputVatAccountConfig,
} from './input-vat-accounts';

/// Which valuation method this installation uses. One method per installation,
/// stored as a setting rather than assumed, because a report that values stock
/// differently from the ledger is worse than no report.
export const VALUATION_METHODS = ['WEIGHTED_AVERAGE'] as const;
export type ValuationMethod = (typeof VALUATION_METHODS)[number];

export interface CompanySettings {
  taxRate: string;
  /// Where the input VAT of each rate lands. Empty keeps the historical
  /// behaviour: the whole of it on the mapped VAT receivable account.
  inputVatAccounts: InputVatAccountConfig[];
  pricesIncludeTax: boolean;
  /// Selling a stock item whose cost is still zero would book the whole price
  /// as profit. Off by default; a company that means to sell that way says so
  /// and the setting carries the warning with it.
  allowZeroCostSale: boolean;
  inventoryValuation: string;
  approvalRequiredForJournal: boolean;
  segregationOfDuties: boolean;
  /// A blind stock count hides the system quantity and the difference from
  /// the person counting. The reviewer and the reports still show both.
  blindStockCount: boolean;
  /// Hours an open count may stay open before the scanner raises a notice;
  /// 0 turns the notice off.
  staleStockCountHours: number;
  /// How long a session may sit idle before the program locks itself. 0 turns
  /// the lock off.
  sessionIdleMinutes: number;
  backupRetentionCount: number;
  backupIntervalHours: number;
  maxDiscountPercent: string;
  showTaxIdOnQuotations: boolean;
  managerName: string | null;
  salesManagerName: string | null;
  salesManagerPhone: string | null;
  editionMode: EditionMode;
  /// The reorder suggestion. It only reads what the company already has, so it
  /// is on by default; the days are the company's own buying habits.
  reorderEnabled: boolean;
  reorderDefaultLeadDays: number;
  reorderWindowDays: number;
  reorderSafetyDays: number;
  reorderMinLeadDays: number;
  /// The four smart alerts: comparisons over numbers the company already has.
  smartAlertsEnabled: boolean;
  purchasePriceAlertEnabled: boolean;
  unusualDiscountPercent: number;
  salePriceGapPercent: number;
  negativeBalanceAlertEnabled: boolean;
  stagnantStockAlertEnabled: boolean;
  stagnantStockDays: number;
  /// The daily summary: whether it exists at all, whether it follows a closed
  /// shift, and how many items and customers it names.
  dailySummaryEnabled: boolean;
  dailySummaryAfterShiftClose: boolean;
  dailySummaryTopItems: number;
  dailySummaryTopDebtors: number;
  /// How a customer is described, and the two lengths of time behind it.
  customerClassificationEnabled: boolean;
  customerOverdueDays: number;
  customerDormantDays: number;
  customerClassificationReason: boolean;
  salePriceSuggestionEnabled: boolean;
  /// Null until the shop sets the margin it wants to earn.
  salePriceTargetMargin: string | null;
  salePriceRounding: string;
  salePriceShowActualMargin: boolean;
  whatsappEmployeeAlertsEnabled: boolean;
  /// Settling one firm's debt to it against its own debt on it. Off
  /// closes the document for shops that never trade both ways.
  partyOffsetEnabled: boolean;
  /// Which company carries the message: the local provider records it and
  /// sends nothing, the cloud provider uses the shop's own business account.
  whatsappProvider: string;
  whatsappSenderId: string | null;
  /// The box or bank a «كاش» invoice settles into when the invoice form did not
  /// name one. Null means every cash invoice has to name its own.
  defaultCashAccountId: string | null;
}

/// The company's own policies, in one place.
///
/// Everything that posting logic decides from a company choice reads it here,
/// so "may this company sell stock it does not have?" is answered by one
/// setting rather than by a condition buried in a service.
@Injectable()
export class CompanySettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly edition?: EditionModeService,
  ) {}

  /// Reads the settings, creating the row with its defaults the first time.
  /// A company that has never opened the settings screen still has settings.
  async get(companyId: string, client: Pick<Prisma.TransactionClient, 'companySetting' | '$executeRaw'> = this.prisma): Promise<CompanySettings & { companyId: string }> {
    let row = await client.companySetting.findUnique({ where: { companyId } });
    if (!row) {
      // Create-if-missing must be one INSERT ... ON CONFLICT DO NOTHING: two
      // first requests of a new company arriving together would otherwise both
      // see no row and both insert, and one would fail with a unique violation
      // (which, inside a transaction, also aborts it). The columns not named
      // here take their database defaults, exactly as a Prisma create does.
      await client.$executeRaw`
        INSERT INTO company_settings ("companyId", "updatedAt")
        VALUES (${companyId}::uuid, now())
        ON CONFLICT ("companyId") DO NOTHING
      `;
      row = await client.companySetting.findUnique({ where: { companyId } });
      if (!row) throw new Error('Company settings could not be created');
    }
    return this.toResponse(row);
  }

  async update(
    companyId: string,
    userId: string,
    dto: Record<string, unknown>,
  ): Promise<CompanySettings & { companyId: string }> {
    return this.prisma.$transaction(async (tx) => {
      const before = await this.get(companyId, tx);
      const data: Prisma.CompanySettingUpdateInput = { updatedBy: userId };

      if (dto.taxRate !== undefined) {
        data.taxRate = this.rate(dto.taxRate, 'taxRate', 0, 100);
      }
      if (dto.inputVatAccounts !== undefined) {
        const configs = parseInputVatAccounts(dto.inputVatAccounts);
        const ids = [
          ...new Set(
            configs
              .flatMap((config) => [config.deductibleAccountId, config.nonDeductibleAccountId])
              .filter((id): id is string => Boolean(id)),
          ),
        ];
        if (ids.length > 0) {
          // A configured account must be one this company can actually post to.
          // Accepting a group account here would surface as a posting failure
          // months later, on a purchase invoice nobody connects to this setting.
          const found = await tx.account.findMany({
            where: { companyId, id: { in: ids }, deletedAt: null },
            select: { id: true, code: true, isPostable: true, isActive: true },
          });
          for (const id of ids) {
            const account = found.find((candidate) => candidate.id === id);
            if (!account) {
              throw new BadRequestException({
                code: 'VAT_ACCOUNT_NOT_FOUND',
                message: 'حساب ضريبة من المختارين مش موجود في دليل حسابات الشركة. اختار حسابًا من الدليل ثم احفظ. لم يُحفظ شيء. / One of the chosen VAT accounts does not exist in this company chart of accounts',
                params: { accountId: id },
              });
            }
            if (!account.isPostable) {
              throw new BadRequestException({
                code: 'VAT_ACCOUNT_GROUPING',
                message: `الحساب المختار للضريبة حساب تجميعي وميقبلش ترحيل. اختار حسابًا فرعيًا. لم يُحفظ شيء. / Account ${account.code} is a grouping account and cannot receive postings`,
                params: { code: account.code },
              });
            }
            if (!account.isActive) {
              throw new BadRequestException({
                code: 'VAT_ACCOUNT_INACTIVE',
                message: `الحساب المختار للضريبة موقوف. فعّله أو اختار حسابًا تاني. لم يُحفظ شيء. / Account ${account.code} is inactive`,
                params: { code: account.code },
              });
            }
          }
        }
        data.inputVatAccounts = configs as unknown as Prisma.InputJsonValue;
      }
      if (dto.maxDiscountPercent !== undefined) {
        data.maxDiscountPercent = this.rate(dto.maxDiscountPercent, 'maxDiscountPercent', 0, 100);
      }
      if (dto.showTaxIdOnQuotations !== undefined) {
        data.showTaxIdOnQuotations = this.flag(
          dto.showTaxIdOnQuotations,
          'showTaxIdOnQuotations',
        );
      }
      for (const field of ['managerName', 'salesManagerName', 'salesManagerPhone'] as const) {
        if (dto[field] !== undefined) {
          data[field] = this.optionalText(dto[field], field);
        }
      }
      if (dto.pricesIncludeTax !== undefined) {
        data.pricesIncludeTax = this.flag(dto.pricesIncludeTax, 'pricesIncludeTax');
      }
      if (dto.approvalRequiredForJournal !== undefined) {
        data.approvalRequiredForJournal = this.flag(
          dto.approvalRequiredForJournal,
          'approvalRequiredForJournal',
        );
      }
      if (dto.segregationOfDuties !== undefined) {
        data.segregationOfDuties = this.flag(dto.segregationOfDuties, 'segregationOfDuties');
      }
      if (dto.blindStockCount !== undefined) {
        data.blindStockCount = this.flag(dto.blindStockCount, 'blindStockCount');
      }
      if (dto.sessionIdleMinutes !== undefined) {
        data.sessionIdleMinutes = this.count(dto.sessionIdleMinutes, 'sessionIdleMinutes', 0, 1440);
      }
      if (dto.staleStockCountHours !== undefined) {
        data.staleStockCountHours = this.count(dto.staleStockCountHours, 'staleStockCountHours', 0, 8760);
      }
      if (dto.allowZeroCostSale !== undefined) {
        // A company that turns this on is choosing to sell uncosted stock, so
        // the change is written down loudly in the audit trail.
        data.allowZeroCostSale = this.flag(dto.allowZeroCostSale, 'allowZeroCostSale');
      }
      if (dto.inventoryValuation !== undefined) {
        const method = String(dto.inventoryValuation).toUpperCase();
        if (!VALUATION_METHODS.includes(method as ValuationMethod)) {
          throw new BadRequestException({ code: 'VALUATION_METHOD_UNSUPPORTED', message: `Unsupported valuation method "${dto.inventoryValuation}". This installation supports: ${VALUATION_METHODS.join(', ')}` });
        }
        // Switching method on a company that already holds stock would make
        // every figure before today incomparable with every figure after it.
        if (method !== before.inventoryValuation) {
          const stock = await tx.stockBalance.count({
            where: { companyId, quantity: { not: 0 } },
          });
          if (stock > 0) {
            throw new BadRequestException({ code: 'VALUATION_METHOD_LOCKED', message: 'The valuation method cannot be changed while there is stock on hand: ' +
                'the figures before and after the change would not be comparable.' });
          }
        }
        data.inventoryValuation = method;
      }
      if (dto.editionMode !== undefined) {
        const mode = String(dto.editionMode).toUpperCase();
        if (!EDITION_MODES.includes(mode as EditionMode)) {
          throw fieldError('editionMode', 'القيمة يجب أن تكون النسخة الكاملة أو نسخة المخازن أو نسخة المقاولات أو نسخة الزراعة');
        }
        // An edition program is that edition and nothing else: it does not
        // carry the other modules' screens, so a switch back to the full
        // program here would only offer a person doors that do not open.
        if (BUILD_EDITION !== null && mode !== BUILD_EDITION) {
          throw fieldError(
            'editionMode',
            'البرنامج المثبَّت نسخة واحدة فقط، ومش بيتحوّل لنسخة تانية. الإصلاح: ثبّت نسخة البرنامج اللي محتاجها.',
          );
        }
        // Reversible and touches no data: it only decides which routes answer.
        // It is audited like every other change in this table.
        data.editionMode = mode;
      }
      if (dto.backupRetentionCount !== undefined) {
        data.backupRetentionCount = this.count(dto.backupRetentionCount, 'backupRetentionCount', 0, 3650);
      }
      if (dto.backupIntervalHours !== undefined) {
        data.backupIntervalHours = this.count(dto.backupIntervalHours, 'backupIntervalHours', 0, 8760);
      }
      if (dto.reorderEnabled !== undefined) {
        data.reorderEnabled = this.flag(dto.reorderEnabled, 'reorderEnabled');
      }
      if (dto.reorderDefaultLeadDays !== undefined) {
        data.reorderDefaultLeadDays = this.count(dto.reorderDefaultLeadDays, 'reorderDefaultLeadDays', 1, 180);
      }
      if (dto.reorderWindowDays !== undefined) {
        data.reorderWindowDays = this.count(dto.reorderWindowDays, 'reorderWindowDays', 7, 365);
      }
      if (dto.reorderSafetyDays !== undefined) {
        data.reorderSafetyDays = this.count(dto.reorderSafetyDays, 'reorderSafetyDays', 0, 60);
      }
      if (dto.reorderMinLeadDays !== undefined) {
        data.reorderMinLeadDays = this.count(dto.reorderMinLeadDays, 'reorderMinLeadDays', 1, 180);
      }
      for (const field of [
        'smartAlertsEnabled',
        'purchasePriceAlertEnabled',
        'negativeBalanceAlertEnabled',
        'stagnantStockAlertEnabled',
      ] as const) {
        if (dto[field] !== undefined) data[field] = this.flag(dto[field], field);
      }
      if (dto.unusualDiscountPercent !== undefined) {
        data.unusualDiscountPercent = this.count(dto.unusualDiscountPercent, 'unusualDiscountPercent', 1, 100);
      }
      if (dto.salePriceGapPercent !== undefined) {
        data.salePriceGapPercent = this.count(dto.salePriceGapPercent, 'salePriceGapPercent', 1, 100);
      }
      if (dto.stagnantStockDays !== undefined) {
        data.stagnantStockDays = this.count(dto.stagnantStockDays, 'stagnantStockDays', 7, 730);
      }
      for (const field of ['dailySummaryEnabled', 'dailySummaryAfterShiftClose'] as const) {
        if (dto[field] !== undefined) data[field] = this.flag(dto[field], field);
      }
      if (dto.dailySummaryTopItems !== undefined) {
        data.dailySummaryTopItems = this.count(dto.dailySummaryTopItems, 'dailySummaryTopItems', 1, 20);
      }
      if (dto.dailySummaryTopDebtors !== undefined) {
        data.dailySummaryTopDebtors = this.count(dto.dailySummaryTopDebtors, 'dailySummaryTopDebtors', 1, 20);
      }
      for (const field of ['customerClassificationEnabled', 'customerClassificationReason'] as const) {
        if (dto[field] !== undefined) data[field] = this.flag(dto[field], field);
      }
      if (dto.customerOverdueDays !== undefined) {
        data.customerOverdueDays = this.count(dto.customerOverdueDays, 'customerOverdueDays', 1, 365);
      }
      if (dto.customerDormantDays !== undefined) {
        data.customerDormantDays = this.count(dto.customerDormantDays, 'customerDormantDays', 7, 730);
      }
      for (const field of ['salePriceSuggestionEnabled', 'salePriceShowActualMargin'] as const) {
        if (dto[field] !== undefined) data[field] = this.flag(dto[field], field);
      }
      if (dto.salePriceTargetMargin !== undefined) {
        // A blank margin is how the shop says "not decided yet"; it is not a
        // zero, and a zero would mean a price equal to the cost.
        const raw = dto.salePriceTargetMargin;
        if (raw === null || String(raw).trim() === '') {
          data.salePriceTargetMargin = null;
        } else {
          const margin = new Prisma.Decimal(String(raw).trim());
          if (margin.lessThan(1) || margin.greaterThan(300)) {
            throw new BadRequestException(fieldError('salePriceTargetMargin', 'الهامش المستهدف من 1% لـ 300%. / The target margin is 1 to 300 percent.'));
          }
          data.salePriceTargetMargin = margin;
        }
      }
      if (dto.whatsappEmployeeAlertsEnabled !== undefined) {
        data.whatsappEmployeeAlertsEnabled = this.flag(dto.whatsappEmployeeAlertsEnabled, 'whatsappEmployeeAlertsEnabled');
      }
      if (dto.defaultCashAccountId !== undefined) {
        // A box that does not exist, belongs to another company or has been
        // switched off would surface as a posting failure on an invoice nobody
        // connects to this setting, so it is refused here with the fix named.
        const raw = dto.defaultCashAccountId;
        if (raw === null || (typeof raw === 'string' && raw.trim().length === 0)) {
          data.defaultCashAccountId = null;
        } else {
          const id = String(raw).trim();
          const box = await tx.cashAccount.findFirst({
            where: { id, companyId, deletedAt: null },
            select: { id: true, code: true, nameAr: true, isActive: true },
          });
          if (!box) {
            throw new BadRequestException({
              code: 'CASH_ACCOUNT_NOT_FOUND',
              message:
                'الخزينة أو البنك المختار مش موجود في حسابات الشركة. اختار خزينة من القائمة ثم احفظ. لم يُحفظ شيء. / ' +
                'The chosen cash box or bank does not exist in this company. Pick one from the list, then save. Nothing was saved.',
            });
          }
          if (!box.isActive) {
            throw new BadRequestException({
              code: 'CASH_ACCOUNT_INACTIVE',
              message: `الخزينة «${box.nameAr}» (${box.code}) موقوفة. فعّلها أو اختار غيرها ثم احفظ. لم يُحفظ شيء. / ` +
                `Cash account ${box.code} is inactive. Activate it or pick another, then save. Nothing was saved.`,
              params: { code: box.code },
            });
          }
          data.defaultCashAccountId = id;
        }
      }
      if (dto.partyOffsetEnabled !== undefined) {
        data.partyOffsetEnabled = this.flag(dto.partyOffsetEnabled, 'partyOffsetEnabled');
      }
      if (dto.whatsappProvider !== undefined) {
        const provider = String(dto.whatsappProvider).trim();
        if (!['local', 'cloud'].includes(provider)) {
          throw new BadRequestException(fieldError('whatsappProvider', 'المزوّد local أو cloud. / The provider is local or cloud.'));
        }
        data.whatsappProvider = provider;
      }
      if (dto.whatsappSenderId !== undefined) {
        const sender = dto.whatsappSenderId === null ? '' : String(dto.whatsappSenderId).trim();
        data.whatsappSenderId = sender === '' ? null : sender;
      }
      if (dto.salePriceRounding !== undefined) {
        const rounding = new Prisma.Decimal(String(dto.salePriceRounding).trim());
        if (![0, 0.25, 0.5, 1].some((allowed) => rounding.equals(allowed))) {
          throw new BadRequestException(fieldError('salePriceRounding', 'التقريب 0.25 أو 0.50 أو 1.00 أو بدون تقريب. / Rounding is 0.25, 0.50, 1.00 or none.'));
        }
        data.salePriceRounding = rounding;
      }

      const updated = await tx.companySetting.upsert({
        where: { companyId },
        create: { companyId, ...(data as Prisma.CompanySettingCreateInput) } as never,
        update: data,
      });

      await this.audit.recordRequired({
        companyId,
        userId,
        action: 'UPDATE',
        entity: 'company_settings',
        entityId: companyId,
        before,
        after: this.toResponse(updated),
      }, tx);

      return this.toResponse(updated);
    }, { isolationLevel: 'Serializable' }).then((result) => {
      this.edition?.forget(companyId);
      return result;
    });
  }

  private flag(value: unknown, field: string): boolean {
    if (typeof value === 'boolean') return value;
    if (value === 'true') return true;
    if (value === 'false') return false;
    throw fieldError(field, 'القيمة يجب أن تكون نعم أو لا');
  }

  /// Free text shown on documents. An empty value clears the field; it is not
  /// replaced by a guessed name.
  private optionalText(value: unknown, field: string): string | null {
    if (value === null) return null;
    if (typeof value !== 'string') {
      throw fieldError(field, 'القيمة يجب أن تكون نصًا');
    }
    const text = value.trim();
    if (text.length > 160) {
      throw fieldError(field, 'الطول يجب ألا يزيد على 160 حرفًا');
    }
    return text.length === 0 ? null : text;
  }

  private rate(value: unknown, field: string, min: number, max: number): Prisma.Decimal {
    let decimal: Prisma.Decimal;
    try {
      decimal = new Prisma.Decimal(String(value)).toDecimalPlaces(4);
    } catch {
      throw fieldError(field, 'القيمة يجب أن تكون رقمًا');
    }
    if (!decimal.isFinite()) throw fieldError(field, 'القيمة يجب أن تكون رقمًا');
    if (decimal.lessThan(min) || decimal.greaterThan(max)) {
      throw fieldError(field, `القيمة يجب أن تكون بين ${min} و${max}`);
    }
    return decimal;
  }

  private count(value: unknown, field: string, min: number, max: number): number {
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max) {
      throw fieldError(field, `القيمة يجب أن تكون رقمًا صحيحًا بين ${min} و${max}`);
    }
    return number;
  }

  private toResponse(row: {
    companyId: string;
    taxRate: Prisma.Decimal;
    inputVatAccounts?: Prisma.JsonValue;
    pricesIncludeTax: boolean;
    allowZeroCostSale?: boolean;
    inventoryValuation: string;
    approvalRequiredForJournal: boolean;
    segregationOfDuties: boolean;
    blindStockCount?: boolean;
    staleStockCountHours?: number;
    sessionIdleMinutes?: number;
    backupRetentionCount: number;
    backupIntervalHours: number;
    maxDiscountPercent: Prisma.Decimal;
    showTaxIdOnQuotations: boolean;
    managerName: string | null;
    salesManagerName: string | null;
    salesManagerPhone: string | null;
    editionMode?: string | null;
    reorderEnabled?: boolean;
    reorderDefaultLeadDays?: number;
    reorderWindowDays?: number;
    reorderSafetyDays?: number;
    reorderMinLeadDays?: number;
    smartAlertsEnabled?: boolean;
    purchasePriceAlertEnabled?: boolean;
    unusualDiscountPercent?: number;
    salePriceGapPercent?: number;
    negativeBalanceAlertEnabled?: boolean;
    stagnantStockAlertEnabled?: boolean;
    stagnantStockDays?: number;
    dailySummaryEnabled?: boolean;
    dailySummaryAfterShiftClose?: boolean;
    dailySummaryTopItems?: number;
    dailySummaryTopDebtors?: number;
    customerClassificationEnabled?: boolean;
    customerOverdueDays?: number;
    customerDormantDays?: number;
    customerClassificationReason?: boolean;
    whatsappEmployeeAlertsEnabled?: boolean;
    partyOffsetEnabled?: boolean;
    whatsappProvider?: string;
    whatsappSenderId?: string | null;
    defaultCashAccountId?: string | null;
    salePriceSuggestionEnabled?: boolean;
    salePriceTargetMargin?: Prisma.Decimal | null;
    salePriceRounding?: Prisma.Decimal;
    salePriceShowActualMargin?: boolean;
  }): CompanySettings & { companyId: string } {
    return {
      companyId: row.companyId,
      taxRate: row.taxRate.toFixed(4),
      inputVatAccounts: storedInputVatAccounts(row.inputVatAccounts),
      pricesIncludeTax: row.pricesIncludeTax,
      allowZeroCostSale: row.allowZeroCostSale === true,
      inventoryValuation: row.inventoryValuation,
      approvalRequiredForJournal: row.approvalRequiredForJournal,
      segregationOfDuties: row.segregationOfDuties,
      blindStockCount: row.blindStockCount === true,
      staleStockCountHours: row.staleStockCountHours ?? 24,
      sessionIdleMinutes: row.sessionIdleMinutes ?? 30,
      backupRetentionCount: row.backupRetentionCount,
      backupIntervalHours: row.backupIntervalHours,
      maxDiscountPercent: row.maxDiscountPercent.toFixed(4),
      showTaxIdOnQuotations: row.showTaxIdOnQuotations,
      managerName: row.managerName,
      salesManagerName: row.salesManagerName,
      salesManagerPhone: row.salesManagerPhone,
      editionMode:
        BUILD_EDITION ??
        (row.editionMode === 'WAREHOUSE_ONLY'
          ? 'WAREHOUSE_ONLY'
          : row.editionMode === 'CONTRACTING_ONLY'
            ? 'CONTRACTING_ONLY'
            : row.editionMode === 'AGRICULTURE_ONLY'
              ? 'AGRICULTURE_ONLY'
              : 'FULL'),
      reorderEnabled: row.reorderEnabled !== false,
      reorderDefaultLeadDays: row.reorderDefaultLeadDays ?? 7,
      reorderWindowDays: row.reorderWindowDays ?? 30,
      reorderSafetyDays: row.reorderSafetyDays ?? 7,
      reorderMinLeadDays: row.reorderMinLeadDays ?? 1,
      smartAlertsEnabled: row.smartAlertsEnabled !== false,
      purchasePriceAlertEnabled: row.purchasePriceAlertEnabled !== false,
      unusualDiscountPercent: row.unusualDiscountPercent ?? 10,
      salePriceGapPercent: row.salePriceGapPercent ?? 10,
      negativeBalanceAlertEnabled: row.negativeBalanceAlertEnabled !== false,
      stagnantStockAlertEnabled: row.stagnantStockAlertEnabled !== false,
      stagnantStockDays: row.stagnantStockDays ?? 90,
      dailySummaryEnabled: row.dailySummaryEnabled !== false,
      dailySummaryAfterShiftClose: row.dailySummaryAfterShiftClose !== false,
      dailySummaryTopItems: row.dailySummaryTopItems ?? 5,
      dailySummaryTopDebtors: row.dailySummaryTopDebtors ?? 1,
      customerClassificationEnabled: row.customerClassificationEnabled !== false,
      customerOverdueDays: row.customerOverdueDays ?? 30,
      customerDormantDays: row.customerDormantDays ?? 90,
      customerClassificationReason: row.customerClassificationReason !== false,
      salePriceSuggestionEnabled: row.salePriceSuggestionEnabled !== false,
      salePriceTargetMargin:
        row.salePriceTargetMargin === null || row.salePriceTargetMargin === undefined
          ? null
          : row.salePriceTargetMargin.toFixed(2),
      salePriceRounding: (row.salePriceRounding ?? new Prisma.Decimal(0.5)).toFixed(2),
      salePriceShowActualMargin: row.salePriceShowActualMargin !== false,
      whatsappEmployeeAlertsEnabled: row.whatsappEmployeeAlertsEnabled === true,
      partyOffsetEnabled: row.partyOffsetEnabled !== false,
      whatsappProvider: row.whatsappProvider === 'cloud' ? 'cloud' : 'local',
      whatsappSenderId: row.whatsappSenderId ?? null,
      defaultCashAccountId: row.defaultCashAccountId ?? null,
    };
  }
}

/// Reads what the column holds without trusting it: a row written by an older
/// build, or hand-edited, must not stop a company from opening its settings.
function storedInputVatAccounts(value: Prisma.JsonValue | undefined): InputVatAccountConfig[] {
  if (!Array.isArray(value)) return [];
  const out: InputVatAccountConfig[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const rate = String(entry.rate ?? '').trim();
    if (!rate) continue;
    out.push({
      rate,
      deductibleAccountId: entry.deductibleAccountId ? String(entry.deductibleAccountId) : null,
      nonDeductibleAccountId: entry.nonDeductibleAccountId ? String(entry.nonDeductibleAccountId) : null,
      deductiblePercent: String(entry.deductiblePercent ?? '100.0000'),
    });
  }
  return out;
}

@Global()
@Module({
  imports: [PrismaModule],
  providers: [CompanySettingsService, EditionModeService],
  exports: [CompanySettingsService, EditionModeService],
})
export class CompanySettingsModule {}
