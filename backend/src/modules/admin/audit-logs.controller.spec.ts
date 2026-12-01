import { AuditLogsController } from './audit-logs.controller';
import { AuthUser } from '../../common/decorators/current-user.decorator';

describe('admin audit-logs price redaction', () => {
  const payload = {
    items: [
      {
        id: 'log-1',
        createdAt: new Date('2026-12-01T00:00:00Z'),
        action: 'POST',
        entity: 'stock_documents',
        entityId: 'doc-1',
        userId: 'u1',
        username: 'keeper',
        userFullName: 'Keeper',
        before: null,
        after: {
          documentNumber: 'RCV-1',
          kind: 'RECEIPT',
          valueChange: '150.0000',
          openingUnitCost: '10.0000',
          lines: [{ itemId: 'i1', quantity: '10', unitCost: '15.0000', salePrice: '22.0000', purchasePrice: '14.0000' }],
        },
        ipAddress: null,
      },
    ],
    total: 1,
    page: 1,
    pageSize: 50,
  };
  const service = { list: jest.fn(async () => payload) };
  const controller = new AuditLogsController(service as never);
  const user = (permissions: string[]): AuthUser => ({
    companyId: 'company-1',
    userId: 'user-1',
    username: 'auditor',
    branchId: null,
    branchIds: [],
    isSuperAdmin: false,
    permissions,
    warehouseAccess: undefined,
  } as unknown as AuthUser);

  beforeEach(() => jest.clearAllMocks());

  it('hides cost and price fields inside before/after from a reader without the price permissions', async () => {
    const result = (await controller.list(user(['admin.audit.read']), {})) as typeof payload;
    expect(result.items[0].after).toEqual({
      documentNumber: 'RCV-1',
      kind: 'RECEIPT',
      lines: [{ itemId: 'i1', quantity: '10' }],
    });
    // The trail itself is untouched: the redaction changes this response only.
    expect(payload.items[0].after).toMatchObject({ valueChange: '150.0000' });
  });

  it('keeps the figures for a reader who holds the price permissions', async () => {
    const result = (await controller.list(
      user(['admin.audit.read', 'inventory.cost.read', 'sales.price.read', 'purchases.price.read']),
      {},
    )) as typeof payload;
    expect(result.items[0].after).toEqual(payload.items[0].after);
  });
});
