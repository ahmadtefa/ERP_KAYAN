/**
 * The one day a scenario writes with, and the bounds it reads its windows with.
 *
 * A scenario dates the documents it creates and then reads reports between two
 * bounds. If those two come from different clocks they can land on different
 * days: a runner on UTC and a shop on UTC+2 disagree between local midnight and
 * 02:00, so an invoice dated "today" falls outside an as-of of "yesterday" and
 * the scenario fails at a time of night rather than for anything the program
 * did. The same split shows up against a credit window or a fiscal period: the
 * document is dated one day, the window closes on another.
 *
 * So a scenario asks the program for its own calendar day once, at the start,
 * and every date it writes and every bound it reads is derived from that one
 * answer. When the program cannot be asked, the run's own day is used - the
 * scenario still runs, and it says which day it used.
 */

/** A day as the program writes it: `yyyy-mm-dd`, no time and no zone. */
export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The run's own calendar day, in the zone the machine is set to.
 *
 * Not `toISOString()`: that is always UTC, so on a machine east of Greenwich it
 * is still yesterday for the first hours after local midnight.
 */
export function runDay(now = new Date()) {
  const year = now.getFullYear();
  const month = `${now.getMonth() + 1}`.padStart(2, '0');
  const day = `${now.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** The bounds a scenario reads, all derived from one day. */
export function dayBounds(day) {
  if (!DAY_PATTERN.test(String(day))) {
    throw new Error(`a scenario day must be yyyy-mm-dd, got ${JSON.stringify(day)}`);
  }
  const year = String(day).slice(0, 4);
  return {
    day,
    yearStart: `${year}-01-01`,
    // The bounds the reports take. Kept together so a caller cannot pass the
    // year start from one day and the as-of from another.
    from: `${year}-01-01`,
    to: day,
    asOf: day,
  };
}

/**
 * The day this scenario will use: the program's own when it answers with one,
 * the run's own otherwise.
 *
 * `ask` is a function that returns the program's day, or a promise of it. It is
 * awaited once; anything that is not a `yyyy-mm-dd` day - a failed call, an
 * empty answer, a timestamp with a zone - falls back to the run day instead of
 * failing the scenario before it starts.
 */
export async function resolveScenarioDay(ask, { now = new Date() } = {}) {
  let answer = null;
  if (typeof ask === 'function') {
    try {
      answer = await ask();
    } catch {
      answer = null;
    }
  }
  const asked = answer == null ? '' : String(answer).trim();
  const day = DAY_PATTERN.test(asked.slice(0, 10)) && asked.length >= 10 ? asked.slice(0, 10) : null;
  if (day) return { ...dayBounds(day), source: 'program' };
  return { ...dayBounds(runDay(now)), source: 'run' };
}

/**
 * A day a given number of days away from `day`, counted on the calendar.
 *
 * Used for the days a scenario derives from its own - yesterday, a validity
 * window - so those are counted from the same day the documents carry instead
 * of from `Date.now()`, which is another clock that can disagree at midnight.
 */
export function shiftDay(day, days) {
  const bounds = dayBounds(day);
  const [year, month, date] = bounds.day.split('-').map(Number);
  const moved = new Date(Date.UTC(year, month - 1, date));
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
}
