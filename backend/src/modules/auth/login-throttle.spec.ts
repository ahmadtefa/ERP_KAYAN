import { LoginThrottle } from './login-throttle';

describe('LoginThrottle', () => {
  it('blocks an address after too many failures, then lets it back in', () => {
    const t = new LoginThrottle(3, 1000);
    for (let i = 0; i < 3; i++) t.recordFailure('1.2.3.4', 0);
    expect(t.isBlocked('1.2.3.4', 500)).toBe(true);
    expect(t.isBlocked('5.6.7.8', 500)).toBe(false);
    expect(t.isBlocked('1.2.3.4', 1500)).toBe(false);
  });

  it('forgets an address after a good sign-in', () => {
    const t = new LoginThrottle(2, 1000);
    t.recordFailure('a', 0);
    t.recordFailure('a', 0);
    t.clear('a');
    expect(t.isBlocked('a', 1)).toBe(false);
  });
});
