/**
 * The activity a company runs on, and the add-on it brings.
 *
 * The activity is chosen once, when the company is created, and it is not a
 * label: it is the add-on whose screens the company works with. Choosing it
 * records it on the company and prepares that add-on for it - its roles and its
 * permissions are there from the first day, so the add-on's screens read as
 * part of the program and not as something bolted on.
 *
 * It does not turn the add-on on. The key is still what proves the company may
 * use it, exactly as before: an activity says what the company works with, a key
 * says it may. Nothing here may enable an add-on.
 *
 * `CONTRACTING` carries no add-on - contracting is part of the program itself -
 * and `NORMAL` is the shop the program already is.
 *
 * The values are the database's own (`CompanyActivity` in the Prisma schema),
 * written out here so the program can reason about them before a client is
 * generated and so the list a screen offers is the list the database accepts.
 */
export const COMPANY_ACTIVITIES = [
  'NORMAL',
  'AGRICULTURE',
  'MANUFACTURING',
  'MANUFACTURING_PRO',
  'MAINTENANCE',
  'DAIRY',
  'CONTRACTING',
] as const;

export type CompanyActivityCode = (typeof COMPANY_ACTIVITIES)[number];

/** The add-on each activity runs on, if any. */
export const ACTIVITY_ADDONS: Record<CompanyActivityCode, string | null> = {
  NORMAL: null,
  AGRICULTURE: 'agriculture',
  MANUFACTURING: 'manufacturing',
  MANUFACTURING_PRO: 'manufacturing-pro',
  MAINTENANCE: 'maintenance',
  DAIRY: 'dairy',
  CONTRACTING: null,
};

/** The add-on a company's activity brings, or null for the program itself. */
export function addonForActivity(activity: string | null | undefined): string | null {
  if (!activity) return null;
  return ACTIVITY_ADDONS[activity as CompanyActivityCode] ?? null;
}

/**
 * The activity an add-on belongs to.
 *
 * The reverse direction exists for one job: an installation that is upgraded
 * already has companies, and their activity is read off the add-ons they run
 * rather than asked of anybody.
 */
export function activityForAddon(pluginId: string | null | undefined): CompanyActivityCode | null {
  if (!pluginId) return null;
  const found = COMPANY_ACTIVITIES.find((activity) => ACTIVITY_ADDONS[activity] === pluginId);
  return found ?? null;
}
