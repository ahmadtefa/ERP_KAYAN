#!/usr/bin/env node
// The steps file that travels inside the delivery ZIP.
//
// It is generated from the packages that are actually in the ZIP, never typed:
// a steps file that names a version the ZIP does not carry is worse than none.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';

const [zipDir, commit, runId, outPath] = process.argv.slice(2);
if (!zipDir || !commit || !runId || !outPath) {
  console.error('usage: make-delivery-steps.mjs <zip-dir> <commit> <run-id> <out-file>');
  process.exit(1);
}

const addonDir = join(import.meta.dirname, '..', '..', 'addons');
const addons = readdirSync(addonDir)
  .filter((name) => existsSync(join(addonDir, name, 'manifest.json')))
  .map((name) => JSON.parse(readFileSync(join(addonDir, name, 'manifest.json'), 'utf8')))
  .map((manifest) => ({ id: manifest.id, nameAr: manifest.nameAr, version: manifest.version }))
  .sort((a, b) => a.nameAr.localeCompare(b.nameAr, 'ar'));

const setups = readdirSync(zipDir).filter((name) => name.toLowerCase().endsWith('.exe')).sort();
const programSetup = setups.find((name) => /^Almarwa-Setup-/i.test(name)) ?? setups.find((name) => !/Addon/i.test(name)) ?? '';
const addonSetups = setups.filter((name) => /Almarwa-Addon-/i.test(name));

const lines = [];
lines.push('# خطوات التثبيت — نسخة المروه / كيان');
lines.push('');
lines.push(`- الكوميت: \`${commit}\``);
lines.push(`- تشغيل البناء والإثبات: https://github.com/ahmadtefa/ERP_KAYAN/actions/runs/${runId}`);
lines.push(`- عدد الملفات في الحزمة: ${setups.length} سيتاب`);
lines.push('');
lines.push('## اللي جوه الحزمة');
lines.push('');
lines.push('| الملف | إيه ده |');
lines.push('| --- | --- |');
if (programSetup) lines.push(`| \`${basename(programSetup)}\` | سيتاب البرنامج الكامل (السيرفر + قاعدة البيانات + واجهة سطح المكتب) |`);
for (const setup of addonSetups) lines.push(`| \`${basename(setup)}\` | سيتاب إضافة |`);
// Anything else that travels with the package is named too: a data file nobody
// mentions is a file nobody restores.
const others = readdirSync(zipDir)
  .filter((name) => !name.toLowerCase().endsWith('.exe'))
  .filter((name) => !['SHA256SUMS.txt', 'خطوات-التثبيت.md'].includes(name))
  .sort();
