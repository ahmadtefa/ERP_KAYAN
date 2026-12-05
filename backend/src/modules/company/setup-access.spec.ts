import { assertMayRunSetup, mayRunSetup } from './setup-access';

const local = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };

describe('who may run first-time setup', () => {
  it('lets the server itself run it', () => {
    expect(mayRunSetup(local, undefined)).toBe(true);
    expect(mayRunSetup({ socket: { remoteAddress: '::1' }, headers: {} }, '')).toBe(true);
  });

  it('refuses another machine', () => {
    const remote = { socket: { remoteAddress: '203.0.113.5' }, headers: {} };
    expect(mayRunSetup(remote, undefined)).toBe(false);
    expect(() => assertMayRunSetup(remote, undefined)).toThrow();
  });

  it('refuses a proxied caller even though the proxy is local', () => {
    const proxied = { ...local, headers: { 'x-forwarded-for': '203.0.113.5' } };
    expect(mayRunSetup(proxied, undefined)).toBe(false);
  });

  it('accepts a remote caller with the right token and no other', () => {
    const remote = (token?: string) => ({
      socket: { remoteAddress: '203.0.113.5' },
      headers: token ? { 'x-setup-token': token } : {},
    });
    expect(mayRunSetup(remote('s3cret-value'), 's3cret-value')).toBe(true);
    expect(mayRunSetup(remote('wrong-value!'), 's3cret-value')).toBe(false);
    expect(mayRunSetup(remote('s3cret'), 's3cret-value')).toBe(false);
    expect(mayRunSetup(remote(), 's3cret-value')).toBe(false);
  });

  it('does not let a token be guessed by leaving it unset', () => {
    const remote = { socket: { remoteAddress: '203.0.113.5' }, headers: { 'x-setup-token': '' } };
    expect(mayRunSetup(remote, undefined)).toBe(false);
  });
});
