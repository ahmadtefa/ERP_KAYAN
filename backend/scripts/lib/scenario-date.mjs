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
 */
export const SCENARIO_TODAY = process.env.KAYAN_SCENARIO_TODAY?.trim() || '2026-12-31';

/** The scenario's "today", always the same string for the same input. */
export function scenarioToday() {
  return SCENARIO_TODAY;
}
