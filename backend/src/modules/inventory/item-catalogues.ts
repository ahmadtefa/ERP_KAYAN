/**
 * A ready catalogue per activity: the items a shop of that kind sells, so a new
 * company starts with a shelf instead of an empty screen.
 *
 * Codes follow the program's own habit - three letters for the activity and
 * three digits for the item - and are what makes the load safe to repeat: a
 * code that is already in the company is left alone, so pressing the button
 * twice adds nothing the second time.
 *
 * Prices are Egyptian market prices at the end of 2026, sale and cost, in the
 * company's currency. They are a starting point a shop edits, not a price list.
 */
export type CatalogueActivity =
  | 'GROCERY'
  | 'CLOTHING'
  | 'AUTO_PARTS'
  | 'HOUSEHOLD'
  | 'BUILDING'
  | 'PHARMACY'
  | 'OFFICE'
  | 'ELECTRICAL';

export interface CatalogueItem {
  code: string;
  nameAr: string;
  nameEn: string;
  unit: string;
  salePrice: string;
  cost: string;
}

export interface Catalogue {
  nameAr: string;
  nameEn: string;
  items: CatalogueItem[];
}

export const ITEM_CATALOGUES: Record<CatalogueActivity, Catalogue> = {
  GROCERY: {
    nameAr: 'بقالة',
    nameEn: 'Grocery',
    items: [
      { code: 'GRC001', nameAr: 'أرز مصري ١ كجم', nameEn: 'Egyptian rice 1 kg', unit: 'كيس', salePrice: '32.0000', cost: '26.0000' },
      { code: 'GRC002', nameAr: 'سكر أبيض ١ كجم', nameEn: 'White sugar 1 kg', unit: 'كيس', salePrice: '38.0000', cost: '32.0000' },
      { code: 'GRC003', nameAr: 'زيت عافية ١ لتر', nameEn: 'Afia oil 1 L', unit: 'زجاجة', salePrice: '78.0000', cost: '68.0000' },
      { code: 'GRC004', nameAr: 'مكرونة إيطالية ٤٠٠ جم', nameEn: 'Italian pasta 400 g', unit: 'كيس', salePrice: '16.0000', cost: '12.5000' },
      { code: 'GRC005', nameAr: 'شاي العروسة ٢٥٠ جم', nameEn: 'El Arosa tea 250 g', unit: 'علبة', salePrice: '62.0000', cost: '52.0000' },
      { code: 'GRC006', nameAr: 'نسكافيه ٢٠٠ جم', nameEn: 'Nescafe 200 g', unit: 'برطمان', salePrice: '145.0000', cost: '126.0000' },
      { code: 'GRC007', nameAr: 'صلصة طماطم ٣٢٠ جم', nameEn: 'Tomato paste 320 g', unit: 'علبة', salePrice: '18.0000', cost: '14.0000' },
      { code: 'GRC008', nameAr: 'دقيق فاخر ١ كجم', nameEn: 'Fine flour 1 kg', unit: 'كيس', salePrice: '24.0000', cost: '19.0000' },
      { code: 'GRC009', nameAr: 'جبنة رومي ١ كجم', nameEn: 'Roumi cheese 1 kg', unit: 'كيلو', salePrice: '320.0000', cost: '285.0000' },
      { code: 'GRC010', nameAr: 'لبن جهينة ١ لتر', nameEn: 'Juhayna milk 1 L', unit: 'عبوة', salePrice: '34.0000', cost: '29.0000' },
    ],
  },
  CLOTHING: {
    nameAr: 'ملابس وأحذية',
    nameEn: 'Clothing and shoes',
    items: [
      { code: 'CLT001', nameAr: 'تيشيرت قطن رجالي', nameEn: 'Men cotton t-shirt', unit: 'قطعة', salePrice: '250.0000', cost: '160.0000' },
      { code: 'CLT002', nameAr: 'بنطلون جينز رجالي', nameEn: 'Men jeans', unit: 'قطعة', salePrice: '650.0000', cost: '430.0000' },
      { code: 'CLT003', nameAr: 'قميص رجالي كلاسيك', nameEn: 'Men classic shirt', unit: 'قطعة', salePrice: '480.0000', cost: '320.0000' },
      { code: 'CLT004', nameAr: 'فستان نسائي صيفي', nameEn: 'Women summer dress', unit: 'قطعة', salePrice: '720.0000', cost: '480.0000' },
      { code: 'CLT005', nameAr: 'بلوزة نسائية', nameEn: 'Women blouse', unit: 'قطعة', salePrice: '320.0000', cost: '200.0000' },
      { code: 'CLT006', nameAr: 'حذاء رياضي رجالي', nameEn: 'Men sneakers', unit: 'زوج', salePrice: '1250.0000', cost: '900.0000' },
      { code: 'CLT007', nameAr: 'حذاء نسائي بكعب', nameEn: 'Women heeled shoes', unit: 'زوج', salePrice: '950.0000', cost: '650.0000' },
      { code: 'CLT008', nameAr: 'جاكيت شتوي رجالي', nameEn: 'Men winter jacket', unit: 'قطعة', salePrice: '1400.0000', cost: '1000.0000' },
      { code: 'CLT009', nameAr: 'شراب قطن ٣ أزواج', nameEn: 'Cotton socks 3 pairs', unit: 'باكو', salePrice: '120.0000', cost: '80.0000' },
      { code: 'CLT010', nameAr: 'حزام جلد طبيعي', nameEn: 'Leather belt', unit: 'قطعة', salePrice: '380.0000', cost: '240.0000' },
    ],
  },
  AUTO_PARTS: {
    nameAr: 'قطع غيار سيارات',
    nameEn: 'Car spare parts',
    items: [
      { code: 'AUT001', nameAr: 'فلتر زيت تويوتا', nameEn: 'Toyota oil filter', unit: 'قطعة', salePrice: '180.0000', cost: '140.0000' },
      { code: 'AUT002', nameAr: 'فلتر هواء هيونداي', nameEn: 'Hyundai air filter', unit: 'قطعة', salePrice: '220.0000', cost: '175.0000' },
      { code: 'AUT003', nameAr: 'طقم فرامل أمامي لانسر', nameEn: 'Lancer front brake set', unit: 'طقم', salePrice: '950.0000', cost: '780.0000' },
      { code: 'AUT004', nameAr: 'بطارية ٧٠ أمبير', nameEn: 'Battery 70 Ah', unit: 'قطعة', salePrice: '2400.0000', cost: '2050.0000' },
      { code: 'AUT005', nameAr: 'مساعدين خلفي فيرنا', nameEn: 'Verna rear shock absorbers', unit: 'قطعة', salePrice: '1100.0000', cost: '880.0000' },
      { code: 'AUT006', nameAr: 'سير كاتينة كيا', nameEn: 'Kia timing belt', unit: 'قطعة', salePrice: '1650.0000', cost: '1350.0000' },
      { code: 'AUT007', nameAr: 'زيت موتور 5W-30 ٤ لتر', nameEn: 'Engine oil 5W-30 4 L', unit: 'عبوة', salePrice: '1450.0000', cost: '1250.0000' },
      { code: 'AUT008', nameAr: 'بوجيهات NGK ٤ حبة', nameEn: 'NGK spark plugs (4)', unit: 'طقم', salePrice: '480.0000', cost: '380.0000' },
      { code: 'AUT009', nameAr: 'مروحة تبريد نوبيرا', nameEn: 'Nubira cooling fan', unit: 'قطعة', salePrice: '1250.0000', cost: '1000.0000' },
      { code: 'AUT010', nameAr: 'إطار 195/65 R15', nameEn: 'Tyre 195/65 R15', unit: 'قطعة', salePrice: '2350.0000', cost: '2000.0000' },
    ],
  },
  HOUSEHOLD: {
    nameAr: 'أدوات منزلية',
    nameEn: 'Household goods',
    items: [
      { code: 'HOM001', nameAr: 'طقم حلل استانلس ٨ قطع', nameEn: 'Steel cookware set 8 pcs', unit: 'طقم', salePrice: '3200.0000', cost: '2450.0000' },
      { code: 'HOM002', nameAr: 'طقم أكواب زجاج ٦', nameEn: 'Glass cups set of 6', unit: 'طقم', salePrice: '240.0000', cost: '165.0000' },
      { code: 'HOM003', nameAr: 'مقلاة تيفال ٢٦ سم', nameEn: 'Tefal pan 26 cm', unit: 'قطعة', salePrice: '650.0000', cost: '480.0000' },
      { code: 'HOM004', nameAr: 'طقم سكاكين ٥', nameEn: 'Knife set of 5', unit: 'طقم', salePrice: '420.0000', cost: '300.0000' },
      { code: 'HOM005', nameAr: 'مكنسة كهربائية ١٨٠٠ وات', nameEn: 'Vacuum cleaner 1800 W', unit: 'قطعة', salePrice: '3800.0000', cost: '3050.0000' },
      { code: 'HOM006', nameAr: 'طقم ملايات قطن', nameEn: 'Cotton bed sheet set', unit: 'طقم', salePrice: '780.0000', cost: '560.0000' },
      { code: 'HOM007', nameAr: 'بطانية صوف', nameEn: 'Wool blanket', unit: 'قطعة', salePrice: '550.0000', cost: '400.0000' },
      { code: 'HOM008', nameAr: 'مروحة استاند', nameEn: 'Stand fan', unit: 'قطعة', salePrice: '950.0000', cost: '720.0000' },
      { code: 'HOM009', nameAr: 'طقم توابل ١٢ برطمان', nameEn: 'Spice jars set of 12', unit: 'طقم', salePrice: '180.0000', cost: '120.0000' },
      { code: 'HOM010', nameAr: 'صينية تقديم استانلس', nameEn: 'Steel serving tray', unit: 'قطعة', salePrice: '260.0000', cost: '180.0000' },
    ],
  },
  BUILDING: {
    nameAr: 'مواد بناء',
    nameEn: 'Building materials',
    items: [
      { code: 'BLD001', nameAr: 'أسمنت بورتلاندي ٥٠ كجم', nameEn: 'Portland cement 50 kg', unit: 'شيكارة', salePrice: '240.0000', cost: '215.0000' },
      { code: 'BLD002', nameAr: 'حديد تسليح ١٢ مم', nameEn: 'Rebar 12 mm', unit: 'طن', salePrice: '42000.0000', cost: '39500.0000' },
      { code: 'BLD003', nameAr: 'رمل مغسول', nameEn: 'Washed sand', unit: 'متر مكعب', salePrice: '320.0000', cost: '260.0000' },
      { code: 'BLD004', nameAr: 'طوب طفلي ٢٥×١٢', nameEn: 'Clay brick 25x12', unit: 'ألف طوبة', salePrice: '3800.0000', cost: '3300.0000' },
      { code: 'BLD005', nameAr: 'سيراميك ٦٠×٦٠', nameEn: 'Ceramic tiles 60x60', unit: 'متر مربع', salePrice: '320.0000', cost: '250.0000' },
      { code: 'BLD006', nameAr: 'دهان بلاستيك ٢٠ لتر', nameEn: 'Plastic paint 20 L', unit: 'بستلة', salePrice: '1450.0000', cost: '1200.0000' },
      { code: 'BLD007', nameAr: 'مواسير PVC ٤ بوصة', nameEn: 'PVC pipe 4 inch', unit: 'قطعة', salePrice: '180.0000', cost: '140.0000' },
      { code: 'BLD008', nameAr: 'كابل كهرباء ٣×٢.٥', nameEn: 'Cable 3x2.5', unit: 'لفة', salePrice: '1850.0000', cost: '1600.0000' },
      { code: 'BLD009', nameAr: 'جبس بورد ١٢ مم', nameEn: 'Gypsum board 12 mm', unit: 'لوح', salePrice: '145.0000', cost: '118.0000' },
      { code: 'BLD010', nameAr: 'سيراميك أرضيات ٣٠×٣٠', nameEn: 'Floor tiles 30x30', unit: 'متر مربع', salePrice: '140.0000', cost: '105.0000' },
    ],
  },
  PHARMACY: {
    nameAr: 'صيدلية',
    nameEn: 'Pharmacy',
    items: [
      { code: 'PHR001', nameAr: 'بنادول أدفانس ٢٤ قرص', nameEn: 'Panadol Advance 24 tabs', unit: 'علبة', salePrice: '60.0000', cost: '48.0000' },
      { code: 'PHR002', nameAr: 'أوجمنتين ١ جم ١٤ قرص', nameEn: 'Augmentin 1 g 14 tabs', unit: 'علبة', salePrice: '185.0000', cost: '158.0000' },
      { code: 'PHR003', nameAr: 'كونجستال ٢٠ قرص', nameEn: 'Congestal 20 tabs', unit: 'علبة', salePrice: '45.0000', cost: '36.0000' },
      { code: 'PHR004', nameAr: 'فيتامين سي ١٠٠٠ مجم', nameEn: 'Vitamin C 1000 mg', unit: 'علبة', salePrice: '120.0000', cost: '96.0000' },
      { code: 'PHR005', nameAr: 'كمادات أولويز', nameEn: 'Always pads', unit: 'باكو', salePrice: '55.0000', cost: '42.0000' },
      { code: 'PHR006', nameAr: 'مطهر بيتادين ١٢٠ مل', nameEn: 'Betadine 120 ml', unit: 'زجاجة', salePrice: '48.0000', cost: '38.0000' },
      { code: 'PHR007', nameAr: 'قناع طبي ٥٠ قطعة', nameEn: 'Medical mask 50 pcs', unit: 'باكو', salePrice: '75.0000', cost: '55.0000' },
      { code: 'PHR008', nameAr: 'شاش طبي ١٠ سم', nameEn: 'Gauze 10 cm', unit: 'لفة', salePrice: '25.0000', cost: '18.0000' },
      { code: 'PHR009', nameAr: 'سرنجة ٥ مل ١٠٠ قطعة', nameEn: 'Syringe 5 ml (100)', unit: 'باكو', salePrice: '180.0000', cost: '145.0000' },
      { code: 'PHR010', nameAr: 'جهاز قياس ضغط رقمي', nameEn: 'Digital blood pressure monitor', unit: 'قطعة', salePrice: '1450.0000', cost: '1200.0000' },
    ],
  },
  OFFICE: {
    nameAr: 'مستلزمات مكتبية',
    nameEn: 'Office supplies',
    items: [
      { code: 'OFC001', nameAr: 'ورق A4 ٨٠ جم رزمة', nameEn: 'A4 paper 80 g ream', unit: 'رزمة', salePrice: '145.0000', cost: '118.0000' },
      { code: 'OFC002', nameAr: 'قلم جاف أزرق ١٢', nameEn: 'Blue ballpoint pens (12)', unit: 'باكو', salePrice: '60.0000', cost: '42.0000' },
      { code: 'OFC003', nameAr: 'دفتر ١٠٠ ورقة', nameEn: 'Notebook 100 sheets', unit: 'قطعة', salePrice: '35.0000', cost: '24.0000' },
      { code: 'OFC004', nameAr: 'ملف بلاستيك', nameEn: 'Plastic file', unit: 'قطعة', salePrice: '18.0000', cost: '11.0000' },
      { code: 'OFC005', nameAr: 'دباسة ٢٤/٦', nameEn: 'Stapler 24/6', unit: 'قطعة', salePrice: '95.0000', cost: '70.0000' },
      { code: 'OFC006', nameAr: 'خرامة ورق', nameEn: 'Paper punch', unit: 'قطعة', salePrice: '85.0000', cost: '60.0000' },
      { code: 'OFC007', nameAr: 'حبر طابعة HP 85A', nameEn: 'HP 85A toner', unit: 'خرطوشة', salePrice: '1850.0000', cost: '1600.0000' },
      { code: 'OFC008', nameAr: 'ظرف A4 ١٠٠ قطعة', nameEn: 'A4 envelopes (100)', unit: 'باكو', salePrice: '120.0000', cost: '95.0000' },
      { code: 'OFC009', nameAr: 'سبورة بيضاء ٩٠×١٢٠', nameEn: 'Whiteboard 90x120', unit: 'قطعة', salePrice: '780.0000', cost: '620.0000' },
      { code: 'OFC010', nameAr: 'ورق فاكس رول', nameEn: 'Fax roll', unit: 'لفة', salePrice: '45.0000', cost: '32.0000' },
    ],
  },
  ELECTRICAL: {
    nameAr: 'أجهزة كهربائية',
    nameEn: 'Electrical appliances',
    items: [
      { code: 'ELC001', nameAr: 'تكييف ١.٥ حصان', nameEn: 'Air conditioner 1.5 HP', unit: 'قطعة', salePrice: '28500.0000', cost: '25000.0000' },
      { code: 'ELC002', nameAr: 'ثلاجة ١٦ قدم', nameEn: 'Refrigerator 16 ft', unit: 'قطعة', salePrice: '32000.0000', cost: '28500.0000' },
      { code: 'ELC003', nameAr: 'غسالة أوتوماتيك ٨ كجم', nameEn: 'Washing machine 8 kg', unit: 'قطعة', salePrice: '21500.0000', cost: '19000.0000' },
      { code: 'ELC004', nameAr: 'بوتاجاز ٥ شعلة', nameEn: 'Cooker 5 burners', unit: 'قطعة', salePrice: '18500.0000', cost: '16200.0000' },
      { code: 'ELC005', nameAr: 'ميكروويف ٢٥ لتر', nameEn: 'Microwave 25 L', unit: 'قطعة', salePrice: '7200.0000', cost: '6100.0000' },
      { code: 'ELC006', nameAr: 'تلفزيون ٤٣ بوصة', nameEn: 'Television 43 inch', unit: 'قطعة', salePrice: '14500.0000', cost: '12800.0000' },
      { code: 'ELC007', nameAr: 'خلاط ٤٠٠ وات', nameEn: 'Blender 400 W', unit: 'قطعة', salePrice: '1650.0000', cost: '1300.0000' },
      { code: 'ELC008', nameAr: 'سخان كهربائي ٥٠ لتر', nameEn: 'Water heater 50 L', unit: 'قطعة', salePrice: '4800.0000', cost: '4100.0000' },
      { code: 'ELC009', nameAr: 'مكواة بخار', nameEn: 'Steam iron', unit: 'قطعة', salePrice: '950.0000', cost: '760.0000' },
      { code: 'ELC010', nameAr: 'رسيفر HD', nameEn: 'HD receiver', unit: 'قطعة', salePrice: '850.0000', cost: '690.0000' },
    ],
  },
};

