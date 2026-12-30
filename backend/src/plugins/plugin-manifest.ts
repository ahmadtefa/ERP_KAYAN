/**
 * The manifest an add-on carries.
 *
 * Everything the frame needs to know before it runs a single line of the
 * add-on's code: who it is, what it may ask for, which tables it creates, and
 * which screens the shell should draw. Nothing in here is trusted for
 * authorization - the routes themselves carry their permission - but it is
 * validated strictly, because a malformed manifest is the difference between
 * an add-on and an unreadable half-install.
 */

export type PluginScreenType = 'list' | 'form' | 'detail';

/**
 * The core operations an add-on may declare. Kept here, next to the manifest
 * that carries them, so the frame's list of what is allowed is one list and not
 * two that can drift apart.
 */
export const PLUGIN_CORE_CAPABILITIES = [
  'journal.post',
  /** Read a customer or an item by id, so an add-on can name and price what it documents. */
  'masterdata.read',
  /** Move goods on or off a shelf at the program's own valuation, into or out of work in progress. */
  'stock.adjust',
  /** Raise a real customer invoice through the program's own sales invoice. */
  'sales.invoice.create',
  /**
   * Read how much of an item the company actually has, so an add-on can plan
   * against the shelf instead of against a hope. Read-only, and it never sees
   * another company's stock.
   */
  'stock.balance.read',
  /**
   * Record the lot goods were made in, so an item the program tracks by batch
   * can be produced into stock the way a purchase brings it in. It records the
   * lot only; the goods still move through `stock.adjust`.
   */
  'stock.lot.record',
] as const;
export type PluginCoreCapability = (typeof PLUGIN_CORE_CAPABILITIES)[number];

export interface PluginPermission {
  /** Always `plugin.<id>.<action>`, so an add-on can never claim a core permission. */
  code: string;
  nameAr: string;
  nameEn: string;
}

export interface PluginColumn {
  key: string;
  labelAr: string;
  type?: 'text' | 'number' | 'money' | 'date' | 'status';
}

export interface PluginField {
  key: string;
  labelAr: string;
  type: 'text' | 'number' | 'money' | 'date' | 'select' | 'checkbox';
  required?: boolean;
  options?: { value: string; labelAr: string }[];
}

/**
 * One block of a detail screen: an array the add-on's route returns beside the
 * record itself - the parts an order consumed, the movements it caused.
 */
export interface PluginDetailSection {
  /** The key the array arrives under, e.g. `parts`. */
  key: string;
  titleAr: string;
  columns?: PluginColumn[];
}

export interface PluginScreen {
  id: string;
  titleAr: string;
  type: PluginScreenType;
  /** Path relative to `/api/v1/plugins/<id>/`, e.g. `boms`. */
  endpoint: string;
  /**
   * The permission that opens this screen, when it is narrower than the whole
   * add-on. The shell hides the menu entry from a person who does not hold it,
   * so they are not offered a screen the server will refuse; the route itself
   * still checks the permission, because a hidden entry is a courtesy.
   */
  permission?: string;
  columns?: PluginColumn[];
  fields?: PluginField[];
  /**
   * The arrays a detail screen shows under the record, each as its own table.
   * A screen of type `detail` reads one record from its endpoint (whose path
   * may carry `{placeholders}` filled from the row that opened it) and draws the
   * record's own values as a list of labels and values.
   */
  sections?: PluginDetailSection[];
  /**
   * The form screens this list screen opens as buttons above its table, by id.
   * A form is an action, not a destination: it belongs to the screen that
   * starts it, and the shell draws it as a button there instead of a menu
   * entry. An add-on that declares none keeps its forms in one "commands"
   * menu on each of its list screens, so an older package still works.
   */
  actions?: string[];
  /**
   * The form screens this list screen opens from a single row, carrying the
   * row's own value into the form - the order a part is issued against, the
   * cycle an expense belongs to. The row is where that value already exists,
   * so the person never retypes a number they can see.
   */
  rowActions?: PluginRowAction[];
}

