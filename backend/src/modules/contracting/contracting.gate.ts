import { Injectable } from '@nestjs/common';

import { ContractingWipAccount } from './contracting-wip.service';

/**
 * The add-on is on in every build that carries it.
 *
 * There is no switch, no activation row and no key: the contracting module is
 * part of this build, and a build without it simply has no contracting at all.
 * Every route and every figure still asks this one function, so that decision
 * lives in a single place.
 */
export interface ContractingState {
  enabled: boolean;
  /// The «أعمال تحت التنفيذ» account this company's contracting posts to.
  wipAccountId: string;
}

@Injectable()
export class ContractingGate {
  constructor(private readonly wip: ContractingWipAccount) {}

  async stateOf(companyId: string): Promise<ContractingState> {
    return { enabled: true, wipAccountId: await this.wip.ensure(companyId, null) };
  }

  async require(companyId: string): Promise<ContractingState> {
    return this.stateOf(companyId);
  }
}
