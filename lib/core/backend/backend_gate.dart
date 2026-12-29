import 'dart:async';
import 'dart:io';
import 'dart:ui' show AppExitResponse;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/theme/app_theme.dart';
import '../../shared/widgets/company_setup_form.dart';
import '../config/app_config.dart';
import '../platform/browser_actions.dart';
import '../../features/data/presentation/providers/data_providers.dart';
import 'company_setup_data.dart';
import 'local_backend.dart';
import 'startup_stage.dart';

/// Whether this copy of the program owns its API server.
///
/// Only a release build on a desktop platform does. A debug build is a
/// developer's machine, where the server is already running in a terminal and
/// starting a second one would fight it for the database; a web build has no
/// processes to start at all.
bool get ownsItsBackend =>
    !kIsWeb && kReleaseMode && (Platform.isWindows || Platform.isLinux || Platform.isMacOS);

/// Which screen the gate shows for a given backend state.
///
/// This decision is a separate, testable function because it has already been
/// wrong once in exactly the way that matters most: the "database is empty,
/// ask who the first administrator is" status has no server address and no
/// problem message, so a guard written as "not ready and no problem means
/// carry on" swallowed it and opened the whole program against a server that
/// was never started. On a real first install that looked like «تعذر
/// الوصول إلى الخادم» forever, with the setup screen unreachable. The order
/// below is the fix: an empty database is asked about FIRST, before any
/// "carry on" shortcut, and the regression tests pin every branch.
enum BackendGateScreen { passthrough, waiting, firstAdministrator, ready, failed }

BackendGateScreen backendGateScreenFor({
  required LocalBackendStatus? status,
  required bool working,
}) {
  // Nothing decided yet: a desktop copy is still starting its server, or
  // this build never starts one (development, web) and carries on as before.
  if (status == null) {
    return working ? BackendGateScreen.waiting : BackendGateScreen.passthrough;
  }
  // An empty database is a question for the person in front of the machine,
  // never a reason to open the program against a server that does not exist.
  if (status.needsFirstAdministrator) {
    return BackendGateScreen.firstAdministrator;
  }
  if (status.isReady) return BackendGateScreen.ready;
  // No address and no complaint: a build that does not own a server (the web
  // stub). It must not be confused with the empty-database state above.
  if (status.problem == null) return BackendGateScreen.passthrough;
  // A failure is on record; while a retry runs, say so instead of leaving
  // the old refusal on screen as if nothing were happening.
  if (working) return BackendGateScreen.waiting;
  return BackendGateScreen.failed;
}

/// Starts the API server a desktop installation needs, then hands over to the
/// program.
///
/// A release build on Windows, Linux or macOS begins here: the window opens,
/// this widget starts the server, waits for it to answer, and only then builds
/// the program's own screens. Everything after that point is the same program
/// as on the web - it simply talks to an address on this machine.
class BackendGate extends StatefulWidget {
  const BackendGate({super.key, required this.child, this.initialStatus});

  final Widget child;

  /// A status the gate starts from instead of asking the machine. It exists so
  /// a test can put the first-run screen on the screen without starting a
  /// server; production always asks.
  final LocalBackendStatus? initialStatus;

  @override
  State<BackendGate> createState() => _BackendGateState();
}

class _BackendGateState extends State<BackendGate> {
  LocalBackendStatus? _status;
  bool _working = false;
  AppLifecycleListener? _lifecycle;

  @override
  void initState() {
    super.initState();
    // Closing the window stops the server this copy started, so nothing is
    // left running behind a closed program. On Windows this is the polite
    // path; the window's own job object is the guarantee for the impolite one
    // (Task Manager, a crash) - see windows/runner/main.cpp.
    _lifecycle = AppLifecycleListener(
      onExitRequested: () async {
        await LocalBackend.shutdown();
        return AppExitResponse.exit;
      },
    );

    if (widget.initialStatus != null) {
      _status = widget.initialStatus;
    } else if (ownsItsBackend) {
      _start();
    }
    // Development and web builds: nothing to start; _status stays null and
    // build() passes straight through to the program.
  }

  @override
  void dispose() {
    _lifecycle?.dispose();
    super.dispose();
  }