/** One row action: the form to open, and how to fill it from the row. */
export interface PluginRowAction {
  /** The form screen's id, declared in the same manifest. */
  screen: string;
  /** The field of that form to fill. */
  field: string;
  /** The column of this list screen the value is read from. */
  from: string;
}

/**
 * A job role an add-on brings with it.
 *
 * An add-on's permissions are written into the catalogue at install, but the
 * role that gathers them is the company's work: without one, an administrator
 * has to build «فني صيانة» by hand, permission by permission, in every
 * company. A declared role is created for the company when the add-on is
 * switched on, and switched off with it.
 *
 * A role may grant the add-on's own permissions, and only those core
 * permissions the add-on's declared capabilities already require - an add-on
 * cannot use a role to hand out a power it never asked to use.
 */
export interface PluginRole {
  /** `<PLUGIN_ID_UPPER>_<JOB>`, so a role an add-on brought is recognisable by its code. */
  code: string;
  nameAr: string;
  nameEn: string;
  descriptionAr?: string;
  descriptionEn?: string;
  /** Permission codes: the add-on's own, plus the core ones its capabilities need. */
  permissions: string[];
}

/**
 * The core permissions a declared capability is allowed to hand out.
 *
 * Reading master data means reading a customer and an item; moving stock means
 * the stock-adjustment permission; raising an invoice means creating and
 * posting it. Nothing else is reachable through a role, so a package cannot
 * quietly widen what its roles grant.
 */
const CAPABILITY_PERMISSIONS: Record<string, string[]> = {
  'masterdata.read': ['parties.customers.read', 'inventory.items.read'],
  'stock.adjust': ['inventory.stock.adjust'],
  'sales.invoice.create': ['sales.invoices.create', 'sales.invoices.post'],
  'journal.post': ['accounting.journal.create', 'accounting.journal.post'],
};

export interface PluginManifest {
  id: string;
  nameAr: string;
  nameEn: string;
  version: string;
  pluginApi: number;
  coreMin: string;
  permissions: PluginPermission[];
  /** Other add-ons that must already be installed, e.g. an activity pack needs `manufacturing`. */
  requires: string[];
  /**
   * Other add-ons that cannot be switched on for the same company at the same
   * time, because the two would do the same job twice. Declaring one here makes
   * the program refuse the activation itself, while the person is still on the
   * screen, instead of leaving an add-on switched on that cannot work.
   */
  conflicts?: string[];
  /**
   * Core operations the add-on asks the program to perform on its behalf
   * (`journal.post`). Nothing here is reachable without both this declaration
   * and the signed-in person's own core permission.
   */
  coreCapabilities?: string[];
  migrations: string[];
  screens: PluginScreen[];
  /**
   * The add-on's own warehouse screens, named one by one: the permissions a
   * storekeeper needs to do his job inside this add-on.
   *
   * The frame used to guess these from the permission code (`.stock.`,
   * `.supplies.`), and a guess misses the ones that do not say so in their name
   * - the dairy's feed issue is `plugin.dairy.feed.manage`, and a storekeeper
   * who cannot issue feed cannot feed the herd. The add-on says which of its
   * permissions are warehouse work; the frame grants exactly those to the
   * storekeeper role, and refuses a package that names a permission it does not
   * declare.
   */
  storekeeperPermissions?: string[];
  /** The job roles the add-on brings, created for a company when it is switched on. */
  roles?: PluginRole[];
}

/**
 * The permissions a storekeeper needs inside this add-on.
 *
 * The add-on's own list when it has one, and for a package that does not name
 * them, the codes that say stock in their own name. The guess is the fallback,
 * never the rule: the dairy's feed issue is `plugin.dairy.feed.manage`, and a
 * storekeeper who cannot issue feed cannot feed the herd.
 */
export function storekeeperCodesFor(manifest: PluginManifest): string[] {
  const declared = manifest.storekeeperPermissions ?? [];
  if (declared.length) return [...declared];
  return (manifest.permissions ?? [])
    .map((permission) => permission.code)
    .filter((code) => /\.(stock|supplies)\./.test(code));
}

