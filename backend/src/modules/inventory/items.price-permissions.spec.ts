import 'reflect-metadata';

import { ForbiddenException } from '@nestjs/common';
import { PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import { ItemsController } from './items.controller';

describe('item price read and write permissions', () => {
  const user = (permissions: string[]) => ({
    userId: 'user-1',
    username: 'operator',
    companyId: 'company-1',
    branchId: 'branch-1',
    isSuperAdmin: false,
    permissions,
  });

  it('allows an inventory operator to create an item without catalogue prices', async () => {
    const service = { create: jest.fn().mockResolvedValue({ id: 'item-1', code: 'ITEM-1' }) };
    const controller = new ItemsController(service as never, {} as never, {} as never);
    await expect(controller.create(user(['inventory.items.create']) as never, {
      code: 'ITEM-1', nameEn: 'Unpriced item',
    })).resolves.toEqual({ id: 'item-1', code: 'ITEM-1' });
    expect(service.create).toHaveBeenCalledTimes(1);
  });

  it('does not let ordinary item-edit permission write a selling price', () => {
    const controller = new ItemsController({ create: jest.fn() } as never, {} as never, {} as never);
    expect(() => controller.create(user(['inventory.items.create']) as never, {
      code: 'ITEM-2', salePrice: '5.00',
    })).toThrow(ForbiddenException);
  });

  it('does not let legacy cost-read permission write purchase prices', () => {
    const controller = new ItemsController({ create: jest.fn() } as never, {} as never, {} as never);
    expect(() => controller.create(user([
      'inventory.items.create', 'inventory.cost.read',
    ]) as never, { code: 'ITEM-3', purchasePrice: '4.00' })).toThrow(ForbiddenException);
  });

  it('keeps price entry separate from price visibility', async () => {
    const service = { create: jest.fn().mockResolvedValue({
      id: 'item-4', salePrice: '8.00', purchasePrice: '3.00',
    }) };
    const controller = new ItemsController(service as never, {} as never, {} as never);
    const result = await controller.create(user([
      'inventory.items.create',
      'inventory.items.saleprice.manage',
      'inventory.items.purchaseprice.manage',
    ]) as never, {
      code: 'ITEM-4', salePrice: '8.00', purchasePrice: '3.00',
    }) as Record<string, unknown>;
    expect(service.create).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ id: 'item-4' });
  });

  /// A bulk reprice moves every price in a scope, so it is guarded by the
  /// same permission that writing one selling price needs, and by nothing
  /// weaker: an operator who may only read the catalogue cannot preview a
  /// pass, and the preview and the write must not drift apart.
  it('guards both reprice routes with the selling-price permission', () => {
    const proto = ItemsController.prototype as never as Record<string, object>;
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.repricePreview)).toEqual([
      'inventory.items.saleprice.manage',
    ]);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.repriceApply)).toEqual([
      'inventory.items.saleprice.manage',
    ]);
  });

  /// `GET :id` would swallow `reprice/preview` if the literal route were
  /// declared after it, so the write and the preview must both be POST
  /// literals, never a sub-resource of an item id.
  it('keeps the reprice routes out of the item id path', () => {
    const proto = ItemsController.prototype as never as Record<string, object>;
    expect(Reflect.getMetadata('path', proto.repricePreview)).toBe('reprice/preview');
    expect(Reflect.getMetadata('method', proto.repricePreview)).toBe(1);
    expect(Reflect.getMetadata('path', proto.repriceApply)).toBe('reprice/apply');
    expect(Reflect.getMetadata('method', proto.repriceApply)).toBe(1);
  });
});
