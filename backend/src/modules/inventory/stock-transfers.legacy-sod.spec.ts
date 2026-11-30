import { StockTransfersService } from './stock-transfers.service';

/// The default (legacy) transfer chain honours the company's segregationOfDuties
/// setting exactly the way vouchers, write-offs and count approvals do. With the
/// setting off - the default - a one-person company submits, reviews and approves
/// its own transfer; with it on, the three acts need different people. A company
/// with a configured approval chain keeps its chain either way.
function build(segregationOfDuties: boolean | undefined, row: Record<string, unknown>) {
  const settings =
    segregationOfDuties === undefined
      ? undefined
      : { get: jest.fn(async () => ({ segregationOfDuties })) };
  const service = new StockTransfersService(
    {} as never,
    {} as never,
    { record: jest.fn(async () => undefined) } as never,
    {} as never,
    {} as never,
    settings as never,
  );
  jest.spyOn(service, 'findOne').mockResolvedValue(row as never);
  jest.spyOn(service as never, 'chainFor').mockResolvedValue({ source: 'LEGACY' } as never);
  const transition = jest.spyOn(service as never, 'transition').mockResolvedValue({ id: 't1' } as never);
  return { service, transition };
}

const draft = { id: 't1', status: 'DRAFT', createdBy: 'u1', reviewedBy: null };
const reviewed = { id: 't1', status: 'REVIEWED', createdBy: 'u1', reviewedBy: 'u2' };

describe('the default transfer chain and segregation of duties', () => {
  it('lets the requester submit and approve their own transfer when the setting is off', async () => {
    const { service, transition } = build(false, draft);
    await expect(service.submit('c1', 'u1', 't1', 'k')).resolves.toMatchObject({ id: 't1' });
    expect(transition).toHaveBeenCalledWith('c1', 'u1', 't1', 'k', ['DRAFT'], 'REVIEWED', expect.objectContaining({ reviewedBy: 'u1' }));

    const approved = build(false, { ...reviewed, reviewedBy: 'u1' });
    await expect(approved.service.approve('c1', 'u1', 't1', 'k')).resolves.toMatchObject({ id: 't1' });
    expect(approved.transition).toHaveBeenCalledWith('c1', 'u1', 't1', 'k', ['REVIEWED'], 'APPROVED', expect.objectContaining({ approvedBy: 'u1' }));
  });

  it('keeps the three-way split when the setting is on', async () => {
    const own = build(true, draft);
    await expect(own.service.submit('c1', 'u1', 't1', 'k')).rejects.toMatchObject({ response: { code: 'STOCKXFER_OWN_REVIEW' } });
    expect(own.transition).not.toHaveBeenCalled();

    const ownApprove = build(true, reviewed);
    await expect(ownApprove.service.approve('c1', 'u1', 't1', 'k')).rejects.toMatchObject({ response: { code: 'STOCKXFER_OWN_APPROVE' } });

    const reviewerApprove = build(true, reviewed);
    await expect(reviewerApprove.service.approve('c1', 'u2', 't1', 'k')).rejects.toMatchObject({ response: { code: 'STOCKXFER_REVIEWER_APPROVE' } });

    const third = build(true, reviewed);
    await expect(third.service.approve('c1', 'u3', 't1', 'k')).resolves.toMatchObject({ id: 't1' });
  });

  it('treats a missing settings service as segregated, the old behaviour', async () => {
    const { service } = build(undefined, draft);
    await expect(service.submit('c1', 'u1', 't1', 'k')).rejects.toMatchObject({ response: { code: 'STOCKXFER_OWN_REVIEW' } });
  });
});