/**
 * The permissions that may read each picker route, by route path.
 *
 * A form's dropdown is filled from a route of the add-on's own, and that route
 * carries a read permission of its own - the lands list, the ration list, the
 * stores. A person who may open the form but not that list found an empty
 * dropdown and no way to fill it: the storekeeper who may issue supplies could
 * not choose the cycle to issue them to. Whoever may open the screen that
 * declares the picker may read it.
 */
export function pickerPermissionsByRoute(manifest: PluginManifest): Map<string, string[]> {
  const byRoute = new Map<string, string[]>();
  for (const screen of manifest.screens ?? []) {
    const permission = screen.permission;
    if (!permission) continue;
    for (const field of screen.fields ?? []) {
      const route = (field as { route?: string }).route;
      if (!route) continue;
      const list = byRoute.get(route) ?? [];
      if (!list.includes(permission)) list.push(permission);
      byRoute.set(route, list);
    }
  }
  return byRoute;
}

export class PluginManifestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PluginManifestError';
  }
}

const ID_PATTERN = /^[a-z][a-z0-9_-]{2,31}$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const MIGRATION_PATTERN = /^\d{4}_[a-z0-9_]+\.sql$/;
const SCREEN_ID_PATTERN = /^[a-z][a-z0-9_-]{1,31}$/;
const ENDPOINT_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9/_:.{}-]*$/;
/// The placeholders a detail screen's endpoint fills from the row that opened
/// it: `orders/{orderId}` becomes `orders/<the row's id>`.
const ENDPOINT_PLACEHOLDER = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;
const PERMISSION_PATTERN = /^plugin\.[a-z][a-z0-9_-]*\.[a-z][a-z0-9_.]*$/;

function text(value: unknown, field: string, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_INCOMPLETE',
      `ملف تعريف الإضافة ناقص: الحقل «${label}» (${field}) مطلوب ومش فاضي. صحّح الملف وأعد التركيب.`,
    );
  }
  return value.trim();
}

/**
 * Reads and validates a manifest. Every refusal names the field in Arabic and
 * says what to change, because the person installing an add-on is an
 * administrator holding a package, not a developer reading a stack trace.
 */
