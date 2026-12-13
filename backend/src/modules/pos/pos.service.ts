import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { InvoiceStatus, Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';

import * as argon2 from 'argon2';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { badgeHash } from '../../common/security/badge-code';
import { APP_VERSION, compareVersions, tillTooOldMessage } from '../../common/version';
import { AuthService } from '../auth/auth.service';
import { PERMISSIONS } from '../../../prisma/permissions';
import { ROLE_CATALOGUE } from '../../../prisma/role-catalogue';
import { CashVouchersService } from '../cash/cash-vouchers.service';
import { StockDocumentsService } from '../inventory/stock-documents.service';
import { StockTransfersService } from '../inventory/stock-transfers.service';
import { NotificationsService } from '../notifications/notifications.service';
import { POS_PRICE_CHANGED, POS_STOCK_DIFFERENCE, STOCKTAKE_PENDING_APPROVAL, STOCK_TRANSFER_RECEIPT_REQUIRED } from '../notifications/notification-kinds';
import { ReturnsService } from '../returns/returns.service';
import { SalesInvoicesService } from '../sales/sales-invoices.service';
import type { CreateSalesInvoiceDto } from '../sales/dto/sales-invoice.dto';
import type { PairPosDeviceDto, PosCashierBadgeDto, PosCashierSignInDto, PosReturnDto, PosReturnLineDto, PosSaleDto, RegisterPosDeviceDto, SyncPosReturnsDto, SyncPosSalesDto } from './dto/pos.dto';

/// A stock count the till made on its own shelf: what it counted, per item.
/// The office records it as a count document and a manager posts it (1068 v5,
/// 2.4); the till never posts stock itself.
export interface PosCountInput {
  idempotencyKey?: string;
  documentDate?: string;
  note?: string;
  lines: Array<{ itemId: string; countedQuantity: string | number }>;
}

/// A transfer the till asks the office to make: the goods leave one warehouse
/// and arrive at another. The till may start it from any warehouse it can see
/// (1068 v5, 4.1-4.4), and the office decides what happens next.
export interface PosTransferInput {
  idempotencyKey?: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  documentDate?: string;
  note?: string;
  lines: Array<{ itemId: string; quantity: string | number }>;
}

/// The device role. It may do exactly one thing: talk to the point-of-sale
/// routes. Every document a sale produces is raised by this service, not by
/// the machine's own token, so a till that is stolen can sell and nothing else.
export const POS_DEVICE_ROLE = 'POS_DEVICE';

/// How long the administrator's one-time pairing code stays usable.
const PAIRING_MINUTES = 30;

/// The name the manager sees for a till's own store. It says which machine the
/// store belongs to, so two tills in one shop are never confused, and it says
/// where the goods come from: the Almarwa Lite till, not the office.
const LITE_SHELF_AR = 'مخزن المروه لايت';
const LITE_SHELF_EN = 'Almarwa Lite store';

/// Digits of a phone number as the shop would compare them: Egypt's country
/// code folded into the leading 0, spaces and signs gone. Null when what is
/// left cannot be a phone number, which means "no customer number".
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/\D/g, '');
  if (d.startsWith('0020')) d = `0${d.slice(4)}`;
  else if (d.startsWith('20') && d.length === 12) d = `0${d.slice(2)}`;
  if (d.length < 7 || d.length > 15) return null;
  return d;
}

/// The till's own money, per sale, after the server has had its say.
export interface PosSaleResult {
  clientKey: string;
  /// SETTLING: the invoice exists and is posted, but its receipts could not be
  /// posted yet. Not final: the till keeps the sale and sends it again.
  status: 'SYNCED' | 'HELD' | 'REFUSED' | 'SETTLING';
  invoiceId: string | null;
  invoiceNumber: string | null;
  /// Machine-readable reason for a held or refused sale.
  reason: string | null;
  message: string | null;
  /// The shelf's balance for every item the sale touched, once it was booked.
  /// The till shows the new balance the moment the sale is accepted instead of
  /// waiting for its next pull.
  stock?: Array<{ itemId: string; quantity: string }>;
}

/// What happened to one return, as the till is told.
export interface PosReturnResult {
  clientKey: string;
  /// PENDING is not final: the sale it returns has not arrived, so it is sent
  /// again. The other three are the sale's own three answers.
  status: 'SYNCED' | 'HELD' | 'REFUSED' | 'PENDING';
  returnInvoiceId: string | null;
  returnNumber: string | null;
  reason: string | null;
  message: string | null;
}

interface DeviceRow {
  id: string;
  companyId: string;
  branchId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  warehouseId: string;
  cashAccountId: string;
  bankAccountId: string | null;
  customerId: string;
  userId: string;
  allowOverIssue: boolean;
  revokedAt: Date | null;
}

/// Attempts at one machine name, and from one address, over a sliding window.
///
/// Kept in memory on purpose: the pairing route is public, the code is twelve
/// characters and short-lived, and a restart clearing the counters is worth
/// not putting a table between a cashier and a till that will not pair.
class PairingThrottle {
  constructor(
    private readonly windowMinutes = 15,
    private readonly perDevice = 10,
    private readonly perAddress = 30,
  ) {}

  private readonly byDevice = new Map<string, number[]>();
  private readonly byAddress = new Map<string, number[]>();