for (const other of others) {
  const label = /\.json$/i.test(other)
    ? 'ملف شركة جاهز (بيانات تجريبية: دورة زراعة وألبان) — يستورد من شاشة النسخ الاحتياطي'
    : 'ملف مع الحزمة';
  lines.push(`| \`${other}\` | ${label} |`);
}
lines.push('| `SHA256SUMS.txt` | بصمة كل ملف، عشان تتأكد إن الملف وصل سليم |');
lines.push('| `خطوات-التثبيت.md` | الملف ده |');
lines.push('');
// Only the add-ons whose Setup is actually in this ZIP: a delivery that names an
// add-on it does not carry is a promise the folder cannot keep.
const shipped = addons.filter((addon) =>
  addonSetups.some((setup) => new RegExp(`^Almarwa-Addon-${addon.id}-`, 'i').test(basename(setup))),
);
const later = addons.filter((addon) => !shipped.includes(addon));
lines.push('## إصدارات الإضافات في التسليم ده');
lines.push('');
lines.push('| الإضافة | الإصدار |');
lines.push('| --- | --- |');
for (const addon of shipped) lines.push(`| ${addon.nameAr} (\`${addon.id}\`) | ${addon.version} |`);
lines.push('');
lines.push('> الإضافات اللي ليها سيتاب هي اللي بتتركب لوحدها. أي إضافة تانية بتتفعّل من شاشة الإضافات بمفتاح التفعيل بتاعها.');
if (later.length > 0) {
  lines.push('');
  lines.push('**مش في التسليم ده:** ' + later.map((addon) => `${addon.nameAr} (${addon.version})`).join('، ') +
    ' — دول في تسليم تاني، ومساحتهم في البرنامج موجودة لكن الإضافة نفسها مش في الحزمة دي.');
}
lines.push('');
lines.push('## لو معاك حزمة قديمة');
lines.push('');
lines.push(`أي حزمة اتبنت قبل \`${commit}\` — استبدلها بالحزمة دي. الأقدم فيها عيب: فورم «جديد» (رأس جديد، أرض جديدة، أمر جديد) بيفتح على أول سجل موجود في القايمة، والحفظ بيكتب القيم دي فوق سجل جديد. متشغّلش النسخة القديمة ولا تجرّب عليها.`);
lines.push('');
lines.push('## قبل ما تبدأ');
lines.push('');
lines.push('1. اتأكد إن الملفات سليمة: من فولدر الحزمة شغّل');
lines.push('   `Get-FileHash .\\* -Algorithm SHA256` وقارن بـ`SHA256SUMS.txt`.');
lines.push('2. الحزمة دي **مافيهاش مولّد مفاتيح**. مفاتيح التفعيل بتيجي من المالك، مش من هنا.');
lines.push('3. التثبيت محتاج صلاحية مدير (بيركّب خدمة PostgreSQL على الويندوز).');
lines.push('');
lines.push('## خطوات التثبيت');
lines.push('');
lines.push('1. شغّل سيتاب البرنامج بالدبل كليك، ووافق على طلب صلاحية المدير.');
lines.push('2. كمّل شاشات السيتاب زي ما هي. في آخر شاشة سيب علامة «تشغيل البرنامج» وخلّيها، أو افتحه من سطح المكتب بعد كده.');
lines.push('3. أول تشغيل بيسألك على بيانات الشركة وحساب المدير. املأهم واحفظهم في مكان آمن.');
lines.push('4. بعد ما تدخل على البرنامج، من «الإضافات»: ركّب سيتاب الإضافة اللي عايزها (كل إضافة ليها سيتاب في الحزمة)، وبعدها فعّلها للشركة بمفتاح التفعيل بتاعها.');
lines.push('5. من «إعدادات الإضافة» اختار حسابات الترحيل اللي الإضافة هترحّل عليها. التفعيل بيملا اللي بيلاقيه من دليل حسابات الشركة، والناقص بيظهر «غير محدد» لحد ما تختاره.');
lines.push('');
lines.push('## حاجة بتحصل لوحدها لازم تعرفها');
lines.push('');
lines.push('1. **قيد المصاريف العامة الشهرية بيتعمل لوحده.** أول كل شهر، وطالما إضافة الزراعة مفعّلة والشركة فيها «مصاريف عامة شهرية» أو نسبة، البرنامج بيرحّل قيد الشهر **من غير ما حد يدوس أي زرار**، وباسم حساب مدير الشركة، ومكتوب في سجل البرنامج بالقيد اللي اتعمل. القيد بيتعمل مرة واحدة في الشهر — لو حاولت تعمله من الشاشة تاني بيترفض ويقولك رقم القيد الموجود. لو مش عايزه يحصل لوحده، سيبت المبلغ والنسبة صفر في «إعدادات الزراعة».');
lines.push('2. **الإضافة بتحتاج شبكة.** مفيش تسجيل أوفلاين في إضافات المزرعة: لو الشبكة قطعت، العملية بترفض برسالة وبتتسجلش نصف عملية. (طابور الأوفلاين الموجود في البرنامج بتاع الكاشير بس.)');
lines.push('3. **تحذير «الحزمة مش موقّعة».** لو ركّبت الإضافة من سيتاب الإضافة (زي ما الخطوات دي بتقول) — مش هيظهر أي تحذير. لو رفعت ملف `.kplugin` بإيدك من شاشة الإضافات — هيظهر تحذير إن الحزمة مش موقّعة، ومعاه زرار «تأكيد التركيب». دوسه وكمّل. الحزم في التسليم ده مش موقّعة، وده متوقع.');
lines.push('');
lines.push('## حاجات معروفة ولسه متصلحتش');
lines.push('');
lines.push('1. في شاشات البرنامج الأساسية (كيان) — مش إضافات المزرعة — عنوان خانة التاريخ بيلامس حد الخانة بدل ما يقعد فوقها بمسافة. متفقين إنه يتصلح بعد التسليم ده، عشان الإصلاح بيمسّ ستايل كل الفورمات في البرنامج ومحتاج مراجعة بصرية لوحده.');
lines.push('');
if (others.length > 0) {
  lines.push('## ملف البيانات التجريبي');
  lines.push('');
  lines.push('1. اعمل **شركة جديدة** من شاشة الشركات — الملف بيترفض على شركة فيها شغل حقيقي، وده مقصود.');
  lines.push('2. ادخل الشركة الجديدة، وروح «النسخ الاحتياطي» → استرجاع، واختار الملف، وأكّد الاستبدال.');
  lines.push('3. بعد الاسترجاع هتلاقي دورة زراعة كاملة (أرض، دورة، إيجار، مستلزمات، حصاد بقيود دفعه) ورأس ألبان وحلبات ومنافذ بيع.');
  lines.push('');
}
lines.push('## قبل ما تسلّم الشغل لعملاء حقيقيين');
lines.push('');
lines.push('1. اعمل نسخة احتياطية كاملة من «النسخ الاحتياطي» وجرّب استرجاعها على شركة تجريبية.');
lines.push('2. راجع «دليل الحسابات» واتأكد إن الحسابات اللي الإضافات بترحّل عليها موجودة (مصروفات، مخزون، إنتاج تام، نقدية، مصروفات مستحقة).');
lines.push('3. جرّب دورة كاملة على شركة تجريبية: شراء نقدي، بيعة نقدية، صرف مخزون، وتقرير أرباح — قبل أي بيانات حقيقية.');
lines.push('');
writeFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');
console.log(`steps written: ${outPath} (${setups.length} setups, ${addons.length} add-ons)`);
