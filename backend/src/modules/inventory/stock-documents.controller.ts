import { BadRequestException, Body, ForbiddenException, Controller, Delete, Get, Headers, Param, Post, Put, Query } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { canReadCost } from '../../common/auth/cost-visibility';
import { assertTransferAccess, assertWarehouseAccess, grantsOf } from '../../common/warehouse/warehouse-access';
import type { WarehouseAction } from '../../common/warehouse/warehouse-access';
import { scopedBranchId } from '../../common/warehouse/warehouse.service';
import { StockDocumentsService } from './stock-documents.service';

/// Adjustments, transfers, counts and write-offs. Separate permissions for
/// reading, creating, approving and posting, because writing stock off is not
/// the same job as recording that it was counted.
///
/// Two approval cycles live here side by side and never mix:
///  - stock vouchers: PUT :id/voucher-draft, POST :id/review, POST :id/approve
///    (inventory.stock.review / inventory.stock.approve);
///  - write-off documents: POST :id/write-off/approve (inventory.writeoff.approve).
/// Posting enforces the approval rule for both families on every route.
@Controller('inventory/stock-documents')
export class StockDocumentsController {
  constructor(private readonly service: StockDocumentsService) {}

  @Get()
  @RequirePermissions('inventory.stock.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: Record<string, string>) {
    return this.service.findAll(user.companyId, {
      kind: query.kind,
      q: query.q,
      voucherOnly: query.voucherOnly === 'true',
      // The list is branch-confined like every other reading route: a
      // `branchId` the client types is checked against the assignment, and a
      // single-branch account does not get the whole company by omitting it.
      branchId: scopedBranchId(user, query.branchId),
      from: query.from,
      to: query.to,
      page: query.page ? Number(query.page) : undefined,
      pageSize: query.pageSize ? Number(query.pageSize) : undefined,
    }, user.branchId ?? null, grantsOf(user)?.filter((grant) => grant.canView).map((grant) => grant.warehouseId));
  }

