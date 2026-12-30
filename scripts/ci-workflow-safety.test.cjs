'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '..');
const requireBackend = createRequire(path.join(root, 'backend/package.json'));
const yaml = requireBackend('js-yaml');
const workflows = path.join(root, '.github/workflows');
const read = name => yaml.load(fs.readFileSync(path.join(workflows, name), 'utf8'));
const manualOnly = ['ci.yml', 'key-generator.yml', 'windows-candidate-preflight.yml', 'windows-installer.yml', 'windows-integrated-candidate.yml', '_licence-step-diagnose.yml', 'installer-focused-tests.yml', 'licence-startup-focused.yml', 'windows-packaging-probe.yml', 'windows-installer-runtime-smoke.yml'];
for (const file of manualOnly) {
  const triggers = read(file).on;
  assert.deepEqual(Object.keys(triggers), ['workflow_dispatch'], `${file}: unsafe legacy workflow may only be dispatched manually`);
}
// Every other workflow is enumerated: adding a workflow requires a fresh audit.
const reviewed = [
  '_licence-step-diagnose.yml', 'ci.yml', 'code-integrity.yml', 'installer-focused-tests.yml',
  'installer-historical-inventory.yml', 'key-generator.yml', 'licence-startup-focused.yml',
  'safe-checks.yml', 'release-evidence-gate.yml', 'windows-candidate-preflight.yml', 'windows-installer-runtime-smoke.yml',
  'windows-installer.yml', 'windows-integrated-candidate.yml', 'windows-packaging-probe.yml',
  // Reviewed 2026-11-10: manual dispatch only, contents:read, one job, no
  // environment, no release step, no install. It builds a package and inspects
  // what is inside it; every one of those properties is pinned by
  // scripts/windows-build-only.test.mjs.
  'windows-build-only.yml',
  // Reviewed 2026-11-06: the licence-store gap is deliberately kept out of
  // safe-checks.yml so ordinary code CI can report a truthful result. This
  // workflow is the visible home of that gap and cannot pass on any event.
  'licence-store-gate.yml',
  // Reviewed 2026-11-06: manual dispatch plus a push trigger narrowed to the
  // inventory screens and their widget tests. contents:read, no secrets, no
  // environment, no release or install step; it only runs `flutter analyze`
  // and four `flutter test` files on a hosted runner. Flutter is pinned to
  // 3.47.6, the version every other workflow here uses.
  'barcode-quantity-focused.yml',
  // Reviewed 2026-11-25: dispatch plus a push trigger narrowed to this file and two tests; flutter analyze and three flutter test files on a hosted runner;
  // contents:read, no secrets, no environment, no signing, install, release or deploy.
  'kayan-invoice-stock-ui.yml',
  // Reviewed 2026-12-30: the windows-evaluation job gains two steps that compile
  // the licence report tool on its own with the .NET Framework compiler and
  // upload it with its identity. No signing, no install, no release: the file is
  // built from this commit's source and published by hand afterwards.
  // Reviewed 2026-12-30: manual dispatch only, contents:read, no environment,
  // no signing and no release. It builds «المروه للزراعة» - the same core, one
  // edition - with the approved licence PUBLIC key only, and hands the Setup out
  // as an artifact. It installs nothing, publishes nothing and touches no other
  // workflow.
  'windows-agriculture.yml',
  'kayan-acceptance.yml', 'windows-evaluation-setup.yml',
  // Work-only tests: disposable PostgreSQL on Linux/Windows and Flutter;
  // no signing, packaging, install, deployment, production secrets or writes.
  'work-restore-safety.yml',
  // Reviewed 2026-11-25: backend spec files only, disposable PostgreSQL 14 service,
  // contents:read, no secrets, no environment, no signing, install, release or deploy.
  'kayan-noskip-backend.yml',
  // Reviewed 2026-11-26: manual dispatch plus a push trigger narrowed to its own four files on one branch, contents:read, no secrets, no environment,
  // no signing, install, release or deploy. Starts the API against a throwaway PostgreSQL 17
  // service with synthetic data on a hosted runner and measures speed and concurrency.
  'load-check.yml',
  // Reviewed 2026-12-06: manual dispatch plus a push trigger narrowed to this
  // file and the till sources on one side branch; contents:read, no secrets, no
  // environment, no signing, install, release or deploy. It builds the cashier
  // program as a plain folder artifact only.
  'pos-windows.yml',
  // Reviewed 2026-12-28: manual dispatch only. contents:read, no secrets, no
  // environment, no signing, install, release or deploy. It re-renders the
  // screenshot baselines on the same Linux runner the test job compares them on
  // and uploads the PNGs as an artifact; a person decides what to commit, and
  // the workflow writes nothing to the branch.
  'goldens-refresh.yml',
  // Reviewed 2026-12-28: manual dispatch plus a push trigger narrowed to one
  // working branch and the download sources and proofs. contents:read, no
  // secrets, no environment, no signing, install, release or deploy. It runs
  // the Windows download-and-save proof on a hosted Windows runner and uploads
  // its evidence as an artifact.
  'windows-download-proof.yml',
].sort();
assert.deepEqual(fs.readdirSync(workflows).filter(name => /\.ya?ml$/.test(name)).sort(), reviewed, 'New or removed workflow needs a fresh safety review');
for (const name of reviewed) {
  const triggers = read(name).on;
  for (const event of ['pull_request_target', 'release', 'workflow_run', 'schedule']) {
    assert.equal(Object.hasOwn(triggers, event), false, `${name}: unreviewed ${event} trigger`);
  }
}
const restoreSafety = read('work-restore-safety.yml');
// Pinned: the workflow may run only for the Work delivery branch and the
// Arena session branch that continues it. Each addition is a deliberate edit.
assert.deepEqual(restoreSafety.on.push.branches, [
  'work/restore-recovery-20261123',
  'arena/98e79137-erp-kayan',
]);
assert.deepEqual(restoreSafety.permissions, { contents: 'read' });
// windows-app builds the Flutter desktop application alone for this branch:
// no installer, no install, no environment, no publish. It exists because the
// handover recorded that no Windows application build had been proven here.
assert.deepEqual(Object.keys(restoreSafety.jobs).sort(),
  ['flutter', 'postgres-linux', 'postgres-windows', 'windows-app']);
