// Runs a load command and reports where PostgreSQL actually sat while it ran.
//
// The figure that matters is the CPU of the PostgreSQL **backend** processes -
// the per-connection processes that do the work - not the postmaster, which
// only accepts connections and forks. So this samples /proc directly, once a
// second, and counts only processes whose command name is `postgres` and whose
// command line starts with `postgres: ` (that is how PostgreSQL labels a
// backend; the postmaster's own command line is the executable and its
// arguments, and auxiliary processes are labelled `postgres: checkpointer`,
// `postgres: walwriter` and so on, which are counted separately).
//
// It works whether PostgreSQL runs on this machine or in a container on it,
// because a container shares the kernel and therefore /proc.
//
// Usage:
//   node scripts/pg-cpu-sample.mjs --label load -- k6 run ...load.js
//
// Output (one line, greppable in a CI log):
//   pg-cpu label=load cores=4 samples=61 backend_mean_pct_one_core=312.4
//   backend_max_pct_one_core=371.0 backend_mean_share_of_machine=78.1%
//   system_busy_mean=84.2% backend_processes_mean=21.4 postmaster_seen=yes

import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { readFileSync, readdirSync } from 'node:fs';

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
if (sep < 0 || sep === argv.length - 1) {
  console.error('usage: pg-cpu-sample.mjs [--label NAME] [--interval SECONDS] -- <command ...>');
  process.exit(2);
}
const labelIndex = argv.indexOf('--label');
const label = labelIndex >= 0 ? argv[labelIndex + 1] : 'run';
const intervalIndex = argv.indexOf('--interval');
const intervalMs = Math.round(Number(intervalIndex >= 0 ? argv[intervalIndex + 1] : 1) * 1000);
const command = argv.slice(sep + 1);

const TICKS_PER_SECOND = 100;
const cores = availableParallelism();

function readProcStat(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // Field 2 (comm) is parenthesised and may contain spaces; the fields we
    // want start after the closing parenthesis.
    const after = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { state: after[0], utime: Number(after[11]), stime: Number(after[12]) };
  } catch {
    return undefined;
  }
}

function readComm(pid) {
  try {
    return readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
  } catch {
    return undefined;
  }
}

function readCmdline(pid) {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
  } catch {
    return undefined;
  }
}

function readSystemCpu() {
  const line = readFileSync('/proc/stat', 'utf8').split('\n')[0];
  const parts = line.trim().split(/\s+/).slice(1).map(Number);
  const total = parts.reduce((sum, value) => sum + value, 0);
  const idle = parts[3] + (parts[4] ?? 0);
  return { total, idle };
}

/// PostgreSQL labels a client backend `postgres: <user> <database> <host>
/// <state>` - four or more words after the prefix - and an auxiliary process
/// `postgres: checkpointer`, `postgres: walwriter`, `postgres: autovacuum
/// launcher` and so on. Only the client backends answer a request, so they are
/// the ones this figure is about; the auxiliary ones are summed separately so
/// they are visible but never mistaken for query work.
function isClientBackend(cmdline) {
  if (!cmdline.startsWith('postgres: ')) return false;
  return cmdline.slice('postgres: '.length).trim().split(/\s+/).length >= 4;
}

function snapshot() {
  // Per-process, not a single total: a backend that exits between two samples
  // takes its accumulated ticks out of the total, and the difference then goes
  // negative - which is how a run once reported -22% of a core for the spike
  // stage. Keeping the per-pid figures lets each process be differenced against
  // itself, and a pid that is gone simply stops contributing.
  const backendTicksByPid = new Map();
  let auxiliaryTicks = 0;
  let postmaster = false;
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    if (pid === process.pid) continue;
    if (readComm(pid) !== 'postgres') continue;
    const cmdline = readCmdline(pid) ?? '';
    if (isClientBackend(cmdline)) {
      const stat = readProcStat(pid);
      if (!stat) continue;
      backendTicksByPid.set(pid, stat.utime + stat.stime);
    } else if (cmdline.startsWith('postgres: ')) {
      const stat = readProcStat(pid);
      if (!stat) continue;
      auxiliaryTicks += stat.utime + stat.stime;
    } else if (/postgres/.test(cmdline)) {
      postmaster = true;
    }
  }
  return { backendTicksByPid, auxiliaryTicks, postmaster, system: readSystemCpu() };
}

const samples = [];
let previous = snapshot();
let timer;

function takeSample() {
  const now = snapshot();
  // A backend present in both samples contributes what it used in between. One
  // that appeared during the interval (a fresh connection) is forked inside the
  // window, so its whole lifetime falls in this sample and counts in full.
  let ticks = 0;
  for (const [pid, total] of now.backendTicksByPid) {
    ticks += Math.max(0, total - (previous.backendTicksByPid.get(pid) ?? 0));
  }
  const seconds = intervalMs / 1000;
  const systemDelta = now.system.total - previous.system.total;
  const idleDelta = now.system.idle - previous.system.idle;
  const auxiliaryTicks = now.auxiliaryTicks - previous.auxiliaryTicks;
  samples.push({
    backendPctOneCore: (ticks / TICKS_PER_SECOND / seconds) * 100,
    auxiliaryPctOneCore: (auxiliaryTicks / TICKS_PER_SECOND / seconds) * 100,
    systemBusyPct: systemDelta > 0 ? ((systemDelta - idleDelta) / systemDelta) * 100 : 0,
    backends: now.backendTicksByPid.size,
  });
  previous = now;
}

const child = spawn(command[0], command.slice(1), { stdio: 'inherit', env: process.env });
timer = setInterval(takeSample, intervalMs);

const finish = (code, signal) => {
  clearInterval(timer);
  if (samples.length === 0) {
    console.log(`pg-cpu label=${label} cores=${cores} samples=0 (the command ended before a sample could be taken)`);
    return;
  }
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const backend = samples.map((sample) => sample.backendPctOneCore);
  const system = samples.map((sample) => sample.systemBusyPct);
  const backends = samples.map((sample) => sample.backends);
  console.log(
    `pg-cpu label=${label} cores=${cores} samples=${samples.length} ` +
      `backend_mean_pct_one_core=${mean(backend).toFixed(1)} backend_max_pct_one_core=${Math.max(...backend).toFixed(1)} ` +
      `backend_mean_share_of_machine=${((mean(backend) / cores)).toFixed(1)}% ` +
      `system_busy_mean=${mean(system).toFixed(1)}% system_busy_max=${Math.max(...system).toFixed(1)}% ` +
      `backend_processes_mean=${mean(backends).toFixed(1)} backend_processes_max=${Math.max(...backends)} ` +
      `auxiliary_mean_pct_one_core=${mean(samples.map((sample) => sample.auxiliaryPctOneCore)).toFixed(1)} ` +
      `postmaster_seen=${previous.postmaster ? 'yes' : 'no'} exit=${signal ?? code}`,
  );
};

child.on('exit', (code, signal) => {
  finish(code, signal);
  process.exit(code ?? 1);
});
process.on('SIGTERM', () => child.kill('SIGTERM'));
process.on('SIGINT', () => child.kill('SIGINT'));
