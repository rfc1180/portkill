import readline from 'node:readline/promises';
import { formatJson, formatTable } from './format.js';
import { killPorts } from './killer.js';
import { createSystemProvider } from './provider.js';
import { watchPort } from './watcher.js';

export const VERSION = '0.1.0';

export const EXIT_CODES = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  NOT_FOUND: 3,
  REFUSED: 4,
};

export function getHelpText() {
  return [
    `portkill v${VERSION} — Inspect listening TCP ports with their project directory and safely free them.`,
    '',
    'Usage:',
    '  portkill list [--port 3000,8080] [--json]',
    '  portkill <port> [port2...] [--force] [--dry-run] [--yes] [--json]',
    '  portkill watch <port> [--interval 1000] [--json]',
    '',
    'Options:',
    '  -p, --port <ports>     Filter ports in list mode (comma-separated)',
    '  -f, --force            Fall back to SIGKILL if SIGTERM does not exit',
    '  -n, --dry-run          Show what would be killed without sending signals',
    '  -y, --yes              Confirm killing root or protected system processes',
    '  -i, --interval <ms>    Poll interval for watch mode (default: 1000)',
    '      --json             Output machine-readable JSON',
    '  -v, --version          Print version and exit',
    '  -h, --help             Show this help message',
    '',
    'Exit codes:',
    '  0  Success',
    '  1  Runtime error or process could not be terminated',
    '  2  Invalid arguments or usage',
    '  3  No listening process found on requested port(s)',
    '  4  Refused to kill PID 1 or unconfirmed root/system process',
  ].join('\n');
}

export function parsePortNumber(value) {
  if (!/^\d+$/.test(String(value))) return null;
  const num = Number.parseInt(String(value), 10);
  if (num < 1 || num > 65535) return null;
  return num;
}

export function parsePortList(value) {
  const parts = String(value)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const ports = [];
  for (const part of parts) {
    const port = parsePortNumber(part);
    if (port === null) return null;
    if (!ports.includes(port)) ports.push(port);
  }
  return ports;
}

export function parseArgs(argv) {
  const args = [...argv];
  if (args.length === 0) {
    return { command: 'help', flags: {}, ports: [] };
  }

  const flags = {
    json: false,
    force: false,
    dryRun: false,
    yes: false,
    intervalMs: 1000,
    filterPorts: [],
  };

  const positionals = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];

    if (arg === '-h' || arg === '--help') {
      return { command: 'help', flags, ports: [] };
    }
    if (arg === '-v' || arg === '--version') {
      return { command: 'version', flags, ports: [] };
    }
    if (arg === '--json') {
      flags.json = true;
      continue;
    }
    if (arg === '-f' || arg === '--force') {
      flags.force = true;
      continue;
    }
    if (arg === '-n' || arg === '--dry-run') {
      flags.dryRun = true;
      continue;
    }
    if (arg === '-y' || arg === '--yes') {
      flags.yes = true;
      continue;
    }
    if (arg === '-p' || arg === '--port') {
      const next = args[++i];
      if (!next) {
        return { error: 'Missing value for --port.' };
      }
      const parsed = parsePortList(next);
      if (!parsed) {
        return { error: `Invalid port list: "${next}".` };
      }
      for (const p of parsed) {
        if (!flags.filterPorts.includes(p)) flags.filterPorts.push(p);
      }
      continue;
    }
    if (arg.startsWith('--port=')) {
      const val = arg.slice('--port='.length);
      const parsed = parsePortList(val);
      if (!parsed) {
        return { error: `Invalid port list: "${val}".` };
      }
      for (const p of parsed) {
        if (!flags.filterPorts.includes(p)) flags.filterPorts.push(p);
      }
      continue;
    }
    if (arg === '-i' || arg === '--interval') {
      const next = args[++i];
      if (!next || !/^\d+$/.test(next) || Number.parseInt(next, 10) < 50) {
        return { error: `Invalid interval (minimum 50ms): "${next ?? ''}".` };
      }
      flags.intervalMs = Number.parseInt(next, 10);
      continue;
    }
    if (arg.startsWith('--interval=')) {
      const val = arg.slice('--interval='.length);
      if (!/^\d+$/.test(val) || Number.parseInt(val, 10) < 50) {
        return { error: `Invalid interval (minimum 50ms): "${val}".` };
      }
      flags.intervalMs = Number.parseInt(val, 10);
      continue;
    }
    if (arg.startsWith('-')) {
      return { error: `Unknown option: "${arg}".` };
    }

    positionals.push(arg);
  }

  if (positionals.length === 0) {
    return { command: 'help', flags, ports: [] };
  }

  const first = positionals[0];

  if (first === 'list' || first === 'ls') {
    const extraPorts = [];
    for (const token of positionals.slice(1)) {
      const parsed = parsePortList(token);
      if (!parsed) {
        return { error: `Invalid port argument: "${token}".` };
      }
      extraPorts.push(...parsed);
    }
    const ports = [...new Set([...flags.filterPorts, ...extraPorts])];
    return { command: 'list', flags, ports };
  }

  if (first === 'watch') {
    if (positionals.length !== 2) {
      return { error: 'watch requires a single port number (e.g. portkill watch 3000).' };
    }
    const port = parsePortNumber(positionals[1]);
    if (port === null) {
      return { error: `Invalid port number: "${positionals[1]}".` };
    }
    return { command: 'watch', flags, ports: [port] };
  }

  // Default command: kill <port> [port2...]
  const ports = [];
  for (const token of positionals) {
    const parsed = parsePortList(token);
    if (!parsed) {
      return { error: `Invalid command or port: "${token}".` };
    }
    for (const p of parsed) {
      if (!ports.includes(p)) ports.push(p);
    }
  }

  return { command: 'kill', flags, ports };
}