const windowsApp = restoreSafety.jobs['windows-app'];
assert.equal(windowsApp.environment, undefined);
assert.equal(windowsApp['continue-on-error'], undefined);
assert.deepEqual(windowsApp.permissions, undefined, 'the job inherits contents: read');
const windowsAppSteps = windowsApp.steps.map(step => String(step.run || '')).join('\n');
assert.match(windowsAppSteps, /data\/app\.so/,
  'the release payload, not just the runner shell, must be verified');
assert.match(windowsAppSteps, /flutter build windows --release --no-pub/,
  'the Windows job must build the application, not an installer');
assert.doesNotMatch(windowsAppSteps, /build-installer\.ps1|ISCC|gh release|upload-artifact/,
  'the Windows application job must not build an installer or publish anything');
for (const job of Object.values(restoreSafety.jobs)) {
  assert.equal(job.environment, undefined);
  assert.equal(job['continue-on-error'], undefined);
  for (const step of job.steps) {
    assert.equal(step['continue-on-error'], undefined);
    assert.doesNotMatch(String(step.run ?? ''), /secrets\.|build-installer|ISCC|gh release|supabase|license-generator|publish-verified/);
  }
}
// Application acceptance can run independently of every Windows/issuer job.
const application = read('kayan-acceptance.yml');
assert.ok(Object.hasOwn(application.on, 'workflow_dispatch'));
assert.deepEqual(application.permissions, { contents: 'read' });
for (const [name, job] of Object.entries(application.jobs)) {
  assert.equal(job['runs-on'], name.startsWith('windows-') ? 'windows-latest' : 'ubuntu-24.04');
  assert.equal(job['continue-on-error'], undefined);
}
const proof = application.jobs['windows-native-proof'];
assert.deepEqual(proof.needs, ['acceptance', 'postgres-acceptance', 'backup-restore-17']);
assert.equal(proof.if, "github.event_name == 'workflow_dispatch' && inputs.prove_existing_windows_candidate == true");
assert.deepEqual(proof.permissions, { contents: 'read', actions: 'read' });
assert.equal(proof.environment, undefined);
const proofSource = fs.readFileSync(path.join(workflows, '../../scripts/ci-fresh-windows-proof.ps1'), 'utf8');
assert.match(proofSource, /feb03b03f6f5c11ca5ae6fd723f7328615627311eaca343a7c572593eca5dc2d/);
assert.match(proofSource, /2a018207f55f71f127ab3168976db600e11c0afa/);
const pinnedDownload=proof.steps.find(step=>String(step.uses??'').startsWith('actions/download-artifact@'));
assert.equal(pinnedDownload.with.name,'kayan-unreleased-setup-2a018207f55f71f127ab3168976db600e11c0afa');
assert.equal(pinnedDownload.with['run-id'],45466255794);
assert.match(proofSource, /Test-ProbeProcess \$w.Current.ProcessId/, 'Native dialog must belong to the probe or its verified child');
assert.match(proofSource, /Get-CimInstance Win32_Process/);
assert.doesNotMatch(proofSource, /reset-kayan|license-generator|generateKeyPair|createPrivateKey|RuntimeOnly|smoke-test-installed|Remove-Item|Set-Acl|Set-Content.*public-key/);
for (const step of proof.steps) assert.equal(step['continue-on-error'], undefined);
const optionalWindows = application.jobs['windows-evaluation'];
assert.deepEqual(application.on.workflow_dispatch.inputs.build_unreleased_windows,
  { description: 'After all application checks pass, build an unreleased licence-protected Setup. No install, signing or release.', type: 'boolean', default: false, required: false });
