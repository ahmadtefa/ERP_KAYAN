; Arabic text for the المروه installer.
;
; It lives in this repository on purpose. The Inno Setup installation on a build
; machine does not ship an Arabic translation, and a build that asks the
; compiler for a file the machine may not have stops for a reason that has
; nothing to do with this code. Everything below overrides one message of
; Default.isl; any message not listed here stays English rather than blank.
;
; Placeholders such as %1 and %2 are part of the message and must be kept.

[LangOptions]
LanguageName=Arabic
LanguageID=$0401
LanguageCodePage=1256
DialogFontName=Segoe UI
DialogFontSize=9
WelcomeFontName=Segoe UI
WelcomeFontSize=12
TitleFontName=Segoe UI
TitleFontSize=29
CopyrightFontName=Segoe UI
CopyrightFontSize=8

[Messages]
SetupAppTitle=إعداد
SetupWindowTitle=إعداد - %1
UninstallAppFullTitle=إزالة %1
UninstallAppTitle=إزالة
ButtonBack=< رجوع
ButtonNext=التالي >
ButtonInstall=تثبيت
ButtonCancel=إلغاء
ButtonFinish=إنهاء
ButtonBrowse=استعراض...
ButtonYes=نعم
ButtonNo=لا
ButtonOK=موافق
WelcomeLabel1=مرحبًا بك في إعداد [name]
WelcomeLabel2=سيتم تثبيت [name/ver] على جهاز الكمبيوتر هذا.%n%nيُنصح بإغلاق بقية البرامج قبل المتابعة.
WelcomeLabel1NoIcon=مرحبًا بك في إعداد [name]
FinishedHeadingLabel=انتهى إعداد [name]
FinishedLabel=تم تثبيت [name] على جهاز الكمبيوتر هذا. يمكنك تشغيل البرنامج بالنقر على أيقونته.
ConfirmUninstall=هل تريد بالتأكيد إزالة %1 وكل مكوناته؟
ExitSetupTitle=الخروج من الإعداد
ExitSetupMessage=لم يكتمل الإعداد. إذا خرجت الآن لن يُثبَّت البرنامج.%n%nهل تريد الخروج من الإعداد؟
UninstallStatusLabel=جارٍ إزالة %1 من جهاز الكمبيوتر هذا، برجاء الانتظار.
UninstalledAll=تمت إزالة %1 بنجاح من جهاز الكمبيوتر هذا.
