import { isPosEnabled, posModules } from './pos.feature';

describe('point of sale is on unless the installation turns it off', () => {
  it('is on when nothing says otherwise', () => {
    expect(isPosEnabled({})).toBe(true);
    expect(isPosEnabled({ POS_ENABLED: '' })).toBe(true);
    expect(isPosEnabled({ POS_ENABLED: 'true' })).toBe(true);
    expect(isPosEnabled({ POS_ENABLED: ' TRUE ' })).toBe(true);
    expect(posModules({})).toEqual([require('./pos.module').PosModule]);
  });

  it('is off only when the installation asks for it', () => {
    for (const off of ['false', ' FALSE ', '0', 'off', 'no']) {
      expect(isPosEnabled({ POS_ENABLED: off })).toBe(false);
      expect(posModules({ POS_ENABLED: off })).toEqual([]);
    }
  });

  it('registers the till in the application module list by default', async () => {
    delete process.env.POS_ENABLED;
    jest.resetModules();
    const { AppModule } = await import('../../app.module');
    const imports = (Reflect.getMetadata('imports', AppModule) ?? []) as unknown[];
    const { PosModule: FreshPos } = await import('./pos.module');
    expect(imports).toContain(FreshPos);
    expect(imports.length).toBeGreaterThan(10);
  });

  it('leaves the till out of the module list when POS_ENABLED=false', async () => {
    process.env.POS_ENABLED = 'false';
    jest.resetModules();
    const { AppModule } = await import('../../app.module');
    const imports = (Reflect.getMetadata('imports', AppModule) ?? []) as unknown[];
    const { PosModule: FreshPos } = await import('./pos.module');
    expect(imports).not.toContain(FreshPos);
    delete process.env.POS_ENABLED;
  });
});