export function parseManifest(raw: unknown): PluginManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_INCOMPLETE',
      'ملف تعريف الإضافة غير صالح: لازم يكون كائن JSON فيه بيانات الإضافة. راجع الملف داخل الحزمة وأعد التركيب.',
    );
  }
  const source = raw as Record<string, unknown>;

  const id = text(source.id, 'id', 'معرّف الإضافة');
  if (!ID_PATTERN.test(id)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_BAD_ID',
      `معرّف الإضافة «${id}» غير صالح: لازم يبدأ بحرف إنجليزي صغير، ويتكون من حروف صغيرة وأرقام وشرطات، من 3 إلى 32 حرفاً. صحّحه وأعد التركيب.`,
    );
  }

  const nameAr = text(source.nameAr, 'nameAr', 'اسم الإضافة بالعربي');
  const nameEn = text(source.nameEn, 'nameEn', 'اسم الإضافة بالإنجليزي');
  const version = text(source.version, 'version', 'إصدار الإضافة');
  if (!VERSION_PATTERN.test(version)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_BAD_VERSION',
      `إصدار الإضافة «${version}» غير صالح: لازم يكون بالشكل 1.2.3. صحّحه وأعد التركيب.`,
    );
  }

  const pluginApi = Number(source.pluginApi);
  if (!Number.isInteger(pluginApi) || pluginApi < 1) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_INCOMPLETE',
      'ملف تعريف الإضافة لازم يحدد رقم واجهة الإضافات (pluginApi) برقم صحيح أكبر من صفر. صحّح الملف وأعد التركيب.',
    );
  }

  const coreMin = text(source.coreMin, 'coreMin', 'أقل إصدار برنامج متوافق');
  if (!VERSION_PATTERN.test(coreMin)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_BAD_VERSION',
      `أقل إصدار برنامج متوافق «${coreMin}» غير صالح: لازم يكون بالشكل 1.2.3. صحّحه وأعد التركيب.`,
    );
  }

  const permissionsRaw = source.permissions ?? [];
  if (!Array.isArray(permissionsRaw)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_INCOMPLETE',
      'قائمة صلاحيات الإضافة لازم تكون قائمة. صحّح الملف وأعد التركيب.',
    );
  }
  const seenPermissions = new Set<string>();
  const permissions: PluginPermission[] = permissionsRaw.map((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_INCOMPLETE',
        `الصلاحية رقم ${index + 1} في ملف تعريف الإضافة غير صالحة. صحّحها وأعد التركيب.`,
      );
    }
    const row = entry as Record<string, unknown>;
    const code = text(row.code, `permissions[${index}].code`, 'كود الصلاحية');
    if (!PERMISSION_PATTERN.test(code)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_PERMISSION',
        `كود الصلاحية «${code}» غير صالح: لازم يبدأ بـ plugin. ثم معرّف الإضافة ثم اسم الإجراء، مثال plugin.manufacturing.view. صحّحه وأعد التركيب.`,
      );
    }
    if (!code.startsWith(`plugin.${id}.`)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_PERMISSION',
        `كود الصلاحية «${code}» لازم يبدأ بـ plugin.${id}. حتى لا تتداخل صلاحيات الإضافة مع صلاحيات البرنامج. صحّحه وأعد التركيب.`,
      );
    }
    if (seenPermissions.has(code)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_PERMISSION',
        `كود الصلاحية «${code}» مكرر في ملف تعريف الإضافة. صحّحه وأعد التركيب.`,
      );
    }
    seenPermissions.add(code);
    return {
      code,
      nameAr: text(row.nameAr, `permissions[${index}].nameAr`, 'اسم الصلاحية بالعربي'),
      nameEn: text(row.nameEn, `permissions[${index}].nameEn`, 'اسم الصلاحية بالإنجليزي'),
    };
  });

  const requiresRaw = source.requires ?? [];
  if (!Array.isArray(requiresRaw)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_INCOMPLETE',
      'قائمة الإضافات المطلوبة (requires) لازم تكون قائمة. صحّح الملف وأعد التركيب.',
    );
  }
  const requires = requiresRaw.map((entry) => {
    const required = String(entry ?? '').trim();
    if (!ID_PATTERN.test(required)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_ID',
        `معرّف الإضافة المطلوبة «${required}» غير صالح. صحّحه وأعد التركيب.`,
      );
    }
    if (required === id) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_ID',
        'الإضافة ما تقدرش تطلب نفسها في قائمة الإضافات المطلوبة. صحّح الملف وأعد التركيب.',
      );
    }
    return required;
  });

  const conflictsRaw = source.conflicts ?? [];
  if (!Array.isArray(conflictsRaw)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_INCOMPLETE',
      'قائمة الإضافات المتعارضة (conflicts) لازم تكون قائمة. صحّح الملف وأعد التركيب.',
    );
  }
  const conflicts = conflictsRaw.map((entry) => {
    const conflicting = String(entry ?? '').trim();
    if (!ID_PATTERN.test(conflicting)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_ID',
        `معرّف الإضافة المتعارضة «${conflicting}» غير صالح. صحّحه وأعد التركيب.`,
      );
    }
    if (conflicting === id) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_ID',
        'الإضافة ما تقدرش تتعارض مع نفسها. صحّح الملف وأعد التركيب.',
      );
    }
    return conflicting;
  });

  const migrationsRaw = source.migrations ?? [];
  if (!Array.isArray(migrationsRaw)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_INCOMPLETE',
      'قائمة ملفات الترحيل (migrations) لازم تكون قائمة. صحّح الملف وأعد التركيب.',
    );
  }
  const migrations = migrationsRaw.map((entry) => {
    const name = String(entry ?? '').trim();
    if (!MIGRATION_PATTERN.test(name)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_MIGRATION',
        `اسم ملف الترحيل «${name}» غير صالح: لازم يكون بالشكل 0001_init.sql. صحّحه وأعد التركيب.`,
      );
    }
    return name;
  });
  if (new Set(migrations).size !== migrations.length) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_BAD_MIGRATION',
      'فيه ملف ترحيل مكرر في ملف تعريف الإضافة. صحّحه وأعد التركيب.',
    );
  }

  const screensRaw = source.screens ?? [];
  if (!Array.isArray(screensRaw)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_INCOMPLETE',
      'قائمة شاشات الإضافة لازم تكون قائمة. صحّح الملف وأعد التركيب.',
    );
  }
  const seenScreens = new Set<string>();
  const screens: PluginScreen[] = screensRaw.map((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_INCOMPLETE',
        `الشاشة رقم ${index + 1} في ملف تعريف الإضافة غير صالحة. صحّحها وأعد التركيب.`,
      );
    }
    const row = entry as Record<string, unknown>;
    const screenId = text(row.id, `screens[${index}].id`, 'معرّف الشاشة');
    if (!SCREEN_ID_PATTERN.test(screenId)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_SCREEN',
        `معرّف الشاشة «${screenId}» غير صالح: حروف إنجليزي صغيرة وأرقام وشرطات فقط. صحّحه وأعد التركيب.`,
      );
    }
    if (seenScreens.has(screenId)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_SCREEN',
        `معرّف الشاشة «${screenId}» مكرر في ملف تعريف الإضافة. صحّحه وأعد التركيب.`,
      );
    }
    seenScreens.add(screenId);
    const type = String(row.type ?? '');
    if (type !== 'list' && type !== 'form' && type !== 'detail') {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_SCREEN',
        `نوع الشاشة «${screenId}» لازم يكون list أو form أو detail. صحّحه وأعد التركيب.`,
      );
    }
    const endpoint = text(row.endpoint, `screens[${index}].endpoint`, 'مسار بيانات الشاشة');
    if (!ENDPOINT_PATTERN.test(endpoint) || endpoint.includes('..')) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_SCREEN',
        `مسار بيانات الشاشة «${endpoint}» غير صالح: لازم يكون مساراً نسبياً داخل الإضافة زي boms. صحّحه وأعد التركيب.`,
      );
    }
    const screenPermission = row.permission === undefined ? undefined : text(row.permission, `screens[${index}].permission`, 'صلاحية الشاشة');
    if (screenPermission !== undefined && !permissions.some((permission) => permission.code === screenPermission)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_SCREEN',
        `الشاشة «${screenId}» تطلب صلاحية «${screenPermission}» غير معلنة في ملف تعريف الإضافة. صحّحه وأعد التركيب.`,
      );
    }
    return {
      id: screenId,
      titleAr: text(row.titleAr, `screens[${index}].titleAr`, 'عنوان الشاشة'),
      type,
      endpoint,
      permission: screenPermission,
      columns: Array.isArray(row.columns) ? (row.columns as PluginColumn[]) : undefined,
      fields: Array.isArray(row.fields) ? (row.fields as PluginField[]) : undefined,
      sections: readSections(row.sections, `screens[${index}].sections`),
      actions: readActions(row.actions, `screens[${index}].actions`),
      rowActions: readRowActions(row.rowActions, `screens[${index}].rowActions`),
    };
  });
  for (const screen of screens) {
    if (screen.type !== 'detail') {
      if (screen.sections !== undefined) {
        throw new PluginManifestError(
          'PLUGIN_MANIFEST_BAD_SCREEN',
          `الشاشة «${screen.id}» فيها أقسام (sections) وهي مش شاشة تفاصيل. صحّحها وأعد التركيب.`,
        );
      }
      continue;
    }
    // A detail screen draws one record: without the labels of its own values it
    // would have nothing to show but its tables.
    if ((screen.fields ?? []).length === 0) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_SCREEN',
        `شاشة التفاصيل «${screen.id}» محتاجة حقول (fields) تعرض بيها بيانات السجل. صحّحها وأعد التركيب.`,
      );
    }
  }
  assertActionsResolve(screens);

  const capabilitiesRaw = source.coreCapabilities ?? [];
  if (!Array.isArray(capabilitiesRaw)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_INCOMPLETE',
      'قائمة عمليات البرنامج اللي الإضافة محتاجاها لازم تكون قائمة. صحّح الملف وأعد التركيب.',
    );
  }
  const coreCapabilities = capabilitiesRaw.map((entry, index) => {
    const capability = text(entry, `coreCapabilities[${index}]`, 'عملية البرنامج المطلوبة');
    if (!PLUGIN_CORE_CAPABILITIES.includes(capability as never)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_CAPABILITY',
        `الإضافة تطلب عملية «${capability}» من البرنامج وهي غير متاحة للإضافات. المتاح: ${PLUGIN_CORE_CAPABILITIES.join('، ')}.`,
      );
    }
    return capability;
  });

  const roles = readRoles(source.roles, id, permissions, coreCapabilities);

  // The warehouse screens the add-on names as a storekeeper's work. A code it
  // did not declare is a package mistake: granting a permission the catalogue
  // never received would fail silently, and the person would find an empty
  // screen with no explanation.
  const storekeeperRaw = source.storekeeperPermissions ?? [];
  if (!Array.isArray(storekeeperRaw)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_INCOMPLETE',
      'قائمة صلاحيات أمين المخزن (storekeeperPermissions) لازم تكون قائمة. صحّح الملف وأعد التركيب.',
    );
  }
  const declared = new Set(permissions.map((permission) => permission.code));
  const storekeeperPermissions = storekeeperRaw.map((entry, index) => {
    const code = text(entry, `storekeeperPermissions[${index}]`, 'صلاحية أمين المخزن');
    if (!declared.has(code)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_PERMISSION',
        `صلاحية أمين المخزن «${code}» مش من صلاحيات الإضافة المعلنة. صحّح الملف وأعد التركيب.`,
      );
    }
    return code;
  });

  return {
    id,
    nameAr,
    nameEn,
    version,
    pluginApi,
    coreMin,
    permissions,
    requires,
    conflicts,
    coreCapabilities,
    migrations,
    screens,
    roles,
    storekeeperPermissions,
  };
}

