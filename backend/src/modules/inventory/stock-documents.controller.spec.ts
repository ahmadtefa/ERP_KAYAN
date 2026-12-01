import { ForbiddenException } from '@nestjs/common';

import { AuthUser } from '../../common/decorators/current-user.decorator';
import { StockDocumentsController } from './stock-documents.controller';

describe('stock document warehouse access', () => {
  const service = {
    findAll: jest.fn(),
    create: jest.fn(),
    findOne: jest.fn(),
    updateVoucher: jest.fn(),
    transitionVoucher: jest.fn(),
    post: jest.fn(),
    reverse: jest.fn(),
    assertDocumentWarehouseAccess: jest.fn(async () => undefined),
  };
  const controller = new StockDocumentsController(service as never);

  const user = (overrides: Record<string, unknown> = {}): AuthUser =>
    ({
      companyId: 'company-1',
      userId: 'user-1',
      branchId: 'branch-1',
      branchIds: ['branch-1'],
      isSuperAdmin: false,
      permissions: ['inventory.stock.read', 'inventory.stock.adjust'],
      warehouseAccess: [
        {
          warehouseId: 'warehouse-visible',
          canView: true,
          canReceive: true,
          canIssue: true,
          canTransfer: true,
          canCount: true,
          canApprove: true,
          canSeeCost: true,
        },
      ],
      ...overrides,
    }) as AuthUser;

  beforeEach(() => jest.clearAllMocks());

  it('passes only visible warehouse ids to the document list', () => {
    controller.findAll(user({
      warehouseAccess: [
        { warehouseId: 'warehouse-visible', canView: true },
        { warehouseId: 'warehouse-hidden', canView: false },
      ],
    }), {});

    expect(service.findAll).toHaveBeenCalledWith(
      'company-1',
      expect.any(Object),
      'branch-1',
      ['warehouse-visible'],
    );
  });

  it('allows a read-only user to open a transfer when both warehouses are visible', async () => {
    service.findOne.mockResolvedValue({
      id: 'doc-visible',
      kind: 'TRANSFER',
      fromWarehouseId: 'warehouse-visible',
      toWarehouseId: 'warehouse-destination',
    });

    const result = await controller.findOne(user({
      warehouseAccess: [
        {
          warehouseId: 'warehouse-visible',
          canView: true,
          canReceive: false,
          canIssue: false,
          canTransfer: false,
          canCount: false,
          canApprove: false,
          canSeeCost: false,
        },
        {
          warehouseId: 'warehouse-destination',
          canView: true,
          canReceive: false,
          canIssue: false,
          canTransfer: false,
          canCount: false,
          canApprove: false,
          canSeeCost: false,
        },
      ],
    }), 'doc-visible');

    expect(result).toMatchObject({ id: 'doc-visible' });
  });

  it('lets a keeper without the warehouse cost grant receive by quantity, priced by the server', async () => {
    service.create.mockClear();
    await controller.create(
      user({
        permissions: ['inventory.stock.adjust', 'inventory.cost.read'],
        warehouseAccess: [
          {
            warehouseId: 'warehouse-visible',
            canView: true,
            canReceive: true,
            canIssue: false,
            canTransfer: false,
            canCount: false,
            canApprove: false,
            canSeeCost: false,
          },
        ],
      }),
      { kind: 'ADJUSTMENT', voucherKind: 'RECEIPT', toWarehouseId: 'warehouse-visible' },
      'spec-key-receipt',
    );
    expect(service.create).toHaveBeenCalledTimes(1);
    expect(service.create.mock.calls[0][4]).toBe(false);
  });

  it('still refuses a receipt on a warehouse the user may not receive into', async () => {
    service.create.mockClear();
    await expect(
      controller.create(
        user({
          warehouseAccess: [
            { warehouseId: 'warehouse-visible', canView: true, canReceive: false, canIssue: false, canTransfer: false, canCount: false, canApprove: false, canSeeCost: true },
          ],
        }),
        { kind: 'ADJUSTMENT', voucherKind: 'RECEIPT', toWarehouseId: 'warehouse-visible' },
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(service.create).not.toHaveBeenCalled();
  });

  it('checks an omitted warehouse against the branch default instead of skipping the grant', async () => {
    service.create.mockClear();
    service.assertDocumentWarehouseAccess.mockClear();
    await controller.create(
      user({
        warehouseAccess: [
          { warehouseId: 'warehouse-visible', canView: true, canReceive: true, canIssue: true, canTransfer: true, canCount: true, canApprove: true, canSeeCost: true },
        ],
      }),
      { kind: 'ADJUSTMENT', lines: [{ itemId: 'item-1', quantity: 1 }] },
      'spec-key-branch-default',
    );
    expect(service.assertDocumentWarehouseAccess).toHaveBeenCalledWith(
      expect.objectContaining({ companyId: 'company-1' }),
      'company-1',
      'branch-1',
      null,
      'approve',
      true,
    );
    expect(service.create).toHaveBeenCalledTimes(1);
  });

  it('refuses an adjustment with no warehouse id when the default warehouse is outside the grants', async () => {
    service.create.mockClear();
    service.assertDocumentWarehouseAccess.mockRejectedValueOnce(new ForbiddenException({ code: 'WAREHOUSE_ACCESS_DENIED' }));
    await expect(
      controller.create(
        user({
          warehouseAccess: [
            { warehouseId: 'warehouse-visible', canView: true, canReceive: true, canIssue: true, canTransfer: true, canCount: true, canApprove: true, canSeeCost: true },
          ],
        }),
        { kind: 'ADJUSTMENT', lines: [{ itemId: 'item-1', quantity: 1 }] },
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(service.create).not.toHaveBeenCalled();
  });

  it('refuses a transfer detail if either warehouse is outside the user grants', async () => {
    service.findOne.mockResolvedValueOnce({
      id: 'doc-1',
      kind: 'TRANSFER',
      fromWarehouseId: 'warehouse-visible',
      toWarehouseId: 'warehouse-hidden',
    });

    await expect(
      controller.findOne(user(), 'doc-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses an issue voucher edit without issue access to its warehouse', async () => {
    service.findOne.mockResolvedValueOnce({
      id: 'doc-2',
      kind: 'ADJUSTMENT',
      voucherKind: 'ISSUE',
      toWarehouseId: 'warehouse-visible',
    });

    await expect(
      controller.updateVoucher(
        user({
          warehouseAccess: [
            {
              warehouseId: 'warehouse-visible',
              canView: true,
              canReceive: true,
              canIssue: false,
              canTransfer: false,
              canCount: false,
              canApprove: false,
              canSeeCost: false,
            },
          ],
        }),
        'doc-2',
        {},
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.updateVoucher).not.toHaveBeenCalled();
  });

  it('requires warehouse approval access before reviewing a voucher', async () => {
    service.findOne.mockResolvedValueOnce({
      id: 'doc-3',
      kind: 'ADJUSTMENT',
      voucherKind: 'RECEIPT',
      toWarehouseId: 'warehouse-visible',
    });

    await expect(
      controller.review(
        user({
          warehouseAccess: [
            {
              warehouseId: 'warehouse-visible',
              canView: true,
              canReceive: true,
              canIssue: false,
              canTransfer: false,
              canCount: false,
              canApprove: false,
              canSeeCost: true,
            },
          ],
        }),
        'doc-3',
        { expectedVersion: 0 },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.transitionVoucher).not.toHaveBeenCalled();
  });

  it('refuses a TRANSFER document from a role that only holds stock-adjust', async () => {
    await expect(
      (async () => controller.create(
        user({ permissions: ['inventory.stock.adjust'] }),
        { kind: 'TRANSFER', fromWarehouseId: 'warehouse-visible', toWarehouseId: 'warehouse-destination', lines: [] },
        'key-1',
      ))(),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.create).not.toHaveBeenCalled();
  });

  it('refuses a document with no idempotency key, so a retry cannot create a second one', async () => {
    service.create.mockClear();
    await expect(
      controller.create(
        user({
          warehouseAccess: [
            { warehouseId: 'warehouse-visible', canView: true, canReceive: true, canIssue: true, canTransfer: true, canCount: true, canApprove: true, canSeeCost: true },
          ],
        }),
        { kind: 'ADJUSTMENT', lines: [{ itemId: 'item-1', quantity: 1 }] },
      ),
    ).rejects.toThrow(/idempotency key/i);
    expect(service.create).not.toHaveBeenCalled();
  });
});