  check(deviceCode: string, clientIp?: string): void {
    this.prune();
    if ((this.byDevice.get(deviceCode)?.length ?? 0) >= this.perDevice) {
      throw new HttpException(
        {
          code: 'POS_PAIRING_THROTTLED',
          message:
            'محاولات كثيرة لهذا الجهاز. انتظر ربع ساعة ثم اطلب كودًا جديدًا من شاشة الأجهزة. / ' +
            'Too many attempts for this machine; wait fifteen minutes and ask for a new code.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (clientIp && (this.byAddress.get(clientIp)?.length ?? 0) >= this.perAddress) {
      throw new HttpException(
        {
          code: 'POS_PAIRING_THROTTLED',
          message: 'محاولات كثيرة من هذا العنوان. انتظر قليلًا ثم أعد المحاولة. / Too many attempts from this address; wait a little and try again.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  failed(deviceCode: string, clientIp?: string): void {
    const now = Date.now();
    this.byDevice.set(deviceCode, [...(this.byDevice.get(deviceCode) ?? []), now]);
    if (clientIp) this.byAddress.set(clientIp, [...(this.byAddress.get(clientIp) ?? []), now]);
  }

  cleared(deviceCode: string, clientIp?: string): void {
    this.byDevice.delete(deviceCode);
    if (clientIp) this.byAddress.delete(clientIp);
  }

  private prune(): void {
    const cutoff = Date.now() - this.windowMinutes * 60_000;
    for (const map of [this.byDevice, this.byAddress]) {
      for (const [key, times] of [...map.entries()]) {
        const kept = times.filter((at) => at > cutoff);
        if (kept.length === 0) map.delete(key);
        else map.set(key, kept);
      }
    }
  }
}

/// Wrong sign-ins at one till over a short window. In memory on purpose, like
/// the pairing limit: a scanner that fires at random cannot walk through codes.
class CashierThrottle {
  private readonly failures = new Map<string, number[]>();

  constructor(private readonly windowMinutes = 5, private readonly limit = 8) {}

  check(deviceCode: string): void {
    const cutoff = Date.now() - this.windowMinutes * 60_000;
    const kept = (this.failures.get(deviceCode) ?? []).filter((at) => at > cutoff);
    this.failures.set(deviceCode, kept);
    if (kept.length >= this.limit) {
      throw new HttpException(
        {
          code: 'POS_SIGNIN_THROTTLED',
          message: 'محاولات دخول كثيرة غلط على الجهاز ده. استنى دقايق وحاول تاني. / Too many wrong sign-ins on this till; wait a few minutes.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  failed(deviceCode: string): void {
    this.failures.set(deviceCode, [...(this.failures.get(deviceCode) ?? []), Date.now()]);
  }

  cleared(deviceCode: string): void {
    this.failures.delete(deviceCode);
  }
}

/// What a till is allowed to do to stock, as grants on its own account.
/// Given as ordinary user permissions so KAYAN's permissions screen can take
/// them away like any other.
export const POS_RECEIVING_PERMISSIONS = ['inventory.stock.read', 'inventory.stock.voucher.create', 'inventory.stock.voucher.post'] as const;

@Injectable()
export class PosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sales: SalesInvoicesService,
    private readonly stockDocuments: StockDocumentsService,
    private readonly stockTransfers: StockTransfersService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly cashVouchers: CashVouchersService,
    private readonly auth: AuthService,
    private readonly returns: ReturnsService,
  ) {}

  private readonly cashierThrottle = new CashierThrottle();

  private async ensureDeviceRole(companyId: string): Promise<{ id: string } | null> {
    const definition = ROLE_CATALOGUE.find((entry) => entry.code === POS_DEVICE_ROLE);
    if (!definition) return null;
    // The permission row has to exist before it can be granted. A company whose
    // setup ran on an older build never received a permission added since, and
    // the role would then be created holding nothing at all - a till that pairs
    // and is then refused every route it has.
    await this.ensurePermissionRows(definition.permissions);
    const permissionIds = await this.permissionIds(definition.permissions);
    const found = await this.prisma.role.findFirst({
      where: { companyId, code: POS_DEVICE_ROLE, deletedAt: null },
      select: { id: true },
    });
    if (found) {
      // Repair, do not replace: a role created before its permission existed
      // keeps its holders and gains only what the catalogue says it must have.
      await this.grantMissingPermissions(found.id, permissionIds);
      return found;
    }
    return this.prisma.role.create({
      data: {
        companyId,
        code: definition.code,
        nameEn: definition.nameEn,
        nameAr: definition.nameAr,
        descriptionEn: definition.descriptionEn,
        descriptionAr: definition.descriptionAr,
        category: definition.category,
        isSystem: true,
        rolePermissions: { create: permissionIds.map((permissionId) => ({ permissionId })) },
      },
      select: { id: true },
    });
  }

  /// Writes the catalogue rows this role needs when the installation is older
  /// than the catalogue. Names come from the program, never from the caller.
  private async ensurePermissionRows(codes: readonly string[]): Promise<void> {
    const known = await this.prisma.permission.findMany({
      where: { code: { in: [...codes] } },
      select: { code: true },
    });
    const have = new Set(known.map((row) => row.code));
    const missing = PERMISSIONS.filter(([code]) => codes.includes(code) && !have.has(code));
    if (missing.length === 0) return;
    await this.prisma.permission.createMany({
      data: missing.map(([code, nameEn, nameAr, module]) => ({ code, nameEn, nameAr, module })),
      skipDuplicates: true,
    });
  }

  private async permissionIds(codes: readonly string[]): Promise<string[]> {
    const rows = await this.prisma.permission.findMany({
      where: { code: { in: [...codes] } },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  private async grantMissingPermissions(roleId: string, permissionIds: readonly string[]): Promise<void> {
    if (permissionIds.length === 0) return;
    const held = await this.prisma.rolePermission.findMany({
      where: { roleId },
      select: { permissionId: true },
    });
    const have = new Set(held.map((row) => row.permissionId));
    const missing = permissionIds.filter((permissionId) => !have.has(permissionId));
    if (missing.length === 0) return;
    await this.prisma.rolePermission.createMany({
      data: missing.map((permissionId) => ({ roleId, permissionId })),
      skipDuplicates: true,
    });
  }

  /// Pairing attempts, kept in memory: see PairingThrottle.
  private readonly pairingThrottle = new PairingThrottle();

  // ─────────────────────────────────────────────────────────── devices ──

  /// Configures a till: the shelf it sells from, the box its cash lands in,
  /// the cash customer its invoices are raised against, and the account it
  /// signs in as. Returns the one-time pairing code and nothing else: the
  /// password is handed over when the machine pairs, so it is never left in a
  /// screen somebody screenshots.
  async register(companyId: string, actorId: string, dto: RegisterPosDeviceDto) {
    const branchId = dto.branchId ?? (await this.branchOfActor(companyId, actorId));
    const branch = await this.prisma.branch.findFirst({
      where: { id: branchId, companyId, deletedAt: null },
      select: { id: true, isActive: true, nameAr: true, nameEn: true },
    });
    if (!branch) throw new BadRequestException({ code: 'POS_BRANCH_MISSING', message: 'الفرع غير موجود. / The branch does not exist.' });
    if (!branch.isActive) throw new BadRequestException({ code: 'POS_BRANCH_INACTIVE', message: 'الفرع موقوف. / The branch is inactive.' });

    // A named warehouse is honoured (an older screen may still send one), but
    // the normal path is none: the till gets its own store, created here, so
    // the shop never has to remember which shelf a machine sells from and can
    // never point it at the office's warehouse.
    if (dto.warehouseId) {
      const warehouse = await this.prisma.warehouse.findFirst({
        where: { id: dto.warehouseId, companyId, branchId, deletedAt: null },
        select: { id: true, isActive: true, code: true },
      });
      if (!warehouse) {
        throw new BadRequestException({ code: 'POS_WAREHOUSE_MISSING', message: 'المخزن غير موجود في هذا الفرع. / That warehouse is not in this branch.' });
      }
      if (!warehouse.isActive) throw new BadRequestException({ code: 'POS_WAREHOUSE_INACTIVE', message: 'المخزن موقوف. / The warehouse is inactive.' });
    }

    const cashAccount = await this.prisma.cashAccount.findFirst({
      where: { id: dto.cashAccountId, companyId, deletedAt: null },
      select: { id: true, isActive: true, code: true, branchId: true },
    });
    if (!cashAccount) throw new BadRequestException({ code: 'POS_CASH_ACCOUNT_MISSING', message: 'الخزينة غير موجودة. / That cash account does not exist.' });
    if (!cashAccount.isActive) throw new BadRequestException({ code: 'POS_CASH_ACCOUNT_INACTIVE', message: 'الخزينة موقوفة. / That cash account is inactive.' });
    if (dto.bankAccountId) {
      const bank = await this.prisma.cashAccount.findFirst({
        where: { id: dto.bankAccountId, companyId, deletedAt: null },
        select: { id: true, isActive: true, kind: true, branchId: true },
      });
      if (!bank || bank.kind !== 'BANK') {
        throw new BadRequestException({ code: 'POS_BANK_ACCOUNT_MISSING', message: 'حساب البنك غير موجود أو ليس حساب بنك. / That bank account does not exist or is not a bank account.' });
      }
      if (!bank.isActive) throw new BadRequestException({ code: 'POS_BANK_ACCOUNT_INACTIVE', message: 'حساب البنك موقوف. / That bank account is inactive.' });
      if (bank.branchId && bank.branchId !== branchId) {
        throw new BadRequestException({ code: 'POS_BANK_ACCOUNT_BRANCH', message: 'حساب البنك تابع لفرع آخر. / That bank account belongs to another branch.' });
      }
    }
    if (cashAccount.branchId && cashAccount.branchId !== branchId) {
      throw new BadRequestException({ code: 'POS_CASH_ACCOUNT_OTHER_BRANCH', message: 'الخزينة تابعة لفرع آخر. / That cash account belongs to another branch.' });
    }

    const code = dto.code.trim().toUpperCase();
    const taken = await this.prisma.posDevice.findFirst({ where: { companyId, code }, select: { id: true } });
    if (taken) throw new ConflictException({ code: 'POS_DEVICE_CODE_TAKEN', message: `كود الجهاز ${code} مستخدم بالفعل. / Device code ${code} is already in use.` });

    const shelfTaken = dto.warehouseId
      ? await this.prisma.posDevice.findFirst({ where: { companyId, warehouseId: dto.warehouseId }, select: { code: true } })
      : null;
    if (shelfTaken) {
      throw new ConflictException({
        code: 'POS_WAREHOUSE_TAKEN',
        message: `المخزن مربوط بالفعل بالجهاز ${shelfTaken.code}. لكل جهاز مخزنه الخاص. / That warehouse already belongs to device ${shelfTaken.code}: every till keeps its own shelf.`,
      });
    }

    // The role has to exist before the account can hold it. It is not part of
    // the seeded catalogue (a KAYAN-only company never gets it), so the first
    // registered device creates it from its catalogue definition.
    const role = await this.ensureDeviceRole(companyId);
    if (!role) {
      throw new BadRequestException({
        code: 'POS_ROLE_MISSING',
        message: 'دور جهاز نقاط البيع غير موجود في هذه الشركة. أعد المحاولة بعد تحديث الأدوار. / The POS device role is missing from this company; refresh the roles and try again.',
      });
    }

    // Twelve characters from six random bytes: 48 bits, which makes guessing
    // a code during its short life hopeless rather than merely slow.
    const pairingCode = randomBytes(6).toString('hex').toUpperCase();
    const username = `pos-${code.toLowerCase()}`;
    const clash = await this.prisma.user.findFirst({ where: { companyId, username }, select: { id: true } });
    if (clash) {
      throw new ConflictException({ code: 'POS_USERNAME_TAKEN', message: `اسم المستخدم ${username} مستخدم بالفعل. / The username ${username} is already taken.` });
    }

    // A free code for the till's store: its own device code, and a suffix only
    // when the office already uses that code for something else.
    const takenCodes = new Set(
      (await this.prisma.warehouse.findMany({ where: { companyId, code: { startsWith: code } }, select: { code: true } })).map((row) => row.code),
    );
    let shelfCode = code;
    for (let n = 2; takenCodes.has(shelfCode); n += 1) shelfCode = `${code}-${n}`;

    const created = await this.prisma.$transaction(async (tx) => {
      const shelf = dto.warehouseId
        ? { id: dto.warehouseId }
        : await tx.warehouse.create({
            data: {
              companyId,
              branchId,
              code: shelfCode,
              nameAr: `${LITE_SHELF_AR} — ${dto.nameAr}`,
              nameEn: `${LITE_SHELF_EN} — ${dto.nameEn}`,
              isActive: true,
              createdBy: actorId,
            },
            select: { id: true },
          });
      const customer = await tx.customer.create({
        data: {
          companyId,
          code: `POS-${code}`,
          nameAr: `عميل نقدي - ${dto.nameAr}`,
          nameEn: `Cash customer - ${dto.nameEn}`,
          paymentTermDays: 0,
        },
        select: { id: true },
      });

      const user = await tx.user.create({
        data: {
          companyId,
          username,
          fullNameAr: `جهاز ${dto.nameAr}`,
          fullNameEn: `Till ${dto.nameEn}`,
          // A password is set at pairing, not here. Until the machine pairs it
          // holds a value nobody knows, which cannot be guessed or used.
          passwordHash: await argon2.hash(randomBytes(32).toString('base64url'), { type: argon2.argon2id }),
          isActive: true,
        },
        select: { id: true },
      });

      await tx.userBranch.create({ data: { userId: user.id, branchId } });
      await this.grantOwnWarehouse(tx, companyId, user.id, shelf.id);
      await tx.userRole.create({ data: { userId: user.id, roleId: role.id, companyId, branchId } });

      const device = await tx.posDevice.create({
        data: {
          companyId,
          branchId,
          code,
          nameAr: dto.nameAr,
          nameEn: dto.nameEn,
          warehouseId: shelf.id,
          cashAccountId: dto.cashAccountId,
          bankAccountId: dto.bankAccountId ?? null,
          customerId: customer.id,
          userId: user.id,
          allowOverIssue: dto.allowOverIssue ?? true,
          pairingCodeHash: this.hash(pairingCode),
          pairingExpiresAt: new Date(Date.now() + PAIRING_MINUTES * 60_000),
          createdBy: actorId,
        },
        select: { id: true, code: true, nameAr: true, nameEn: true, warehouseId: true, cashAccountId: true, bankAccountId: true, customerId: true, userId: true, allowOverIssue: true, branchId: true },
      });
      return { device, username };
    });

    await this.audit.record({
      companyId,
      userId: actorId,
      action: 'CREATE',
      entity: 'pos_devices',
      entityId: created.device.id,
      after: { code, warehouseId: created.device.warehouseId, cashAccountId: dto.cashAccountId },
    });

    return {
      device: created.device,
      username: created.username,
      pairingCode,
      pairingExpiresAt: new Date(Date.now() + PAIRING_MINUTES * 60_000).toISOString(),
    };
  }

  /// The machine hands back the one-time code and receives the account it
  /// signs in with. Pairing sets a fresh password every time, so re-pairing is
  /// also how a till whose credentials are lost is recovered - and how a
  /// stolen machine is locked out of its old session.
  async pair(dto: PairPosDeviceDto, clientIp?: string) {
    const deviceCode = dto.deviceCode.trim().toUpperCase();
    // A pairing code is a password on a public route. Two limits, both cheap:
    // one per machine name and one per caller, so a script cannot walk through
    // codes from one address or spread the attempt across many.
    this.pairingThrottle.check(deviceCode, clientIp);
    const candidates = await this.prisma.posDevice.findMany({
      where: { code: deviceCode, pairingCodeHash: { not: null }, pairingExpiresAt: { gt: new Date() } },
      select: {
        id: true,
        companyId: true,
        userId: true,
        revokedAt: true,
        pairingCodeHash: true,
        branchId: true,
        code: true,
        nameAr: true,
        nameEn: true,
        warehouseId: true,
        createdBy: true,
      },
    });
    const wanted = this.hash(dto.pairingCode.trim().toUpperCase());
    const device = candidates.find((row) => row.pairingCodeHash === wanted);
    if (!device) {
      this.pairingThrottle.failed(deviceCode, clientIp);
      throw new BadRequestException({
        code: 'POS_PAIRING_INVALID',
        message: 'كود التهيئة غير صحيح أو انتهت صلاحيته. اطلب كودًا جديدًا من شاشة الأجهزة. / The pairing code is wrong or has expired; ask for a new one on the devices screen.',
      });
    }
    if (device.revokedAt) {
      this.pairingThrottle.failed(deviceCode, clientIp);
      throw new BadRequestException({ code: 'POS_DEVICE_REVOKED', message: 'هذا الجهاز ملغى. / This device has been revoked.' });
    }
    this.pairingThrottle.cleared(deviceCode, clientIp);

    // The machine and the office have just met, so this is the moment to make
    // sure the till has its own store: created here if the office never made
    // one, and made again if it was deleted. Two pairings of one machine never
    // leave two stores behind.
    await this.ensureShelf(device);

    const user = await this.prisma.user.findFirst({
      where: { id: device.userId, isActive: true, deletedAt: null },
      select: { id: true, username: true },
    });
    if (!user) throw new BadRequestException({ code: 'POS_DEVICE_USER_INACTIVE', message: 'حساب الجهاز موقوف. / The device account is inactive.' });

    const password = randomBytes(18).toString('base64url');
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: {
          passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
          failedLoginCount: 0,
          lockedUntil: null,
          tokenVersion: { increment: 1 },
        },
      }),
      // One code, one pairing: the code is spent the moment it works.
      this.prisma.posDevice.update({
        where: { id: device.id },
        data: { pairingCodeHash: null, pairingExpiresAt: null },
      }),
    ]);

    await this.audit.record({
      companyId: device.companyId,
      action: 'LOGIN',
      entity: 'pos_devices',
      entityId: device.id,
      after: { paired: true },
    });

    return { username: user.username, password, deviceId: device.id };
  }

  /// A new pairing code for a machine that already exists.
  ///
  /// The same device record, a fresh code, the same 30 minutes and one use:
  /// reissuing never creates a second till. The old code stops working the
  /// moment this one is written, and the issue is audited with who asked.
  async reissuePairingCode(companyId: string, actorId: string, branchId: string | null, deviceId: string) {
    const device = await this.prisma.posDevice.findFirst({
      where: { id: deviceId, companyId, ...(branchId ? { branchId } : {}) },
      select: { id: true, code: true, revokedAt: true },
    });
    if (!device) {
      throw new NotFoundException({
        code: 'POS_DEVICE_NOT_FOUND',
        message: 'لا يوجد جهاز كاشير بهذا الرقم في هذه الشركة. / No such till in this company.',
      });
    }
    if (device.revokedAt) {
      throw new BadRequestException({
        code: 'POS_DEVICE_REVOKED',
        message: 'الجهاز ملغى؛ سجّل جهازًا جديدًا بدل إعادة إصدار كود له. / This till is revoked; register a new one instead of reissuing its code.',
      });
    }
    const pairingCode = randomBytes(6).toString('hex').toUpperCase();
    const expiresAt = new Date(Date.now() + PAIRING_MINUTES * 60_000);
    await this.prisma.posDevice.update({
      where: { id: device.id },
      data: { pairingCodeHash: this.hash(pairingCode), pairingExpiresAt: expiresAt },
    });
    await this.audit.record({
      companyId,
      userId: actorId,
      action: 'UPDATE',
      entity: 'pos_devices',
      entityId: device.id,
      after: { pairingCodeReissued: true, pairingExpiresAt: expiresAt.toISOString() },
    });
    return {
      deviceId: device.id,
      code: device.code,
      pairingCode,
      pairingExpiresAt: expiresAt.toISOString(),
    };
  }

  async revoke(companyId: string, actorId: string, deviceId: string) {
    const device = await this.prisma.posDevice.findFirst({
      where: { id: deviceId, companyId },
      select: { id: true, userId: true, code: true, revokedAt: true },
    });
    if (!device) throw new NotFoundException({ code: 'POS_DEVICE_NOT_FOUND', message: 'الجهاز غير موجود. / The device does not exist.' });
    if (device.revokedAt) return { id: device.id, revoked: true };

    await this.prisma.$transaction([
      this.prisma.posDevice.update({ where: { id: device.id }, data: { revokedAt: new Date(), revokedBy: actorId, pairingCodeHash: null } }),
      // The account stops signing in and every session it holds dies with it.
      this.prisma.user.update({ where: { id: device.userId }, data: { isActive: false, tokenVersion: { increment: 1 } } }),
      this.prisma.refreshToken.updateMany({ where: { userId: device.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);

    await this.audit.record({ companyId, userId: actorId, action: 'DELETE', entity: 'pos_devices', entityId: device.id, after: { code: device.code, revoked: true } });
    return { id: device.id, revoked: true };
  }

  /// Moves a registered till to another shelf.
  ///
  /// The documents the till already sent stay on the shelf they were rung on:
  /// a booked invoice is never rewritten by moving the machine. The move is
  /// refused while the till still has a document the office has not booked - a
  /// held sale or a waiting return - because it would otherwise be posted
  /// against a shelf the till never sold from. One till per shelf still holds:
  /// a shelf another machine sells from is refused, not shared.
  async changeWarehouse(companyId: string, actorId: string, deviceId: string, warehouseId: string) {
    const device = await this.prisma.posDevice.findFirst({
      where: { id: deviceId, companyId },
      select: { id: true, code: true, nameAr: true, nameEn: true, branchId: true, warehouseId: true, userId: true, revokedAt: true },
    });
    if (!device) {
      throw new NotFoundException({ code: 'POS_DEVICE_NOT_FOUND', message: 'الجهاز غير موجود. / The device does not exist.' });
    }
    if (device.revokedAt) {
      throw new BadRequestException({ code: 'POS_DEVICE_REVOKED', message: 'هذا الجهاز ملغى. / This device has been revoked.' });
    }

    const [target, current] = await Promise.all([
      this.prisma.warehouse.findFirst({
        where: { id: warehouseId, companyId },
        select: { id: true, code: true, nameAr: true, nameEn: true, isActive: true, branchId: true, deletedAt: true },
      }),
      this.prisma.warehouse.findFirst({ where: { id: device.warehouseId, companyId }, select: { code: true } }),
    ]);
    if (!target || target.deletedAt) {
      throw new BadRequestException({ code: 'POS_WAREHOUSE_MISSING', message: 'المخزن غير موجود. / That warehouse does not exist.' });
    }
    if (!target.isActive) {
      throw new BadRequestException({ code: 'POS_WAREHOUSE_INACTIVE', message: 'المخزن موقوف. / That warehouse is inactive.' });
    }
    if (target.branchId !== device.branchId) {
      throw new BadRequestException({ code: 'POS_WAREHOUSE_OTHER_BRANCH', message: 'المخزن تابع لفرع آخر. / That warehouse belongs to another branch.' });
    }
    const taken = await this.prisma.posDevice.findFirst({
      where: { companyId, warehouseId, id: { not: device.id } },
      select: { code: true },
    });
    if (taken) {
      throw new ConflictException({
        code: 'POS_WAREHOUSE_TAKEN',
        message: `المخزن مربوط بالفعل بالجهاز ${taken.code}. لكل جهاز مخزنه الخاص. / That warehouse already belongs to device ${taken.code}: every till keeps its own shelf.`,
      });
    }

    // What the till has not had booked yet. A held sale waits for a person, and
    // a return waits for the sale it belongs to; either one still names the
    // shelf it was rung on, so the shelf must not move under it.
    const [held, waiting] = await Promise.all([
      this.prisma.posSale.count({ where: { companyId, deviceId: device.id, status: 'HELD' } }),
      this.prisma.posReturn.count({ where: { companyId, deviceId: device.id, status: 'PENDING' } }),
    ]);
    if (held > 0 || waiting > 0) {
      const counted = [
        held > 0 ? `${held} ${held === 1 ? 'فاتورة' : 'فواتير'} غير مرحلة` : '',
        waiting > 0 ? `${waiting} ${waiting === 1 ? 'مرتجع معلّق' : 'مرتجعات معلّقة'}` : '',
      ]
        .filter(Boolean)
        .join(' و');
      throw new ConflictException({
        code: 'POS_WAREHOUSE_DOCUMENTS_WAITING',
        message:
          `على الجهاز ${counted}، وتغيير المخزن بيتعمل بعد ما تتحل. ` +
          `رحّلهم من شاشة نقاط البيع وبعدها غيّر المخزن. / The till still has ${held} held sale(s) and ${waiting} waiting return(s); settle them before moving it to another shelf.`,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      // The till's own shelf access moves with it, and its receiving grants are
      // written again for the new shelf exactly as registration writes them.
      await tx.userWarehouseAccess.deleteMany({ where: { companyId, userId: device.userId } });
      const permissions = await tx.permission.findMany({
        where: { code: { in: [...POS_RECEIVING_PERMISSIONS] } },
        select: { id: true },
      });
      if (permissions.length > 0) {
        await tx.userPermission.deleteMany({
          where: { userId: device.userId, permissionId: { in: permissions.map((row) => row.id) } },
        });
      }
      await tx.posDevice.update({ where: { id: device.id }, data: { warehouseId } });
      await this.grantOwnWarehouse(tx, companyId, device.userId, warehouseId);
    });

    await this.audit.record({
      companyId,
      userId: actorId,
      action: 'UPDATE',
      entity: 'pos_devices',
      entityId: device.id,
      before: { warehouseId: device.warehouseId, warehouseCode: current?.code ?? null },
      after: { warehouseId: target.id, warehouseCode: target.code },
    });

    return {
      id: device.id,
      code: device.code,
      warehouseId: target.id,
      warehouseCode: target.code,
      warehouseNameAr: target.nameAr,
      warehouseNameEn: target.nameEn,
    };
  }

  async list(companyId: string, branchId: string | null) {
    const rows = await this.prisma.posDevice.findMany({
      where: { companyId, ...(branchId ? { branchId } : {}) },
      orderBy: { code: 'asc' },
      select: {
        id: true, code: true, nameAr: true, nameEn: true, branchId: true, warehouseId: true,
        cashAccountId: true, bankAccountId: true, allowOverIssue: true,
        lastSeenAt: true, lastSyncAt: true, revokedAt: true,
        // The pairing window, so the screen can say «بانتظار الاقتران» while a
        // code is still usable instead of leaving the person guessing.
        pairingExpiresAt: true,
      },
    });
    // The shelf and the box a till sells and banks into, named: the screen shows
    // a person's choice, not a uuid. One query each, for the whole list.
    const warehouseIds = [...new Set(rows.map((r) => r.warehouseId))];
    const cashIds = [...new Set([...rows.map((r) => r.cashAccountId), ...rows.flatMap((r) => (r.bankAccountId ? [r.bankAccountId] : []))])];
    const [warehouses, accounts] = await Promise.all([
      warehouseIds.length
        ? this.prisma.warehouse.findMany({ where: { id: { in: warehouseIds } }, select: { id: true, code: true, nameAr: true, nameEn: true } })
        : Promise.resolve([] as Array<{ id: string; code: string; nameAr: string; nameEn: string }>),
      cashIds.length
        ? this.prisma.cashAccount.findMany({ where: { id: { in: cashIds } }, select: { id: true, code: true, nameAr: true, nameEn: true, kind: true } })
        : Promise.resolve([] as Array<{ id: string; code: string; nameAr: string; nameEn: string; kind: string }>),
    ]);
    const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((row) => [row.id, row]));
    const wh = byId(warehouses);
    const ca = byId(accounts);
    // The office list client reads `items` and `total`, and a company with no
    // till yet is an empty page, not a missing record: 200 with an empty list.
    return {
      total: rows.length,
      items: rows.map((row) => ({
        ...row,
        warehouseCode: wh.get(row.warehouseId)?.code ?? null,
        warehouseNameAr: wh.get(row.warehouseId)?.nameAr ?? null,
        warehouseNameEn: wh.get(row.warehouseId)?.nameEn ?? null,
        cashAccountCode: ca.get(row.cashAccountId)?.code ?? null,
        cashAccountNameAr: ca.get(row.cashAccountId)?.nameAr ?? null,
        cashAccountNameEn: ca.get(row.cashAccountId)?.nameEn ?? null,
        bankAccountCode: row.bankAccountId ? (ca.get(row.bankAccountId)?.code ?? null) : null,
        bankAccountNameAr: row.bankAccountId ? (ca.get(row.bankAccountId)?.nameAr ?? null) : null,
        bankAccountNameEn: row.bankAccountId ? (ca.get(row.bankAccountId)?.nameEn ?? null) : null,
      })),
    };
  }

  /// The till's account may see and receive into its own warehouse and no
  /// other: one warehouse-access row (which makes the account restricted to
  /// it) plus ordinary user permissions for the receiving documents.
  /// The store the till sells from, guaranteed to exist.
  ///
  /// A registered machine gets its store from the office; a machine that pairs
  /// on a database where that store was deleted would otherwise have nothing to
  /// sell from. The store is created once per machine, named after it, and only
  /// created again after it was deleted.
  private async ensureShelf(device: {
    id: string;
    companyId: string;
    branchId: string;
    code: string;
    nameAr: string;
    nameEn: string;
    userId: string;
    warehouseId: string;
    createdBy: string | null;
  }): Promise<string> {
    const current = await this.prisma.warehouse.findFirst({
      where: { id: device.warehouseId, companyId: device.companyId },
      select: { id: true, deletedAt: true },
    });
    if (current && current.deletedAt === null) return current.id;

    // A free code for the store: the machine's own code, and a suffix only when
    // the office already uses that code for something else.
    const taken = new Set(
      (
        await this.prisma.warehouse.findMany({
          where: { companyId: device.companyId, code: { startsWith: device.code } },
          select: { code: true },
        })
      ).map((row) => row.code),
    );
    let shelfCode = device.code;
    for (let n = 2; taken.has(shelfCode); n += 1) shelfCode = `${device.code}-${n}`;

    const created = await this.prisma.$transaction(async (tx) => {
      const shelf = await tx.warehouse.create({
        data: {
          companyId: device.companyId,
          branchId: device.branchId,
          code: shelfCode,
          nameAr: `${LITE_SHELF_AR} — ${device.nameAr}`,
          nameEn: `${LITE_SHELF_EN} — ${device.nameEn}`,
          isActive: true,
          createdBy: device.createdBy,
        },
        select: { id: true },
      });
      await tx.posDevice.update({
        where: { id: device.id },
        data: { warehouseId: shelf.id },
      });
      await this.grantOwnWarehouse(tx, device.companyId, device.userId, shelf.id);
      return shelf;
    });
    await this.audit.record({
      companyId: device.companyId,
      action: 'CREATE',
      entity: 'warehouses',
      entityId: created.id,
      after: {
        code: shelfCode,
        forDevice: device.code,
        replaced: current?.deletedAt ? 'deleted store' : null,
      },
    });
    return created.id;
  }

  private async grantOwnWarehouse(
    tx: Pick<Prisma.TransactionClient, 'userWarehouseAccess' | 'permission' | 'userPermission'>,
    companyId: string,
    userId: string,
    warehouseId: string,
  ): Promise<void> {
    await tx.userWarehouseAccess.create({
      data: { companyId, userId, warehouseId, canView: true, canReceive: true, canIssue: true, canTransfer: false, canCount: false, canApprove: false, canSeeCost: false },
    });
    const permissions = await tx.permission.findMany({ where: { code: { in: [...POS_RECEIVING_PERMISSIONS] } }, select: { id: true } });
    for (const permission of permissions) {
      await tx.userPermission.create({
        data: { userId, permissionId: permission.id, isDenied: false, reason: 'POS till: receives into its own warehouse' },
      });
    }
  }

  /// Tills registered before this existed get the same grants once, the first
  /// time they ask for their catalogue. A till that already has a warehouse
  /// row is left exactly as the administrator set it.
  private async ensureOwnWarehouse(companyId: string, device: DeviceRow): Promise<void> {
    const have = await this.prisma.userWarehouseAccess.count({ where: { companyId, userId: device.userId } });
    if (have > 0) return;
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.grantOwnWarehouse(tx, companyId, device.userId, device.warehouseId);
      });
    } catch (error) {
      if (!this.isUniqueViolation(error)) throw error;
    }
  }

  // ───────────────────────────────────────────────────── cashier sign-in ──

  /// A real KAYAN account, checked by the same sign-in the program uses (same
  /// lockout, same audit). The session it opens is closed at once: the till
  /// only needs to know who is at the counter, and it keeps working on its own
  /// account.
  async cashierSignIn(companyId: string, deviceUserId: string, dto: PosCashierSignInDto, clientIp?: string) {
    const device = await this.deviceOf(deviceUserId, companyId);
    this.cashierThrottle.check(device.code);
    const company = await this.prisma.company.findFirst({ where: { id: companyId }, select: { code: true } });
    let opened: { refreshToken: string; user: { id: string } };
    try {
      opened = (await this.auth.login(dto.username.trim(), dto.password, company?.code ?? undefined, clientIp, 'KAYAN till')) as never;
    } catch (error) {
      this.cashierThrottle.failed(device.code);
      throw error;
    }
    try {
      await this.auth.logout(opened.user.id, opened.refreshToken);
    } catch {
      // the session expires by itself; the sign-in already succeeded
    }
    const cashier = await this.cashierById(companyId, device, opened.user.id);
    if (!cashier) {
      this.cashierThrottle.failed(device.code);
      throw new UnauthorizedException({
        code: 'POS_CASHIER_NOT_ALLOWED',
        message: 'الحساب ده مش تابع لفرع الجهاز ده. / This account does not belong to this till\'s branch.',
      });
    }
    this.cashierThrottle.cleared(device.code);
    return cashier;
  }

  /// A scanned badge. Unknown code: a plain refusal, nobody signed in.
  async cashierBadge(companyId: string, deviceUserId: string, dto: PosCashierBadgeDto) {
    const device = await this.deviceOf(deviceUserId, companyId);
    this.cashierThrottle.check(device.code);
    const user = await this.prisma.user.findFirst({
      where: { companyId, badgeCodeHash: badgeHash(companyId, dto.code), isActive: true, deletedAt: null, id: { not: device.userId } },
      select: { id: true },
    });
    const cashier = user ? await this.cashierById(companyId, device, user.id) : null;
    if (!cashier) {
      this.cashierThrottle.failed(device.code);
      throw new NotFoundException({
        code: 'POS_BADGE_UNKNOWN',
        message: 'الكود ده مش معروف. جرّب تاني أو ادخل باسم المستخدم. / This badge is not known; try again or sign in with a username.',
      });
    }
    this.cashierThrottle.cleared(device.code);
    return cashier;
  }

  private async cashierById(companyId: string, device: DeviceRow, userId: string) {
    const row = await this.prisma.user.findFirst({
      where: {
        id: userId, companyId, isActive: true, deletedAt: null,
        branches: { some: { branchId: device.branchId } },
      },
      select: { id: true, username: true, fullNameAr: true, fullNameEn: true },
    });
    if (!row || row.id === device.userId) return null;
    return { userId: row.id, username: row.username, nameAr: row.fullNameAr, nameEn: row.fullNameEn };
  }

  /// The badges this till can check with no network: fingerprints only.
  private async cashierRoster(companyId: string, device: DeviceRow) {
    const rows = await this.prisma.user.findMany({
      where: {
        companyId, isActive: true, deletedAt: null, badgeCodeHash: { not: null },
        id: { not: device.userId },
        branches: { some: { branchId: device.branchId } },
      },
      select: { id: true, username: true, fullNameAr: true, fullNameEn: true, badgeCodeHash: true },
      orderBy: { username: 'asc' },
    });
    return rows.map((row) => ({
      userId: row.id, username: row.username, nameAr: row.fullNameAr, nameEn: row.fullNameEn, badgeHash: row.badgeCodeHash,
    }));
  }

  /// The company's customers, for the till to copy and show to a cashier whose
  /// owner allowed it. Read only on the till: its own customers are what its
  /// invoices are sold on, and nothing here changes them.
  private async customerRoster(companyId: string, sinceDate: Date | null) {
    const rows = await this.prisma.customer.findMany({
      where: {
        companyId,
        deletedAt: null,
        ...(sinceDate ? { updatedAt: { gt: sinceDate } } : {}),
      },
      orderBy: { code: 'asc' },
      select: {
        id: true,
        code: true,
        nameAr: true,
        nameEn: true,
        phone: true,
        isActive: true,
        creditLimit: true,
        paymentTermDays: true,
        updatedAt: true,
      },
    });
    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      nameAr: row.nameAr,
      nameEn: row.nameEn,
      phone: row.phone,
      isActive: row.isActive,
      creditLimit: row.creditLimit.toFixed(4),
      paymentTermDays: row.paymentTermDays,
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  // ──────────────────────────────────────────────────────── changes ──

  /// What changed on the office since the revision the till holds (owner,
  /// 2026-12-09: the sync must be live, without a person pressing anything).
  ///
  /// One revision covers everything a till mirrors: the catalogue and its
  /// prices, the shelf this till sells from, the customers, the boxes it banks
  /// into, and the grants that decide what it may do. A machine that was off
  /// for a week catches up in one small answer instead of re-reading the whole
  /// catalogue, and anything deleted comes back as a tombstone so the till
  /// drops it instead of selling it for ever.
  ///
  /// `full: true` means "ask for the whole bootstrap": the machine has no
  /// revision yet, or holds one the office cannot describe the changes for.
  async changes(companyId: string, userId: string, sinceRaw?: string) {
    const device = await this.deviceOf(userId, companyId);
    let state: { rev: bigint } | null = null;
    try {
      state = await this.prisma.posSyncState.findUnique({
        where: { companyId },
        select: { rev: true },
      });
    } catch {
      // The revision trail itself cannot be read. A machine that cannot be
      // told what changed takes the whole catalogue, which is always correct.
      return { full: true, rev: '0' };
    }
    // No revision trail at all: same answer, for the same reason. (Every
    // company gets a row with the migration, so this is a database the
    // migration has not reached.)
    if (!state) return { full: true, rev: '0' };
    const rev = state.rev;

    const asked = String(sinceRaw ?? '').trim();
    if (!asked) return { full: true, rev: rev.toString() };
    if (!/^\d+$/.test(asked)) {
      throw new BadRequestException({
        code: 'POS_SINCE_INVALID',
        message: 'since لازم يكون رقم إصدار. / since must be a revision number.',
      });
    }
    const since = BigInt(asked);
    // A revision the office does not know (a restored backup, a machine from
    // another company) is answered with the whole catalogue, never with a
    // half-empty one: the till must not sell from a picture it cannot trust.
    if (since > rev) return { full: true, rev: rev.toString() };
    if (since === rev) return { full: false, rev: rev.toString(), unchanged: true };

    const [items, balances, customers, accounts, tombstones] = await Promise.all([
      this.prisma.item.findMany({
        where: { companyId, syncRev: { gt: since } },
        orderBy: { code: 'asc' },
        select: {
          id: true, code: true, barcode: true, nameAr: true, nameEn: true, unit: true,
          salePrice: true, taxRate: true, isStockTracked: true, isActive: true, deletedAt: true, updatedAt: true,
        },
      }),
      this.prisma.warehouseStockBalance.findMany({
        where: { companyId, warehouseId: device.warehouseId, syncRev: { gt: since } },
        select: { itemId: true, quantity: true },
      }),
      this.prisma.customer.findMany({
        where: { companyId, syncRev: { gt: since } },
        orderBy: { code: 'asc' },
        select: {
          id: true, code: true, nameAr: true, nameEn: true, phone: true,
          isActive: true, creditLimit: true, paymentTermDays: true, deletedAt: true, updatedAt: true,
        },
      }),
      this.prisma.cashAccount.findMany({
        where: { companyId, syncRev: { gt: since } },
        orderBy: { code: 'asc' },
        select: { id: true, code: true, nameAr: true, nameEn: true, kind: true, isActive: true, deletedAt: true },
      }),
      this.prisma.posSyncTombstone.findMany({
        where: { companyId, rev: { gt: since } },
        orderBy: { rev: 'asc' },
        select: { entity: true, entityId: true },
      }),
    ]);

    // The grants decide what the till may do, so a change to any of them makes
    // the office resend the permission list rather than leave the machine with
    // an old answer.
    const [directGrants, roleGrants, roles] = await Promise.all([
      this.prisma.userPermission.findFirst({
        where: { userId, syncRev: { gt: since } },
        select: { userId: true },
      }),
      this.prisma.userRole.findMany({
        where: { userId, companyId, syncRev: { gt: since } },
        select: { roleId: true },
      }),
      this.prisma.userRole.findMany({ where: { userId, companyId }, select: { roleId: true } }),
    ]);
    const rolePermissionsChanged = roles.length
      ? Boolean(
          await this.prisma.rolePermission.findFirst({
            where: { roleId: { in: roles.map((row) => row.roleId) }, syncRev: { gt: since } },
            select: { roleId: true },
          }),
        )
      : false;
    const grantsChanged = Boolean(directGrants) || roleGrants.length > 0 || rolePermissionsChanged;

    const answer: Record<string, unknown> = {
      full: false,
      rev: rev.toString(),
      items: items.map((row) => ({
        id: row.id,
        code: row.code,
        barcode: row.barcode,
        nameAr: row.nameAr,
        nameEn: row.nameEn,
        unit: row.unit,
        salePrice: row.salePrice.toFixed(4),
        taxRate: row.taxRate === null ? null : row.taxRate.toFixed(4),
        isStockTracked: row.isStockTracked,
        isActive: row.isActive && row.deletedAt === null,
        isDeleted: row.deletedAt !== null,
        updatedAt: row.updatedAt.toISOString(),
      })),
      stock: balances.map((row) => ({ itemId: row.itemId, quantity: row.quantity.toFixed(4) })),
      customers: customers.map((row) => ({
        id: row.id,
        code: row.code,
        nameAr: row.nameAr,
        nameEn: row.nameEn,
        phone: row.phone,
        isActive: row.isActive && row.deletedAt === null,
        isDeleted: row.deletedAt !== null,
        creditLimit: row.creditLimit.toFixed(4),
        paymentTermDays: row.paymentTermDays,
        updatedAt: row.updatedAt.toISOString(),
      })),
      accounts: accounts.map((row) => ({
        id: row.id,
        code: row.code,
        nameAr: row.nameAr,
        nameEn: row.nameEn,
        kind: row.kind,
        isActive: row.isActive && row.deletedAt === null,
        isDeleted: row.deletedAt !== null,
      })),
      deleted: tombstones.map((row) => ({ entity: row.entity, id: row.entityId })),
    };
    if (grantsChanged) {
      answer.canSeeCompanyWarehouses = await this.maySeeCompanyWarehouses(companyId, userId);
    }
    // The office's own stores, for a till user the office allowed to look: the
    // balances that moved since that revision, each beside the store it belongs
    // to. Read only - the till sells from its own shelf, and nothing here is
    // ever checked before a sale.
    const maySee = await this.maySeeCompanyWarehouses(companyId, userId);
    if (maySee) {
      const others = await this.prisma.warehouse.findMany({
        where: { companyId, deletedAt: null, id: { not: device.warehouseId } },
        select: { id: true },
      });
      const moved = await this.prisma.warehouseStockBalance.findMany({
        where: {
          companyId,
          warehouseId: { in: others.map((row) => row.id) },
          ...(since ? { syncRev: { gt: since } } : {}),
        },
        select: { warehouseId: true, itemId: true, quantity: true },
      });
      answer.companyWarehouseStock = moved.map((row) => ({
        warehouseId: row.warehouseId,
        itemId: row.itemId,
        quantity: row.quantity.toFixed(4),
      }));
    }
    return answer;
  }

  // ───────────────────────────────────────────────────────── bootstrap ──

  /// Everything the till needs to sell with no network: the catalogue, the
  /// shelf it sells from, the box the cash lands in, and the rules it must
  /// obey. `since` returns only what changed, which is what a machine that was
  /// switched off for a week needs.
  async bootstrap(companyId: string, userId: string, since?: string) {
    const device = await this.deviceOf(userId, companyId);
    await this.ensureOwnWarehouse(companyId, device);
    const sinceDate = since ? new Date(since) : null;
    if (since && Number.isNaN(sinceDate?.getTime())) {
      throw new BadRequestException({ code: 'POS_SINCE_INVALID', message: 'since is not a valid date. / since ليست تاريخًا صحيحًا.' });
    }

    const items = await this.prisma.item.findMany({
      where: {
        companyId,
        ...(sinceDate ? { updatedAt: { gt: sinceDate } } : {}),
      },
      orderBy: { code: 'asc' },
      select: {
        id: true, code: true, barcode: true, nameAr: true, nameEn: true, unit: true,
        salePrice: true, taxRate: true, isStockTracked: true, isActive: true, deletedAt: true, updatedAt: true,
      },
    });

    const balances = await this.prisma.warehouseStockBalance.findMany({
      where: { companyId, warehouseId: device.warehouseId },
      select: { itemId: true, quantity: true },
    });

    const company = await this.prisma.company.findFirst({
      where: { id: companyId },
      select: { nameAr: true, nameEn: true, currency: true },
    });

    /// The till's own store, and nothing else: it sells from this shelf and no
    /// other, so this is the whole list it works from. The office's warehouses
    /// are a separate, read-only list sent only when the signed-in till user
    /// holds `pos.companywarehouses.read`; the two are never merged, and no
    /// balance in the till's screen is a sum of them.
    const own = await this.prisma.warehouse.findFirst({
      where: { id: device.warehouseId, companyId },
      select: { id: true, code: true, nameAr: true, nameEn: true, isActive: true },
    });
    const maySeeCompany = await this.maySeeCompanyWarehouses(companyId, userId);
    const companyWarehouses = maySeeCompany
      ? await this.prisma.warehouse.findMany({
          where: { companyId, deletedAt: null, id: { not: device.warehouseId } },
          orderBy: [{ isActive: 'desc' }, { code: 'asc' }],
          select: { id: true, code: true, nameAr: true, nameEn: true, isActive: true },
        })
      : [];

    return {
      device: {
        id: device.id, code: device.code, nameAr: device.nameAr, nameEn: device.nameEn,
        warehouseId: device.warehouseId, cashAccountId: device.cashAccountId,
        customerId: device.customerId, allowOverIssue: device.allowOverIssue,
      },
      cashiers: await this.cashierRoster(companyId, device),
      customers: await this.customerRoster(companyId, sinceDate),
      company: { id: companyId, nameAr: company?.nameAr ?? '', nameEn: company?.nameEn ?? '', currency: company?.currency ?? 'EGP' },
      warehouses: own
        ? [{ id: own.id, code: own.code, nameAr: own.nameAr, nameEn: own.nameEn, isActive: own.isActive, isShop: true }]
        : [],
      /// Read only, and only for a user the office allowed: name and code, no
      /// transfer, no selling. The balances below are the same read: they are
      /// shown beside the warehouse they belong to and are never the shelf a
      /// sale is checked against. Absent means the till shows nothing.
      canSeeCompanyWarehouses: maySeeCompany,
      companyWarehouseStock: maySeeCompany
        ? (await this.prisma.warehouseStockBalance.findMany({
            where: { companyId, warehouseId: { in: companyWarehouses.map((row) => row.id) } },
            select: { warehouseId: true, itemId: true, quantity: true },
          })).map((row) => ({
            warehouseId: row.warehouseId,
            itemId: row.itemId,
            quantity: row.quantity.toFixed(4),
          }))
        : [],
      companyWarehouses: companyWarehouses.map((row) => ({
        id: row.id,
        code: row.code,
        nameAr: row.nameAr,
        nameEn: row.nameEn,
        isActive: row.isActive,
      })),
      /// What the shelf held when the machine last asked. A snapshot, not a
      /// promise: the till keeps selling and the difference is settled at sync.
      stock: balances.map((row) => ({ itemId: row.itemId, quantity: row.quantity.toFixed(4) })),
      items: items.map((row) => ({
        id: row.id,
        code: row.code,
        barcode: row.barcode,
        nameAr: row.nameAr,
        nameEn: row.nameEn,
        unit: row.unit,
        salePrice: row.salePrice.toFixed(4),
        taxRate: row.taxRate === null ? null : row.taxRate.toFixed(4),
        isStockTracked: row.isStockTracked,
        isActive: row.isActive && row.deletedAt === null,
        updatedAt: row.updatedAt.toISOString(),
      })),
      /// The till compares its own program against these two: a machine older
      /// than the minimum stops selling and syncing until it is updated.
      serverVersion: APP_VERSION,
      minClientVersion: await this.minTillVersion(companyId),
      serverTime: new Date().toISOString(),
      /// The revision this whole answer is as of. The machine keeps it and
      /// asks for changes from there, so a full pull is followed by deltas
      /// rather than by another full pull.
      rev: await this.syncRevOf(companyId),
    };
  }

  /// The company's sync revision as a decimal string. A trail that cannot be
  /// read answers "0": a machine that starts from 0 asks for everything it
  /// does not hold, which is always safe.
  private async syncRevOf(companyId: string): Promise<string> {
    try {
      const state = await this.prisma.posSyncState.findUnique({
        where: { companyId },
        select: { rev: true },
      });
      return (state?.rev ?? BigInt(0)).toString();
    } catch {
      return '0';
    }
  }

  /// The oldest till this company accepts. Empty setting: this server's own
  /// version, so an installation accepts the tills built with its release.
  private async minTillVersion(companyId: string): Promise<string> {
    const setting = await this.prisma.companySetting.findUnique({
      where: { companyId },
      select: { posMinClientVersion: true },
    });
    const stated = setting?.posMinClientVersion?.trim();
    return stated ? stated : APP_VERSION;
  }

  /// A till that names its program version and is older than the minimum is
  /// refused with the approved sentence (409 v5.21, row 77), before anything
  /// is recorded. A till that names nothing is not refused here: the machine
  /// itself stops selling, and an older build cannot know this rule.
  private async assertTillVersion(companyId: string, clientVersion?: string) {
    const named = String(clientVersion ?? '').trim();
    if (!named) return;
    const minimum = await this.minTillVersion(companyId);
    if (compareVersions(named, minimum) < 0) {
      throw new ConflictException({ code: 'POS_VERSION_MISMATCH', message: tillTooOldMessage(named, APP_VERSION) });
    }
  }

  // ───────────────────────────────────────────────────────── transfers ──

  /// A transfer the till asked for (1068 v5, 4.1-4.7).
  ///
  /// The goods leave the source warehouse and arrive at the destination. When
  /// the destination is the shop store this device sells from, nothing moves
  /// until somebody with the approval permission receives it (3.1, 3.2): the
  /// document waits in DRAFT and the office is told. Any other pair posts at
  /// once, and the total quantity in the company never changes (4.4).
  async transfers(companyId: string, userId: string, dto: PosTransferInput) {
    const device = await this.deviceOf(userId, companyId);
    const lines = (dto.lines ?? []).filter((line) => line && line.itemId);
    if (!lines.length) {
      throw new BadRequestException({ code: 'POS_TRANSFER_EMPTY', message: 'التحويل فاضي. / The transfer has no lines.' });
    }
    const warehouses = await this.prisma.warehouse.findMany({
      where: { companyId, id: { in: [dto.fromWarehouseId, dto.toWarehouseId] }, deletedAt: null },
      select: { id: true, code: true, nameAr: true, nameEn: true, isActive: true, branchId: true },
    });
    const from = warehouses.find((row) => row.id === dto.fromWarehouseId);
    const to = warehouses.find((row) => row.id === dto.toWarehouseId);
    if (!from || !to) {
      throw new BadRequestException({ code: 'POS_WAREHOUSE_MISSING', message: 'المخزن غير موجود. / That warehouse is not in this company.' });
    }
    if (from.id === to.id) {
      throw new BadRequestException({ code: 'POS_TRANSFER_SAME_WAREHOUSE', message: 'مخزن الصرف ومخزن الاستلام نفس المخزن. / Source and destination are the same warehouse.' });
    }
    if (!from.isActive || !to.isActive) {
      throw new BadRequestException({ code: 'POS_WAREHOUSE_INACTIVE', message: 'المخزن موقوف. / The warehouse is inactive.' });
    }

    /// A warehouse being counted is frozen until the count closes (409 row 56,
    /// 1068 v5, 4.7): a transfer during a count would make the counted figure
    /// wrong before anybody signs it.
    const openCount = await this.prisma.stockDocument.findFirst({
      where: { companyId, kind: 'COUNT', status: InvoiceStatus.DRAFT, deletedAt: null, toWarehouseId: from.id },
      select: { id: true, documentNumber: true },
    });
    if (openCount) {
      throw new BadRequestException({
        code: 'POS_TRANSFER_COUNT_OPEN',
        message:
          `المشكلة: فيه جرد مفتوح على مخزن ${from.nameAr}، والتحويل مش ممكن قبل إغلاقه.\n` +
          'طريقة التصحيح: اقفل الجرد الأول، وبعدها اعمل التحويل.',
        params: { documentNumber: openCount.documentNumber },
      });
    }

    /// Arriving at the shop store is what needs a receipt approval (3.1, 3.2):
    /// the balance does not move until a manager receives it in the office.
    const waitsForReceipt = to.id === device.warehouseId;
    const transferDate = (dto.documentDate ?? new Date().toISOString()).slice(0, 10);
    /// The office's own transfer engine does the rest: dispatch, receive
    /// (partial receipts included, idempotent by key), settle, and the rule
    /// that a requester cannot approve their own transfer (1068 v5, 3.7). The
    /// till only asks for the transfer; a manager receives it in the office.
    const transfer = await this.stockTransfers.create(
      companyId,
      userId,
      {
        sourceWarehouseId: from.id,
        destinationWarehouseId: to.id,
        transferDate,
        reason: dto.note?.trim() || `تحويل من نقطة البيع ${device.code}`,
        notes: `تحويل من نقطة البيع ${device.code}`,
        idempotencyKey: dto.idempotencyKey ? `pos-transfer-${dto.idempotencyKey}` : `pos-transfer-${randomBytes(12).toString('hex')}`,
        lines: lines.map((line) => ({ itemId: line.itemId, quantity: String(line.quantity) })),
      },
    );

    return {
      transferId: transfer.id,
      documentNumber: transfer.documentNumber,
      fromWarehouseId: from.id,
      toWarehouseId: to.id,
      waitsForReceipt,
      status: transfer.status,
    };
  }

  // ─────────────────────────────────────────────────────────── counts ──

  /// A stock count from the till, recorded in the office (1068 v5, 2.4).
  ///
  /// The document is created on the till's own warehouse and left DRAFT: a
  /// manager posts it in the office, so the difference is somebody's decision
  /// and the till never moves stock. The key makes a resend the same document.
  async counts(companyId: string, userId: string, dto: PosCountInput) {
    const device = await this.deviceOf(userId, companyId);
    const lines = (dto.lines ?? []).filter((line) => line && line.itemId);
    if (!lines.length) {
      throw new BadRequestException({ code: 'POS_COUNT_EMPTY', message: 'الجرد فاضي. / The count has no lines.' });
    }
    const documentDate = (dto.documentDate ?? new Date().toISOString()).slice(0, 10);
    const key = dto.idempotencyKey ? `pos-count-${dto.idempotencyKey}` : `pos-count-${randomBytes(12).toString('hex')}`;
    const document = await this.stockDocuments.create(
      companyId,
      device.branchId,
      userId,
      {
        kind: 'COUNT',
        branchId: device.branchId,
        toWarehouseId: device.warehouseId,
        documentDate,
        notes: dto.note?.trim() || `جرد من نقطة البيع ${device.code}`,
        idempotencyKey: key,
        lines: lines.map((line) => {
          const counted = String(line.countedQuantity);
          return { itemId: line.itemId, quantity: counted, countedQuantity: counted };
        }),
      } as never,
      true,
    );

    await this.notifications.raiseSafely({
      companyId,
      branchId: device.branchId,
      warehouseId: device.warehouseId,
      type: STOCKTAKE_PENDING_APPROVAL,
      titleAr: `جرد من نقطة البيع ${device.code} مستني اعتماد`,
      titleEn: `A stock count from till ${device.code} is waiting`,
      bodyAr: `جرد ${document.documentNumber} على مخزن نقطة البيع، محتاج اعتماد المسؤول عشان التسوية تترحّل.`,
      bodyEn: `Count ${document.documentNumber} on the till's warehouse needs a manager's approval before the adjustment posts.`,
      entityType: 'stock_documents',
      entityId: document.id,
      entityRef: document.documentNumber,
      actionPath: `/inventory/stock-documents/${document.id}`,
      dedupe: `pos-count:${document.id}`,
      permission: 'inventory.stocktake.approve',
    });

    return { documentId: document.id, documentNumber: document.documentNumber, status: 'WAITING_APPROVAL' };
  }

  // ────────────────────────────────────────────────────────── notices ──

  /// The transfers waiting for this till's warehouse, for its alert centre.
  ///
  /// Read only: the decision is made in the office by a manager account
  /// (owner decision, 1068 v5 3.2 and 3.4), and the till shows what became of
  /// it. A transfer cancelled in the office reads as cancelled with the 3.8
  /// words, so nobody tries to receive goods that are no longer coming.
  async notices(companyId: string, userId: string) {
    const device = await this.deviceOf(userId, companyId);
    const rows = await this.prisma.notification.findMany({
      where: {
        companyId,
        warehouseId: device.warehouseId,
        type: STOCK_TRANSFER_RECEIPT_REQUIRED,
        status: { not: 'DISMISSED' },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true, type: true, status: true, titleAr: true, titleEn: true,
        bodyAr: true, bodyEn: true, entityId: true, entityRef: true, createdAt: true,
      },
    });
    const ids = rows.map((row) => row.entityId).filter((id): id is string => Boolean(id));
    const documents = ids.length
      ? await this.prisma.stockDocument.findMany({
          where: { companyId, id: { in: ids } },
          select: {
            id: true, documentNumber: true, status: true, deletedAt: true,
            fromWarehouseId: true, toWarehouseId: true, postedAt: true,
            lines: { select: { itemId: true, quantity: true, item: { select: { code: true, nameAr: true } } } },
          },
        })
      : [];
    const byId = new Map(documents.map((doc) => [doc.id, doc]));

    return {
      warehouseId: device.warehouseId,
      notices: rows.map((row) => {
        const doc = row.entityId ? byId.get(row.entityId) : undefined;
        // waiting: nothing has moved yet. received: the goods are in the shop
        // store. cancelled: the office withdrew it and nothing will arrive.
        const state = !doc
          ? 'CANCELLED'
          : doc.deletedAt || doc.status === 'REVERSED'
            ? 'CANCELLED'
            : doc.status === 'POSTED'
              ? 'RECEIVED'
              : 'WAITING';
        return {
          id: row.id,
          type: row.type,
          state,
          documentId: doc?.id ?? row.entityId ?? null,
          documentNumber: doc?.documentNumber ?? row.entityRef ?? null,
          fromWarehouseId: doc?.fromWarehouseId ?? null,
          postedAt: doc?.postedAt ?? null,
          createdAt: row.createdAt,
          titleAr: row.titleAr,
          titleEn: row.titleEn,
          bodyAr: row.bodyAr,
          bodyEn: row.bodyEn,
          lines: (doc?.lines ?? []).map((line) => ({
            itemId: line.itemId,
            code: line.item.code,
            nameAr: line.item.nameAr,
            quantity: line.quantity.toFixed(4),
          })),
          /// The words the till shows for a transfer that will not arrive.
          messageAr: state === 'CANCELLED'
            ? `المشكلة: التحويل ${doc?.documentNumber ?? row.entityRef ?? ''} اتلغى في المروه قبل الاعتماد، ومفيش حاجة تتعتمد.\n` +
              'طريقة التصحيح: راجع التحويل الملغي مع المسؤول في المروه قبل تسجيل استلام جديد للبضاعة اللي وصلت.'
            : null,
        };
      }),
    };
  }

  // ──────────────────────────────────────────────────────────── sales ──

  /// Takes a batch of sales from one machine.
  ///
  /// Every sale carries its own key, so this is safe to call again with the
  /// same batch: a sale already recorded comes back with the same answer and
  /// nothing is booked twice. A sale that cannot become an invoice is held,
  /// not dropped, because the customer has already paid and walked out.
  async syncSales(companyId: string, userId: string, dto: SyncPosSalesDto) {
    const device = await this.deviceOf(userId, companyId);
    this.assertOwnWarehouse(device, dto.sales);
    await this.assertTillVersion(companyId, dto.clientVersion);

    await this.recordBatch(companyId, device, dto);

    const results: PosSaleResult[] = [];
    for (const sale of dto.sales) {
      results.push(await this.syncOne(companyId, device, userId, sale));
    }

    const counts = {
      received: results.length,
      synced: results.filter((row) => row.status === 'SYNCED').length,
      held: results.filter((row) => row.status === 'HELD').length,
      refused: results.filter((row) => row.status === 'REFUSED').length,
    };
    await this.prisma.posSyncBatch.updateMany({
      where: { companyId, deviceId: device.id, batchKey: dto.batchKey },
      data: counts,
    });
    await this.prisma.posDevice.update({ where: { id: device.id }, data: { lastSeenAt: new Date(), lastSyncAt: new Date() } });

    return { batchKey: dto.batchKey, ...counts, sales: results };
  }

  /// What happened to the sales the machine is unsure about. A till that lost
  /// the connection mid-request asks this before it resends anything.
  async status(companyId: string, userId: string, keys: string[]) {
    const device = await this.deviceOf(userId, companyId);
    const wanted = keys.map((key) => key.trim()).filter(Boolean).slice(0, 200);
    const rows = await this.prisma.posSale.findMany({
      where: { companyId, deviceId: device.id, clientKey: { in: wanted } },
      select: { clientKey: true, status: true, invoiceId: true, reason: true, message: true },
    });
    const invoices = rows.length
      ? await this.prisma.salesInvoice.findMany({
          where: { companyId, id: { in: rows.map((row) => row.invoiceId).filter((id): id is string => Boolean(id)) } },
          select: { id: true, invoiceNumber: true },
        })
      : [];
    const numberById = new Map(invoices.map((row) => [row.id, row.invoiceNumber]));
    return {
      sales: rows.map((row) => ({
        clientKey: row.clientKey,
        status: row.status,
        invoiceId: row.invoiceId,
        invoiceNumber: row.invoiceId ? numberById.get(row.invoiceId) ?? null : null,
        reason: row.reason,
        message: row.message,
      })),
    };
  }

  // ────────────────────────────────────────────────────────── returns ──

  /// Takes a batch of sales returns from one machine.
  ///
  /// A return names the sale it belongs to by that sale's own key, so a return
  /// rung before the sale reached the office waits instead of being refused.
  /// Every return carries its own key, so a resend books nothing twice.
  async syncReturns(companyId: string, userId: string, dto: SyncPosReturnsDto) {
    const device = await this.deviceOf(userId, companyId);
    this.assertOwnWarehouse(device, dto.returns);
    await this.assertTillVersion(companyId, dto.clientVersion);
    await this.recordReturnBatch(companyId, device, dto);
    const results: PosReturnResult[] = [];
    for (const row of dto.returns) {
      try {
        results.push(await this.syncReturnOne(companyId, device, userId, row));
      } catch (error) {
        // One row the office cannot write must not lose the rows before it:
        // this one is answered as waiting, and the till sends it again.
        results.push({
          clientKey: row.clientKey,
          status: 'PENDING',
          returnInvoiceId: null,
          returnNumber: null,
          reason: this.codeOf(error, 'POS_RETURN_RETRY'),
          message: 'تعذر تسجيل المرتجع على السيرفر دلوقتي. هيتحاول تاني. / The return could not be recorded now; it will be tried again.',
        });
      }
    }
    const counts = {
      received: results.length,
      synced: results.filter((row) => row.status === 'SYNCED').length,
      held: results.filter((row) => row.status === 'HELD').length,
      refused: results.filter((row) => row.status === 'REFUSED').length,
      waiting: results.filter((row) => row.status === 'PENDING').length,
    };
    // `waiting` is an answer to the till, not a column: pos_sync_batches keeps
    // the four the schema names. Writing all five threw on every return, after
    // the credit note had already been posted, so the till was told the whole
    // request failed and resent a return the office had already booked.
    await this.prisma.posSyncBatch.updateMany({
      where: { companyId, deviceId: device.id, batchKey: dto.batchKey },
      data: {
        received: counts.received,
        synced: counts.synced,
        held: counts.held,
        refused: counts.refused,
      },
    });
    await this.prisma.posDevice.update({ where: { id: device.id }, data: { lastSeenAt: new Date(), lastSyncAt: new Date() } });
    return { batchKey: dto.batchKey, ...counts, returns: results };
  }

  private async syncReturnOne(companyId: string, device: DeviceRow, userId: string, row: PosReturnDto): Promise<PosReturnResult> {
    const payloadHash = this.hash(this.canonical(row));
    const seen = await this.prisma.posReturn.findUnique({
      where: { companyId_deviceId_clientKey: { companyId, deviceId: device.id, clientKey: row.clientKey } },
      select: { status: true, returnInvoiceId: true, returnNumber: true, reason: true, message: true, payloadHash: true },
    });
    if (seen) {
      // One till sending one key with two different contents: the first one
      // stands. The stored row is never rewritten here, so a return that is
      // already a posted credit note keeps its note and its own hash.
      if (seen.payloadHash !== payloadHash) {
        return {
          clientKey: row.clientKey,
          status: 'REFUSED',
          returnInvoiceId: seen.returnInvoiceId,
          returnNumber: seen.returnNumber,
          reason: 'POS_CLIENT_KEY_REUSED',
          message: 'المرتجع مسجل على السيرفر بمحتوى مختلف. / This return is recorded with different content.',
        };
      }
      // The credit note is a draft: this arrival is the retry that posts it.
      if (seen.status === 'HELD' && seen.reason === 'POS_RETURN_POST_FAILED' && seen.returnInvoiceId) {
        try {
          await this.returns.postSalesReturn(companyId, userId, seen.returnInvoiceId, true, null);
        } catch (error) {
          return this.rememberReturn(companyId, device, row, payloadHash, {
            status: 'HELD',
            returnInvoiceId: seen.returnInvoiceId,
            returnNumber: seen.returnNumber,
            reason: this.codeOf(error, 'POS_RETURN_POST_FAILED'),
            message: this.messageOf(error, 'المرتجع محفوظ كمسودة ولم يُرحّل. / The return is saved as a draft and was not posted.'),
          });
        }
        return this.refundThenAnswer(companyId, device, userId, row, payloadHash, seen.returnInvoiceId, seen.returnNumber);
      }
      // The credit note is posted but the cash refund voucher was not: this
      // arrival is the retry that finishes it, exactly like a sale's receipts.
      if (seen.status === 'HELD' && seen.reason === 'POS_REFUND_VOUCHER_FAILED' && seen.returnInvoiceId) {
        return this.refundThenAnswer(companyId, device, userId, row, payloadHash, seen.returnInvoiceId, seen.returnNumber);
      }
      // A return that arrived before its sale, or that met a failure the
      // office could not blame on the return itself, waits. This arrival is
      // the retry: the sale may have landed since, so the whole check runs
      // again instead of answering the stored wait for ever.
      if (seen.status !== 'PENDING') {
        return {
          clientKey: row.clientKey,
          status: seen.status as PosReturnResult['status'],
          returnInvoiceId: seen.returnInvoiceId,
          returnNumber: seen.returnNumber,
          reason: seen.reason,
          message: seen.message,
        };
      }
    }

    const sale = await this.prisma.posSale.findUnique({
      where: { companyId_deviceId_clientKey: { companyId, deviceId: device.id, clientKey: row.saleClientKey } },
      select: { status: true, invoiceId: true },
    });
    if (!sale) {
      return this.rememberReturn(companyId, device, row, payloadHash, {
        status: 'PENDING',
        returnInvoiceId: null,
        returnNumber: null,
        reason: 'POS_SALE_NOT_ARRIVED',
        message: 'البيعة اللي المرتجع بيرجعها لسه ما وصلتش السيرفر. المرتجع محفوظ على الجهاز وهيتحاول تاني. / The sale this return belongs to has not arrived yet; the return waits.',
      });
    }
    if (sale.status === 'REFUSED') {
      return this.rememberReturn(companyId, device, row, payloadHash, {
        status: 'REFUSED',
        returnInvoiceId: null,
        returnNumber: null,
        reason: 'POS_SALE_REFUSED',
        message: 'البيعة نفسها مرفوضة على السيرفر، فمفيش فاتورة يرجع منها. / The sale itself was refused, so there is no invoice to return.',
      });
    }
    if (sale.status !== 'SYNCED' || !sale.invoiceId) {
      return this.rememberReturn(companyId, device, row, payloadHash, {
        status: 'PENDING',
        returnInvoiceId: null,
        returnNumber: null,
        reason: 'POS_SALE_NOT_POSTED',
        message: 'البيعة لسه ما اترحّلتش على السيرفر. المرتجع مستني. / The sale is not posted yet; the return waits.',
      });
    }

    const invoice = await this.prisma.salesInvoice.findFirst({
      where: { id: sale.invoiceId, companyId, deletedAt: null },
      select: {
        id: true,
        branchId: true,
        invoiceDate: true,
        lines: {
          select: { id: true, itemId: true, quantity: true, returnedQuantity: true, unitName: true },
          orderBy: { lineNumber: 'asc' },
        },
      },
    });
    if (!invoice) {
      return this.rememberReturn(companyId, device, row, payloadHash, {
        status: 'REFUSED',
        returnInvoiceId: null,
        returnNumber: null,
        reason: 'POS_INVOICE_MISSING',
        message: 'فاتورة البيعة مش موجودة على السيرفر. / The sale invoice is missing.',
      });
    }

    const mapped = this.returnLinesFor(invoice.lines, row.lines);
    if ('error' in mapped) {
      return this.rememberReturn(companyId, device, row, payloadHash, {
        status: 'REFUSED',
        returnInvoiceId: null,
        returnNumber: null,
        reason: mapped.error,
        message: mapped.message,
      });
    }

    let created: { id: string; invoiceNumber: string };
    try {
      created = (await this.returns.createSalesReturn(
        companyId,
        invoice.branchId,
        userId,
        {
          originalInvoiceId: invoice.id,
          returnDate: this.returnDay(row.returnedAt, invoice.invoiceDate),
          reason: row.reason?.trim() || undefined,
          notes: row.notes?.trim() || undefined,
          lines: mapped.lines,
        },
        true,
      )) as { id: string; invoiceNumber: string };
    } catch (error) {
      // A failure the office cannot blame on the return (the database went
      // away, a row lock timed out) says nothing about the return: it waits,
      // and the till's next send records it. Only a refusal that names the
      // return itself (more than was sold, a line not on the invoice) is final.
      if (this.isTransient(error)) {
        return this.rememberReturn(companyId, device, row, payloadHash, {
          status: 'PENDING',
          returnInvoiceId: null,
          returnNumber: null,
          reason: this.codeOf(error, 'POS_RETURN_RETRY'),
          message: 'تعذر تسجيل المرتجع على السيرفر دلوقتي. هيتحاول تاني. / The return could not be recorded now; it will be tried again.',
        });
      }
      return this.rememberReturn(companyId, device, row, payloadHash, {
        status: 'REFUSED',
        returnInvoiceId: null,
        returnNumber: null,
        reason: this.codeOf(error, 'POS_RETURN_FAILED'),
        message: this.messageOf(error, 'تعذر تسجيل المرتجع. / The return could not be recorded.'),
      });
    }

    try {
      await this.returns.postSalesReturn(companyId, userId, created.id, true, null);
    } catch (error) {
      // The credit note exists as a draft: the goods came back and the money
      // is real, so the document is kept for a person, never dropped.
      return this.rememberReturn(companyId, device, row, payloadHash, {
        status: 'HELD',
        returnInvoiceId: created.id,
        returnNumber: created.invoiceNumber ?? null,
        reason: this.codeOf(error, 'POS_RETURN_POST_FAILED'),
        message: this.messageOf(error, 'المرتجع محفوظ كمسودة ولم يُرحّل. / The return is saved as a draft and was not posted.'),
      });
    }

    return this.refundThenAnswer(companyId, device, userId, row, payloadHash, created.id, created.invoiceNumber ?? null);
  }

  /// The money the till handed back in cash leaves the drawer as a payment
  /// voucher, the mirror of the receipt a sale posts. A return booked to the
  /// customer's account hands no cash back, so it posts no voucher. A voucher
  /// that cannot be posted leaves the return HELD with its credit note in
  /// place: the goods came back, and a person must see the drawer.
  private async refundThenAnswer(
    companyId: string,
    device: DeviceRow,
    userId: string,
    row: PosReturnDto,
    payloadHash: string,
    returnInvoiceId: string,
    returnNumber: string | null,
  ): Promise<PosReturnResult> {
    const cash = new Prisma.Decimal(row.cashAmount || '0');
    const card = new Prisma.Decimal(row.cardAmount || '0');
    // The money the till says it handed back is checked against the credit
    // note it is returning. A till that sends more than the return is worth
    // gets no voucher: the note stands, and a person looks at the drawer.
    const note = await this.prisma.salesInvoice.findFirst({
      where: { id: returnInvoiceId, companyId, deletedAt: null },
      select: { totalAmount: true, customerId: true },
    });
    const worth = note ? new Prisma.Decimal(note.totalAmount) : new Prisma.Decimal(0);
    if (cash.plus(card).greaterThan(worth)) {
      return this.rememberReturn(companyId, device, row, payloadHash, {
        status: 'HELD',
        returnInvoiceId,
        returnNumber,
        reason: 'POS_REFUND_EXCEEDS_RETURN',
        message: 'المبلغ اللي التيل رجّعه أكبر من قيمة المرتجع. الإشعار مسجل، وسند الصرف مستني مراجعة. / The till refunded more than the return is worth; the credit note is booked and the cash refund waits for a person.',
      });
    }
    if (cash.greaterThan(0)) {
      try {
        await this.refundVoucher(companyId, device, userId, row, returnInvoiceId, cash, note?.customerId ?? device.customerId);
      } catch (error) {
        return this.rememberReturn(companyId, device, row, payloadHash, {
          status: 'HELD',
          returnInvoiceId,
          returnNumber,
          reason: 'POS_REFUND_VOUCHER_FAILED',
          message: this.messageOf(error, 'سند المرتجع اتسجل، وتعذر صرف النقدي من الدرج. راجع سندات الصرف. / The credit note was recorded but the cash refund voucher was not; check the vouchers.'),
        });
      }
    }
    return this.rememberReturn(companyId, device, row, payloadHash, {
      status: 'SYNCED',
      returnInvoiceId,
      returnNumber,
      reason: null,
      message: null,
    });
  }

  /// The payment voucher for the cash a till handed back, tied to the return
  /// by its reference so a retry finds it instead of paying twice.
  private async refundVoucher(
    companyId: string,
    device: DeviceRow,
    userId: string,
    row: PosReturnDto,
    returnInvoiceId: string,
    amount: Prisma.Decimal,
    customerId: string,
  ): Promise<string> {
    const reference = `${row.clientKey}:REFUND`.slice(0, 120);
    // One return, one voucher: a till that resends after a timeout must not
    // pay the drawer twice. The lock is taken on the reference itself, so two
    // sends of the same return queue behind each other and the second finds
    // the voucher the first posted.
    return this.prisma.$transaction(async () => {
      await this.prisma.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${reference}))`);
      return this.refundVoucherLocked(companyId, device, userId, row, returnInvoiceId, amount, reference, customerId);
    }, { maxWait: 10000, timeout: 60000 });
  }

  private async refundVoucherLocked(
    companyId: string,
    device: DeviceRow,
    userId: string,
    row: PosReturnDto,
    returnInvoiceId: string,
    amount: Prisma.Decimal,
    reference: string,
    customerId: string,
  ): Promise<string> {
    const earlier = await this.prisma.cashVoucher.findFirst({
      where: { companyId, reference, deletedAt: null, status: 'POSTED' as never },
      select: { id: true },
    });
    if (earlier) return earlier.id;
    const created = await this.cashVouchers.create(
      companyId,
      device.branchId,
      userId,
      {
        kind: 'PAYMENT',
        cashAccountId: device.cashAccountId,
        // The credit note credited this customer's account, so the cash going
        // back out is booked against the same customer. A payment with no name
        // on it and nothing to settle is refused by the office: the money has
        // to come from somewhere, and here it comes back to them.
        customerId,
        // The till's own day, never in the future: the drawer is counted by that day.
        voucherDate: this.returnDay(row.returnedAt, new Date(row.returnedAt)),
        amount: amount.toFixed(4),
        reference,
        description: `POS ${device.code} return ${returnInvoiceId}`,
      },
      // Raised by the machine from a sale it rang, not typed by a person: the
      // cash already moved at the counter, so the approval rule (409 row 142)
      // does not apply to it. A typed voucher still waits for an approver.
      { canApprove: true },
    );
    const id = (created as { id: string }).id;
    try {
      await this.cashVouchers.post(companyId, userId, id);
    } catch (error) {
      try {
        await this.cashVouchers.cancelDraft(companyId, userId, id);
      } catch {
        // a leftover draft is visible on the vouchers screen
      }
      throw error;
    }
    return id;
  }

  /// Each returning line is matched to the invoice line it came from. One
  /// invoice line may appear in a return once, so a line already taken by an
  /// earlier entry of the same return is not offered again.
  private returnLinesFor(
    invoiceLines: Array<{
      id: string;
      itemId: string | null;
      quantity: Prisma.Decimal;
      returnedQuantity: Prisma.Decimal;
      unitName: string | null;
    }>,
    asked: PosReturnLineDto[],
  ):
    | { lines: Array<{ originalLineId: string; quantity: string; unitName?: string }> }
    | { error: string; message: string } {
    const used = new Set<string>();
    const lines: Array<{ originalLineId: string; quantity: string; unitName?: string }> = [];
    for (const [index, line] of asked.entries()) {
      const where = `السطر ${index + 1}`;
      let quantity: Prisma.Decimal;
      try {
        quantity = new Prisma.Decimal(String(line.quantity));
      } catch {
        return { error: 'POS_RETURN_QUANTITY_INVALID', message: `${where}: الكمية غير صحيحة. / Line ${index + 1}: the quantity is not a number.` };
      }
      if (!quantity.greaterThan(0)) {
        return { error: 'POS_RETURN_QUANTITY_INVALID', message: `${where}: الكمية لازم تكون أكبر من صفر. / Line ${index + 1}: the quantity must be greater than zero.` };
      }
      const candidate = invoiceLines.find(
        (original) =>
          original.itemId === line.itemId &&
          !used.has(original.id) &&
          original.quantity.minus(original.returnedQuantity).greaterThan(0),
      );
      if (!candidate) {
        const onInvoice = invoiceLines.some((original) => original.itemId === line.itemId);
        return onInvoice
          ? { error: 'POS_RETURN_OVER_RETURNABLE', message: `${where}: الصنف اترجع بالكامل قبل كده. / Line ${index + 1}: that line has already been returned.` }
          : { error: 'POS_RETURN_ITEM_NOT_ON_INVOICE', message: `${where}: الصنف مش على الفاتورة. / Line ${index + 1}: that item is not on the invoice.` };
      }
      used.add(candidate.id);
      lines.push({
        originalLineId: candidate.id,
        quantity: quantity.toString(),
        ...(candidate.unitName ? { unitName: candidate.unitName } : {}),
      });
    }
    return { lines };
  }

  /// The office's day for the return: the till's own day, never in the future
  /// (a machine's clock can be ahead) and never before the invoice it returns.
  private returnDay(returnedAt: string, invoiceDate: Date): string {
    // The day is the till's own, read from the string it sent. A till at
    // 00:30 in Cairo sends `...T00:30:00+02:00`: the date part is that
    // morning, and shifting it to UTC would book it on the day before.
    const asSent = /^(\d{4})-(\d{2})-(\d{2})/.exec(returnedAt);
    const till = new Date(returnedAt);
    const day = asSent
      ? new Date(Date.UTC(Number(asSent[1]), Number(asSent[2]) - 1, Number(asSent[3])))
      : new Date(Date.UTC(till.getUTCFullYear(), till.getUTCMonth(), till.getUTCDate()));
    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const invoice = new Date(Date.UTC(invoiceDate.getUTCFullYear(), invoiceDate.getUTCMonth(), invoiceDate.getUTCDate()));
    let chosen = day;
    if (chosen.getTime() > today.getTime()) chosen = today;
    if (chosen.getTime() < invoice.getTime()) chosen = invoice;
    return chosen.toISOString().slice(0, 10);
  }

  /// Records what the office answered for one return, and answers the till.
  private async rememberReturn(
    companyId: string,
    device: DeviceRow,
    row: PosReturnDto,
    payloadHash: string,
    answer: {
      status: PosReturnResult['status'];
      returnInvoiceId: string | null;
      returnNumber: string | null;
      reason: string | null;
      message: string | null;
    },
  ): Promise<PosReturnResult> {
    const cash = new Prisma.Decimal(row.cashAmount || '0');
    const card = new Prisma.Decimal(row.cardAmount || '0');
    const data = {
      payloadHash,
      saleClientKey: row.saleClientKey,
      status: answer.status,
      returnInvoiceId: answer.returnInvoiceId,
      returnNumber: answer.returnNumber,
      reason: answer.reason,
      message: answer.message,
      returnedAt: new Date(row.returnedAt),
      totalAmount: cash.plus(card),
      cashAmount: row.cashAmount === undefined ? null : cash,
      cardAmount: row.cardAmount === undefined ? null : card,
      tries: { increment: 1 },
      lastTryAt: new Date(),
    };
    await this.prisma.posReturn.upsert({
      where: { companyId_deviceId_clientKey: { companyId, deviceId: device.id, clientKey: row.clientKey } },
      create: { companyId, deviceId: device.id, clientKey: row.clientKey, ...data, tries: 1 },
      update: data,
    });
    return {
      clientKey: row.clientKey,
      status: answer.status,
      returnInvoiceId: answer.returnInvoiceId,
      returnNumber: answer.returnNumber,
      reason: answer.reason,
      message: answer.message,
    };
  }

  // ─────────────────────────────────────────────────────────── internals ──

  private async syncOne(companyId: string, device: DeviceRow, userId: string, sale: PosSaleDto): Promise<PosSaleResult> {
    const payloadHash = this.hash(this.canonical(sale));

    const seen = await this.prisma.posSale.findUnique({
      where: { companyId_deviceId_clientKey: { companyId, deviceId: device.id, clientKey: sale.clientKey } },
      select: {
        status: true, invoiceId: true, reason: true, message: true, payloadHash: true,
        cashVoucherId: true, cardVoucherId: true, settledAt: true,
      },
    });
    if (seen) {
      if (seen.payloadHash !== payloadHash) {
        return this.recordRefusedReuse(companyId, device, userId, sale, payloadHash, seen);
      }
      const answer = await this.resultFor(companyId, sale.clientKey, seen);
      // A sale whose invoice is booked but whose receipts are not: this
      // arrival is the retry that finishes them.
      if (seen.status === 'SYNCED' && seen.invoiceId && !seen.settledAt && this.hasPayment(sale)) {
        return this.settle(companyId, device, userId, sale, answer, seen);
      }
      return answer;
    }

    // The till's own arithmetic, used only while no invoice exists: a held or
    // refused sale has no ledger amount, and inventing one with discounts and
    // tax guessed here would put a figure in the report that no document
    // supports. Once the invoice exists, its total is what is stored.
    const tillTotal = this.tillTotal(sale);

    // A sale the shelf cannot cover: the money is real either way, so the
    // company's policy decides whether it posts with a recorded difference or
    // waits for a person. Nothing is dropped.
    const shortfalls = await this.shortfalls(companyId, device, sale);
    if (shortfalls.length > 0 && !device.allowOverIssue) {
      return this.hold(companyId, device, sale, tillTotal, 'STOCK_SHORT', this.shortMessage(shortfalls, false));
    }

    // The adjustment exists so the shelf can cover the sale. If the invoice is
    // never raised, the adjustment must go too: stock added for a sale that
    // does not exist is a phantom, and the next stocktake would chase it.
    let coveredDocumentId: string | null = null;
    if (shortfalls.length > 0) {
      try {
        coveredDocumentId = await this.coverShortfall(companyId, device, userId, sale, shortfalls);
      } catch (error) {
        return this.hold(companyId, device, sale, tillTotal, this.codeOf(error, 'STOCK_ADJUST_FAILED'), this.messageOf(error, 'تعذر تسجيل فرق المخزون. / The stock difference could not be recorded.'));
      }
    }

    let invoiceId: string;
    let invoiceNumber: string;
    let bookedTotal = tillTotal;
    try {
      const created = await this.createInvoice(companyId, device, userId, sale);
      invoiceId = created.id;
      invoiceNumber = created.invoiceNumber;
      bookedTotal = created.totalAmount;
    } catch (error) {
      const code = this.codeOf(error, 'POS_INVOICE_FAILED');
      let reversed = true;
      if (coveredDocumentId) {
        reversed = await this.undoStockAdjustment(companyId, device, userId, coveredDocumentId);
      }
      if (!reversed) {
        // The shelf was topped up for a sale that was not booked and the
        // reversal failed. A person must see this, not the till.
        return this.hold(companyId, device, sale, tillTotal, 'STOCK_REVERSE_FAILED',
          'البيعة لم تُسجَّل، وتعذّر عكس تسوية المخزون التي سُجّلت لها. راجع حركة المخزن. / The sale was not booked and the stock adjustment made for it could not be reversed; check the stock documents.');
      }
      if (code === 'POS_CLIENT_KEY_REUSED') {
        // One till sending a key twice with different content must not stop
        // the other sales in the same batch.
        return this.refuse(companyId, device, sale, tillTotal, code, this.messageOf(error, 'البيعة مسجلة بمحتوى مختلف. / The sale is recorded with different content.'));
      }
      // A sale whose invoice could not be raised is refused, not held: sending
      // it again would fail the same way. The till shows the reason.
      return this.refuse(companyId, device, sale, tillTotal, code, this.messageOf(error, 'تعذر إنشاء الفاتورة. / The invoice could not be created.'));
    }

    try {
      await this.sales.post(companyId, userId, invoiceId, true, undefined, { mayDiscloseBalance: true, mayReadStock: true, mayReadInvoice: true }, null);
    } catch (error) {
      // The invoice exists as a draft: the money is recorded, the posting is
      // not. A person fixes the cause (a closed period, a lot that needs a
      // reason) and posts it from the KAYAN screen.
      return this.hold(companyId, device, sale, bookedTotal, this.codeOf(error, 'POS_POST_FAILED'), this.messageOf(error, 'الفاتورة محفوظة كمسودة ولم تُرحّل. / The invoice is saved as a draft and was not posted.'), invoiceId);
    }

    // The customer paid the price the till showed, so the sale is booked at it
    // (owner decision, 1068 v5 5.4). When the office has moved that price since,
    // the owner is told the old price, the new one and the difference - a note,
    // never a refusal.
    await this.noteOldPrices(companyId, device, sale, invoiceId, invoiceNumber);

    const result: PosSaleResult = { clientKey: sale.clientKey, status: 'SYNCED', invoiceId, invoiceNumber, reason: null, message: null };
    result.stock = await this.shelfAfter(companyId, device.warehouseId, sale);
    await this.remember(companyId, device, sale, bookedTotal, payloadHash, result);
    if (!this.hasPayment(sale)) return result;
    return this.settle(companyId, device, userId, sale, result, { cashVoucherId: null, cardVoucherId: null, settledAt: null });
  }

  /// What is left on the till's own shelf for the items it just sold.
  private async shelfAfter(
    companyId: string,
    warehouseId: string,
    sale: PosSaleDto,
  ): Promise<Array<{ itemId: string; quantity: string }>> {
    const itemIds = [...new Set(sale.lines.map((line) => line.itemId).filter(Boolean))];
    if (itemIds.length === 0) return [];
    const rows = await this.prisma.warehouseStockBalance.findMany({
      where: { companyId, warehouseId, itemId: { in: itemIds } },
      select: { itemId: true, quantity: true },
    });
    return rows.map((row) => ({ itemId: row.itemId, quantity: row.quantity.toFixed(4) }));
  }

  private hasPayment(sale: PosSaleDto): boolean {
    return new Prisma.Decimal(sale.cardAmount || '0').plus(new Prisma.Decimal(sale.cashAmount || '0')).greaterThan(0);
  }

  /// Posts the receipts that settle a booked invoice: the card part to the
  /// device's bank account and the rest to its cash account. A failure here
  /// never undoes the invoice and never blocks the till: the answer is
  /// SETTLING, the till keeps the sale queued, and the next sync tries again.
  private async settle(
    companyId: string,
    device: DeviceRow,
    userId: string,
    sale: PosSaleDto,
    answer: PosSaleResult,
    state: { cashVoucherId: string | null; cardVoucherId: string | null; settledAt: Date | null },
  ): Promise<PosSaleResult> {
    if (state.settledAt) return answer;
    try {
      await this.postReceipts(companyId, device, userId, sale, answer.invoiceId as string, state);
      return answer;
    } catch (error) {
      return {
        ...answer,
        status: 'SETTLING',
        reason: this.codeOf(error, 'POS_SETTLEMENT_FAILED'),
        message: this.messageOf(error, 'الفاتورة اتسجلت لكن سند القبض لسه ماتسجلش. هيتحاول تاني تلقائيًا. / The invoice is booked but its receipt is not posted yet; it will be tried again.'),
      };
    }
  }

  private async postReceipts(
    companyId: string,
    device: DeviceRow,
    userId: string,
    sale: PosSaleDto,
    invoiceId: string,
    state: { cashVoucherId: string | null; cardVoucherId: string | null },
  ) {
    const invoice = await this.prisma.salesInvoice.findFirst({
      where: { id: invoiceId, companyId },
      select: { totalAmount: true, customerId: true },
    });
    if (!invoice) {
      throw new BadRequestException({ code: 'POS_INVOICE_MISSING', message: 'الفاتورة غير موجودة. / The invoice does not exist.' });
    }
    const total = new Prisma.Decimal(invoice.totalAmount);
    const paid = new Prisma.Decimal(sale.cardAmount || '0');
    // A till that prints tax-inclusive prices takes the VAT out of the whole
    // bill, while the invoice takes it out line by line. The two totals can
    // differ by a fraction of a piaster, and the card the customer's bank
    // charged is the till's figure: a piaster over settles the invoice instead
    // of holding a paid sale.
    const over = paid.minus(total);
    const card = over.greaterThan(0) && over.lessThanOrEqualTo(new Prisma.Decimal('0.01')) ? total : paid;
    if (card.greaterThan(total)) {
      throw new BadRequestException({
        code: 'POS_CARD_EXCEEDS_TOTAL',
        message: `مبلغ الكارت ${card.toFixed(2)} أكبر من إجمالي الفاتورة ${total.toFixed(2)}. / The card amount ${card.toFixed(2)} is more than the invoice total ${total.toFixed(2)}.`,
      });
    }
    // The invoice total decides: card as charged, cash the remainder, so the
    // two receipts always settle exactly the invoice.
    // A part of the bill left unpaid on the customer's account (Lite's "credit")
    // is neither cash nor card: it stays open on the invoice.
    const credit = new Prisma.Decimal(sale.creditAmount || '0');
    if (card.plus(credit).greaterThan(total)) {
      throw new BadRequestException({
        code: 'POS_PAYMENT_EXCEEDS_TOTAL',
        message: `الكارت ${card.toFixed(2)} مع الآجل ${credit.toFixed(2)} أكبر من إجمالي الفاتورة ${total.toFixed(2)}. / Card ${card.toFixed(2)} plus credit ${credit.toFixed(2)} is more than the invoice total ${total.toFixed(2)}.`,
      });
    }
    const cash = total.minus(card).minus(credit);
    if (card.greaterThan(0) && !device.bankAccountId) {
      throw new BadRequestException({
        code: 'POS_BANK_ACCOUNT_MISSING',
        message: 'الجهاز مالوش حساب بنك لمبلغ الكارت. حدد حساب بنك للجهاز في المروه. / This till has no bank account for the card part; set one on the device in KAYAN.',
      });
    }

    const reference = (part: string) => `${sale.clientKey}:${part}`.slice(0, 120);
    const key = { companyId_deviceId_clientKey: { companyId, deviceId: device.id, clientKey: sale.clientKey } };
    const made: Array<'cash' | 'card'> = [];
    try {
      if (cash.greaterThan(0) && !state.cashVoucherId) {
        state.cashVoucherId = await this.receipt(companyId, device, userId, sale, invoiceId, device.cashAccountId, cash, reference('CASH'), invoice.customerId);
        made.push('cash');
        await this.prisma.posSale.update({ where: key, data: { cashVoucherId: state.cashVoucherId, cashAmount: cash, cardAmount: card } });
      }
      if (card.greaterThan(0) && !state.cardVoucherId) {
        state.cardVoucherId = await this.receipt(companyId, device, userId, sale, invoiceId, device.bankAccountId as string, card, reference('CARD'), invoice.customerId);
        made.push('card');
        await this.prisma.posSale.update({ where: key, data: { cardVoucherId: state.cardVoucherId } });
      }
    } catch (error) {
      // Nothing half-posted: a receipt this attempt posted is reversed when
      // its partner failed. If even that fails, its id stays on the sale so
      // the retry reuses it instead of posting a second one.
      for (const part of made) {
        const id = part === 'cash' ? state.cashVoucherId : state.cardVoucherId;
        if (!id) continue;
        try {
          await this.cashVouchers.reverse(companyId, userId, id, 'POS settlement failed; reversed so the sale can be retried');
          if (part === 'cash') state.cashVoucherId = null; else state.cardVoucherId = null;
          await this.prisma.posSale.update({ where: key, data: part === 'cash' ? { cashVoucherId: null } : { cardVoucherId: null } });
        } catch {
          // kept on purpose
        }
      }
      throw error;
    }
    await this.prisma.posSale.update({ where: key, data: { settledAt: new Date(), cashAmount: cash, cardAmount: card } });
  }

  private async receipt(
    companyId: string,
    device: DeviceRow,
    userId: string,
    sale: PosSaleDto,
    invoiceId: string,
    cashAccountId: string,
    amount: Prisma.Decimal,
    reference: string,
    customerId: string,
  ): Promise<string> {
    // A receipt posted by an earlier attempt whose id was never saved (the
    // process died between the two) is found by its reference, not repeated.
    const earlier = await this.prisma.cashVoucher.findFirst({
      where: { companyId, reference, deletedAt: null, status: 'POSTED' as never },
      select: { id: true },
    });
    if (earlier) return earlier.id;
    const created = await this.cashVouchers.create(
      companyId,
      device.branchId,
      userId,
      {
        kind: 'RECEIPT',
        cashAccountId,
        voucherDate: sale.invoiceDate,
        amount: amount.toFixed(4),
        customerId,
        reference,
        description: `POS ${device.code} ${sale.receiptNumber ?? sale.clientKey}`,
        allocations: [{ salesInvoiceId: invoiceId, amount: amount.toFixed(4) }],
      },
      // Machine-made from the sale the till rang, never typed: see the refund voucher.
      { canApprove: true },
    );
    const id = (created as { id: string }).id;
    try {
      await this.cashVouchers.post(companyId, userId, id);
    } catch (error) {
      try {
        await this.cashVouchers.cancelDraft(companyId, userId, id);
      } catch {
        // a leftover draft is visible on the vouchers screen
      }
      throw error;
    }
    return id;
  }

  /// The customer a sale is booked to. No phone number, or one that cannot be
  /// a phone number: the till's walk-in customer, exactly as before. A number
  /// that belongs to a customer: that customer. A new number: a new customer,
  /// so the next sale finds him. Never throws for the phone: a sale must not
  /// be lost because of a customer lookup.
  private async customerFor(companyId: string, device: DeviceRow, sale: PosSaleDto, userId: string): Promise<string> {
    const digits = normalizePhone(sale.customerPhone);
    if (!digits) return device.customerId;
    try {
      const found = await this.findCustomerByPhone(companyId, digits);
      if (found) return found;
      try {
        const created = await this.prisma.customer.create({
          data: {
            companyId,
            code: `PH-${digits}`,
            nameAr: `عميل ${digits}`,
            nameEn: `Customer ${digits}`,
            phone: digits,
            paymentTermDays: 0,
            createdBy: userId,
          },
          select: { id: true },
        });
        return created.id;
      } catch (error) {
        // Two sales with the same new number at once: the second finds the first.
        if (!this.isUniqueViolation(error)) throw error;
        const again = await this.findCustomerByPhone(companyId, digits);
        if (again) return again;
        throw error;
      }
    } catch {
      return device.customerId;
    }
  }

  /// The same lookup a returned sale uses later: one number, one customer,
  /// whatever way it was typed (+20, 0020, spaces, dashes).
  async findCustomerByPhone(companyId: string, digits: string): Promise<string | null> {
    const tail = digits.slice(-9);
    // Compared on digits only, in the database, so "010 0123 4567" and
    // "01001234567" are one number. The JS check below is the exact test.
    const candidates = await this.prisma.$queryRaw<Array<{ id: string; phone: string | null }>>(Prisma.sql`
      SELECT c."id", c."phone" FROM "customers" c
      WHERE c."companyId" = ${companyId}::uuid AND c."deletedAt" IS NULL AND c."phone" IS NOT NULL
        AND regexp_replace(c."phone", '[^0-9]', '', 'g') LIKE ${'%' + tail}
      ORDER BY c."createdAt" ASC LIMIT 50`);
    const hit = candidates.find((row) => normalizePhone(row.phone) === digits);
    return hit ? hit.id : null;
  }

  private async createInvoice(companyId: string, device: DeviceRow, userId: string, sale: PosSaleDto) {
    const priceNote = await this.priceDifferenceNote(companyId, sale);
    const customerId = await this.customerFor(companyId, device, sale, userId);
    const dto = {
      invoiceDate: sale.invoiceDate,
      customerId,
      warehouseId: device.warehouseId,
      notes: [sale.notes, priceNote].filter(Boolean).join('\n') || null,
      discountType: sale.discountType,
      discountPercent: sale.discountPercent,
      discountAmount: sale.discountAmount,
      lines: sale.lines.map((line) => ({
        itemId: line.itemId,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        taxRate: line.taxRate,
        unitName: line.unitName,
        discountPercent: line.discountPercent,
        discountAmount: line.discountAmount,
      })),
    } as unknown as CreateSalesInvoiceDto;

    try {
      const invoice = await this.prisma.$transaction(async (tx) => {
        const created = await this.sales.createInTransaction(companyId, device.branchId, userId, dto, tx, undefined, {
          stockCheck: { mayReadStock: true },
          // The till's receipt is the truth about its own prices: when it says
          // they include VAT, the invoice splits them instead of adding tax.
          ...(sale.pricesIncludeTax ? { pricesIncludeTax: true } : {}),
        });
        // The key is written in the same transaction as the invoice: a crash
        // between the two would otherwise lose the record that this sale was
        // already booked, and the retry would book it again.
        return tx.salesInvoice.update({
          where: { id: created.id },
          data: {
            posDeviceId: device.id,
            clientKey: sale.clientKey,
            clientKeyHash: this.hash(this.canonical(dto)),
            posReceiptNumber: sale.receiptNumber ?? null,
            posSoldAt: sale.soldAt ? new Date(sale.soldAt) : null,
          },
          select: { id: true, invoiceNumber: true, totalAmount: true },
        });
      });
      return invoice;
    } catch (error) {
      // Two retries racing: the unique key decides, and the loser reads the
      // winner's invoice instead of raising a second one.
      if (this.isUniqueViolation(error)) {
        const existing = await this.prisma.salesInvoice.findFirst({
          where: { companyId, posDeviceId: device.id, clientKey: sale.clientKey },
          select: { id: true, invoiceNumber: true, totalAmount: true, clientKeyHash: true },
        });
        if (existing) {
          // Same key and the same content: the other request booked it, and
          // this one returns the same answer instead of a second invoice.
          if (existing.clientKeyHash === this.hash(this.canonical(dto))) {
            return { id: existing.id, invoiceNumber: existing.invoiceNumber, totalAmount: existing.totalAmount };
          }
          throw new ConflictException({
            code: 'POS_CLIENT_KEY_REUSED',
            message: `البيعة ${sale.clientKey} مسجلة بالفعل بمحتوى مختلف. / Sale ${sale.clientKey} is already recorded with different content.`,
          });
        }
        throw new ConflictException({ code: 'POS_CLIENT_KEY_REUSED', message: `البيعة ${sale.clientKey} مسجلة بالفعل. / Sale ${sale.clientKey} is already recorded.` });
      }
      throw error;
    }
  }

  /// Tells the owner when a sale was booked at a price the office has since
  /// changed: the till was offline with the old price, and the customer paid it.
  private async noteOldPrices(companyId: string, device: DeviceRow, sale: PosSaleDto, invoiceId: string, invoiceNumber: string): Promise<void> {
    const ids = [...new Set(sale.lines.map((line) => line.itemId))];
    if (!ids.length) return;
    const items = await this.prisma.item.findMany({
      where: { id: { in: ids }, companyId, deletedAt: null },
      select: { id: true, code: true, nameAr: true, salePrice: true },
    });
    const byId = new Map(items.map((row) => [row.id, row]));
    for (const line of sale.lines) {
      const item = byId.get(line.itemId);
      if (!item) continue;
      const sold = new Prisma.Decimal(line.unitPrice ?? '0');
      const now = item.salePrice ?? new Prisma.Decimal(0);
      if (!now.greaterThan(0) || sold.equals(now)) continue;
      const quantity = new Prisma.Decimal(line.quantity || '0');
      const difference = sold.minus(now).times(quantity).toDecimalPlaces(2);
      await this.notifications.raiseSafely({
        companyId,
        branchId: device.branchId,
        warehouseId: device.warehouseId,
        type: POS_PRICE_CHANGED,
        titleAr: `سعر ${item.nameAr} اتغير بعد البيع`,
        titleEn: `${item.nameAr} was sold at an older price`,
        bodyAr:
          `الصنف ${item.code} ${item.nameAr} اتباع بسعر ${sold.toFixed(2)} ج.م، والسعر في المروه بقى ${now.toFixed(2)} ج.م، ` +
          `والفرق ${difference.toFixed(2)} ج.م على الفاتورة ${invoiceNumber}. البيعة اترحّلت بالسعر اللي اتباع بيه.`,
        bodyEn:
          `${item.code} ${item.nameAr} was sold at ${sold.toFixed(2)} and the office price is now ${now.toFixed(2)}; ` +
          `difference ${difference.toFixed(2)} on invoice ${invoiceNumber}. The sale was posted at the price paid.`,
        entityType: 'SalesInvoice',
        entityId: invoiceId,
        entityRef: invoiceNumber,
        actionPath: `/sales/invoices/${invoiceId}`,
        dedupe: `pos-price-changed:${sale.clientKey}:${line.itemId}`,
      });
    }
  }

  /// What the shelf is missing for this sale, per item. Only stock-tracked
  /// items count: a service line has nothing to issue.
  private async shortfalls(companyId: string, device: DeviceRow, sale: PosSaleDto) {
    const wanted = new Map<string, Prisma.Decimal>();
    for (const line of sale.lines) {
      const quantity = new Prisma.Decimal(line.quantity || '0');
      if (!quantity.greaterThan(0)) continue;
      wanted.set(line.itemId, (wanted.get(line.itemId) ?? new Prisma.Decimal(0)).plus(quantity));
    }
    if (wanted.size === 0) return [];

    const items = await this.prisma.item.findMany({
      where: { id: { in: [...wanted.keys()] }, companyId, deletedAt: null },
      select: { id: true, code: true, nameAr: true, isStockTracked: true, purchasePrice: true },
    });
    const tracked = items.filter((item) => item.isStockTracked);
    if (tracked.length === 0) return [];

    const balances = await this.prisma.warehouseStockBalance.findMany({
      where: { companyId, warehouseId: device.warehouseId, itemId: { in: tracked.map((item) => item.id) } },
      select: { itemId: true, quantity: true, value: true },
    });
    const byItem = new Map(balances.map((row) => [row.itemId, row]));

    const short: Array<{
      itemId: string; code: string; nameAr: string;
      quantity: Prisma.Decimal; available: Prisma.Decimal; unitCost: Prisma.Decimal;
    }> = [];
    for (const item of tracked) {
      const need = wanted.get(item.id) ?? new Prisma.Decimal(0);
      const have = byItem.get(item.id)?.quantity ?? new Prisma.Decimal(0);
      if (need.greaterThan(have)) {
        const row = byItem.get(item.id);
        // The cost the shelf averages, so the adjustment does not invent a
        // valuation: a shelf with nothing on it falls back to the item's own
        // purchase price, and zero only when neither is known.
        const unitCost = row && row.quantity.greaterThan(0)
          ? row.value.dividedBy(row.quantity).toDecimalPlaces(4)
          : item.purchasePrice ?? new Prisma.Decimal(0);
        short.push({ itemId: item.id, code: item.code, nameAr: item.nameAr, quantity: need.minus(have), available: have, unitCost });
      }
    }
    return short;
  }

  /// Books the missing quantity on the till's own shelf, so the sale that
  /// follows is a normal sale of stock that is really there. The difference
  /// lands on فروق المخزون, and the owner is told.
  private async coverShortfall(
    companyId: string,
    device: DeviceRow,
    userId: string,
    sale: PosSaleDto,
    shortfalls: Array<{ itemId: string; code: string; nameAr: string; quantity: Prisma.Decimal; available: Prisma.Decimal; unitCost: Prisma.Decimal }>,
  ): Promise<string> {
    const document = await this.stockDocuments.create(
      companyId,
      device.branchId,
      userId,
      {
        kind: 'ADJUSTMENT',
        branchId: device.branchId,
        toWarehouseId: device.warehouseId,
        documentDate: sale.invoiceDate,
        reason: `POS ${device.code} sold more than the shelf held (${sale.clientKey})`,
        notes: `فرق مخزون من نقطة البيع ${device.code} عند مزامنة البيعة ${sale.clientKey}`,
        // One adjustment per sale: a replayed batch finds the document it
        // already made instead of adding the quantity twice.
        idempotencyKey: `pos-oversell-${sale.clientKey}`,
        lines: shortfalls.map((row) => ({
          itemId: row.itemId,
          quantity: row.quantity.toFixed(4),
          unitCost: row.unitCost.toFixed(4),
        })),
      },
      true,
      { idempotencyKey: `pos-oversell-${sale.clientKey}`, statedLineCost: true },
    );

    await this.stockDocuments.post(companyId, userId, document.id, true);

    for (const row of shortfalls) {
      await this.notifications.raiseSafely({
        companyId,
        branchId: device.branchId,
        warehouseId: device.warehouseId,
        type: POS_STOCK_DIFFERENCE,
        titleAr: `فرق مخزون من نقطة البيع ${device.code}`,
        titleEn: `Stock difference from till ${device.code}`,
        bodyAr: `${row.code} ${row.nameAr}: الكاشير باع ${row.quantity.toFixed(4)} أكثر من رصيد المخزن، وسُجّل الفرق في مستند تسوية.`,
        bodyEn: `${row.code} ${row.nameAr}: the till sold ${row.quantity.toFixed(4)} more than the shelf held; the difference was recorded as a stock adjustment.`,
        entityType: 'PosDevice',
        entityId: device.id,
        entityRef: device.code,
        actionPath: '/inventory/stock-documents',
        dedupe: `pos-stock-difference:${device.id}:${row.itemId}:${sale.invoiceDate.slice(0, 10)}`,
      });
    }
    return document.id;
  }

  /// Reverses a stock adjustment this module made, and says whether it worked.
  /// A failure here is not swallowed: the caller turns it into a held sale.
  private async undoStockAdjustment(companyId: string, device: DeviceRow, userId: string, documentId: string): Promise<boolean> {
    try {
      await this.stockDocuments.reverse(companyId, userId, documentId, true, device.branchId);
      return true;
    } catch {
      return false;
    }
  }

  /// A second arrival of the same key with different content.
  ///
  /// The key is unique, so this cannot become a second row and must not become
  /// a second invoice: the till's own numbering has already been used, and the
  /// money behind the first invoice is real. The refusal is recorded on the
  /// sale - how many times, the fingerprint of the refused content, what
  /// differed, who sent it and when - and the till is told which sale it was,
  /// so the cashier can look at the machine rather than at a batch error. The
  /// refused content itself is not stored: a fingerprint and a summary are
  /// enough to find it on the device, and storing it would put a second,
  /// unbooked set of figures next to the real one.
  private async recordRefusedReuse(
    companyId: string,
    device: DeviceRow,
    userId: string,
    sale: PosSaleDto,
    payloadHash: string,
    seen: { status: string; invoiceId: string | null; reason: string | null; message: string | null },
  ): Promise<PosSaleResult> {
    const difference = await this.describeDifference(companyId, seen.invoiceId, sale);
    try {
      await this.prisma.posSale.update({
        where: { companyId_deviceId_clientKey: { companyId, deviceId: device.id, clientKey: sale.clientKey } },
        data: {
          refusedAttempts: { increment: 1 },
          lastRefusedHash: payloadHash,
          lastRefusedDiff: difference.slice(0, 500),
          lastRefusedAt: new Date(),
          lastRefusedBy: userId,
        },
      });
      await this.audit.record({
        companyId,
        userId,
        action: 'UPDATE',
        entity: 'pos_sales',
        entityId: seen.invoiceId ?? undefined,
        after: { clientKey: sale.clientKey, deviceCode: device.code, refusedHash: payloadHash, difference },
      });
    } catch {
      // The refusal stands even if the trail could not be written: telling the
      // till "refused" is the important half, and the audit log has its own
      // record of the attempt.
    }
    return {
      clientKey: sale.clientKey,
      status: 'REFUSED',
      invoiceId: seen.invoiceId,
      invoiceNumber: null,
      reason: 'POS_CLIENT_KEY_REUSED',
      message:
        `البيعة ${sale.clientKey} وصلت بمحتوى مختلف عن المرة السابقة، فلم تُسجَّل. راجع الجهاز. / ` +
        `Sale ${sale.clientKey} arrived with different content than the first time and was not booked; check the till.`,
    };
  }

  /// What differs between the sale already booked under this key and the one
  /// that arrived now, in a sentence short enough for a log line.
  ///
  /// It compares quantities and prices item by item, never totals: the invoice
  /// carries discounts and tax and the till's request does not, so two totals
  /// side by side would disagree even when nothing is wrong.
  private async describeDifference(companyId: string, invoiceId: string | null, sale: PosSaleDto): Promise<string> {
    const incoming = new Map<string, { quantity: Prisma.Decimal; price: Prisma.Decimal }>();
    for (const line of sale.lines) {
      const previous = incoming.get(line.itemId);
      const quantity = new Prisma.Decimal(line.quantity || '0');
      incoming.set(line.itemId, {
        quantity: (previous?.quantity ?? new Prisma.Decimal(0)).plus(quantity),
        price: new Prisma.Decimal(line.unitPrice || '0'),
      });
    }
    if (!invoiceId) {
      return `no invoice was booked under this key; the refused content had ${sale.lines.length} line(s): ` +
        [...incoming.entries()].map(([itemId, row]) => `${itemId} x${row.quantity.toFixed(4)} @${row.price.toFixed(2)}`).join(', ');
    }
    const booked = await this.prisma.salesInvoice.findFirst({
      where: { id: invoiceId, companyId },
      select: { lines: { select: { itemId: true, quantity: true, unitPrice: true } } },
    });
    if (!booked) {
      return `the booked invoice could not be read; the refused content had ${sale.lines.length} line(s)`;
    }
    const bookedByItem = new Map<string, { quantity: Prisma.Decimal; price: Prisma.Decimal }>();
    for (const line of booked.lines ?? []) {
      // A line that names no item is text: it has no identity to compare, so
      // it is grouped under one key rather than dropped.
      const itemId = line.itemId ?? 'text-line';
      const previous = bookedByItem.get(itemId);
      bookedByItem.set(itemId, {
        quantity: (previous?.quantity ?? new Prisma.Decimal(0)).plus(line.quantity),
        price: line.unitPrice,
      });
    }
    const parts: string[] = [];
    for (const itemId of new Set([...bookedByItem.keys(), ...incoming.keys()])) {
      const was = bookedByItem.get(itemId);
      const now = incoming.get(itemId);
      if (!was || !now) {
        parts.push(`${itemId} ${was ? 'was booked' : 'is new'}`);
        continue;
      }
      if (!was.quantity.equals(now.quantity)) {
        parts.push(`${itemId} quantity ${was.quantity.toFixed(4)} vs ${now.quantity.toFixed(4)}`);
      }
      if (!was.price.equals(now.price)) {
        parts.push(`${itemId} price ${was.price.toFixed(2)} vs ${now.price.toFixed(2)}`);
      }
    }
    if (parts.length === 0) return 'the same items, quantities and prices; the difference is elsewhere in the request';
    return parts.join('; ');
  }

  /// The lines whose price on the till is not the price on the server.
  ///
  /// The sale is booked at the price the customer was told, because that is the
  /// money that changed hands, and the difference is written on the invoice so
  /// a person can see why the report and the shelf disagree.
  private async priceDifferenceNote(companyId: string, sale: PosSaleDto): Promise<string | null> {
    const ids = [...new Set(sale.lines.map((line) => line.itemId))];
    if (ids.length === 0) return null;
    const items = await this.prisma.item.findMany({
      where: { companyId, id: { in: ids } },
      select: { id: true, code: true, nameAr: true, salePrice: true },
    });
    const byId = new Map(items.map((item) => [item.id, item]));
    const parts: string[] = [];
    for (const line of sale.lines) {
      const item = byId.get(line.itemId);
      if (!item) continue;
      const tillPrice = new Prisma.Decimal(line.unitPrice || '0');
      const serverPrice = item.salePrice;
      if (!serverPrice || tillPrice.equals(serverPrice)) continue;
      const difference = tillPrice.minus(serverPrice);
      parts.push(
        `${item.code} ${item.nameAr}: سعر الجهاز ${tillPrice.toFixed(2)} مقابل ${serverPrice.toFixed(2)} على الخادم (فرق ${difference.toFixed(2)} للوحدة) / ` +
          `till price ${tillPrice.toFixed(2)} against ${serverPrice.toFixed(2)} on the server (${difference.toFixed(2)} per unit)`,
      );
    }
    if (parts.length === 0) return null;
    return `فرق سعر البيع عند المزامنة / Selling price at sync: ${parts.join(' | ')}`;
  }

  private async hold(
    companyId: string,
    device: DeviceRow,
    sale: PosSaleDto,
    total: Prisma.Decimal,
    reason: string,
    message: string,
    invoiceId?: string,
  ): Promise<PosSaleResult> {
    const result: PosSaleResult = { clientKey: sale.clientKey, status: 'HELD', invoiceId: invoiceId ?? null, invoiceNumber: null, reason, message };
    await this.remember(companyId, device, sale, total, this.hash(this.canonical(sale)), result);
    return result;
  }

  private async refuse(
    companyId: string,
    device: DeviceRow,
    sale: PosSaleDto,
    total: Prisma.Decimal,
    reason: string,
    message: string,
  ): Promise<PosSaleResult> {
    const result: PosSaleResult = { clientKey: sale.clientKey, status: 'REFUSED', invoiceId: null, invoiceNumber: null, reason, message };
    await this.remember(companyId, device, sale, total, this.hash(this.canonical(sale)), result);
    return result;
  }

  private async remember(
    companyId: string,
    device: DeviceRow,
    sale: PosSaleDto,
    total: Prisma.Decimal,
    payloadHash: string,
    result: PosSaleResult,
  ) {
    try {
      await this.prisma.posSale.create({
        data: {
          companyId,
          deviceId: device.id,
          clientKey: sale.clientKey,
          payloadHash,
          status: result.status,
          invoiceId: result.invoiceId,
          reason: result.reason,
          message: result.message,
          soldAt: sale.soldAt ? new Date(sale.soldAt) : new Date(sale.invoiceDate),
          totalAmount: total,
          cashierUserId: sale.cashierUserId ?? null,
          shiftId: sale.shiftId ?? null,
        },
      });
    } catch (error) {
      if (!this.isUniqueViolation(error)) throw error;
      // Another request recorded this sale first. Its answer is the truth.
    }
  }

  private async resultFor(
    companyId: string,
    clientKey: string,
    row: { status: string; invoiceId: string | null; reason: string | null; message: string | null },
  ): Promise<PosSaleResult> {
    const invoice = row.invoiceId
      ? await this.prisma.salesInvoice.findFirst({ where: { companyId, id: row.invoiceId }, select: { invoiceNumber: true } })
      : null;
    return {
      clientKey,
      status: row.status as PosSaleResult['status'],
      invoiceId: row.invoiceId,
      invoiceNumber: invoice?.invoiceNumber ?? null,
      reason: row.reason,
      message: row.message,
    };
  }

  private async recordBatch(companyId: string, device: DeviceRow, dto: SyncPosSalesDto) {
    try {
      await this.prisma.posSyncBatch.create({
        data: {
          companyId,
          deviceId: device.id,
          batchKey: dto.batchKey,
          payloadHash: this.hash(this.canonical(dto.sales.map((sale) => sale.clientKey))),
          received: dto.sales.length,
        },
      });
    } catch (error) {
      if (!this.isUniqueViolation(error)) throw error;
      // A resent batch keeps its one row; the per-sale keys decide what is new.
    }
  }

  /// A return batch leaves the same trace a sale batch does, so a machine
  /// that keeps sending returns that cannot be booked is visible.
  private async recordReturnBatch(companyId: string, device: DeviceRow, dto: SyncPosReturnsDto) {
    try {
      await this.prisma.posSyncBatch.create({
        data: {
          companyId,
          deviceId: device.id,
          batchKey: dto.batchKey,
          payloadHash: this.hash(this.canonical(dto.returns.map((row) => row.clientKey))),
          received: dto.returns.length,
        },
      });
    } catch (error) {
      if (!this.isUniqueViolation(error)) throw error;
      // A resent batch keeps its one row; the per-return keys decide what is new.
    }
  }

  /// A failure that says nothing about the document: the office's own 4xx
  /// answers are decisions, everything else may be the machine's weather.
  private isTransient(error: unknown): boolean {
    if (error instanceof HttpException) return error.getStatus() >= 500;
    return true;
  }

  private async deviceOf(userId: string, companyId: string): Promise<DeviceRow> {
    const device = await this.prisma.posDevice.findFirst({
      where: { userId, companyId },
      select: {
        id: true, companyId: true, branchId: true, code: true, nameAr: true, nameEn: true,
        warehouseId: true, cashAccountId: true, bankAccountId: true, customerId: true, userId: true, allowOverIssue: true, revokedAt: true,
      },
    });
    if (!device) {
      throw new BadRequestException({
        code: 'POS_DEVICE_UNKNOWN',
        message: 'هذا الحساب ليس جهاز نقطة بيع. / This account is not a point-of-sale device.',
      });
    }
    if (device.revokedAt) {
      throw new BadRequestException({ code: 'POS_DEVICE_REVOKED', message: 'هذا الجهاز ملغى. / This device has been revoked.' });
    }
    return device;
  }

  /// Whether this till's user may see the office's warehouses (read only).
  /// The permission is granted to a person or to a role, exactly like every
  /// other one in KAYAN; a till without it is told nothing about the office's
  /// shelves at all.
  private async maySeeCompanyWarehouses(companyId: string, userId: string): Promise<boolean> {
    const permission = await this.prisma.permission.findFirst({
      where: { code: 'pos.companywarehouses.read' },
      select: { id: true },
    });
    if (!permission) return false;
    const direct = await this.prisma.userPermission.findFirst({
      where: { userId, permissionId: permission.id },
      select: { isDenied: true },
    });
    if (direct) return !direct.isDenied;
    const roles = await this.prisma.userRole.findMany({ where: { userId }, select: { roleId: true } });
    if (!roles.length) return false;
    const viaRole = await this.prisma.rolePermission.findFirst({
      where: { permissionId: permission.id, roleId: { in: roles.map((row) => row.roleId) } },
      select: { roleId: true },
    });
    return Boolean(viaRole);
  }

  /// A till names its own warehouse or none at all. Naming another one is a
  /// refusal, not a redirect: a sale booked on the office's shelf would take
  /// stock the shop never held, and the shop would never see the difference.
  private assertOwnWarehouse(device: DeviceRow, rows: Array<{ warehouseId?: string }>): void {
    for (const row of rows) {
      if (row.warehouseId && row.warehouseId !== device.warehouseId) {
        throw new BadRequestException({
          code: 'POS_OTHER_WAREHOUSE',
          message: 'الجهاز ده بيبيع ويرجّع على مخزنه هو بس. / This till sells and returns on its own store only.',
          params: { warehouseId: row.warehouseId },
        });
      }
    }
  }

  private async branchOfActor(companyId: string, actorId: string): Promise<string> {
    const row = await this.prisma.userBranch.findFirst({
      where: { userId: actorId, branch: { companyId, deletedAt: null } },
      select: { branchId: true },
      orderBy: { branchId: 'asc' },
    });
    if (!row) {
      throw new BadRequestException({ code: 'POS_BRANCH_REQUIRED', message: 'حدد الفرع عند تسجيل الجهاز. / Name the branch when registering a device.' });
    }
    return row.branchId;
  }

  /// Quantity times price, line by line. The shop's own figure for a sale that
  /// has no invoice yet - never a ledger amount, because it carries no discount
  /// and no tax.
  private tillTotal(sale: PosSaleDto): Prisma.Decimal {
    let total = new Prisma.Decimal(0);
    for (const line of sale.lines) {
      const quantity = new Prisma.Decimal(line.quantity || '0');
      const price = new Prisma.Decimal(line.unitPrice || '0');
      total = total.plus(quantity.mul(price));
    }
    return total.toDecimalPlaces(4);
  }

  /// Why the till's own shelf cannot cover the sale: the item, what this
  /// warehouse holds, and how much the sale asks for. Another warehouse of the
  /// company holding the same item changes none of these numbers, because this
  /// till sells from its own shelf only.
  private shortMessage(
    shortfalls: Array<{ code: string; nameAr: string; quantity: Prisma.Decimal; available: Prisma.Decimal }>,
    posted: boolean,
  ): string {
    const list = shortfalls
      .map((row) => `${row.code} ${row.nameAr} — المتاح في مخزن الجهاز ${row.available.toFixed(4)} والمطلوب ${row.available.plus(row.quantity).toFixed(4)}`)
      .join('، ');
    return posted
      ? `سُجّل فرق مخزون: ${list}`
      : `البيعة معلّقة: الكمية أكبر من رصيد مخزن الجهاز — ${list}. راجع الجرد، أو خلّي المكتب يسمح بالبيع فوق المخزون. / Held: the sale is more than this till's shelf holds — ${list}.`;
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  /// A stable string for the same content, whatever order the JSON keys
  /// arrive in: the fingerprint is only useful if it does not depend on it.
  private canonical(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
    if (Array.isArray(value)) return `[${value.map((entry) => this.canonical(entry)).join(',')}]`;
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${this.canonical(entry)}`);
    return `{${entries.join(',')}}`;
  }

  private isUniqueViolation(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
  }

  private codeOf(error: unknown, fallback: string): string {
    const response = (error as { getResponse?: () => unknown })?.getResponse?.();
    if (response && typeof response === 'object' && typeof (response as { code?: unknown }).code === 'string') {
      return (response as { code: string }).code;
    }
    return fallback;
  }

  private messageOf(error: unknown, fallback: string): string {
    const response = (error as { getResponse?: () => unknown })?.getResponse?.();
    if (response && typeof response === 'object' && typeof (response as { message?: unknown }).message === 'string') {
      return (response as { message: string }).message;
    }
    if (error instanceof Error && error.message) return error.message;
    return fallback;
  }
}
