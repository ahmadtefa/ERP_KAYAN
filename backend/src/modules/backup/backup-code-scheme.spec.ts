import { restoredCodeScheme } from './backup.service';

const acct = (id: string, code: string, parentId: string | null, isPostable: boolean) => ({ id, code, parentId, isPostable, deletedAt: null });
const goodChart = [
  acct('a', '01', null, false),
  acct('b', '0101', 'a', false),
  acct('c', '010101', 'b', false),
  acct('d', '01010101', 'c', true),
];

describe('restored account code scheme', () => {
  it('takes EIGHT_DIGIT only when the whole chart obeys the 2/4/6/8 rule', () => {
    expect(restoredCodeScheme('EIGHT_DIGIT', goodChart)).toEqual({ accountCodeScheme: 'EIGHT_DIGIT' });
  });
  it('keeps the company as it is when a code has the wrong length', () => {
    expect(restoredCodeScheme('EIGHT_DIGIT', [...goodChart, acct('e', '1101', null, true)])).toEqual({});
  });
  it('keeps the company as it is when a short account can take entries', () => {
    expect(restoredCodeScheme('EIGHT_DIGIT', [acct('a', '01', null, true)])).toEqual({});
  });
  it('keeps the company as it is when a parent is missing from the file', () => {
    expect(restoredCodeScheme('EIGHT_DIGIT', [acct('d', '01010101', 'zz', true)])).toEqual({});
  });
  it('keeps the company as it is when the chart is empty', () => {
    expect(restoredCodeScheme('EIGHT_DIGIT', [])).toEqual({});
  });
  it('sets LEGACY when the file says so, and changes nothing when it says nothing', () => {
    expect(restoredCodeScheme('LEGACY', [acct('a', '1', null, false)])).toEqual({ accountCodeScheme: 'LEGACY' });
    expect(restoredCodeScheme(undefined, goodChart)).toEqual({});
  });
});
