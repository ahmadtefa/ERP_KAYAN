/// Backup and restore refusals.
///
/// Refusals that are not 400s. Each code is valid for one status only; the sentence is reviewed and the server detail is never shown (it can name files, folders and original errors).
library;

const backupRefusals = <String, ({int status, List<String> text})>{
  'BACKUP_RESTORE_DATA_CONFLICT': (status: 409, text: [
    'الملف فيه سجلات تتعارض مع سجلات موجودة بالفعل على هذا الجهاز، غالبًا لأن نفس الملف استُعيد قبل ذلك في شركة أخرى. لم يتغير شيء. استعد الملف في الشركة التي أُخذ منها، أو استخدم نسخة أخذتها من هذه الشركة.',
    'The file holds records that clash with records already on this installation, usually because the same file was restored into another company before. Nothing was changed. Restore it in the company it came from, or use a backup taken from this company.',
  ]),
  'BACKUP_RESTORE_FAILED': (status: 409, text: [
    'تعذّر إكمال الاستعادة وتم التراجع عنها بالكامل. لم يتغير شيء. أعد المحاولة، وإن تكرر ذلك فاحتفظ بالملف وتواصل مع الدعم.',
    'The restore could not be completed and was rolled back. Nothing was changed. Try again; if it repeats, keep the file and contact support.',
  ]),
  'BACKUP_DELETE_LAST': (status: 409, text: [
    'هذه آخر نسخة احتياطية على الخادم، وحذفها لا يترك طريقًا للرجوع. أنشئ نسخة احتياطية أخرى أولًا ثم احذف هذه.',
    'This is the last backup on the server, and deleting it would leave no way back. Create another backup first, then delete this one.',
  ]),
  'BACKUP_DELETE_IN_USE': (status: 409, text: [
    'لا يمكن حذف هذه النسخة الآن: إما أن استعادة تعمل حاليًا أو أنها نسخة الحماية التي تحتاجها استعادة متوقفة. انتظر انتهاء الاستعادة أو أنهِ الاسترداد أولًا ثم حاول مرة أخرى.',
    'This backup cannot be deleted now: a restore is running, or it is the protective copy an interrupted restore still needs. Wait for the restore to finish, or resolve the recovery first, then try again.',
  ]),
  'FULL_BACKUP_INCOMPLETE': (status: 503, text: [
    'النسخة الكاملة تُؤخذ من زر «إنشاء نسخة كاملة للنظام». هذا الزر ينشئ أرشيف قاعدة البيانات فقط، ولم تُنشأ أي نسخة كاملة. بياناتك لم تتأثر. استخدم «إنشاء نسخة كاملة للنظام» ليأخذ قاعدة البيانات والملفات والترخيص معًا، أو «إنشاء أرشيف قاعدة البيانات على الخادم» إن أردت قاعدة البيانات وحدها.',
    'A complete backup is taken with the «Create a complete system backup» button. This button makes a database archive only, and no complete backup was created. Your data is not affected. Use «Create a complete system backup» to take the database, the files and the licence together, or «Create a database archive on the server» if you want the database alone.',
  ]),
  'FULL_BACKUP_FAILURE_NOT_RECORDED': (status: 503, text: [
    'النسخة الاحتياطية الكاملة غير متاحة ولم تُنشأ أي نسخة، كما تعذر تسجيل المحاولة. بياناتك لم تتأثر. حاول لاحقًا وإن تكرر الخطأ فتواصل مع الدعم.',
    'The complete backup is unavailable, no backup was created, and the attempt could not be recorded. Your data is not affected. Try again later; if it repeats, contact support.',
  ]),
  'FULL_RESTORE_UNAVAILABLE': (status: 503, text: [
    'الاستعادة الكاملة متوقفة على هذا الجهاز لحماية البيانات حتى تكتمل ضمانات الأمان. لم يتغير شيء. استخدم استعادة الشركة أو تواصل مع الدعم.',
    'Full restore is turned off on this machine to protect your data until every safeguard is in place. Nothing was changed. Use a company restore instead, or contact support.',
  ]),
  'RESTORE_FAILED_RECOVERY_FAILED': (status: 503, text: [
    'فشلت الاستعادة وفشل الاسترداد التلقائي أيضًا. لا تدخل بيانات. استعد يدويًا من نسخة الحماية الموجودة في مجلد النسخ الاحتياطية أو تواصل مع الدعم فورًا.',
    'The restore failed and the automatic recovery failed too. Do not enter data. Restore manually from the safety backup in the backup folder, or contact support right away.',
  ]),
};
