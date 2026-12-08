# portkill

Fast, zero-dependency CLI for macOS and Linux to inspect listening TCP ports with their actual **working directory / project name** and **full command line** — and safely free ports without accidentally killing system processes.

```text
$ portkill list --port 3000,5173,8000
PORT  PID    PROCESS  PROJECT      CWD                       USER  COMMAND
----  -----  -------  -----------  ------------------------  ----  ---------------------------------------------
3000  42108  node     web-app      ~/projects/web-app        dev   node ./node_modules/.bin/next dev -p 3000
5173  43912  node     dashboard    ~/projects/dashboard      dev   node ./node_modules/.bin/vite --port 5173
8000  45019  python3  billing-api  ~/projects/billing-api    dev   python3 -m uvicorn app.main:app --port 8000

$ portkill 3000
PORT  PID    PROCESS  PROJECT  CWD                 USER  COMMAND
----  -----  -------  -------  ------------------  ----  -----------------------------------------
3000  42108  node     web-app  ~/projects/web-app  dev   node ./node_modules/.bin/next dev -p 3000

[port 3000] Terminated PID 42108 (node) gracefully with SIGTERM.
```

## Why `portkill`?

- **Project-aware**: shows the process's actual working directory (`cwd`) and project folder name alongside the full command line — no more guessing which `node` or `python3` process owns port `3000`.
- **Safe by default**: sends graceful `SIGTERM` first, only escalates to `SIGKILL` with `--force`, hard-blocks `PID 1`, and refuses to kill `root` or protected system daemons unless confirmed (`--yes` or interactive prompt).
- **Zero dependencies**: uses only Node.js 18+ built-in modules and OS-native tools (`lsof` + `ps` on macOS, `ss`/`lsof` + `/proc` on Linux).

## Install & Usage

Run directly with `npx`:

```bash
npx portkill list
npx portkill 3000
```

Or install globally:

```bash
npm install -g portkill
```

### Commands

```bash
# List all listening TCP ports
portkill list

# Filter by specific ports and output JSON
portkill list --port 3000,8080 --json

# Inspect and gracefully stop processes on one or more ports
portkill 3000
portkill 3000 5173 8000

# Preview what would be killed without sending any signal
portkill 3000 --dry-run

# Fall back to SIGKILL if the process ignores SIGTERM
portkill 3000 --force

# Confirm terminating root or protected system processes non-interactively
portkill 80 --yes

# Watch a port for occupied/freed transitions
portkill watch 3000 --interval 1000
```

## Flags

| Flag | Short | Description |
| --- | --- | --- |
| `--port <ports>` | `-p` | Comma-separated port filter for `list` |
| `--force` | `-f` | Escalate to `SIGKILL` if `SIGTERM` does not exit |
| `--dry-run` | `-n` | Print target processes without sending signals |
| `--yes` | `-y` | Confirm killing `root` or protected system daemons |
| `--interval <ms>` | `-i` | Poll interval for `watch` mode (default: `1000`, min: `50`) |
| `--json` | | Output machine-readable JSON (NDJSON for `watch`) |
| `--version` | `-v` | Print version and exit |
| `--help` | `-h` | Show help message |

## Exit Codes

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Runtime error, permission denied, or process still running without `--force` |
| `2` | Invalid arguments or usage |
| `3` | No listening process found on the requested port(s) |
| `4` | Refused to kill `PID 1` or an unconfirmed `root`/system process |

## License

[MIT](./LICENSE)
