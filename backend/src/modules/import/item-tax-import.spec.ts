import { Prisma } from '@prisma/client';
import { ImportService } from './import.service';

const company = 'company', user = 'user';
function fixture() {
  const updates = jest.fn(async (_args: {data: Record<string, unknown>}) => ({count:1}));
  const creates = jest.fn(async (_args: {data: Record<string, unknown>}) => ({ id: 'new-item', unit: 'piece' }));
  // A created item also gets its factor-1 base-unit row, so the double has to
  // carry the table the item path writes.
  const unitCreates = jest.fn(async (_args: {data: Record<string, unknown>}) => ({}));
  // The update path reads the record before writing it (history check, audit
  // trail), so the double carries the item it is updating and the tables the
  // history check asks about.
  const current:Record<string,unknown> = {id:'i1',code:'I1',nameEn:'A',nameAr:'أ',unit:'piece',salePrice:null,taxRate:null,isStockTracked:true,notes:null};
  const tx = {item:{updateMany:updates,update:updates,create:creates,
      findFirst:jest.fn(async () => current)},
    itemUnit:{create:unitCreates,updateMany:jest.fn(async () => ({count:1}))},
    stockMovement:{count:jest.fn(async () => 0)},
    stockBalance:{findFirst:jest.fn(async () => null)},
    stockDocumentLine:{count:jest.fn(async () => 0)},
    salesInvoiceLine:{count:jest.fn(async () => 0)},
    purchaseInvoiceLine:{count:jest.fn(async () => 0)},
    stockTransferLine:{count:jest.fn(async () => 0)},
    stockTakeLine:{count:jest.fn(async () => 0)},
    openingBalanceLine:{count:jest.fn(async () => 0)},
    quotationLine:{count:jest.fn(async () => 0)},
    salesOrderLine:{count:jest.fn(async () => 0)},
    purchaseOrderLine:{count:jest.fn(async () => 0)},
    itemBatch:{count:jest.fn(async () => 0)}};
  const prisma = {item:{findMany:jest.fn(async () => [{id:'i1',code:'I1'},{id:'i2',code:'I2'}])},
    itemCategory:{findMany:jest.fn(async () => [])},
    $transaction:jest.fn(async (fn:(arg:typeof tx)=>unknown) => fn(tx))};
  const service = new ImportService(prisma as never,{record:jest.fn(),recordRequired:jest.fn()} as never,{} as never);
  const run = (csv:string, options:Record<string,unknown>) => service.run('items',company,user,
    {originalname:'items.csv',buffer:Buffer.from(csv)}, {dryRun:false,mode:'upsert',...options} as never);
  return {run,updates,creates,prisma};
}
describe('item tax spreadsheet safety',()=>{
  it('keeps a missing column, and leaves a blank cell alone unless the owner asks to clear it',async()=>{
    const f=fixture();
    await f.run('Code,Name (English),Name (Arabic)\nI1,A,أ\n',{});
    expect(f.updates.mock.calls[0][0].data).not.toHaveProperty('taxRate');
    // A blank cell means "leave the rate that is there". A file exported and
    // re-imported used to zero every rate it did not carry.
    const kept=await f.run('Code,Name (English),Name (Arabic),Tax rate %\nI1,A,أ,  \n',{});
    expect(f.updates.mock.calls[1][0].data).not.toHaveProperty('taxRate');
    expect(kept.clearedBlankTaxRates).toBe(0);
    // Asking for it explicitly still writes the zero, and says how many it cleared.
    const cleared=await f.run('Code,Name (English),Name (Arabic),Tax rate %\nI1,A,أ,  \n',{clearBlankTaxRates:true});
    expect(String(f.updates.mock.calls[2][0].data.taxRate)).toBe('0');
    expect(cleared.clearedBlankTaxRates).toBe(1);
  });
  it('reports blank cells converted to zero and supports explicit preservation',async()=>{
    const f=fixture();
    const report=await f.run('Code,Name (English),Name (Arabic),Tax rate %\nI1,A,أ,  \nI2,B,ب,0\n',{clearBlankTaxRates:true});
    expect(report.errors).toEqual([]);
    expect(report.clearedBlankTaxRates).toBe(1);
    expect((f.updates.mock.calls[0][0].data.taxRate as Prisma.Decimal).toString()).toBe('0');
    expect((f.updates.mock.calls[1][0].data.taxRate as Prisma.Decimal).toString()).toBe('0');
    const omitted=await f.run('Code,Name (English),Name (Arabic)\nI1,A,أ\n',{clearBlankTaxRates:true});
    expect(omitted.clearedBlankTaxRates).toBe(0);
    expect(f.updates.mock.calls[2][0].data).not.toHaveProperty('taxRate');
    await f.run('Code,Name (English),Tax rate %\nI1,A,\n',{clearBlankTaxRates:false});
    expect(f.updates.mock.calls[3][0].data).not.toHaveProperty('taxRate');
    expect(f.updates.mock.calls[3][0].data).not.toHaveProperty('nameAr');
  });
  it('rejects ambiguous multiple tax columns rather than overwriting one value',async()=>{
    const f=fixture();
    await expect(f.run('Code,Name (English),Name (Arabic),Tax rate %,VAT\nI1,A,أ,14,\n',{clearBlankTaxRates:true}))
      .rejects.toThrow(/multiple tax/i);
    expect(f.updates).not.toHaveBeenCalled();
  });
  it('rejects tax below zero or above 100 without writing any rows',async()=>{
    const f=fixture();
    const report=await f.run('Code,Name (English),Name (Arabic),Tax rate %\nI1,A,أ,-1\nI2,B,ب,101\n',{});
    expect(report.errors).toHaveLength(2);
    expect(f.updates).not.toHaveBeenCalled();
  });
  it('rejects a yes/no cell it cannot read instead of treating it as yes', async () => {
    const f = fixture();
    const report = await f.run('Code,Name (English),Name (Arabic),Tracked in stock\nI1,A,أ,yess\nI2,B,ب,لا\n', {});
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]).toMatchObject({ row: 2, column: 'Tracked in stock' });
    expect(report.errors[0].message).toContain('نعم أو لا');
    expect(f.updates).not.toHaveBeenCalled();
  });

  it('a new item with a blank or missing tax cell gets no rate of its own, so the company default applies; an explicit 0 stays 0',async()=>{
    const f=fixture();
    await f.run('code,name,tax\nN1,New one,\nN2,New two,0\nN3,New three,14\n',{});
    const rates=f.creates.mock.calls.map((c)=>c[0].data.taxRate);
    expect(rates[0]).toBeNull();
    expect(String(rates[1])).toBe('0');
    expect(String(rates[2])).toBe('14');
    const g=fixture();
    await g.run('code,name\nN4,New four\n',{});
    expect(g.creates.mock.calls[0][0].data.taxRate).toBeNull();
  });
});
