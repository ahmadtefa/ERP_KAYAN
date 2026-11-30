import { WarehouseService } from './warehouse.service';

describe('warehouse chosen for a document that names none', () => {
  const service = new WarehouseService({} as never, {} as never);

  it('skips an inactive warehouse and takes an active one', async () => {
    const findFirst = jest.fn().mockResolvedValue({ id: 'w-active' });
    const id = await service.resolve({ warehouse: { findFirst } } as never, 'c', 'b', null);
    expect(id).toBe('w-active');
    expect(findFirst.mock.calls[0][0].where).toMatchObject({ isActive: true });
  });

  it('refuses when the branch only has inactive warehouses instead of putting goods into one', async () => {
    const findFirst = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ code: 'OLD' });
    await expect(service.resolve({ warehouse: { findFirst } } as never, 'c', 'b', null)).rejects.toMatchObject({
      response: { code: 'WAREHOUSE_DOC_INACTIVE', params: { code: 'OLD' } },
    });
  });
});
