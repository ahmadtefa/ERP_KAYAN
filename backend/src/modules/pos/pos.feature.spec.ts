
import { isPosEnabled, posModules } from './pos.feature';

describe('point of sale is an optional add-on', () => {
  it('is off unless the installation asks for it', () => {
    expect(isPosEnabled({})).toBe(false);
    expect(isPosEnabled({ POS_ENABLED: '' })).toBe(false);
    expect(isPosEnabled({ POS_ENABLED: 'false' })).toBe(false);
    expect(isPosEnabled({ POS_ENABLED: '1' })).toBe(false);
    expect(posModules({})).toEqual([]);
  });

  it('is loaded only for POS_ENABLED=true', () => {
    expect(isPosEnabled({ POS_ENABLED: 'true' })).toBe(true);
    expect(isPosEnabled({ POS_ENABLED: ' TRUE ' })).toBe(true);
    expect(posModules({ POS_ENABLED: 'true' })).toEqual([require('./pos.module').PosModule]);
  });

  it('leaves the application module list without the till by default', async () => {
    delete process.env.POS_ENABLED;
    jest.resetModules();
    const { AppModule } = await import('../../app.module');
    const imports = (Reflect.getMetadata('imports', AppModule) ?? []) as unknown[];
    const { PosModule: FreshPos } = await import('./pos.module');
    expect(imports).not.toContain(FreshPos);
    expect(imports.length).toBeGreaterThan(10);
  });
});
