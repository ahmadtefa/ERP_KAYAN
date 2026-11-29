import { ChequeAction, ChequeDirection, ChequeMoveError, ChequeStatus, CHEQUE_STATUSES, isOpenCheque, nextChequeStatus } from './cheque-rules';

const ACTIONS: ChequeAction[] = ['deposit', 'collect', 'bounce', 'cancel', 'represent'];

describe('cheque life cycle', () => {
  it('a received cheque goes held, deposited, collected', () => {
    expect(nextChequeStatus('RECEIVED', 'HELD', 'deposit')).toBe('DEPOSITED');
    expect(nextChequeStatus('RECEIVED', 'DEPOSITED', 'collect')).toBe('COLLECTED');
  });
  it('a received cheque cannot be collected before it is deposited', () => {
    expect(() => nextChequeStatus('RECEIVED', 'HELD', 'collect')).toThrow(ChequeMoveError);
  });
  it('a bounced received cheque can be presented again or cancelled', () => {
    expect(nextChequeStatus('RECEIVED', 'BOUNCED', 'represent')).toBe('DEPOSITED');
    expect(nextChequeStatus('RECEIVED', 'BOUNCED', 'cancel')).toBe('CANCELLED');
  });
  it('an issued cheque is held, then cleared, with no deposit step', () => {
    expect(nextChequeStatus('ISSUED', 'HELD', 'collect')).toBe('COLLECTED');
    expect(() => nextChequeStatus('ISSUED', 'HELD', 'deposit')).toThrow(/cannot be deposited/);
    expect(nextChequeStatus('ISSUED', 'BOUNCED', 'represent')).toBe('HELD');
  });
  it('a received cheque can be returned by the bank after it was collected', () => {
    expect(nextChequeStatus('RECEIVED', 'COLLECTED', 'bounce')).toBe('BOUNCED');
    expect(() => nextChequeStatus('ISSUED', 'COLLECTED', 'bounce')).toThrow(ChequeMoveError);
  });
  it('a collected or cancelled cheque is final, in both directions, except a bank return of a received one', () => {
    for (const direction of ['RECEIVED', 'ISSUED'] as ChequeDirection[]) {
      for (const status of ['COLLECTED', 'CANCELLED'] as ChequeStatus[]) {
        for (const action of ACTIONS) {
          if (direction === 'RECEIVED' && status === 'COLLECTED' && action === 'bounce') continue;
          expect(() => nextChequeStatus(direction, status, action)).toThrow(ChequeMoveError);
        }
      }
    }
  });
  it('every move lands on a known status', () => {
    for (const direction of ['RECEIVED', 'ISSUED'] as ChequeDirection[]) {
      for (const status of CHEQUE_STATUSES) {
        for (const action of ACTIONS) {
          try {
            expect(CHEQUE_STATUSES).toContain(nextChequeStatus(direction, status, action));
          } catch (e) {
            expect(e).toBeInstanceOf(ChequeMoveError);
          }
        }
      }
    }
  });
  it('only held and deposited cheques are open', () => {
    expect(CHEQUE_STATUSES.filter(isOpenCheque)).toEqual(['HELD', 'DEPOSITED']);
  });
});
