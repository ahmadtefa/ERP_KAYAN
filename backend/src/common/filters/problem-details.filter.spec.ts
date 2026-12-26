import { Controller, Get, HttpException, HttpStatus, Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { ClosedDatabaseTransactionError } from '../prisma/transaction-lifetime';
import { ProblemDetailsFilter } from './problem-details.filter';

@Controller('synthetic-problem')
class SyntheticProblemController {
  @Get('internal') internal() {
    throw new HttpException({detail:'synthetic private detail',errors:{value:'synthetic private value'},
      code:'PRIVATE_CODE',license:{token:'synthetic private token'}},500);
  }
  @Get('maintenance') maintenance() {
    throw new HttpException({message:'Maintenance remains active',code:'MAINTENANCE'},503);
  }
}
@Module({controllers:[SyntheticProblemController]}) class SyntheticProblemModule {}

describe('ProblemDetailsFilter', () => {
  it('maps only the typed closed-transaction guard to a safe rolled-back 503', () => {
    const response={status:jest.fn().mockReturnThis(),json:jest.fn()};
    const host={switchToHttp:()=>({getResponse:()=>response})} as any;
    const filter=new ProblemDetailsFilter();filter.catch(new ClosedDatabaseTransactionError(),host);
    expect(response.status).toHaveBeenLastCalledWith(503);
    expect(response.json).toHaveBeenLastCalledWith(expect.objectContaining({code:'TRANSACTION_ROLLED_BACK',errorCode:'TRANSACTION_ROLLED_BACK'}));
    filter.catch(new Error('Database transaction is closed'),host);
    expect(response.status).toHaveBeenLastCalledWith(500);
    expect(response.json).toHaveBeenLastCalledWith(expect.objectContaining({detail:'Unexpected server error'}));
  });

  it('maps a transaction that waited too long (P2028, P2024) to a clear 503 that says nothing was saved', () => {
    for (const code of ['P2028', 'P2024']) {
      const response = { status: jest.fn().mockReturnThis(), json: jest.fn(), setHeader: jest.fn() };
      const host = { switchToHttp: () => ({ getResponse: () => response }) } as any;
      const error = new Prisma.PrismaClientKnownRequestError('Transaction API error: private text', { code, clientVersion: 'x' });
      new ProblemDetailsFilter().catch(error, host);
      expect(response.status).toHaveBeenLastCalledWith(503);
      expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '2');
      const body = response.json.mock.calls[0][0];
      expect(body.code).toBe('SERVER_BUSY');
      expect(body.detail).toContain('Nothing was saved');
      expect(JSON.stringify(body)).not.toContain('private text');
    }
    // other database errors stay the generic 500
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn(), setHeader: jest.fn() };
    const host = { switchToHttp: () => ({ getResponse: () => response }) } as any;
    new ProblemDetailsFilter().catch(new Prisma.PrismaClientKnownRequestError('x', { code: 'P2025', clientVersion: 'x' }), host);
    expect(response.status).toHaveBeenLastCalledWith(500);
  });

  it('tells the truth about a request that is too large: the real ceiling, not a logo image', () => {
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn(), setHeader: jest.fn() };
    const host = { switchToHttp: () => ({ getResponse: () => response }) } as any;
    new ProblemDetailsFilter().catch(
      new HttpException('File too large', HttpStatus.PAYLOAD_TOO_LARGE),
      host,
    );
    expect(response.status).toHaveBeenLastCalledWith(413);
    const body = response.json.mock.calls[0][0];
    expect(body.detail).toContain('2 GB');
    expect(body.detail).toContain('.kayanbackup');
    // The old sentence blamed a logo image, which is not what an oversized
    // company file is about.
    expect(body.detail).not.toContain('الشعار');
    expect(body.detail).not.toContain('logo');
  });

  it('keeps safe field and action details in the compatible error contract', () => {
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const host = { switchToHttp: () => ({ getResponse: () => response }) } as any;
    new ProblemDetailsFilter().catch(new HttpException({
      detail: 'Choose a warehouse', code: 'WAREHOUSE_REQUIRED',
      errors: { warehouseId: 'Choose a warehouse' }, userAction: 'Select a warehouse',
    }, 422), host);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      detail: 'Choose a warehouse', message: 'Choose a warehouse',
      code: 'WAREHOUSE_REQUIRED', errorCode: 'WAREHOUSE_REQUIRED',
      errors: { warehouseId: 'Choose a warehouse' },
      fieldErrors: { warehouseId: 'Choose a warehouse' },
      userAction: 'Select a warehouse',
    }));
  });
  it('preserves an explicit problem-details description', () => {
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response }),
    } as any;
    const filter = new ProblemDetailsFilter();

    filter.catch(
      new HttpException(
        {
          type: 'about:blank',
          title: 'TOO_MANY_REQUESTS',
          status: HttpStatus.TOO_MANY_REQUESTS,
          detail: 'Too many attempts. Try again shortly.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      ),
      host,
    );

    expect(response.status).toHaveBeenCalledWith(HttpStatus.TOO_MANY_REQUESTS);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: HttpStatus.TOO_MANY_REQUESTS,
        detail: 'Too many attempts. Try again shortly.',
      }),
    );
  });

  it('does not log an unexpected error message, stack or raw thrown object', () => {
    const response={status:jest.fn().mockReturnThis(),json:jest.fn()};
    const host={switchToHttp:()=>({getResponse:()=>response})} as any;
    const log=jest.spyOn(Logger.prototype,'error').mockImplementation(()=>undefined);
    try {
      const error=new TypeError('synthetic sensitive marker');
      error.stack='synthetic private stack';
      new ProblemDetailsFilter().catch(error,host);
      new ProblemDetailsFilter().catch({message:'synthetic object marker'},host);
      const database=new Prisma.PrismaClientKnownRequestError('synthetic database marker',{
        code:'P2025',clientVersion:'test',meta:{note:'synthetic private metadata'},
      });
      new ProblemDetailsFilter().catch(database,host);
      expect(log.mock.calls).toEqual([
        ['Unhandled server error (TypeError)'],
        ['Unhandled server error (unclassified)'],
        ['Unhandled server error (Prisma P2025)'],
      ]);
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/marker|stack|metadata/);
      expect(response.json.mock.calls.every(([body])=>body.detail==='Unexpected server error')).toBe(true);
    } finally {log.mockRestore();}
  });

  it('sanitizes explicit 500 HttpException bodies, even with trigger-like words', () => {
    const response={status:jest.fn().mockReturnThis(),json:jest.fn()};
    const host={switchToHttp:()=>({getResponse:()=>response})} as any;
    const log=jest.spyOn(Logger.prototype,'error').mockImplementation(()=>undefined);
    try {
      const body={detail:'Fiscal period is closed for company synthetic private detail',
        errors:{key:'synthetic private value'},code:'PRIVATE_CODE',license:{token:'synthetic private token'}};
      new ProblemDetailsFilter().catch(new HttpException(body,500),host);
      expect(response.status).toHaveBeenCalledWith(500);
      expect(response.json).toHaveBeenCalledWith({type:'about:blank',title:'INTERNAL_SERVER_ERROR',status:500,detail:'Unexpected server error',message:'Unexpected server error'});
      expect(JSON.stringify(log.mock.calls)).not.toContain('synthetic private');
    } finally {log.mockRestore();}
  });

  it('sanitizes an explicit 500 over real HTTP without changing safe 503 behavior', async () => {
    const app=await NestFactory.create(SyntheticProblemModule,{logger:false});
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.listen(0,'127.0.0.1');
    const port=(app.getHttpServer().address() as {port:number}).port;
    try {
      const response=await fetch(`http://127.0.0.1:${port}/synthetic-problem/internal`);
      expect(response.status).toBe(500);
      const text=await response.text();
      expect(text).not.toContain('synthetic private');
      expect(text).not.toContain('PRIVATE_CODE');
      expect(JSON.parse(text).detail).toBe('Unexpected server error');
      const maintenance=await fetch(`http://127.0.0.1:${port}/synthetic-problem/maintenance`);
      expect(maintenance.status).toBe(503);
      expect(await maintenance.json()).toMatchObject({detail:'Maintenance remains active',code:'MAINTENANCE'});
    } finally {await app.close();}
  });

  it('maps Prisma unique violations to HTTP 409 without leaking database details', () => {
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response }),
    } as any;
    const error = new Prisma.PrismaClientKnownRequestError('duplicate', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target: ['Company_one_active_company_idx'] },
    });

    new ProblemDetailsFilter().catch(error, host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(response.json).toHaveBeenCalledWith({
      type: 'about:blank',
      title: 'CONFLICT',
      status: HttpStatus.CONFLICT,
      detail: 'A record with the same unique value already exists',
      message: 'A record with the same unique value already exists',
    });
    expect(response.json.mock.calls[0][0].detail).not.toContain(
      'Company_one_active_company_idx',
    );
  });

  it('turns the closed-period database backstop into a readable 400', () => {
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response }),
    } as any;
    // The shape Prisma gives a trigger raise: an unknown request error whose
    // message carries the function's own words (and the company id, which
    // must not be echoed back).
    const error = new Prisma.PrismaClientUnknownRequestError(
      'Raw query failed. Code: `23514`. Message: `Fiscal period is closed ' +
        'for company 8b0e2c1c-0000-4000-8000-000000000000 on 2024-06-01`',
      { clientVersion: 'test' },
    );

    new ProblemDetailsFilter().catch(error, host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    const body = response.json.mock.calls[0][0];
    expect(body.status).toBe(HttpStatus.BAD_REQUEST);
    expect(body.detail).toContain('fiscal period');
    expect(body.detail).not.toContain('8b0e2c1c');
    expect(body.detail).not.toContain('23514');
  });

  it('turns the non-negative balance backstop into a readable 400 with the warehouse code', () => {
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response }),
    } as any;
    const error = new Prisma.PrismaClientUnknownRequestError(
      'Raw query failed. Code: `23514`. Message: `new row for relation ' +
        '"warehouse_stock_balances" violates check constraint ' +
        '"warehouse_stock_balances_quantity_nonnegative"`',
      { clientVersion: 'test' },
    );

    new ProblemDetailsFilter().catch(error, host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    const body = response.json.mock.calls[0][0];
    expect(body.status).toBe(HttpStatus.BAD_REQUEST);
    expect(body.code).toBe('STOCK_SHORT_IN_WAREHOUSE');
    expect(body.detail).toContain('below zero');
    expect(body.detail).not.toContain('23514');
    expect(body.detail).not.toContain('warehouse_stock_balances_quantity_nonnegative');
  });

  it('turns the voucher-claim database backstop into a readable 409', () => {
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response }),
    } as any;
    const error = new Prisma.PrismaClientUnknownRequestError(
      'Raw query failed. Code: `23P01`. Message: `cash voucher PV-0042 is already ' +
        'matched to reconciliation 8b0e2c1c-0000-4000-8000-000000000000`',
      { clientVersion: 'test' },
    );

    new ProblemDetailsFilter().catch(error, host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    const body = response.json.mock.calls[0][0];
    expect(body.status).toBe(HttpStatus.CONFLICT);
    expect(body.detail).toContain('already matched');
    expect(body.detail).not.toContain('8b0e2c1c');
    expect(body.detail).not.toContain('23P01');
  });

  it('turns a raw deadlock into a coded 409 that asks for a retry', () => {
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      setHeader: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response }),
    } as any;
    const error = new Prisma.PrismaClientUnknownRequestError(
      'Raw query failed. Code: `40P01`. Message: `deadlock detected`',
      { clientVersion: 'test' },
    );

    new ProblemDetailsFilter().catch(error, host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '2');
    const body = response.json.mock.calls[0][0];
    expect(body.status).toBe(HttpStatus.CONFLICT);
    expect(body.code).toBe('CONCURRENT_UPDATE_RETRY');
    expect(body.detail).not.toContain('40P01');
    expect(body.detail).not.toContain('deadlock');
  });

  it('turns Prisma P2034 into the same coded 409', () => {
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      setHeader: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response }),
    } as any;
    const error = new Prisma.PrismaClientKnownRequestError(
      'Transaction failed due to a write conflict or a deadlock. Please retry your transaction.',
      { code: 'P2034', clientVersion: 'test' },
    );

    new ProblemDetailsFilter().catch(error, host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    const body = response.json.mock.calls[0][0];
    expect(body.status).toBe(HttpStatus.CONFLICT);
    expect(body.code).toBe('CONCURRENT_UPDATE_RETRY');
  });
});

describe('sanitizeMessageParams', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { sanitizeMessageParams } = require('./problem-details.filter');

  it('keeps short plain values under plain names and drops the rest', () => {
    expect(
      sanitizeMessageParams({ line: 3, unit: 'Box', 'bad name': 'x', long: 'y'.repeat(81), obj: {}, empty: '  ' }),
    ).toEqual({ line: '3', unit: 'Box' });
  });

  it('allows at most eight values and ignores non-objects', () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 12; i += 1) many[`k${i}`] = 'v';
    expect(Object.keys(sanitizeMessageParams(many)!)).toHaveLength(8);
    expect(sanitizeMessageParams('x')).toBeUndefined();
    expect(sanitizeMessageParams(['a'])).toBeUndefined();
    expect(sanitizeMessageParams({})).toBeUndefined();
  });

  it('removes control characters from a value', () => {
    expect(sanitizeMessageParams({ label: 'a\nb\u0000c' })).toEqual({ label: 'a b c' });
  });
});
