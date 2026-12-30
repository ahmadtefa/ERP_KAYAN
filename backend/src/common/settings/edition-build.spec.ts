const original = process.env.KAYAN_EDITION;

afterEach(() => {
  if (original === undefined) delete process.env.KAYAN_EDITION;
  else process.env.KAYAN_EDITION = original;
  jest.resetModules();
});

async function editionWith(value: string | undefined) {
  if (value === undefined) delete process.env.KAYAN_EDITION;
  else process.env.KAYAN_EDITION = value;
  jest.resetModules();
  const module = await import('./edition-build');
  return module.BUILD_EDITION;
}

describe('the edition a program is, when it is one edition', () => {
  it('is the plain core when the launcher says nothing', async () => {
    await expect(editionWith(undefined)).resolves.toBeNull();
  });

  it('is the farm when its own launcher starts the server with the farm edition', async () => {
    await expect(editionWith('AGRICULTURE_ONLY')).resolves.toBe('AGRICULTURE_ONLY');
  });

  it('reads the word the same way whatever its case or padding', async () => {
    await expect(editionWith('  agriculture_only  ')).resolves.toBe('AGRICULTURE_ONLY');
  });

  it('ignores a value it does not know instead of guessing an edition', async () => {
    await expect(editionWith('SOMETHING_ELSE')).resolves.toBeNull();
  });
});
