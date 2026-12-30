import type { EditionMode } from './edition-mode';

/**
 * The edition this program is, when it is one edition and nothing else.
 *
 * The core is one program that can run any of its editions per company (see
 * `edition-mode.ts`). An edition program - «المروه للزراعة» - starts its server
 * with `KAYAN_EDITION=AGRICULTURE_ONLY`, and from then on the server answers
 * with that edition for every company, whatever the company row says, and the
 * company settings refuse to move a company off it. That is the whole
 * difference on the server side, so a fix to the core reaches every edition by
 * merging the core into it rather than by editing each copy.
 *
 * It is read from the environment and not compiled in on purpose: the same
 * code, the same tests and the same installer build the plain core and the farm
 * program, and the edition is the one thing the program's own launcher tells
 * its server. `null` is the plain core: the edition comes from the company's
 * own setting.
 */
const raw = String(process.env.KAYAN_EDITION ?? '').trim().toUpperCase();

export const BUILD_EDITION: EditionMode | null =
  raw === 'FULL' ||
  raw === 'WAREHOUSE_ONLY' ||
  raw === 'CONTRACTING_ONLY' ||
  raw === 'AGRICULTURE_ONLY'
    ? (raw as EditionMode)
    : null;