/**
 * A list of form-screen ids a list screen opens as buttons.
 *
 * Optional, and an empty list is the same as leaving it out: an add-on that
 * declares nothing keeps the fallback menu rather than losing its actions.
 */
function readActions(raw: unknown, field: string): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_BAD_SCREEN',
      `قائمة إجراءات الشاشة (${field}) لازم تكون قائمة من معرّفات شاشات. صحّح الملف وأعد التركيب.`,
    );
  }
  const ids = raw.map((entry, index) => {
    const id = text(entry, `${field}[${index}]`, 'معرّف شاشة الإجراء');
    if (!SCREEN_ID_PATTERN.test(id)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_SCREEN',
        `معرّف شاشة الإجراء «${id}» غير صالح: حروف إنجليزي صغيرة وأرقام وشرطات فقط. صحّحه وأعد التركيب.`,
      );
    }
    return id;
  });
  if (new Set(ids).size !== ids.length) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_BAD_SCREEN',
      `فيه إجراء مكرر في ${field}. صحّحه وأعد التركيب.`,
    );
  }
  return ids.length === 0 ? undefined : ids;
}

/** The row actions a list screen declares, each naming its form, field and source column. */
function readRowActions(raw: unknown, field: string): PluginRowAction[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_BAD_SCREEN',
      `إجراءات الصفوف في الشاشة (${field}) لازم تكون قائمة. صحّح الملف وأعد التركيب.`,
    );
  }
  const actions = raw.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_SCREEN',
        `إجراء الصف رقم ${index + 1} في ${field} غير صالح. صحّحه وأعد التركيب.`,
      );
    }
    const row = entry as Record<string, unknown>;
    const screen = text(row.screen, `${field}[${index}].screen`, 'شاشة إجراء الصف');
    const target = text(row.field, `${field}[${index}].field`, 'حقل إجراء الصف');
    const from = text(row.from, `${field}[${index}].from`, 'عمود إجراء الصف');
    return { screen, field: target, from };
  });
  return actions.length === 0 ? undefined : actions;
}