assert.deepEqual(optionalWindows.needs, ['acceptance', 'postgres-acceptance', 'backup-restore-17']);
assert.equal(optionalWindows.if, "github.event_name == 'workflow_dispatch' && inputs.build_unreleased_windows == true");
assert.equal(optionalWindows.environment, undefined);
assert.equal(optionalWindows.env, undefined);
assert.deepEqual(optionalWindows.steps.find(s => s.name === 'Build licence-protected Setup').env, { NODE_OPTIONS: '--require=${{ github.workspace }}/scripts/ci-no-signing.cjs' });
for (const step of optionalWindows.steps) {
  assert.equal(step['continue-on-error'], undefined);
  assert.doesNotMatch(String(step.run ?? ''), /generateKeyPair|createPrivateKey|license-generator|gh release|smoke-test-installed|install-runtime\.ps1|TestSignedBuild|EvaluationBuild/);
}
const bridges = read('installer-focused-tests.yml');
assert.deepEqual(bridges.on, {workflow_dispatch: null});
assert.deepEqual(bridges.permissions, {contents: 'read'});
assert.deepEqual(Object.keys(bridges.jobs), ['bridges']);
assert.equal(bridges.jobs.bridges['runs-on'], 'ubuntu-24.04');
assert.equal(bridges.jobs.bridges.environment, undefined);
assert.equal(bridges.jobs.bridges.env.NODE_OPTIONS, undefined, 'Checkout must work before repo guard exists');
for (const step of bridges.jobs.bridges.steps) {
  if(step.run)assert.equal(step.env?.NODE_OPTIONS,'--require=${{ github.workspace }}/scripts/ci-no-signing.cjs');
  else assert.equal(step.env?.NODE_OPTIONS,undefined);
  assert.equal(step['continue-on-error'], undefined);
  assert.doesNotMatch(String(step.run ?? ''), /generateKeyPair|createPrivateKey|license-generator|gh release|smoke-test-installed|install-runtime\.ps1|build-installer|reset-kayan|EvaluationBuild|TestSignedBuild/);
}
assert.ok(bridges.jobs.bridges.steps.some(s => s.run?.includes('verify-location-bridge-evidence.mjs')));
const setup = read('windows-evaluation-setup.yml');
assert.deepEqual(Object.keys(setup.on), ['workflow_dispatch']);
assert.deepEqual(setup.permissions, { contents: 'read' });
assert.deepEqual(Object.keys(setup.jobs), ['windows-evaluation']);
const guardedSteps = optionalWindows.steps.map(({env, ...step}) => step);
assert.deepEqual(guardedSteps, setup.jobs['windows-evaluation'].steps, 'Reuse the separately reviewed non-signing build, adding only runtime signing guard');
// Registered path hosts the exact standalone trial job on this repair branch.
const trial = read('windows-packaging-probe.yml');
assert.deepEqual(trial.on, {workflow_dispatch: null});
assert.deepEqual(trial.permissions, {contents: 'read'});
assert.deepEqual(Object.keys(trial.jobs), ['windows-evaluation', 'inspect-final']);
assert.equal(trial.jobs['inspect-final'].needs, 'windows-evaluation');
assert.equal(trial.jobs['inspect-final'].environment, undefined);
assert.ok(trial.jobs['inspect-final'].steps.some(step => String(step.run || '').includes('inspect-final-inno.mjs')), 'The trial route must inspect the extracted payload');
assert.deepEqual(trial.jobs['windows-evaluation'].steps, optionalWindows.steps);
assert.equal(trial.jobs['windows-evaluation'].environment, undefined);
assert.equal(trial.jobs['windows-evaluation'].needs, undefined);
const installer = read('windows-installer.yml');
assert.deepEqual(Object.keys(installer.on), ['workflow_dispatch']);
assert.deepEqual(installer.permissions, { contents: 'read', deployments: 'read' }, 'Installer may read deployment review state but must not publish');
const installerSource = fs.readFileSync(path.join(workflows, 'windows-installer.yml'), 'utf8');
const buildSteps = installer.jobs.build.steps;
assert.equal(buildSteps[0].name, 'Checkout repository', 'Installer build must start from an explicit source checkout');
assert.ok(buildSteps.some(step => step.name === 'Inspect the final Inno including temporary payload files') === false,
  'Final payload inspection belongs to the independent inspection job');
