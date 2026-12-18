/// Saving a downloaded file.
///
/// What the program says when it could not put a file where the person asked. These come from the program, not the server, so the sentence is written here instead of being passed through as untrusted text.
library;

/// Backup and restore refusals that are not 400s. Each code is valid for one
/// status only; the sentence is reviewed, the server detail is never shown
/// (it can name files, folders and original errors).
/// What this program says when it could not put the file where the person
/// asked. These come from the program, not the server, so the sentence is
/// written here instead of being passed through as untrusted text - which is
/// what turned a save that failed into "an unexpected error occurred".
const downloadSaveRefusals = <String, List<String>>{
  'DOWNLOAD_SAVE_UNAVAILABLE': [
    'الخادم أرسل الملف، لكن نافذة الحفظ لم تُفتح على هذا الجهاز فلم يُحفظ شيء. أعد المحاولة، وإن تكرر ذلك احفظ الملف من جهاز آخر.',
    'The server sent the file, but the Save As window could not be opened on this computer, so nothing was saved. Try again, and if it repeats, save it from another computer.',
  ],
  'DOWNLOAD_SAVE_CANCELLED': [
    'أُغلقت نافذة الحفظ بدون اختيار مكان، فلم يُحفظ الملف. أعد المحاولة واختر مكانًا على الجهاز.',
    'The Save As window was closed without choosing a place, so the file was not saved. Try again and choose a folder on this computer.',
  ],
  'DOWNLOAD_SAVE_SIZE_MISMATCH': [
    'حُفظ الملف، لكن حجمه على الجهاز لا يطابق ما أرسله الخادم. افتحه للتأكد، أو نزّله مرة أخرى في مجلد آخر.',
    'The file was saved, but its size on this computer does not match what the server sent. Open it to check, or download it again to another folder.',
  ],
};
