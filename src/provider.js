import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import {
  deriveProjectName,
  parseLsofCwd,
  parseLsofListen,
  parsePsOutput,
  parseSsListen,
} from './parsers.js';

const execFileDefault = promisify(execFile);

async function runCmd(execFn, cmd, args) {
  try {
    const { stdout } = await execFn(cmd, args, {
      maxBuffer: 10 * 1024 * 1024,
      encoding: 'utf8',
    });
    return stdout || '';
  } catch (err) {
    // lsof exits with code 1 when no files/sockets match; treat as empty output
    if (err && typeof err.stdout === 'string' && err.code === 1) {
      return err.stdout;
    }
    throw err;
  }
}

async function getCwdMapLinux(pids, readlinkFn) {
  const map = new Map();
  await Promise.all(
    pids.map(async (pid) => {
      try {
        const target = await readlinkFn(`/proc/${pid}/cwd`);
        if (target) map.set(pid, target);
      } catch {
        // Process exited or permission denied
      }
    }),
  );
  return map;
}

async function getCmdlineMapLinux(pids, readFileFn) {
  const map = new Map();
  await Promise.all(
    pids.map(async (pid) => {
      try {
        const buf = await readFileFn(`/proc/${pid}/cmdline`);
        const text = buf
          .toString('utf8')
          .split('\0')
          .filter(Boolean)
          .join(' ')
          .trim();
        if (text) map.set(pid, text);
      } catch {
        // Process exited or permission denied
      }
    }),
  );
  return map;
}

/**
 * Create an OS-native port/process provider.
 * Supports dependency injection for deterministic unit testing.
 */
export function createSystemProvider(deps = {}) {
  const platform = deps.platform ?? process.platform;
  const execFn = deps.execFileAsync ?? execFileDefault;
  const readlinkFn = deps.readlink ?? fs.readlink;
  const readFileFn = deps.readFile ?? fs.readFile;
  const killFn = deps.kill ?? ((pid, sig) => process.kill(pid, sig));
  const currentUid =
    deps.currentUid ?? (typeof process.getuid === 'function' ? process.getuid() : null);

  async function listRaw() {
    if (platform === 'linux') {
      try {
        const ssOut = await runCmd(execFn, 'ss', ['-H', '-ltnp']);
        return parseSsListen(ssOut);
      } catch {
        // Fallback to lsof if ss is unavailable
      }
    }

    const lsofOut = await runCmd(execFn, 'lsof', [
      '-nP',
      '-iTCP',
      '-sTCP:LISTEN',
      '-F',
      'pcnLu',
    ]);
    return parseLsofListen(lsofOut);
  }

  async function listListening(options = {}) {
    const portFilter =
      options.ports && options.ports.length > 0 ? new Set(options.ports) : null;

    let raw = await listRaw();
    if (portFilter) {
      raw = raw.filter((item) => portFilter.has(item.port));
    }

    if (raw.length === 0) return [];

    const pids = [...new Set(raw.map((item) => item.pid))];
    const pidArg = pids.join(',');

    let psMap = new Map();
    try {
      const psOut = await runCmd(execFn, 'ps', [
        '-ww',
        '-o',
        'pid=,uid=,user=,args=',
        '-p',
        pidArg,
      ]);
      psMap = parsePsOutput(psOut);
    } catch {
      // Ignore ps errors (e.g., all processes exited mid-flight)
    }

    let cwdMap = new Map();
    let linuxCmdMap = new Map();

    if (platform === 'linux') {
      [cwdMap, linuxCmdMap] = await Promise.all([
        getCwdMapLinux(pids, readlinkFn),
        getCmdlineMapLinux(pids, readFileFn),
      ]);
    } else {
      try {
        const cwdOut = await runCmd(execFn, 'lsof', [
          '-nP',
          '-a',
          '-d',
          'cwd',
          '-p',
          pidArg,
          '-F',
          'pn',
        ]);
        cwdMap = parseLsofCwd(cwdOut);
      } catch {
        // Ignore lsof cwd errors
      }
    }

    const enriched = raw.map((item) => {
      const psInfo = psMap.get(item.pid);
      const cwd = cwdMap.get(item.pid) || '';
      const command =
        psInfo?.command || linuxCmdMap.get(item.pid) || item.process || '';
      const user = item.user || psInfo?.user || '';
      const uid = item.uid ?? psInfo?.uid ?? null;

      return {
        port: item.port,
        host: item.host,
        pid: item.pid,
        process: item.process,
        project: deriveProjectName(cwd),
        cwd,
        user,
        uid,
        command,
      };
    });

    enriched.sort((a, b) => a.port - b.port || a.pid - b.pid);
    return enriched;
  }

  function sendSignal(pid, signal) {
    return killFn(pid, signal);
  }

  function isAlive(pid) {
    try {
      killFn(pid, 0);
      return true;
    } catch (err) {
      if (err && err.code === 'EPERM') return true;
      return false;
    }
  }

  return {
    platform,
    currentUid,
    listListening,
    sendSignal,
    isAlive,
  };
}
