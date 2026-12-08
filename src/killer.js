export const SYSTEM_PROCESS_NAMES = new Set([
  'launchd',
  'systemd',
  'init',
  'sshd',
  'kernel_task',
  'WindowServer',
  'loginwindow',
  'dbus-daemon',
  'systemd-journald',
  'systemd-udevd',
  'cron',
  'crond',
  'mDNSResponder',
]);

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Evaluate whether a process is safe to terminate without explicit confirmation.
 */
export function assessSafety(entry, options = {}) {
  const selfPid = options.selfPid ?? process.pid;

  if (!Number.isInteger(entry.pid) || entry.pid <= 1) {
    return {
      safe: false,
      hardBlock: true,
      reason: 'Refusing to kill PID 1 (init/launchd).',
    };
  }

  if (entry.pid === selfPid) {
    return {
      safe: false,
      hardBlock: true,
      reason: 'Refusing to kill the active portkill process.',
    };
  }

  if (entry.uid === 0 || entry.user === 'root') {
    return {
      safe: false,
      hardBlock: false,
      reason: 'Process is owned by root (uid 0). Pass --yes to confirm.',
    };
  }

  if (entry.process && SYSTEM_PROCESS_NAMES.has(entry.process)) {
    return {
      safe: false,
      hardBlock: false,
      reason: `Process "${entry.process}" is a protected system daemon. Pass --yes to confirm.`,
    };
  }

  return { safe: true, hardBlock: false, reason: null };
}

async function waitUntilExited(provider, pid, timeoutMs, pollMs, sleep) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!provider.isAlive(pid)) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(pollMs, remaining));
  }
  return !provider.isAlive(pid);
}

/**
 * Inspect and safely terminate processes listening on the specified TCP ports.
 */
export async function killPorts(ports, options = {}, provider) {
  const {
    force = false,
    dryRun = false,
    yes = false,
    graceMs = 1500,
    pollMs = 100,
    confirm = null,
    sleep = defaultSleep,
    selfPid = process.pid,
  } = options;

  const matched = await provider.listListening({ ports });
  const matchedPortSet = new Set(matched.map((e) => e.port));
  const notFoundPorts = ports.filter((p) => !matchedPortSet.has(p));

  const byPid = new Map();
  for (const entry of matched) {
    if (!byPid.has(entry.pid)) {
      byPid.set(entry.pid, {
        pid: entry.pid,
        ports: [entry.port],
        entry,
      });
    } else {
      const target = byPid.get(entry.pid);
      if (!target.ports.includes(entry.port)) {
        target.ports.push(entry.port);
      }
    }
  }

  const results = [];

  for (const target of byPid.values()) {
    const { pid, entry } = target;
    const safety = assessSafety(entry, { selfPid });

    if (safety.hardBlock) {
      results.push({
        pid,
        ports: target.ports,
        entry,
        status: 'blocked',
        signal: null,
        message: safety.reason,
      });
      continue;
    }

    if (!safety.safe && !yes) {
      let confirmed = false;
      if (typeof confirm === 'function') {
        confirmed = Boolean(await confirm(target, safety.reason));
      }
      if (!confirmed) {
        results.push({
          pid,
          ports: target.ports,
          entry,
          status: 'refused',
          signal: null,
          message: safety.reason,
        });
        continue;
      }
    }

    if (dryRun) {
      results.push({
        pid,
        ports: target.ports,
        entry,
        status: 'dry_run',
        signal: force ? 'SIGTERM -> SIGKILL' : 'SIGTERM',
        message: `Would send SIGTERM${force ? ' (with SIGKILL fallback)' : ''} to PID ${pid} (${entry.process || 'unknown'}).`,
      });
      continue;
    }

    try {
      provider.sendSignal(pid, 'SIGTERM');
    } catch (err) {
      if (err && err.code === 'ESRCH') {
        results.push({
          pid,
          ports: target.ports,
          entry,
          status: 'already_exited',
          signal: 'SIGTERM',
          message: `PID ${pid} already exited.`,
        });
        continue;
      }
      if (err && err.code === 'EPERM') {
        results.push({
          pid,
          ports: target.ports,
          entry,
          status: 'permission_denied',
          signal: 'SIGTERM',
          message: `Permission denied when signaling PID ${pid}. Try running with elevated privileges.`,
        });
        continue;
      }
      throw err;
    }

    const exitedGracefully = await waitUntilExited(provider, pid, graceMs, pollMs, sleep);
    if (exitedGracefully) {
      results.push({
        pid,
        ports: target.ports,
        entry,
        status: 'killed',
        signal: 'SIGTERM',
        message: `Terminated PID ${pid} (${entry.process || 'unknown'}) gracefully with SIGTERM.`,
      });
      continue;
    }

    if (!force) {
      results.push({
        pid,
        ports: target.ports,
        entry,
        status: 'still_running',
        signal: 'SIGTERM',
        message: `PID ${pid} did not exit after ${graceMs}ms. Re-run with --force to send SIGKILL.`,
      });
      continue;
    }

    try {
      provider.sendSignal(pid, 'SIGKILL');
    } catch (err) {
      if (err && err.code === 'ESRCH') {
        results.push({
          pid,
          ports: target.ports,
          entry,
          status: 'killed',
          signal: 'SIGTERM',
          message: `Terminated PID ${pid} (${entry.process || 'unknown'}).`,
        });
        continue;
      }
      if (err && err.code === 'EPERM') {
        results.push({
          pid,
          ports: target.ports,
          entry,
          status: 'permission_denied',
          signal: 'SIGKILL',
          message: `Permission denied when sending SIGKILL to PID ${pid}.`,
        });
        continue;
      }
      throw err;
    }

    const exitedForcefully = await waitUntilExited(
      provider,
      pid,
      Math.min(graceMs, 500),
      pollMs,
      sleep,
    );

    results.push({
      pid,
      ports: target.ports,
      entry,
      status: exitedForcefully ? 'killed_force' : 'still_running',
      signal: 'SIGKILL',
      message: exitedForcefully
        ? `Force-killed PID ${pid} (${entry.process || 'unknown'}) with SIGKILL.`
        : `PID ${pid} is still running after SIGKILL.`,
    });
  }

  return { matched, results, notFoundPorts };
}