/**
 * The blocks a detail screen shows under its record.
 *
 * Each one names the array the add-on's route returns and the columns to draw
 * it with; a block with no columns is drawn from the keys of its first row, the
 * same way a list screen with no columns is.
 */
function readSections(raw: unknown, field: string): PluginDetailSection[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_BAD_SCREEN',
      `أقسام الشاشة (${field}) لازم تكون قائمة. صحّحه وأعد التركيب.`,
    );
  }
  const sections = raw.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_SCREEN',
        `القسم رقم ${index + 1} في ${field} غير صالح. صحّحه وأعد التركيب.`,
      );
    }
    const row = entry as Record<string, unknown>;
    return {
      key: text(row.key, `${field}[${index}].key`, 'مفتاح القسم'),
      titleAr: text(row.titleAr, `${field}[${index}].titleAr`, 'عنوان القسم'),
      columns: Array.isArray(row.columns) ? (row.columns as PluginColumn[]) : undefined,
    };
  });
  return sections.length === 0 ? undefined : sections;
}

/**
 * Every action points at a form screen that exists in this manifest, fills a
 * field that screen declares, and reads a column this screen shows.
 *
 * Refused at install time with the field named, because a button that opens
 * nothing - or fills a field the form does not have - is a broken add-on that
 * would otherwise only fail in front of the customer.
 */
