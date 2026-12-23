import { activation, harness } from './licensing.harness';

describe('one licence per company', () => {
  /**
   * A second company's row that no vendor key ever proved is refused before its dates are
   * even read: the answer is INVALID_STATUS rather than EXPIRED, because "expired" would be a
   * verdict on a term nobody signed. It still stops only its own company.
   */
  it('an unproven licence stops its own company and leaves the others working', async () => {
    const h = harness({ clockIso: '2026-05-01T09:00:00.000Z' });
    try {
      await activation(h);
      // The first activation belongs to company one; company two holds its own,
      // which ran out a month ago.
      h.db.installations[0].companyId = 'company-1';
      h.db.installations.push({
        ...h.db.installations[0],
        licenseId: 'lic_company-two',
        companyId: 'company-2',
        startsAt: new Date('2026-03-01T00:00:00.000Z'),
        expiresAt: new Date('2026-04-01T00:00:00.000Z'),
      });

      const one = await h.service.status({ companyId: 'company-1', fresh: true });
      const two = await h.service.status({ companyId: 'company-2', fresh: true });

      expect(one.state).toBe('ACTIVE');
      expect(one.blocked).toBe(false);
      expect(two.state).toBe('INVALID_STATUS');
      expect(two.blocked).toBe(true);
      // The installation's own verdict still follows its first licence.
      expect((await h.service.status({ fresh: true })).state).toBe('ACTIVE');
    } finally {
      h.dispose();
    }
  });

  it('a company without a licence of its own is governed by the installation licence', async () => {
    const h = harness({ clockIso: '2026-05-01T09:00:00.000Z' });
    try {
      await activation(h);
      h.db.installations[0].companyId = 'company-1';
      const other = await h.service.status({ companyId: 'company-9', fresh: true });
      expect(other.state).toBe('ACTIVE');
      expect(other.blocked).toBe(false);
    } finally {
      h.dispose();
    }
  });
});
