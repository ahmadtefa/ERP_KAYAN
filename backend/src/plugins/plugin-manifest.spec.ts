import { PluginManifestError, parseManifest } from './plugin-manifest';

const base = {
  id: 'manufacturing',
  nameAr: 'التصنيع',
  nameEn: 'Manufacturing',
  version: '1.0.0',
  pluginApi: 1,
  coreMin: '1.0.0',
  permissions: [
    { code: 'plugin.manufacturing.view', nameAr: 'عرض التصنيع', nameEn: 'View manufacturing' },
  ],
  requires: [],
  migrations: ['0001_init.sql'],
  screens: [
    { id: 'boms', titleAr: 'قوايم المكونات', type: 'list', endpoint: 'boms' },
  ],
};

function refuse(patch: Record<string, unknown>): PluginManifestError {
  try {
    parseManifest({ ...base, ...patch });
  } catch (error) {
    if (error instanceof PluginManifestError) return error;
    throw error;
  }
  throw new Error('the manifest was accepted and should have been refused');
}

describe('plugin manifest', () => {
  it('accepts a complete manifest and keeps its requirements', () => {
    const manifest = parseManifest({ ...base, requires: ['inventory-core'] });
    expect(manifest.id).toBe('manufacturing');
    expect(manifest.requires).toEqual(['inventory-core']);
    expect(manifest.screens[0].endpoint).toBe('boms');
  });

  it('refuses an id that is not a plain name, and says what a name looks like', () => {
    const error = refuse({ id: 'Manufacturing Pack' });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_ID');
    expect(error.message).toContain('حرف إنجليزي صغير');
  });

  it('refuses a missing name and names the field in Arabic', () => {
    const error = refuse({ nameAr: '   ' });
    expect(error.code).toBe('PLUGIN_MANIFEST_INCOMPLETE');
    expect(error.message).toContain('اسم الإضافة بالعربي');
  });

  it('refuses a version that is not major.minor.patch', () => {
    const error = refuse({ version: 'v1' });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_VERSION');
    expect(error.message).toContain('1.2.3');
  });

  it('keeps the actions a list screen declares, in the order the add-on wrote them', () => {
    const manifest = parseManifest({
      ...base,
      screens: [
        {
          id: 'orders',
          titleAr: 'أوامر الصيانة',
          type: 'list',
          endpoint: 'orders',
          columns: [{ key: 'number', labelAr: 'رقم الأمر' }],
          actions: ['new-order'],
          rowActions: [{ screen: 'change-status', field: 'number', from: 'number' }],
        },
        {
          id: 'new-order',
          titleAr: 'أمر جديد',
          type: 'form',
          endpoint: 'orders',
          fields: [{ key: 'fault', labelAr: 'العطل' }],
        },
        {
          id: 'change-status',
          titleAr: 'تغيير الحالة',
          type: 'form',
          endpoint: 'orders',
          fields: [{ key: 'number', labelAr: 'رقم الأمر' }],
        },
      ],
    });
    expect(manifest.screens[0].actions).toEqual(['new-order']);
    expect(manifest.screens[0].rowActions).toEqual([
      { screen: 'change-status', field: 'number', from: 'number' },
    ]);
  });

  it('refuses an action that names a screen the manifest does not have', () => {
    const error = refuse({
      screens: [
        {
          id: 'orders',
          titleAr: 'أوامر',
          type: 'list',
          endpoint: 'orders',
          actions: ['missing-screen'],
        },
      ],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_SCREEN');
    expect(error.message).toContain('missing-screen');
  });

  it('refuses an action that points at another list instead of a form', () => {
    const error = refuse({
      screens: [
        { id: 'orders', titleAr: 'أوامر', type: 'list', endpoint: 'orders', actions: ['devices'] },
        { id: 'devices', titleAr: 'أجهزة', type: 'list', endpoint: 'devices' },
      ],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_SCREEN');
    expect(error.message).toContain('نموذج إدخال');
  });

  it('refuses a row action whose field the form does not declare', () => {
    const error = refuse({
      screens: [
        {
          id: 'orders',
          titleAr: 'أوامر',
          type: 'list',
          endpoint: 'orders',
          columns: [{ key: 'number', labelAr: 'رقم الأمر' }],
          rowActions: [{ screen: 'change-status', field: 'orderId', from: 'number' }],
        },
        {
          id: 'change-status',
          titleAr: 'تغيير الحالة',
          type: 'form',
          endpoint: 'orders',
          fields: [{ key: 'number', labelAr: 'رقم الأمر' }],
        },
      ],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_SCREEN');
    expect(error.message).toContain('orderId');
  });

  it('refuses a row action that reads a column the list does not show', () => {
    const error = refuse({
      screens: [
        {
          id: 'orders',
          titleAr: 'أوامر',
          type: 'list',
          endpoint: 'orders',
          columns: [{ key: 'number', labelAr: 'رقم الأمر' }],
          rowActions: [{ screen: 'change-status', field: 'number', from: 'id' }],
        },
        {
          id: 'change-status',
          titleAr: 'تغيير الحالة',
          type: 'form',
          endpoint: 'orders',
          fields: [{ key: 'number', labelAr: 'رقم الأمر' }],
        },
      ],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_SCREEN');
    expect(error.message).toContain('id');
  });

  it('keeps the roles an add-on brings, with the core permissions its capabilities need', () => {
    const manifest = parseManifest({
      ...base,
      coreCapabilities: ['masterdata.read', 'stock.adjust'],
      roles: [
        {
          code: 'MANUFACTURING_TECHNICIAN',
          nameAr: 'فني تصنيع',
          nameEn: 'Manufacturing technician',
          descriptionAr: 'يسجل الإنتاج.',
          permissions: ['plugin.manufacturing.view', 'inventory.items.read', 'inventory.stock.adjust'],
        },
      ],
    });
    expect(manifest.roles).toHaveLength(1);
    expect(manifest.roles![0].code).toBe('MANUFACTURING_TECHNICIAN');
    expect(manifest.roles![0].permissions).toEqual([
      'plugin.manufacturing.view',
      'inventory.items.read',
      'inventory.stock.adjust',
    ]);
  });

  it('refuses a role code that does not carry the add-on\'s own name', () => {
    const error = refuse({
      roles: [{ code: 'TECHNICIAN', nameAr: 'فني', nameEn: 'Technician', permissions: ['plugin.manufacturing.view'] }],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_ROLE');
    expect(error.message).toContain('MANUFACTURING_');
  });

  it('refuses a role that would hand out a core permission the add-on never asked to use', () => {
    const error = refuse({
      roles: [
        {
          code: 'MANUFACTURING_MANAGER',
          nameAr: 'مدير تصنيع',
          nameEn: 'Manufacturing manager',
          // No capability declares invoices, so an invoice permission is out of reach.
          permissions: ['plugin.manufacturing.view', 'sales.invoices.post'],
        },
      ],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_ROLE');
    expect(error.message).toContain('sales.invoices.post');
  });

  it('refuses a role with no permissions at all', () => {
    const error = refuse({
      roles: [{ code: 'MANUFACTURING_EMPTY', nameAr: 'فاضي', nameEn: 'Empty', permissions: [] }],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_ROLE');
    expect(error.message).toContain('صلاحية واحدة على الأقل');
  });

  it('refuses a permission that could be mistaken for a core one', () => {
    const error = refuse({
      permissions: [{ code: 'inventory.view', nameAr: 'عرض', nameEn: 'View' }],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_PERMISSION');
    expect(error.message).toContain('plugin.manufacturing.');
  });

  it('refuses a permission that belongs to another add-on', () => {
    const error = refuse({
      permissions: [{ code: 'plugin.pos.view', nameAr: 'عرض', nameEn: 'View' }],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_PERMISSION');
  });

  it('refuses an add-on that requires itself', () => {
    const error = refuse({ requires: ['manufacturing'] });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_ID');
    expect(error.message).toContain('تطلب نفسها');
  });

  it('refuses two screens with the same id', () => {
    const error = refuse({
      screens: [
        { id: 'boms', titleAr: 'أ', type: 'list', endpoint: 'boms' },
        { id: 'boms', titleAr: 'ب', type: 'list', endpoint: 'boms2' },
      ],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_SCREEN');
  });

  it('accepts a detail screen that shows one record and the tables beside it', () => {
    const manifest = parseManifest({
      ...base,
      screens: [
        { id: 'orders', titleAr: 'الأوامر', type: 'list', endpoint: 'orders' },
        {
          id: 'order-detail',
          titleAr: 'تفاصيل الأمر',
          type: 'detail',
          endpoint: 'orders/{orderId}',
          fields: [{ key: 'number', labelAr: 'رقم الأمر', type: 'text' }],
          sections: [
            {
              key: 'parts',
              titleAr: 'القطع',
              columns: [{ key: 'itemName', labelAr: 'الصنف', type: 'text' }],
            },
          ],
        },
      ],
    });
    const detail = manifest.screens.find((screen) => screen.id === 'order-detail');
    expect(detail?.type).toBe('detail');
    expect(detail?.endpoint).toBe('orders/{orderId}');
    expect(detail?.sections?.[0].key).toBe('parts');
  });

  it('opens a detail screen from a row, filling the placeholder its path carries', () => {
    const manifest = parseManifest({
      ...base,
      screens: [
        {
          id: 'orders',
          titleAr: 'الأوامر',
          type: 'list',
          endpoint: 'orders',
          columns: [{ key: 'id', labelAr: 'المعرّف', type: 'text' }],
          rowActions: [{ screen: 'order-detail', field: 'orderId', from: 'id' }],
        },
        {
          id: 'order-detail',
          titleAr: 'تفاصيل الأمر',
          type: 'detail',
          endpoint: 'orders/{orderId}',
          fields: [{ key: 'number', labelAr: 'رقم الأمر', type: 'text' }],
        },
      ],
    });
    expect(manifest.screens[0].rowActions?.[0].screen).toBe('order-detail');
  });

  it('refuses a row action that fills a name the detail path does not carry', () => {
    const error = refuse({
      screens: [
        {
          id: 'orders',
          titleAr: 'الأوامر',
          type: 'list',
          endpoint: 'orders',
          columns: [{ key: 'id', labelAr: 'المعرّف', type: 'text' }],
          rowActions: [{ screen: 'order-detail', field: 'orderNumber', from: 'id' }],
        },
        {
          id: 'order-detail',
          titleAr: 'تفاصيل الأمر',
          type: 'detail',
          endpoint: 'orders/{orderId}',
          fields: [{ key: 'number', labelAr: 'رقم الأمر', type: 'text' }],
        },
      ],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_SCREEN');
    expect(error.message).toContain('orderNumber');
  });

  it('refuses a detail screen with no fields, and sections on any other kind', () => {
    expect(
      refuse({
        screens: [{ id: 'order-detail', titleAr: 'تفاصيل', type: 'detail', endpoint: 'orders/{id}' }],
      }).code,
    ).toBe('PLUGIN_MANIFEST_BAD_SCREEN');
    expect(
      refuse({
        screens: [
          {
            id: 'boms',
            titleAr: 'قوايم',
            type: 'list',
            endpoint: 'boms',
            sections: [{ key: 'lines', titleAr: 'سطور' }],
          },
        ],
      }).code,
    ).toBe('PLUGIN_MANIFEST_BAD_SCREEN');
  });

  it('refuses a screen endpoint that tries to leave the add-on', () => {
    const error = refuse({
      screens: [{ id: 'boms', titleAr: 'أ', type: 'list', endpoint: '../core' }],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_SCREEN');
  });

  it('keeps a screen permission that the add-on declared, so the shell can gate the entry', () => {
    const manifest = parseManifest({
      ...base,
      screens: [
        {
          id: 'boms',
          titleAr: 'قوائم المواد',
          type: 'list',
          endpoint: 'boms',
          permission: 'plugin.manufacturing.view',
        },
      ],
    });
    expect(manifest.screens[0].permission).toBe('plugin.manufacturing.view');
  });

  it('refuses a screen that asks for a permission the add-on never declared', () => {
    const error = refuse({
      screens: [
        {
          id: 'boms',
          titleAr: 'قوائم المواد',
          type: 'list',
          endpoint: 'boms',
          permission: 'plugin.manufacturing.delete',
        },
      ],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_SCREEN');
    expect(error.message).toContain('plugin.manufacturing.delete');
  });

  it('accepts the core capability an add-on needs, and refuses one the frame does not offer', () => {
    const manifest = parseManifest({ ...base, coreCapabilities: ['journal.post'] });
    expect(manifest.coreCapabilities).toEqual(['journal.post']);

    const error = refuse({ coreCapabilities: ['payroll.run'] });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_CAPABILITY');
    expect(error.message).toContain('payroll.run');
  });

  it('refuses a migration file name that is not numbered', () => {
    const error = refuse({ migrations: ['init.sql'] });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_MIGRATION');
  });
});