export const CATALOGUE_ACTIVITIES = Object.keys(ITEM_CATALOGUES) as CatalogueActivity[];

/** The client the loader needs: a company's items, and a transaction to write in. */
export interface CatalogueClient {
  item: {
    findMany(args: {
      where: { companyId: string; code: { in: string[] } };
      select: { code: true };
    }): Promise<Array<{ code: string }>>;
  };
  $transaction<T>(work: (tx: CatalogueTx) => Promise<T>): Promise<T>;
}

export interface CatalogueTx {
  item: {
    create(args: { data: Record<string, unknown> }): Promise<{ id: string }>;
  };
  itemUnit: {
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
  };
}

export interface CatalogueResult {
  activity: string;
  nameAr: string;
  nameEn: string;
  created: number;
  skipped: number;
  items: string[];
}

/**
 * Writes the activity's items into a company, once.
 *
 * An item whose code is already in the company is left alone: the second press
 * adds nothing, and a price the shop edited is not put back. Every written item
 * carries the factor-1 row for its base unit, the same row the item form writes,
 * so a loaded item behaves like a typed one from its first day.
 */
export async function applyItemCatalogue(
  client: CatalogueClient,
  options: { companyId: string; userId: string; activity: string },
): Promise<CatalogueResult> {
  const catalogue = ITEM_CATALOGUES[options.activity as CatalogueActivity];
  if (!catalogue) {
    const error = new Error(
      `Unknown activity "${options.activity}". Choose one of: ${CATALOGUE_ACTIVITIES.join(', ')}.`,
    );
    (error as Error & { code?: string; params?: unknown }).code = 'ITEM_CATALOGUE_UNKNOWN';
    (error as Error & { params?: unknown }).params = { activities: CATALOGUE_ACTIVITIES };
    throw error;
  }
  const codes = catalogue.items.map((entry) => entry.code);
  const existing = await client.item.findMany({
    where: { companyId: options.companyId, code: { in: codes } },
    select: { code: true },
  });
  const taken = new Set(existing.map((row) => row.code));
  const fresh = catalogue.items.filter((entry) => !taken.has(entry.code));
  if (fresh.length > 0) {
    await client.$transaction(async (tx) => {
      for (const entry of fresh) {
        const item = await tx.item.create({
          data: {
            companyId: options.companyId,
            code: entry.code,
            nameEn: entry.nameEn,
            nameAr: entry.nameAr,
            unit: entry.unit,
            salePrice: entry.salePrice,
            purchasePrice: entry.cost,
            isStockTracked: true,
            createdBy: options.userId,
            updatedBy: options.userId,
          },
        });
        await tx.itemUnit.create({
          data: {
            itemId: item.id,
            unit: entry.unit,
            factor: 1,
            isDefaultSale: true,
            isDefaultPurchase: true,
          },
        });
      }
    });
  }
  return {
    activity: options.activity,
    nameAr: catalogue.nameAr,
    nameEn: catalogue.nameEn,
    created: fresh.length,
    skipped: taken.size,
    items: fresh.map((entry) => entry.code),
  };
}
