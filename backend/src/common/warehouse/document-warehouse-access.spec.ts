import { ForbiddenException } from '@nestjs/common';
import { documentStockAction, WarehouseService } from './warehouse.service';

const grant = (warehouseId: string, over: Record<string, boolean> = {}) => ({
  warehouseId, canView: true, canReceive: false, canIssue: false, canTransfer: false, canCount: false, canApprove: false, canSeeCost: false, ...over,
});

function service(doc: Record<string, unknown> | null, fallbackId = 'wh-default') {
  const prisma = {
    salesInvoice: { findFirst: jest.fn().mockResolvedValue(doc) },
    purchaseInvoice: { findFirst: jest.fn().mockResolvedValue(doc) },
    warehouse: { findFirst: jest.fn().mockResolvedValue({ id: fallbackId }) },
  };
  return new WarehouseService(prisma as never, {} as never);
}

describe('stock-moving documents respect per-warehouse grants', () => {
  it('maps document kind and phase to the shelf permission', () => {
    expect(documentStockAction('sales', 'INVOICE', 'post')).toBe('issue');
    expect(documentStockAction('sales', 'INVOICE', 'reverse')).toBe('receive');
    expect(documentStockAction('sales', 'CREDIT_NOTE', 'post')).toBe('receive');
    expect(documentStockAction('sales', 'CREDIT_NOTE', 'reverse')).toBe('issue');
    expect(documentStockAction('purchases', 'INVOICE', 'post')).toBe('receive');
    expect(documentStockAction('purchases', 'INVOICE', 'reverse')).toBe('issue');
    expect(documentStockAction('purchases', 'DEBIT_NOTE', 'post')).toBe('issue');
    expect(documentStockAction('purchases', 'DEBIT_NOTE', 'reverse')).toBe('receive');
  });

  const doc = (warehouseId: string | null, itemId: string | null = 'item') => ({ branchId: 'b1', warehouseId, documentType: 'INVOICE', lines: [{ itemId }] });

  it('refuses posting a sale from a warehouse the user cannot issue from', async () => {
    const user = { userId: 'u', warehouseAccess: [grant('wh-a', { canIssue: true })] };
    await expect(service(doc('wh-b')).assertDocumentAccess(user, 'sales', 'c', 'id', 'post')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service(doc('wh-a')).assertDocumentAccess(user, 'sales', 'c', 'id', 'post')).resolves.toBeUndefined();
  });

  it('refuses receiving a purchase where the user may only issue', async () => {
    const user = { userId: 'u', warehouseAccess: [grant('wh-a', { canIssue: true })] };
    await expect(service(doc('wh-a')).assertDocumentAccess(user, 'purchases', 'c', 'id', 'post')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('checks the branch default when the document names no warehouse', async () => {
    const user = { userId: 'u', warehouseAccess: [grant('wh-a', { canIssue: true })] };
    await expect(service(doc(null), 'wh-default').assertDocumentAccess(user, 'sales', 'c', 'id', 'post')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service(doc(null), 'wh-a').assertDocumentAccess(user, 'sales', 'c', 'id', 'post')).resolves.toBeUndefined();
  });

  it('leaves unrestricted users, super admins and service-only documents alone', async () => {
    await expect(service(doc('wh-b')).assertDocumentAccess({ userId: 'u', warehouseAccess: [] }, 'sales', 'c', 'id', 'post')).resolves.toBeUndefined();
    await expect(service(doc('wh-b')).assertDocumentAccess({ userId: 'u', isSuperAdmin: true, warehouseAccess: [grant('wh-a')] }, 'sales', 'c', 'id', 'post')).resolves.toBeUndefined();
    const restricted = { userId: 'u', warehouseAccess: [grant('wh-a', { canIssue: true })] };
    await expect(service(doc('wh-b', null)).assertDocumentAccess(restricted, 'sales', 'c', 'id', 'post')).resolves.toBeUndefined();
  });

  it('checks a new or edited document by the warehouse it names', async () => {
    const user = { userId: 'u', warehouseAccess: [grant('wh-a', { canIssue: true })] };
    await expect(service(null).assertAccessForNewDocument(user, 'c', 'b1', 'wh-b', 'issue')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service(null).assertAccessForNewDocument(user, 'c', 'b1', 'wh-a', 'issue')).resolves.toBeUndefined();
  });
});