const runtimeSmoke = installer.jobs['smoke-final'];
assert.equal(runtimeSmoke.environment, 'windows-installer-test', 'Actual offline installation must use the protected test environment');
assert.equal(runtimeSmoke.if, "needs.build.outputs.build_mode == 'product'");
assert.ok(runtimeSmoke.steps.some(step => step.name === 'Install the exact product Setup and perform offline runtime checks'),
  'The protected job must install and exercise the exact inspected product Setup');
assert.ok(runtimeSmoke.steps.some(step => step.name === 'Verify approved installer-test environment and branch allow-list'),
  'The protected job must verify environment protection and branch allow-list');
assert.ok(runtimeSmoke.steps.some(step => String(step.run || '').includes('-RuntimeOnly')),
  'Installed runtime smoke must be explicit and must not claim release evidence');
assert.match(installerSource, /github\.event_name == 'pull_request' && 'product'/,
  'Retain the historical product-mode selection for review');
assert.doesNotMatch(installerSource, /secrets\.(?:LICENSE_PRIVATE_KEY|KAYAN_PRIVATE_KEY)/);
const publisherJob = installer.jobs['publish-windows'];
assert.match(publisherJob.if, /github\.event_name == 'push'/);
assert.match(publisherJob.if, /refs\/heads\/main/);
const safe = read('safe-checks.yml');
assert.ok(safe.on.push && safe.on.pull_request, 'Safe checks must remain active on push and PR');
assert.deepEqual(safe.on.push.branches, ['main'], 'Main must retain push checks without duplicating open PR commits');
assert.ok(safe.on.pull_request.branches.includes('main'), 'PRs targeting main must retain code checks');
const source = fs.readFileSync(path.join(workflows, 'safe-checks.yml'), 'utf8');
// The unchanged HMAC test is blocked until an approved VM exists. Its home
// moved out of ordinary code CI, so a green safe-checks run now means only what
// it actually verified. The gate keeps the gap visible and unpassable.
assert.deepEqual(safe.jobs['licence-store-isolation'], undefined,
  'Ordinary code CI must not host the un-runnable licence test');
const gate = read('licence-store-gate.yml');
assert.deepEqual(gate.on, safe.on, 'The licence gate must not drift to different events');
assert.deepEqual(gate.permissions, { contents: 'read' }, 'The licence gate must never obtain write access');
assert.deepEqual(Object.keys(gate.jobs), ['licence-store-integration'],
  'The licence gate carries exactly one job and no publisher');
