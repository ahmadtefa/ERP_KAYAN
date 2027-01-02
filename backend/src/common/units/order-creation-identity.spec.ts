import { orderCreationIdentity, orderCreationIdentityOrMint } from './order-creation-identity';

describe('order creation retry identity', () => {
  it('keeps legacy requests optional but rejects invalid supplied keys', () => {
    expect(orderCreationIdentity({ lines: [] })).toBeNull();
    for (const idempotencyKey of [null, '', 'short', 'a'.repeat(129), 'unsafe spaces 0000']) {
      expect(() => orderCreationIdentity({ idempotencyKey })).toThrow();
    }
  });
  it('canonicalizes object keys but detects changed payload and line order', () => {
    const idempotencyKey = 'synthetic-order-create-001';
    const one = orderCreationIdentity({ idempotencyKey, party: 'p', lines: [{ quantity: '1', itemId: 'i' }] });
    const same = orderCreationIdentity({ lines: [{ itemId: 'i', quantity: '1' }], party: 'p', idempotencyKey });
    const changed = orderCreationIdentity({ idempotencyKey, party: 'p', lines: [{ quantity: '2', itemId: 'i' }] });
    expect(one).toEqual(same);
    expect(one?.hash).not.toEqual(changed?.hash);
    expect(orderCreationIdentity({ idempotencyKey, lines: [1, 2] })?.hash)
      .not.toEqual(orderCreationIdentity({ idempotencyKey, lines: [2, 1] })?.hash);
  });
});

describe('orderCreationIdentityOrMint', () => {
  it('keeps the key the caller sent', () => {
    const identity = orderCreationIdentityOrMint({ idempotencyKey: 'client-key-0123456789' });
    expect(identity.key).toBe('client-key-0123456789');
  });

  it('mints a key when an old client sends none, instead of refusing a field no screen has', () => {
    const identity = orderCreationIdentityOrMint({ orderId: 'o-1', note: 'x' });
    expect(identity.key).toMatch(/^[a-zA-Z0-9._:-]{16,128}$/);
    // Two calls mint different keys: nothing is silently deduplicated.
    expect(orderCreationIdentityOrMint({ orderId: 'o-1' }).key).not.toBe(identity.key);
  });
});
