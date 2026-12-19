/**
 * The day an accounting scenario books "today" on.
 *
 * A scenario that reads the real clock changes its numbers when the run
 * crosses midnight or a month end: the reversal is dated the day it is made,
 * and a trial balance read up to "today" then includes a different set of
 * rows. The same code then fails at 00:05 and passes at 23:55.
 *
 * So the day is a value the scenario is told, not one it reads:
 * KAYAN_SCENARIO_TODAY when it is set, and a fixed day otherwise.
 *
 * A fixed day of our own choosing is not safe yet: the scenarios' own numbers
 * depend on where the day falls (which invoices sit inside the customer's
 * credit window, which documents a period holds), so pinning it to a day other
 * than the run's day changed their arithmetic and they refused documents for
 * credit and stock reasons that had nothing to do with the code under test.
 * Until those windows take their edges from the same day, the day is the run's
 * own, read once, and KAYAN_SCENARIO_TODAY lets a run choose another on
 * purpose.
 */
function readClockDay() {
  return new Date().toISOString().slice(0, 10);
}

export const SCENARIO_TODAY = process.env.KAYAN_SCENARIO_TODAY?.trim() || readClockDay();

/** The scenario's "today", always the same string for the same input. */
export function scenarioToday() {
  return SCENARIO_TODAY;
}
