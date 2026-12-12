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

export type PluginScreenType = 'list' | 'form';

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
}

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
   * Core operations the add-on asks the program to perform on its behalf
   * (`journal.post`). Nothing here is reachable without both this declaration
   * and the signed-in person's own core permission.
   */
  coreCapabilities?: string[];
  migrations: string[];
  screens: PluginScreen[];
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
const ENDPOINT_PATTERN = /^[a-z0-9][a-z0-9/_:.-]*$/;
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
    if (type !== 'list' && type !== 'form') {
      throw new PluginManifestError(
        'PLUGIN_MANIFEST_BAD_SCREEN',
        `نوع الشاشة «${screenId}» لازم يكون list أو form. صحّحه وأعد التركيب.`,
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
    };
  });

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

  return { id, nameAr, nameEn, version, pluginApi, coreMin, permissions, requires, coreCapabilities, migrations, screens };
}