function assertActionsResolve(screens: PluginScreen[]): void {
  const byId = new Map(screens.map((screen) => [screen.id, screen]));
  for (const screen of screens) {
    for (const actionId of screen.actions ?? []) {
      const target = byId.get(actionId);
      if (!target) {
        throw new PluginManifestError(
          'PLUGIN_MANIFEST_BAD_SCREEN',
          `الشاشة «${screen.id}» تفتح إجراءً «${actionId}» غير موجود في ملف تعريف الإضافة. صحّحه وأعد التركيب.`,
        );
      }
      if (target.type !== 'form') {
        throw new PluginManifestError(
          'PLUGIN_MANIFEST_BAD_SCREEN',
          `الشاشة «${screen.id}» تعتبر «${actionId}» إجراءً، وهي شاشة ${target.type} مش نموذج إدخال. صحّحه وأعد التركيب.`,
        );
      }
    }
    for (const action of screen.rowActions ?? []) {
      const target = byId.get(action.screen);
      if (!target) {
        throw new PluginManifestError(
          'PLUGIN_MANIFEST_BAD_SCREEN',
          `الشاشة «${screen.id}» تفتح إجراء صف «${action.screen}» غير موجود في ملف تعريف الإضافة. صحّحه وأعد التركيب.`,
        );
      }
      if (target.type === 'detail') {
        // A detail screen is opened with the record's own value in its path, so
        // the field has to name a placeholder the path actually carries.
        const placeholders = [...target.endpoint.matchAll(ENDPOINT_PLACEHOLDER)].map((match) => match[1]);
        if (!placeholders.includes(action.field)) {
          throw new PluginManifestError(
            'PLUGIN_MANIFEST_BAD_SCREEN',
            `إجراء الصف «${action.screen}» بيملأ «${action.field}»، والمسار «${target.endpoint}» مش فيه المكان ده. صحّحه وأعد التركيب.`,
          );
        }
      } else if (target.type === 'form') {
        const fields = target.fields ?? [];
        if (fields.length > 0 && !fields.some((field) => field.key === action.field)) {
          throw new PluginManifestError(
            'PLUGIN_MANIFEST_BAD_SCREEN',
            `إجراء الصف «${action.screen}» بيملأ حقلاً «${action.field}» مش موجود في الشاشة. صحّحه وأعد التركيب.`,
          );
        }
      } else {
        throw new PluginManifestError(
          'PLUGIN_MANIFEST_BAD_SCREEN',
          `إجراء الصف «${action.screen}» في الشاشة «${screen.id}» لازم يكون نموذج إدخال أو شاشة تفاصيل. صحّحه وأعد التركيب.`,
        );
      }
      const columns = screen.columns ?? [];
      if (columns.length > 0 && !columns.some((column) => column.key === action.from)) {
        throw new PluginManifestError(
          'PLUGIN_MANIFEST_BAD_SCREEN',
          `إجراء الصف «${action.screen}» بيقرا عمود «${action.from}» مش موجود في الشاشة «${screen.id}». صحّحه وأعد التركيب.`,
        );
      }
    }
  }
}

