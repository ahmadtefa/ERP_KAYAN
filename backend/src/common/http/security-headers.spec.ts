import { securityHeaders } from './security-headers';

describe('securityHeaders', () => {
  it('sets nosniff and no-referrer, then continues', () => {
    const headers: Record<string, string> = {};
    const next = jest.fn();
    securityHeaders()({}, { setHeader: (n, v) => { headers[n] = v; } }, next);
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Referrer-Policy']).toBe('no-referrer');
    expect(next).toHaveBeenCalledTimes(1);
  });
});