const isolated = gate.jobs['licence-store-integration'];
assert.ok(isolated, 'the licence-store gap must remain visible as its own job');
assert.equal(isolated.if, undefined, 'The gate must not be conditional');
assert.equal(isolated['continue-on-error'], undefined, 'The gate must never ignore its own failure');
assert.equal(isolated.environment, undefined, 'The gate must not claim an approved environment');
assert.match(isolated.steps[1].run, /BLOCKED.*licence store integration not run/);
assert.match(isolated.steps[1].run, /exit 1/);
assert.match(isolated.steps[2].run, /src\/modules\/licensing\/license-store\.spec\.ts/);
const gateSource = fs.readFileSync(path.join(workflows, 'licence-store-gate.yml'), 'utf8');
assert.doesNotMatch(gateSource, /secrets\./, 'The licence gate must not receive production secrets');
assert.doesNotMatch(gateSource, /continue-on-error/, 'No step may downgrade the gate to a warning');
// Nothing may turn the un-run test into a success: no step may exit 0, skip,
// or soften the only blocking step.
assert.doesNotMatch(isolated.steps[1].run, /exit 0|\|\||>> \$GITHUB/, 'The blocking step must stay unbypassable');
assert.deepEqual(isolated.steps.map(step => step['continue-on-error']), [undefined, undefined, undefined]);