  Future<void> _start() async {
    // One start attempt at a time: a double-tapped retry must not race a
    // second preparation (and a second child server) against the first.
    if (_working) return;
    reportBackendStartupStage(BackendStartupStage.checkingDatabase);
    setState(() => _working = true);
    final status = await LocalBackend.ensureRunning(appDisplayName: 'KAYAN ERP');
    if (!mounted) return;
    setState(() {
      _status = status;
      _working = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    final status = _status;
    // The routing decision lives in backendGateScreenFor so it is unit
    // tested; in particular an empty database must reach the setup screen
    // below and must never fall through to the program without a server.
    switch (backendGateScreenFor(status: status, working: _working)) {
      case BackendGateScreen.passthrough:
        // Not a desktop installation: straight through, exactly as before.
        return widget.child;
      case BackendGateScreen.waiting:
        return const _Waiting();
      case BackendGateScreen.firstAdministrator:
        // The database is ready and has nobody in it yet: this is a fresh
        // installation. Whoever is setting the company up chooses the first
        // administrator here, and then the program continues normally.
        return _FirstAdministrator(
          onClientModeChanged: _start,
          onCreated: _start,
          onStatus: (next) {
            setState(() => _status = next);
          },
        );
      case BackendGateScreen.ready:
        // The program runs against the server this machine just started. The
        // address is injected here so no screen needs to know where it came from.
        return ProviderScope(
          overrides: [
            appConfigProvider.overrideWithValue(
              AppConfig.forLocalServer(status!.baseUrl!),
            ),
          ],
          child: widget.child,
        );
      case BackendGateScreen.failed:
        return _CouldNotStart(
          message: status?.problem ?? 'unknown',
          logPath: status?.logPath,
          databaseProblem: status?.databaseProblem ?? false,
          onRetry: _start,
          onClientModeChanged: _start,
        );
    }
  }
}

/// The moment between the window opening and the program being ready.
///
/// On a machine that has just been installed this is not a second or two: the
/// first run creates the database schema, which takes minutes on a fresh
/// computer. A window that shows only a turning circle for minutes looks like a
/// crash, and people close it - so the screen says which step is running, how
/// many steps there are, how long it has been running, and that the program
/// must stay open.
class _Waiting extends StatefulWidget {
  const _Waiting();

  @override
  State<_Waiting> createState() => _WaitingState();
}

class _WaitingState extends State<_Waiting> {
  final Stopwatch _elapsed = Stopwatch()..start();
  Timer? _ticker;

  @override
  void initState() {
    super.initState();
    _ticker = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _ticker?.cancel();
    super.dispose();
  }

  /// mm:ss, so a person can see the wait is moving even when the step is long.
  String get _clock {
    final seconds = _elapsed.elapsed.inSeconds;
    return '${(seconds ~/ 60).toString().padLeft(2, '0')}:'
        '${(seconds % 60).toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light(),
      home: Scaffold(
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(32),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 520),
              child: ValueListenableBuilder<BackendStartupStage>(
                valueListenable: backendStartupStage,
                builder: (context, stage, _) => Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const SizedBox(
                      width: 36,
                      height: 36,
                      child: CircularProgressIndicator(strokeWidth: 3),
                    ),
                    const SizedBox(height: 22),
                    const Text(
                      'جارٍ تشغيل البرنامج…',
                      style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600),
                    ),
                    const SizedBox(height: 10),
                    Text(
                      'خطوة ${stage.step} من $backendStartupStepCount: ${stage.arabic}',
                      style: const TextStyle(fontSize: 15),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      'Starting Al-Marwa ERP… ${stage.english} ($_clock)',
                      style: const TextStyle(fontSize: 12.5, color: Colors.grey),
                    ),
                    const SizedBox(height: 18),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(4),
                      child: LinearProgressIndicator(
                        value: stage.step / backendStartupStepCount,
                        minHeight: 6,
                      ),
                    ),
                    const SizedBox(height: 20),
                    const Text(
                      'أول تشغيل على الجهاز بيجهّز قاعدة البيانات، وممكن ياخد دقايق. '
                      'سيب البرنامج مفتوح — متقفلوش.',
                      textAlign: TextAlign.center,
                      style: TextStyle(fontSize: 13, height: 1.6),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The two seams the first-run restore is driven through.
///
/// They exist so a test can prove the button is wired at all - the failure this
/// screen shipped with was a picker that answered nothing on Windows, and a
/// button that says nothing looks broken - without opening a real dialogue or
/// starting a real restore.
@visibleForTesting
Future<String?> Function(List<String> extensions) firstRunBackupPicker =
    (extensions) => pickFilePath(extensions: extensions);

@visibleForTesting
Future<FirstRunRestoreOutcome> Function(String path, {bool replace})
    firstRunRestore = (path, {bool replace = false}) =>
        LocalBackend.restoreFirstRunBackup(path, replace: replace);

/// The first run on a machine whose database is empty.
///
/// The program creates the company's structure and its first administrator, but
/// it will not invent the credentials: they are chosen here. Nothing is
/// published, nothing is default, and no password travels inside the program.
class _FirstAdministrator extends StatefulWidget {
  const _FirstAdministrator({required this.onCreated, required this.onStatus, required this.onClientModeChanged});

  /// Runs the start again after this machine was pointed at another server.
  final Future<void> Function() onClientModeChanged;

  /// Runs the ordinary start again, which is what makes the program usable.
  final Future<void> Function() onCreated;

  /// Reports a failure without leaving this screen.
  final void Function(LocalBackendStatus) onStatus;

  @override
  State<_FirstAdministrator> createState() => _FirstAdministratorState();
}

class _FirstAdministratorState extends State<_FirstAdministrator> {
  final _setupFormKey = GlobalKey<CompanySetupFormState>();
  bool _busy = false;
  String? _error;

  /// Restoring a backup instead of typing a company: the file carries the
  /// company, its users and its data, so nothing has to be entered first.
  bool _restoring = false;
  String? _restoreProblem;

  Future<void> _restoreBackup() async {
    String? path;
    try {
      // Both kinds of file: a complete backup and the program's own company
      // export. Filtering on one extension hid the other in the dialogue.
      path = await firstRunBackupPicker(const ['kayanbackup', 'json']);
    } on Object catch (error) {
      // A dialogue that cannot open is not the person changing their mind: it
      // has to be said, or the button looks dead.
      if (!mounted) return;
      setState(() {
        _restoreProblem =
            'مقدرتش أفتح نافذة اختيار الملف على الجهاز. جرّب تاني، ولو اتكرر '
            'شغّل البرنامج كمسؤول. ($error)';
      });
      return;
    }
    // Nothing chosen: the person closed the dialogue. That is not a failure.
    if (path == null || path.isEmpty) return;
    await _restoreFrom(path);
  }

  Future<void> _restoreFrom(String path, {bool replace = false}) async {
    setState(() {
      _restoring = true;
      _restoreProblem = null;
    });
    final outcome = await firstRunRestore(path, replace: replace);
    if (!mounted) return;
    if (outcome.restored) {
      setState(() => _restoring = false);
      // The company and its users are in the database now: the ordinary start
      // brings the program up and shows the sign-in screen.
      await widget.onCreated();
      return;
    }
    // A company file (JSON) carries rows, not a login: someone has to be the
    // first administrator of the company it creates, and its own users come
    // back once the company's activation key is applied.
    if (outcome.needsAdministrator) {
      setState(() => _restoring = false);
      final admin = await _askFirstAdministrator(outcome.companyCode ?? '');
      if (!mounted || admin == null) return;
      setState(() => _restoring = true);
      final done = await LocalBackend.finishCompanyFileRestore(
        path,
        companyCode: outcome.companyCode ?? '',
        companyNameAr: outcome.companyNameAr ?? '',
        companyNameEn: outcome.companyNameEn ?? '',
        adminUsername: admin.$1,
        adminPassword: admin.$2,
      );
      if (!mounted) return;
      if (done.restored) {
        setState(() => _restoring = false);
        await widget.onCreated();
        return;
      }
      setState(() {
        _restoring = false;
        _restoreProblem = '${done.messageAr}'
            '${done.details.isEmpty ? '' : ' (${done.details.join(' · ')})'}';
      });
      return;
    }
    if (outcome.needsReplace) {
      setState(() {
        _restoring = false;
        _restoreProblem = null;
      });
      final agreed = await _askReplace(outcome.companyCode ?? '');
      if (!mounted) return;
      if (agreed) await _restoreFrom(path, replace: true);
      return;
    }
    setState(() {
      _restoring = false;
      _restoreProblem = '${outcome.messageAr}'
          '${outcome.details.isEmpty ? '' : ' (${outcome.details.join(' · ')})'}';
    });
  }

/// Who signs in to the company the file creates. The file's own users only
  /// come back once the company's activation key is on this machine, so the
  /// first administrator is chosen here.
  Future<(String, String)?> _askFirstAdministrator(String companyCode) async {
    final username = TextEditingController();
    final password = TextEditingController();
    final formKey = GlobalKey<FormState>();
    final answer = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('المدير الأول للشركة'),
        content: Form(
          key: formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                'الشركة «$companyCode» هتتعمل من الملف. اكتب اسم مستخدم وكلمة سر '
                'للمدير الأول، وهتدخل بيهم بعد الاسترجاع. مستخدمو الملف هيرجعوا '
                'بعد ما تفعّل مفتاح الشركة.',
                style: const TextStyle(fontSize: 13, height: 1.6),
              ),
              const SizedBox(height: 12),
              TextFormField(
                key: const ValueKey('first-run-admin-username'),
                controller: username,
                decoration: const InputDecoration(labelText: 'اسم المستخدم'),
                validator: (value) => (value ?? '').trim().length < 3
                    ? 'اسم المستخدم قصير جدًا'
                    : null,
              ),
              const SizedBox(height: 10),
              TextFormField(
                key: const ValueKey('first-run-admin-password'),
                controller: password,
                obscureText: true,
                decoration: const InputDecoration(labelText: 'كلمة السر'),
                validator: (value) => (value ?? '').length < 8
                    ? 'كلمة السر قصيرة جدًا (٨ حروف على الأقل)'
                    : null,
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () {
              if (formKey.currentState?.validate() ?? false) {
                Navigator.of(context).pop(true);
              }
            },
            child: const Text('استرجاع الملف'),
          ),
        ],
      ),
    );
    final result = answer == true ? (username.text.trim(), password.text) : null;
    username.dispose();
    password.dispose();
    return result;
  }

  /// The one question a restore asks: the same company is already here, so its
  /// data would be replaced by the file's. Cancelling changes nothing.
  Future<bool> _askReplace(String companyCode) async {
    final answer = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('الشركة موجودة بالفعل'),
        content: Text(
          'الشركة «$companyCode» موجودة على الجهاز ده بالفعل، والملف فيه بياناتها. '
          'تحب تستبدل بيانات الشركة دي ببيانات الملف؟ '
          'لو قلت إلغاء، مفيش أي حاجة هتتغير.',
          style: const TextStyle(height: 1.6),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('استبدال بيانات الشركة'),
          ),
        ],
      ),
    );
    return answer ?? false;
  }

  Future<void> _create(CompanySetupData data) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    final status = await LocalBackend.createFirstAdministrator(
      username: data.adminUsername,
      password: data.adminPassword,
      appDisplayName: 'KAYAN ERP',
      company: data,
    );
    if (!mounted) return;
    if (status.isReady) {
      setState(() => _busy = false);
      await widget.onCreated();
      return;
    }
    setState(() {
      _busy = false;
      _error = status.problem ?? 'مقدرتش أعمل الحساب / Could not create the account';
    });
    widget.onStatus(status);
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light(),
      home: Directionality(
        textDirection: TextDirection.rtl,
        child: Scaffold(
          body: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 640),
              child: Column(
                children: [
                  Expanded(
                    child: SingleChildScrollView(
                      padding: const EdgeInsets.fromLTRB(32, 32, 32, 16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                    const Text(
                      'أول تشغيل على الجهاز ده',
                      style: TextStyle(fontSize: 20, fontWeight: FontWeight.w600),
                    ),
                    const SizedBox(height: 4),
                    const Text(
                      'First run on this machine',
                      style: TextStyle(fontSize: 13, color: Colors.grey),
                    ),
                    const SizedBox(height: 12),
                    const Text(
                      'قاعدة البيانات جاهزة ومفيهاش أي بيانات لسه. اكتب بيانات '
                      'الشركة والمقر الرئيسي، وحساب المدير الأول. لو البرنامج '
                      'اتقفل قبل الانتهاء، البيانات اللي كتبتها هتفضل محفوظة '
                      'وتكمل من هنا. مفيش أي كلمة سر جاهزة جوّه البرنامج.',
                      style: TextStyle(fontSize: 14, height: 1.6),
                    ),
                    const SizedBox(height: 24),
                    CompanySetupForm(
                      key: _setupFormKey,
                      onSubmit: _create,
                      busy: _busy,
                      showSubmit: false,
                      error: _error,
                    ),
                    const SizedBox(height: 20),
                    // A machine that already has a company in a backup file
                    // does not need to be typed in again: the file creates the
                    // company, its users and its data, and the person signs in
                    // with the credentials they already have.
                    Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        border: Border.all(color: Colors.grey.shade300),
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          const Text(
                            'عندك نسخة احتياطية للشركة؟',
                            style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
                          ),
                          const SizedBox(height: 6),
                          const Text(
                            'اختار ملف النسخة الاحتياطية والبرنامج هيسترجع الشركة وكل '
                            'بياناتها زي ما كانت. النسخة الكاملة (.kayanbackup) بتدخلك '
                            'بمستخدمينها، وملف الشركة (JSON) بتكتب معاه مستخدم وكلمة سر '
                            'للدخول، ومستخدموه بيرجعوا بعد تفعيل مفتاح الشركة.',
                            style: TextStyle(fontSize: 13, height: 1.6),
                          ),
                          if (_restoring)
                            const Padding(
                              padding: EdgeInsets.only(top: 8),
                              child: Text(
                                'الاسترجاع ممكن ياخد دقايق لو الملف كبير. سيب البرنامج مفتوح.',
                                style: TextStyle(fontSize: 12.5, color: Colors.grey),
                              ),
                            ),
                          if (_restoreProblem != null)
                            Padding(
                              padding: const EdgeInsets.only(top: 10),
                              child: Text(
                                _restoreProblem!,
                                key: const ValueKey('first-run-restore-problem'),
                                style: TextStyle(
                                  fontSize: 13,
                                  height: 1.6,
                                  color: Theme.of(context).colorScheme.error,
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 16),
                    _ClientModeButton(onChanged: widget.onClientModeChanged),
                        ],
                      ),
                    ),
                  ),
                  // A Builder so the bar reads the theme this screen itself
                  // installs; the state's own context sits above its MaterialApp.
                  Builder(builder: (barContext) => _firstRunActionBar(barContext)),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// The first-run actions stay on screen while the form above them scrolls.
  /// A person opening the program on a 1366x768 laptop has to see "create and
  /// start" without hunting for it, and the backup restore belongs beside it.
  Widget _firstRunActionBar(BuildContext context) {
    final theme = Theme.of(context);
    return Container(
      decoration: BoxDecoration(
        // The bar is part of the screen, not a card stuck to it: the page
        // background with one hairline above it. colorScheme.surface here is
        // the tinted M3 surface, which reads as a different colour.
        color: theme.scaffoldBackgroundColor,
        border: Border(top: BorderSide(color: theme.dividerColor)),
      ),
      padding: const EdgeInsets.fromLTRB(32, 12, 32, 12),
      child: Row(
        children: [
          Flexible(
            child: OutlinedButton.icon(
              key: const ValueKey('first-run-restore'),
              onPressed: _restoring ? null : _restoreBackup,
              icon: _restoring
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Icon(Icons.settings_backup_restore, size: 18),
              label: Text(
                _restoring ? 'جارٍ الاسترجاع…' : 'استرجاع نسخة احتياطية',
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: FilledButton.icon(
              key: const ValueKey('first-run-create'),
              onPressed:
                  _busy ? null : () => _setupFormKey.currentState?.submit(),
              icon: _busy
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Icon(Icons.check),
              label: const Text(
                'إنشاء الحساب والبدء / Create and start',
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Shown when the server could not be started.
///
/// The words are in both languages on purpose: this is the one screen that
/// appears before the translation files are available, and it must be readable
/// by whoever is standing in front of the machine.
class _CouldNotStart extends StatelessWidget {
  const _CouldNotStart({
    required this.message,
    required this.logPath,
    required this.databaseProblem,
    required this.onRetry,
    required this.onClientModeChanged,
  });

  final Future<void> Function() onClientModeChanged;
  final String message;
  final String? logPath;
  final bool databaseProblem;
  final Future<void> Function() onRetry;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light(),
      home: Directionality(
        textDirection: TextDirection.rtl,
        child: Scaffold(
          body: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 620),
              child: Padding(
                padding: const EdgeInsets.all(32),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Icon(Icons.error_outline, size: 44, color: scheme.error),
                    const SizedBox(height: 16),
                    FutureBuilder<String?>(
                      future: LocalBackend.savedClientServer(),
                      builder: (context, snapshot) {
                        final client = (snapshot.data ?? '').isNotEmpty;
                        return Column(
                          children: [
                            Text(
                              client ? 'تعذّر الاتصال بالجهاز الرئيسي' : 'تعذّر تشغيل البرنامج على هذا الجهاز',
                              style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              client ? 'Could not connect to the main computer' : 'The program could not start on this computer',
                              style: const TextStyle(fontSize: 13, color: Colors.grey),
                            ),
                          ],
                        );
                      },
                    ),
                    const SizedBox(height: 20),
                    Text(message, style: const TextStyle(fontSize: 15)),
                    if (databaseProblem) ...[
                      const SizedBox(height: 12),
                      Text(
                        'قاعدة البيانات (PostgreSQL) مش شغالة أو الإعدادات غلط. '
                        'شغّل خدمة PostgreSQL، أو عدّل سطر DATABASE_URL في ملف '
                        'الإعدادات المذكور تحت، وبعدين اقفل البرنامج وافتحه تاني.',
                        style: const TextStyle(fontSize: 14),
                      ),
                    ],
                    const SizedBox(height: 20),
                    if (logPath != null)
                      SelectableText(
                        'ملف السجل / log file:\n$logPath',
                        style: const TextStyle(fontSize: 12, fontFamily: 'monospace'),
                      ),
                    const SizedBox(height: 24),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        FilledButton.icon(
                          onPressed: () => onRetry(),
                          icon: const Icon(Icons.refresh),
                          label: const Text('حاول تاني / Try again'),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    _ClientModeButton(onChanged: onClientModeChanged),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Points this computer at the main computer's server instead of starting a
/// server and a database of its own. Used on the second, third... PC of a
/// company that keeps its data on one central machine.
class _ClientModeButton extends StatelessWidget {
  const _ClientModeButton({required this.onChanged});

  final Future<void> Function() onChanged;

  Future<void> _open(BuildContext context) async {
    final controller = TextEditingController();
    String? error;
    var busy = false;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setState) => Directionality(
          textDirection: TextDirection.rtl,
          child: AlertDialog(
            title: const Text('الاتصال بالجهاز الرئيسي'),
            content: SizedBox(
              width: 440,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text(
                    'اكتب عنوان الجهاز الذي عليه البرنامج والبيانات، مثل 192.168.1.20. '
                    'هذا الجهاز لن يشغّل خادمًا ولا قاعدة بيانات خاصة به، وسيعمل على بيانات الجهاز الرئيسي.',
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: controller,
                    autofocus: true,
                    textDirection: TextDirection.ltr,
                    decoration: const InputDecoration(
                      labelText: 'عنوان الجهاز الرئيسي',
                      hintText: '192.168.1.20:3000',
                    ),
                  ),
                  if (error != null) ...[
                    const SizedBox(height: 12),
                    Text(error!, style: TextStyle(color: Theme.of(dialogContext).colorScheme.error)),
                  ],
                ],
              ),
            ),
            actions: [
              TextButton(
                onPressed: busy ? null : () => Navigator.of(dialogContext).pop(),
                child: const Text('إلغاء'),
              ),
              FilledButton(
                onPressed: busy
                    ? null
                    : () async {
                        setState(() {
                          busy = true;
                          error = null;
                        });
                        final problem = await LocalBackend.saveClientServer(controller.text);
                        if (problem != null) {
                          setState(() {
                            busy = false;
                            error = problem;
                          });
                          return;
                        }
                        if (dialogContext.mounted) Navigator.of(dialogContext).pop();
                        await onChanged();
                      },
                child: const Text('اتصال'),
              ),
            ],
          ),
        ),
      ),
    );
    controller.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Center(
      child: TextButton.icon(
        onPressed: () => _open(context),
        icon: const Icon(Icons.lan_outlined),
        label: const Text('هذا جهاز تابع: اتصل بالجهاز الرئيسي / Connect to the main computer'),
      ),
    );
  }
}
