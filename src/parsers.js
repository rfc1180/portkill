import path from 'node:path';

/**
 * Parse a host:port string from lsof or ss output.
 * Examples:
 *   "127.0.0.1:3000" -> { host: "127.0.0.1", port: 3000 }
 *   "*:8080"         -> { host: "*", port: 8080 }
 *   "[::1]:5173"     -> { host: "::1", port: 5173 }
 *   "[::]:3000"      -> { host: "::", port: 3000 }
 *   "0.0.0.0:8000"   -> { host: "0.0.0.0", port: 8000 }
 */
export function parseAddress(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon === -1) return null;

  const portStr = trimmed.slice(lastColon + 1);
  if (!/^\d+$/.test(portStr)) return null;
  const port = Number.parseInt(portStr, 10);
  if (port < 1 || port > 65535) return null;

  let host = trimmed.slice(0, lastColon);
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  return { host: host || '*', port };
}

/**
 * Parse `lsof -nP -iTCP -sTCP:LISTEN -F pcnLu` output.
 * Deduplicates by (pid, port), preferring specific host over wildcard when needed.
 */
export function parseLsofListen(output) {
  if (!output || typeof output !== 'string') return [];

  const entries = [];
  const seen = new Map();

  let currentPid = null;
  let currentProcess = '';
  let currentUser = '';
  let currentUid = null;

  const lines = output.split(/\r?\n/);
  for (const line of lines) {
    if (!line) continue;
    const tag = line[0];
    const value = line.slice(1);

    switch (tag) {
      case 'p': {
        const pid = Number.parseInt(value, 10);
        currentPid = Number.isFinite(pid) ? pid : null;
        currentProcess = '';
        currentUser = '';
        currentUid = null;
        break;
      }
      case 'c':
        currentProcess = value;
        break;
      case 'L':
        currentUser = value;
        break;
      case 'u': {
        const uid = Number.parseInt(value, 10);
        currentUid = Number.isFinite(uid) ? uid : null;
        break;
      }
      case 'n': {
        if (currentPid === null) break;
        const parsed = parseAddress(value);
        if (!parsed) break;
        const key = `${currentPid}:${parsed.port}`;
        if (!seen.has(key)) {
          const entry = {
            port: parsed.port,
            host: parsed.host,
            pid: currentPid,
            process: currentProcess,
            user: currentUser,
            uid: currentUid,
          };
          seen.set(key, entry);
          entries.push(entry);
        }
        break;
      }
      default:
        break;
    }
  }

  return entries;
}

/**
 * Parse `lsof -nP -a -d cwd -p <pids> -F pn` output.
 * Returns Map<pid, cwd>.
 */
export function parseLsofCwd(output) {
  const cwdMap = new Map();
  if (!output || typeof output !== 'string') return cwdMap;

  let currentPid = null;
  const lines = output.split(/\r?\n/);
  for (const line of lines) {
    if (!line) continue;
    const tag = line[0];
    const value = line.slice(1);

    if (tag === 'p') {
      const pid = Number.parseInt(value, 10);
      currentPid = Number.isFinite(pid) ? pid : null;
    } else if (tag === 'n' && currentPid !== null) {
      cwdMap.set(currentPid, value);
    }
  }

  return cwdMap;
}

/**
 * Parse Linux `ss -H -ltnp` output.
 * Example line:
 *   LISTEN 0 511 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=12345,fd=21))
 */
export function parseSsListen(output) {
  if (!output || typeof output !== 'string') return [];

  const entries = [];
  const seen = new Map();

  const lines = output.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const cols = trimmed.split(/\s+/);
    if (cols.length < 5) continue;

    const localAddr = cols[3];
    const parsed = parseAddress(localAddr);
    if (!parsed) continue;

    const rest = cols.slice(5).join(' ');
    const userMatches = [...rest.matchAll(/\("([^"]+)",pid=(\d+)(?:,fd=\d+)?\)/g)];

    for (const match of userMatches) {
      const procName = match[1];
      const pid = Number.parseInt(match[2], 10);
      if (!Number.isFinite(pid)) continue;

      const key = `${pid}:${parsed.port}`;
      if (!seen.has(key)) {
        const entry = {
          port: parsed.port,
          host: parsed.host,
          pid,
          process: procName,
          user: '',
          uid: null,
        };
        seen.set(key, entry);
        entries.push(entry);
      }
    }
  }

  return entries;
}

/**
 * Parse `ps -ww -o pid=,uid=,user=,args= -p <pids>` output.
 * Returns Map<pid, { pid, uid, user, command }>.
 */
export function parsePsOutput(output) {
  const map = new Map();
  if (!output || typeof output !== 'string') return map;

  const lines = output.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const match = trimmed.match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (!match) continue;

    const pid = Number.parseInt(match[1], 10);
    const uid = Number.parseInt(match[2], 10);
    const user = match[3];
    const command = match[4].trim();

    if (Number.isFinite(pid)) {
      map.set(pid, {
        pid,
        uid: Number.isFinite(uid) ? uid : null,
        user,
        command,
      });
    }
  }

  return map;
}

/**
 * Derive a short project label from a working directory path.
 */
export function deriveProjectName(cwd) {
  if (!cwd || typeof cwd !== 'string') return '';
  const normalized = cwd.replace(/\/+$/, '');
  if (!normalized) return '/';
  return path.posix.basename(normalized) || normalized;
}