const backendSteps = safe.jobs['backend-safe'].steps;
assert.doesNotMatch(backendSteps.map(step => String(step.run || '')).join('\n'), /license-store\.spec\.ts/);
const ordinaryJest = backendSteps.find(step => step.name === 'Run reviewed non-signing backend and authorization tests');
assert.match(ordinaryJest.env.NODE_OPTIONS, /ci-no-hmac\.cjs/);
assert.ok(backendSteps.some(step => String(step.run || '').includes('ci-no-hmac-policy.test.mjs')), 'Scoped guard policy test must run');
for (const [name, job] of Object.entries(safe.jobs)) {
  assert.notEqual(job.needs, 'licence-store-isolation', `${name} must run independently of VM availability`);
  assert.ok(!Array.isArray(job.needs) || !job.needs.includes('licence-store-isolation'));
}
// Ordinary CI must still run the licence checks that need no approved VM.
const safeBackend = safe.jobs['backend-safe'];
for (const kept of ['license.guard.spec.ts', 'license-status-safety.spec.ts', 'license-keyring.spec.ts']) {
  assert.ok(String(safeBackend.steps.map(step => String(step.run || '')).join('\n')).includes(kept),
    `Ordinary CI must keep the runnable licence check ${kept}`);
}
assert.doesNotMatch(source, /secrets\./, 'ordinary code CI must not receive production secrets');
for (const forbidden of ['smoke-test-installed-windows', 'memory-flow.test', 'verify-licensing-postgres', 'publish-verified-windows', 'license-generator.spec']) {
  assert.equal(source.includes(forbidden), false, `Safe checks reference forbidden path: ${forbidden}`);
}
assert.match(source, /ci-no-signing\.cjs/);
const integrity = read('code-integrity.yml');
assert.deepEqual(integrity.on, { ...safe.on, push: { branches: ['main', 'work/bilingual-names-opening-balances'] } });
assert.deepEqual(integrity.permissions, { contents: 'read' });
assert.deepEqual(Object.keys(integrity.jobs).sort(), ['accounting-and-packaging-policy', 'windows-build', 'work-setup', 'work-setup-inspection', 'work-setup-public-runtime', 'work-setup-runtime']);
const accounting = integrity.jobs['accounting-and-packaging-policy'];
assert.ok(!accounting.env?.NODE_OPTIONS, 'preload guard cannot run before checkout provides it');
for (const step of accounting.steps.filter((step) => step.run && /npm ci|prisma generate|npm test|node --test/.test(step.run))) {
  assert.match(step.env?.NODE_OPTIONS || '', /ci-no-signing\.cjs/, `missing non-signing guard: ${step.name}`);
}
const integritySource = fs.readFileSync(path.join(workflows, 'code-integrity.yml'), 'utf8');
assert.doesNotMatch(integritySource, /secrets\.|contents:\s*write|generateKeyPair|createPrivateKey|publish-verified-windows/);
assert.match(integritySource, /ci-no-signing\.cjs/);
for (const path of ['opening-balances.controller.spec.ts', 'opening-balances.service.spec.ts', 'posting.service.spec.ts', 'year-end-close.service.spec.ts', 'migrate-deploy.test.mjs', 'windows-policy-non-signing.test.mjs']) {
  assert.ok(integritySource.includes(path), `Additional required code test missing: ${path}`);
}
const packageCondition = "github.event_name == 'pull_request' && github.event.pull_request.number == 79 && github.event.pull_request.head.repo.full_name == github.repository && github.head_ref == 'work/bilingual-names-opening-balances'";
const workPush = "github.event_name == 'push' && github.ref == 'refs/heads/work/bilingual-names-opening-balances'";
const sameRepo = "github.repository == 'ahmadtefa/ERP_KAYAN'";
const runtime = integrity.jobs['work-setup-runtime'];
assert.equal(runtime.if, `${sameRepo} && ${workPush}`);
assert.equal(runtime.environment, 'windows-installer-test');
assert.equal(runtime.needs, 'work-setup-inspection');
assert.equal(runtime['runs-on'], 'windows-latest');
assert.deepEqual(runtime.permissions, { contents: 'read', actions: 'read', deployments: 'read' });
assert.equal(runtime.steps[0].with.ref, '${{ github.sha }}');
assert.equal(runtime.steps[0].with['persist-credentials'], false);
const runtimeSteps = runtime.steps.map(step => step.run ?? step.with?.name ?? '');
const guard = runtimeSteps.findIndex(step => step.includes('check-installer-test-environment'));
const download = runtimeSteps.findIndex(step => step.includes('Almarwa-ERP-Setup-inspected-'));
const provenance = runtimeSteps.findIndex(step => step.includes('$report.installer.sha256 -ne $hash'));
const smoke = runtimeSteps.findIndex(step => step.includes('smoke-test-installed-windows'));
assert.ok(guard >= 0 && guard < download && download < provenance && provenance < smoke);
assert.match(runtimeSteps[smoke], /-RuntimeOnly -ExpectedSourceCommit/);
assert.ok(runtimeSteps.some(step => step.includes('exercise-complete-uninstall')));
const publicRuntime = integrity.jobs['work-setup-public-runtime'];
assert.equal(publicRuntime.if, runtime.if);
assert.equal(publicRuntime.environment, undefined);
assert.equal(publicRuntime.needs, runtime.needs);
assert.equal(publicRuntime['runs-on'], 'windows-2025');
assert.deepEqual(publicRuntime.permissions, { contents: 'read', actions: 'read' });
assert.deepEqual(publicRuntime.steps[0], runtime.steps[0]);
const publicSteps = publicRuntime.steps.map(step => step.run ?? step.with?.name ?? '');
assert.ok(publicSteps.includes(runtimeSteps[download]));
assert.ok(publicSteps.includes(runtimeSteps[provenance]));
assert.ok(publicSteps.findIndex(step => step.includes('-RuntimeOnly -PublicDiagnostics -ExpectedSourceCommit')) >
  publicSteps.indexOf(runtimeSteps[provenance]));