  @Get(':id')
  @RequirePermissions('inventory.stock.read')
  async findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const document = await this.assertDocumentAccess(user, id, 'view');
    return this.service.findOne(user.companyId, id, this.mayReadDocumentCost(user, document), user.branchId ?? null);
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body() body: Record<string, unknown>,
    // A retry after a dropped connection carries the same key and gets the
    // same document back, instead of booking a second loss.
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const kind = String(body.kind ?? '').toUpperCase();
    // A write-off is recorded under its own grant (inventory.writeoff.create),
    // so a storekeeper can be allowed to write off without being allowed to
    // adjust stock in general. Every other kind keeps the stock-adjust grant.
    const needed = kind === 'WRITE_OFF' ? 'inventory.writeoff.create' : 'inventory.stock.adjust';
    if (!user.isSuperAdmin && !user.permissions.includes(needed)) {
      throw new ForbiddenException({ code: 'STOCK_DOCUMENTS_CREATE_E132', message: `ليس لديك صلاحية تنفيذ هذا الإجراء (${needed}). اطلب من مدير النظام منح هذه الصلاحية لدورك من شاشة الأدوار والصلاحيات. ` +
          `/ Missing permission: ${needed}. Ask an administrator to grant it to your role.`, params: { permission: needed } });
    }
    // A TRANSFER document moves stock between two warehouses, so it also needs the transfer
    // grant; stock-adjust alone must not stand in for the transfer workflow's permission.
    if (kind === 'TRANSFER' && !user.isSuperAdmin && !user.permissions.includes('inventory.transfer.create')) {
      throw new ForbiddenException({ code: 'STOCK_DOCUMENTS_CREATE_E132', message: 'ليس لديك صلاحية تنفيذ هذا الإجراء (inventory.transfer.create). اطلب من مدير النظام منح هذه الصلاحية لدورك من شاشة الأدوار والصلاحيات. ' +
          '/ Missing permission: inventory.transfer.create. Ask an administrator to grant it to your role.', params: { permission: 'inventory.transfer.create' } });
    }
    return this.createDocument(user, body, idempotencyKey);
  }

  /// Shared by the document route and the storekeeper voucher route, which
  /// has its own grant (inventory.stock.voucher.create) checked by the guard.
  private async createDocument(user: AuthUser, body: Record<string, unknown>, idempotencyKey?: string) {
    const kind = String(body.kind ?? '').toUpperCase();
    // An omitted warehouse resolves to the branch's default in the service,
    // so the grant check follows the goods, not the empty field.
    const sessionBranch = (body.branchId as string) || user.branchId || null;
    const hasItemLines = Array.isArray(body.lines)
      ? (body.lines as Array<{ itemId?: string | null }>).some((line) => !!line?.itemId)
      : true;
    const assertWarehouse = async (
      warehouseId: string | undefined,
      branchId: string | null,
      action: WarehouseAction,
    ): Promise<void> => {
      if (warehouseId) {
        assertWarehouseAccess(user, warehouseId, action);
        return;
      }
      await this.service.assertDocumentWarehouseAccess(user, user.companyId, branchId, null, action, hasItemLines);
    };
    if (kind === 'WRITE_OFF') {
      await assertWarehouse(body.toWarehouseId as string, sessionBranch, 'issue');
    }
    const voucherKind = String(body.voucherKind ?? '').toUpperCase();
    let mayPriceReceipt = canReadCost(user);
    if (voucherKind === 'RECEIPT' || voucherKind === 'ISSUE') {
      await assertWarehouse(
        body.toWarehouseId as string,
        sessionBranch,
        voucherKind === 'RECEIPT' ? 'receive' : 'issue',
      );
      // Receiving does not need the cost grant: a keeper without it receives by
      // quantity and the service prices the lines from the item.
      if (voucherKind === 'RECEIPT') {
        try {
          await assertWarehouse(body.toWarehouseId as string, sessionBranch, 'cost');
        } catch {
          mayPriceReceipt = false;
        }
      }
    }
    // A transfer leaves one shelf and arrives at another, so it is checked on
    // both ends: being trusted with only the source is not a transfer.
    if (kind === 'TRANSFER') {
      await assertWarehouse(body.fromWarehouseId as string, (body.fromBranchId as string) || sessionBranch, 'transfer');
      await assertWarehouse(body.toWarehouseId as string, sessionBranch, 'view');
    } else if (kind === 'ADJUSTMENT' && !voucherKind) {
      await assertWarehouse(body.toWarehouseId as string, sessionBranch, 'approve');
    } else if (kind === 'COUNT') {
      await assertWarehouse(body.toWarehouseId as string, sessionBranch, 'count');
    }
    // The header key is folded into the body so the service sees one request
    // object; a retry after a dropped connection returns the same document.
    if (idempotencyKey?.trim() && body.idempotencyKey === undefined) {
      body.idempotencyKey = idempotencyKey.trim();
    }
    // Every created document carries a key, not only a voucher. Without one a
    // dropped connection and its retry become two documents: the goods arrive
    // twice and nothing in the request says the second is the same act.
    if (String(body.idempotencyKey ?? '').trim() === '') {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'This request needs an idempotency key so a retry cannot create a second document. / يحتاج هذا الطلب معرّف طلب حتى لا ينشئ تكرار الإرسال مستندًا ثانيًا.',
      });
    }
    return this.service.create(user.companyId, user.branchId, user.userId, body as never, mayPriceReceipt);
  }

  /// Storekeepers may prepare voucher documents without receiving the broader
  /// stock-adjust permission that also covers manual adjustments and write-offs.
  @Post('vouchers')
  @RequirePermissions('inventory.stock.voucher.create')
  createVoucher(
    @CurrentUser() user: AuthUser,
    @Body() body: Record<string, unknown>,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const voucherKind = String(body.voucherKind ?? '').toUpperCase();
    if (voucherKind !== 'RECEIPT' && voucherKind !== 'ISSUE') {
      throw new BadRequestException({ code: 'STOCKVOUCHER_KIND_UNKNOWN', message: 'voucherKind must be RECEIPT or ISSUE' });
    }
    return this.createDocument(user, { ...body, kind: 'ADJUSTMENT', voucherKind }, idempotencyKey);
  }

  @Put('vouchers/:id/draft')
  @RequirePermissions('inventory.stock.read', 'inventory.stock.voucher.create')
  async updateVoucherDraftForStorekeeper(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const document = await this.assertDocumentAccess(user, id, 'view');
    if (!document.voucherKind) throw new BadRequestException({ code: 'VOUCHER_NOT_WAREHOUSE', message: 'This is not a warehouse voucher' });
    assertWarehouseAccess(
      user,
      document.toWarehouseId ?? '',
      document.voucherKind === 'RECEIPT' ? 'receive' : 'issue',
    );
    return this.service.updateVoucher(
      user.companyId,
      user.branchId,
      user.userId,
      id,
      body as never,
      this.mayReadDocumentCost(user, document),
    );
  }

  @Post('vouchers/:id/post')
  @RequirePermissions('inventory.stock.voucher.post')
  async postVoucherForStorekeeper(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    const document = await this.assertDocumentAccess(user, id, 'post');
    if (!document.voucherKind) throw new BadRequestException({ code: 'VOUCHER_NOT_WAREHOUSE', message: 'This is not a warehouse voucher' });
    return this.service.post(
      user.companyId,
      user.userId,
      id,
      this.mayReadDocumentCost(user, document),
      user.branchId,
      body?.expectedVersion,
      true,
    );
  }

  @Post('vouchers/:id/reverse')
  // Reversal undoes an approved, posted document, so it sits with whoever can
  // review vouchers - not with the post key a storekeeper holds. A
  // single-admin company is unaffected: the admin and warehouse-manager roles
  // carry inventory.stock.review.
  @RequirePermissions('inventory.stock.review')
  async reverseVoucherForStorekeeper(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const document = await this.assertDocumentAccess(user, id, 'reverse');
    if (!document.voucherKind) throw new BadRequestException({ code: 'VOUCHER_NOT_WAREHOUSE', message: 'This is not a warehouse voucher' });
    return this.service.reverse(
      user.companyId,
      user.userId,
      id,
      this.mayReadDocumentCost(user, document),
      user.branchId,
    );
  }

  @Put(':id/voucher-draft')
  @RequirePermissions('inventory.stock.read', 'inventory.stock.adjust')
  async updateVoucher(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    const document = await this.assertDocumentAccess(user, id, 'view');
    assertWarehouseAccess(
      user,
      document.toWarehouseId ?? '',
      document.voucherKind === 'RECEIPT' ? 'receive' : 'issue',
    );
    return this.service.updateVoucher(user.companyId, user.branchId, user.userId, id, body as never, this.mayReadDocumentCost(user, document));
  }

  /// Corrects the shelves of a draft (source, and receiving shelf on a
  /// transfer). Nothing else on the document changes.
  @Put(':id/draft-locations')
  @RequirePermissions('inventory.stock.read', 'inventory.stock.adjust')
  async updateDraftLocations(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    const document = await this.assertDocumentAccess(user, id, 'view');
    return this.service.updateDraftLocations(user.companyId, user.userId, id, body as never, this.mayReadDocumentCost(user, document));
  }

  @Post(':id/review')
  @RequirePermissions('inventory.stock.read', 'inventory.stock.review')
  async review(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    const document = await this.assertDocumentAccess(user, id, 'approve');
    return this.service.transitionVoucher(user.companyId, user.branchId, user.userId, id, 'REVIEW', this.mayReadDocumentCost(user, document), this.voucherVersion(body));
  }

  /// Stock-voucher approval (workflow of PR70). Write-off documents use
  /// :id/write-off/approve instead.
  @Post(':id/approve')
  @RequirePermissions('inventory.stock.read', 'inventory.stock.approve')
  async approve(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    const document = await this.assertDocumentAccess(user, id, 'approve');
    return this.service.transitionVoucher(user.companyId, user.branchId, user.userId, id, 'APPROVE', this.mayReadDocumentCost(user, document), this.voucherVersion(body));
  }

  /// The warehouse a document touches, so approving or posting it is checked
  /// against the same grant that creating it was. Recording a loss and
  /// accepting it are two people's jobs, but both of them have to be trusted
  /// with the shelf it happens on - otherwise the access screen would only
  /// decide who may *start* the paperwork.
  private mayReadDocumentCost(
    user: AuthUser,
    document: { fromWarehouseId?: string | null; toWarehouseId?: string | null },
  ): boolean {
    if (!canReadCost(user)) return false;
    const grants = grantsOf(user);
    if (grants === null) return true;
    const warehouseIds = [document.fromWarehouseId, document.toWarehouseId].filter(
      (id): id is string => Boolean(id),
    );
    return warehouseIds.every((id) =>
      grants.some((grant) => grant.warehouseId === id && grant.canSeeCost),
    );
  }

  private async assertDocumentAccess(
    user: AuthUser,
    id: string,
    action: WarehouseAction | 'post' | 'reverse',
  ) {
    const document = (await this.service.findOne(
      user.companyId,
      id,
      false,
      user.branchId ?? null,
    )) as unknown as {
      kind?: string;
      voucherKind?: string | null;
      fromWarehouseId?: string | null;
      toWarehouseId?: string | null;
    };
    const kind = String(document?.kind ?? '').toUpperCase();
    // Posting a write-off books the loss, and undoing it puts destroyed goods back on the shelf, so both
    // need the write-off grant, not only the general stock-adjust or voucher-post grant.
    if ((action === 'reverse' || action === 'post') && kind === 'WRITE_OFF' && !user.isSuperAdmin && !user.permissions.includes('inventory.writeoff.post')) {
      throw new ForbiddenException({ code: 'STOCK_DOCUMENTS_CREATE_E132', message: 'Missing permission: inventory.writeoff.post. Ask an administrator to grant it to your role.', params: { permission: 'inventory.writeoff.post' } });
    }
    // Reversing a voucher sits with whoever can review vouchers: the general
    // reverse route must not be a way around the voucher route's bar.
    if (action === 'reverse' && document?.voucherKind && !user.isSuperAdmin && !user.permissions.includes('inventory.stock.review')) {
      throw new ForbiddenException({ code: 'STOCK_DOCUMENTS_CREATE_E132', message: 'Missing permission: inventory.stock.review. Ask an administrator to grant it to your role.', params: { permission: 'inventory.stock.review' } });
    }
    // Posting a voucher sits with the voucher-post key: the general post route
    // must not be a way around the voucher route's bar either.
    if (action === 'post' && document?.voucherKind && !user.isSuperAdmin && !user.permissions.includes('inventory.stock.voucher.post')) {
      throw new ForbiddenException({ code: 'STOCK_DOCUMENTS_CREATE_E132', message: 'Missing permission: inventory.stock.voucher.post. Ask an administrator to grant it to your role.', params: { permission: 'inventory.stock.voucher.post' } });
    }
    if (kind === 'TRANSFER') {
      if (action === 'view') {
        assertWarehouseAccess(user, document.fromWarehouseId, 'view');
        assertWarehouseAccess(user, document.toWarehouseId, 'view');
      } else if (action === 'approve') {
        assertWarehouseAccess(user, document.fromWarehouseId, 'approve');
        assertWarehouseAccess(user, document.toWarehouseId, 'approve');
      } else if (action === 'reverse') {
        assertTransferAccess(user, document.toWarehouseId ?? '', document.fromWarehouseId ?? '');
      } else {
        assertTransferAccess(user, document.fromWarehouseId ?? '', document.toWarehouseId ?? '');
      }
      return document;
    }
    const warehouseId = document?.toWarehouseId ?? document?.fromWarehouseId ?? '';
    const requiredAction: WarehouseAction =
      action !== 'post' && action !== 'reverse'
        ? action
        : action === 'reverse'
          ? kind === 'WRITE_OFF' || document?.voucherKind === 'ISSUE'
            ? 'receive'
            : document?.voucherKind === 'RECEIPT'
              ? 'issue'
              : 'approve'
          : kind === 'WRITE_OFF' || document?.voucherKind === 'ISSUE'
            ? 'issue'
            : document?.voucherKind === 'RECEIPT'
              ? 'receive'
              : 'approve';
    if (warehouseId) {
      assertWarehouseAccess(user, warehouseId, requiredAction);
    } else {
      // An omitted warehouse resolves to the branch's default at post time;
      // the grant check follows the goods, not the empty field.
      const withLines = document as { branchId?: string | null; lines?: Array<{ itemId?: string | null }> };
      await this.service.assertDocumentWarehouseAccess(
        user,
        user.companyId,
        withLines?.branchId ?? null,
        null,
        requiredAction,
        withLines?.lines?.some((line) => !!line.itemId) ?? true,
      );
    }
    return document;
  }

  /// Discards an unposted draft. Its author may drop it; so may anyone who can approve or post
  /// stock documents. A posted document is reversed instead.
  @Delete(':id/draft')
  @RequirePermissions('inventory.stock.read')
  async discardDraft(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('expectedVersion') expectedVersion?: string,
  ) {
    const expected = expectedVersion !== undefined && /^\d+$/.test(expectedVersion) ? Number(expectedVersion) : undefined;
    const document = (await this.assertDocumentAccess(user, id, 'view')) as unknown as { createdById?: string | null };
    const mayManage = user.isSuperAdmin || ['inventory.stock.adjust', 'inventory.stock.approve', 'inventory.writeoff.approve'].some((key) => user.permissions.includes(key));
    if (!mayManage && document.createdById !== user.userId) {
      throw new ForbiddenException({ code: 'STOCKDOC_DISCARD_FORBIDDEN', message: 'Only the person who recorded the draft, or an approver, can discard it. / يحذف المسودة من أنشأها أو من يملك صلاحية الاعتماد.' });
    }
    return this.service.discardDraft(user.companyId, user.userId, id, false, expected);
  }

  /// Approves a write-off. Its own permission: recording a loss and accepting
  /// it are two different people's jobs. Distinct route from the voucher
  /// approval so the two cycles cannot be confused or bypassed.
  @Post(':id/write-off/approve')
  @RequirePermissions('inventory.writeoff.approve')
  async approveWriteOff(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const document = await this.assertDocumentAccess(user, id, 'approve');
    return this.service.approve(user.companyId, user.userId, id, this.mayReadDocumentCost(user, document));
  }

  @Post(':id/post')
  @RequirePermissions('inventory.stock.adjust')
  async post(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    const document = await this.assertDocumentAccess(user, id, 'post');
    return this.service.post(user.companyId, user.userId, id, this.mayReadDocumentCost(user, document), user.branchId, body?.expectedVersion, true);
  }

  /// Write-off posting has its own permission, but the same approval rule is
  /// enforced inside the service on both routes.
  @Post(':id/write-off/post')
  @RequirePermissions('inventory.writeoff.post')
  async postWriteOff(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const document = await this.assertDocumentAccess(user, id, 'post');
    return this.service.post(user.companyId, user.userId, id, this.mayReadDocumentCost(user, document), user.branchId);
  }

  private voucherVersion(body: Record<string, unknown> | undefined): number {
    const version = body?.expectedVersion;
    if (!Number.isSafeInteger(version) || (version as number) < 0) throw new BadRequestException({ code: 'STOCKVOUCHER_VERSION_REQUIRED', message: 'expectedVersion is required' });
    return version as number;
  }

  @Post(':id/reverse')
  @RequirePermissions('inventory.stock.adjust')
  async reverse(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const document = await this.assertDocumentAccess(user, id, 'reverse');
    return this.service.reverse(user.companyId, user.userId, id, this.mayReadDocumentCost(user, document), user.branchId);
  }
}
