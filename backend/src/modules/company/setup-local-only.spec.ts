import { ForbiddenException } from '@nestjs/common';
import { assertMaySetUp } from './setup.controller';

describe('first setup is not open to the whole network', () => {
  const req = (ip: string, token?: string) =>
    ({ ip, socket: { remoteAddress: ip }, headers: token ? { 'x-setup-token': token } : {} }) as never;
  it('accepts the server computer itself', () => {
    expect(() => assertMaySetUp(req('127.0.0.1'), {})).not.toThrow();
    expect(() => assertMaySetUp(req('::1'), {})).not.toThrow();
  });
  it('refuses another computer, even with a forwarded-looking header', () => {
    expect(() => assertMaySetUp(req('192.168.1.20'), {})).toThrow(ForbiddenException);
  });

  it('does not believe an address that a forwarding header supplied', () => {
    // A reverse proxy on this machine makes every caller's TCP peer loopback.
    // Trusting req.ip here would let anyone on the internet claim to be the server.
    const throughProxy = { ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '127.0.0.1' } } as never;
    expect(() => assertMaySetUp(throughProxy, {})).toThrow(ForbiddenException);
    const realForwarded = { ip: '203.0.113.9', socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '203.0.113.9' } } as never;
    expect(() => assertMaySetUp(realForwarded, {})).toThrow(ForbiddenException);
    // The installer secret is what a proxied first setup uses instead.
    const env = { KAYAN_SETUP_TOKEN: 'a-long-installer-secret-123' };
    const withSecret = { ip: '203.0.113.9', socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '203.0.113.9', 'x-setup-token': 'a-long-installer-secret-123' } } as never;
    expect(() => assertMaySetUp(withSecret, env)).not.toThrow();
  });
  it('accepts another computer only with the installer secret, and only a long one', () => {
    const env = { KAYAN_SETUP_TOKEN: 'a-long-installer-secret-123' };
    expect(() => assertMaySetUp(req('192.168.1.20', 'a-long-installer-secret-123'), env)).not.toThrow();
    expect(() => assertMaySetUp(req('192.168.1.20', 'wrong-secret-of-same-len!!'), env)).toThrow(ForbiddenException);
    expect(() => assertMaySetUp(req('192.168.1.20', 'short'), { KAYAN_SETUP_TOKEN: 'short' })).toThrow(ForbiddenException);
  });
  it('can be opened on purpose for a container or test rig', () => {
    expect(() => assertMaySetUp(req('172.17.0.1'), { KAYAN_ALLOW_REMOTE_SETUP: 'true' })).not.toThrow();
  });
});