assert.ok(publicSteps.some(step => step.includes('exercise-complete-uninstall')));
assert.equal(integritySource.match(/smoke-test-installed-windows/g)?.length, 2);
for (const [name, job] of Object.entries(integrity.jobs)) {
  if (name === 'work-setup-runtime' || name === 'work-setup-public-runtime') continue;
  const packages = name === 'work-setup' || name === 'work-setup-inspection';
  assert.equal(job.if?.trim(), packages ? `${sameRepo} && ((${packageCondition}) || (${workPush}))` : undefined);
  assert.equal(job.environment, undefined);
  assert.equal(job.permissions, undefined);
  assert.equal(job['continue-on-error'], undefined, 'Required code job must not mask failures');
  const checkout = job.steps.find(step => String(step.uses ?? '').startsWith('actions/checkout@'));
  assert.equal(checkout.with.ref, '${{ github.event.pull_request.head.sha || github.sha }}');
  assert.equal(checkout.with['persist-credentials'], false);
  for (const step of job.steps) {
    assert.equal(step['continue-on-error'], undefined, 'Code step must not mask failures');
    assert.doesNotMatch(String(step.run ?? ''), /(?:\|\|\s*true|\bexit\s+0\b)/);
  }
}
assert.deepEqual(integrity.jobs['work-setup'].needs, ['accounting-and-packaging-policy', 'windows-build']);
assert.equal(integrity.jobs['work-setup-inspection'].needs, 'work-setup');
assert.match(integrity.jobs['work-setup'].steps.find(step => step.name?.startsWith('Build offline Setup')).env.NODE_OPTIONS, /ci-no-signing\.cjs/);
assert.doesNotMatch(integritySource, /(?:TestSignedBuild|EvaluationBuild|gh release|VERYSILENT|Restart-Computer)/);
for (const job of Object.values(safe.jobs)) {
  const checkout = job.steps.find(step => String(step.uses ?? '').startsWith('actions/checkout@'));
  assert.equal(checkout.with.ref, '${{ github.event.pull_request.head.sha || github.sha }}', 'Code checks must use the exact source head');
}
const evidenceGate = read('release-evidence-gate.yml');
assert.deepEqual(evidenceGate.on, safe.on, 'Code CI and the independent evidence gate must run for the same events');
assert.deepEqual(evidenceGate.permissions, { contents: 'read' }, 'Evidence gate must not publish or obtain write privileges');
assert.deepEqual(Object.keys(evidenceGate.jobs), ['licence-evidence-required']);
const gateJob = evidenceGate.jobs['licence-evidence-required'];
assert.equal(gateJob.if, undefined, 'Evidence gate must not be conditional');
assert.equal(gateJob['continue-on-error'], undefined, 'Evidence gate must not ignore a failure');
assert.equal(gateJob.steps.length, 2, 'PR notice and main blocker require review');
const [prNotice, mainBlocker] = gateJob.steps;
assert.equal(prNotice.if, "github.event_name == 'pull_request'");
assert.match(prNotice.run, /BLOCKED.*APPROVED RELEASE ENVIRONMENT \/ EVIDENCE NOT AVAILABLE/);
assert.match(prNotice.run, /not release approval/);
assert.doesNotMatch(prNotice.run, /exit\s+[1-9]|continue-on-error/);
assert.equal(mainBlocker.if, "github.event_name == 'push'");
assert.match(mainBlocker.run, /Approved isolated Windows VM/);
assert.match(mainBlocker.run, /exit 1/);
for (const step of gateJob.steps) {
  assert.equal(step['continue-on-error'], undefined);
}
const publish = read('windows-installer.yml').jobs['publish-windows'];
assert.ok(publish.steps.some(step => String(step.run ?? '').includes('verify-release-evidence.mjs')),
  'Moving the CI evidence signal must not remove the independent publisher evidence check');
assert.equal(publish.environment, 'windows-production');
const publisher = fs.readFileSync(path.join(root, 'scripts/publish-verified-windows.mjs'), 'utf8');
assert.match(publisher, /verify-release-evidence\.mjs/, 'Publisher must independently verify evidence');
console.log('PASS: workflow trigger inventory, PR evidence notice, main blocker and independent publisher checks');

const security = application.jobs['windows-security-evidence'];
assert.deepEqual(security.needs, ['acceptance', 'postgres-acceptance', 'backup-restore-17']);
assert.equal(security.if, proof.if);
assert.deepEqual(security.permissions, { contents: 'read', actions: 'read' });
const securitySource = fs.readFileSync(path.join(workflows, '../../scripts/ci-windows-security-evidence.ps1'), 'utf8');
assert.match(securitySource, /feb03b03f6f5c11ca5ae6fd723f7328615627311eaca343a7c572593eca5dc2d/);
assert.match(securitySource, /SubmitSamplesConsent -ne 2/);
assert.match(securitySource, /Get-AuthenticodeSignature/);
assert.match(securitySource, /Start-MpScan -ScanType CustomScan -ScanPath/);
assert.doesNotMatch(securitySource, /Set-MpPreference|Add-MpPreference|Submit-Mp|Invoke-WebRequest|Invoke-RestMethod|Unblock-File|Set-ExecutionPolicy/);