/**
 * The roles an add-on declares, checked against what it is allowed to grant.
 *
 * A role code carries the add-on's own name as its prefix, so an add-on can
 * never take a core role's code and a company's own roles can never collide
 * with one an add-on brought.
 */
function readRoles(
  raw: unknown,
  pluginId: string,
  permissions: PluginPermission[],
  coreCapabilities: string[],
): PluginRole[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new PluginManifestError(
      'PLUGIN_MANIFEST_INCOMPLETE',
      'قائمة أدوار الإضافة لازم تكون قائمة. صحّح الملف وأعد التركيب.',
    );
  }
  const prefix = `${pluginId.toUpperCase()}_`;
  const declared = new Set(permissions.map((permission) => permission.code));
  const allowedCore = new Set(coreCapabilities.flatMap((capability) => CAPABILITY_PERMISSIONS[capability] ?? []));
  const seen = new Set<string>();
  const roles = raw.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_ROLE',
        `الدور رقم ${index + 1} في ملف تعريف الإضافة غير صالح. صحّحه وأعد التركيب.`,
      );
    }
    const row = entry as Record<string, unknown>;
    const code = text(row.code, `roles[${index}].code`, 'كود الدور');
    if (!/^[A-Z][A-Z0-9_]{2,47}$/.test(code)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_ROLE',
        `كود الدور «${code}» غير صالح: حروف إنجليزي كبيرة وأرقام وشرطة سفلية فقط. صحّحه وأعد التركيب.`,
      );
    }
    if (!code.startsWith(prefix)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_ROLE',
        `كود الدور «${code}» لازم يبدأ بـ«${prefix}» عشان يبان إنه دور جاي مع الإضافة. صحّحه وأعد التركيب.`,
      );
    }
    if (seen.has(code)) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_ROLE',
        `كود الدور «${code}» مكرر في ملف تعريف الإضافة. صحّحه وأعد التركيب.`,
      );
    }
    seen.add(code);

    const permissionsRaw = row.permissions;
    if (!Array.isArray(permissionsRaw) || permissionsRaw.length === 0) {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_ROLE',
        `الدور «${code}» من غير صلاحيات. الإصلاح: اكتب صلاحية واحدة على الأقل، أو اشطب الدور من الملف.`,
      );
    }
    const rolePermissions = permissionsRaw.map((value, position) => {
      const permission = text(value, `roles[${index}].permissions[${position}]`, 'صلاحية الدور');
      if (!declared.has(permission) && !allowedCore.has(permission)) {
        throw new PluginManifestError(
          'PLUGIN_MANIFEST_BAD_ROLE',
          `الدور «${code}» بيطلب صلاحية «${permission}» مش من صلاحيات الإضافة ولا من صلاحيات البرنامج اللي الإضافة معلنة إنها محتاجاها. ` +
            'الإصلاح: احذف الصلاحية دي من الدور، أو أعلن العملية اللي محتاجاها في coreCapabilities.',
        );
      }
      return permission;
    });

    return {
      code,
      nameAr: text(row.nameAr, `roles[${index}].nameAr`, 'اسم الدور بالعربي'),
      nameEn: text(row.nameEn, `roles[${index}].nameEn`, 'اسم الدور بالإنجليزي'),
      descriptionAr: typeof row.descriptionAr === 'string' && row.descriptionAr.trim() ? row.descriptionAr.trim() : undefined,
      descriptionEn: typeof row.descriptionEn === 'string' && row.descriptionEn.trim() ? row.descriptionEn.trim() : undefined,
      permissions: [...new Set(rolePermissions)],
    };
  });
  return roles.length === 0 ? undefined : roles;
}