async function promptInteractiveConfirm(target, reason, stdin, stderr) {
  if (!stdin?.isTTY) return false;
  const rl = readline.createInterface({ input: stdin, output: stderr });
  try {
    const answer = await rl.question(
      `Warning: ${reason}\nTerminate PID ${target.pid} (${target.entry.process || 'unknown'}) on port ${target.ports.join(', ')}? [y/N] `,
    );
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

export async function runCli(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const stdin = io.stdin ?? process.stdin;
  const provider = io.provider ?? createSystemProvider();

  const parsed = parseArgs(argv);
  if (parsed.error) {
    stderr.write(`Error: ${parsed.error}\nRun "portkill --help" for usage.\n`);
    return EXIT_CODES.USAGE;
  }

  if (parsed.command === 'help') {
    stdout.write(`${getHelpText()}\n`);
    return EXIT_CODES.OK;
  }

  if (parsed.command === 'version') {
    stdout.write(`${VERSION}\n`);
    return EXIT_CODES.OK;
  }

  if (parsed.command === 'list') {
    const entries = await provider.listListening({ ports: parsed.ports });
    if (parsed.flags.json) {
      stdout.write(`${formatJson(entries)}\n`);
    } else {
      stdout.write(`${formatTable(entries)}\n`);
    }
    return EXIT_CODES.OK;
  }

  if (parsed.command === 'watch') {
    const port = parsed.ports[0];
    const controller = new AbortController();
    const onSig = () => controller.abort();

    if (!io.signal) {
      process.once('SIGINT', onSig);
      process.once('SIGTERM', onSig);
    }

    try {
      await watchPort(
        port,
        {
          intervalMs: parsed.flags.intervalMs,
          signal: io.signal ?? controller.signal,
          maxChecks: io.maxWatchChecks ?? Infinity,
          onEvent(event) {
            if (parsed.flags.json) {
              stdout.write(`${JSON.stringify(event)}\n`);
            } else if (event.state === 'occupied') {
              const summary = event.entries
                .map(
                  (e) =>
                    `PID ${e.pid} (${e.process || 'unknown'}${e.project ? ` · ${e.project}` : ''})`,
                )
                .join(', ');
              stdout.write(`[${event.timestamp}] port ${event.port} OCCUPIED by ${summary}\n`);
            } else {
              stdout.write(`[${event.timestamp}] port ${event.port} FREED\n`);
            }
          },
        },
        provider,
      );
    } finally {
      if (!io.signal) {
        process.removeListener('SIGINT', onSig);
        process.removeListener('SIGTERM', onSig);
      }
    }
    return EXIT_CODES.OK;
  }

  if (parsed.command === 'kill') {
    const outcome = await killPorts(
      parsed.ports,
      {
        force: parsed.flags.force,
        dryRun: parsed.flags.dryRun,
        yes: parsed.flags.yes,
        graceMs: io.graceMs ?? 1500,
        confirm: parsed.flags.json
          ? null
          : (target, reason) => promptInteractiveConfirm(target, reason, stdin, stderr),
      },
      provider,
    );

    if (parsed.flags.json) {
      stdout.write(`${formatJson(outcome)}\n`);
    } else {
      if (outcome.matched.length > 0) {
        stdout.write(`${formatTable(outcome.matched)}\n\n`);
      }
      for (const port of outcome.notFoundPorts) {
        stdout.write(`Port ${port}: no listening process found.\n`);
      }
      for (const r of outcome.results) {
        const prefix = `[port ${r.ports.join(',')}]`;
        stdout.write(`${prefix} ${r.message}\n`);
      }
    }

    if (outcome.results.length === 0) {
      return EXIT_CODES.NOT_FOUND;
    }

    if (outcome.results.some((r) => r.status === 'blocked' || r.status === 'refused')) {
      return EXIT_CODES.REFUSED;
    }

    if (
      outcome.results.some(
        (r) => r.status === 'still_running' || r.status === 'permission_denied',
      )
    ) {
      return EXIT_CODES.ERROR;
    }

    return EXIT_CODES.OK;
  }

  return EXIT_CODES.USAGE;
}
