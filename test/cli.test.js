import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EXIT_CODES, parseArgs, runCli } from '../src/cli.js';
import { createSystemProvider } from '../src/provider.js';

function createBufferStream() {
  let buf = '';
  return {
    write(chunk) {
      buf += String(chunk);
    },
    toString() {
      return buf;
    },
  };
}

describe('parseArgs', () => {
  it('parses list with --port and --json', () => {
    const res = parseArgs(['list', '--port', '3000,8080', '--json']);
    assert.equal(res.command, 'list');
    assert.deepEqual(res.ports, [3000, 8080]);
    assert.equal(res.flags.json, true);
  });

  it('parses kill with multiple ports and flags', () => {
    const res = parseArgs(['3000', '5173', '--force', '--dry-run', '--yes']);
    assert.equal(res.command, 'kill');
    assert.deepEqual(res.ports, [3000, 5173]);
    assert.equal(res.flags.force, true);
    assert.equal(res.flags.dryRun, true);
    assert.equal(res.flags.yes, true);
  });

  it('parses watch with --interval', () => {
    const res = parseArgs(['watch', '3000', '--interval', '250']);
    assert.equal(res.command, 'watch');
    assert.deepEqual(res.ports, [3000]);
    assert.equal(res.flags.intervalMs, 250);
  });

  it('rejects invalid options and port numbers', () => {
    assert.ok(parseArgs(['--unknown']).error);
    assert.ok(parseArgs(['99999']).error);
    assert.ok(parseArgs(['watch']).error);
    assert.ok(parseArgs(['watch', '3000', '--interval', '10']).error);
  });
});

describe('createSystemProvider & runCli', () => {
  it('resolves Linux ss + /proc/<pid>/cwd via provider and outputs JSON', async () => {
    const provider = createSystemProvider({
      platform: 'linux',
      async execFileAsync(cmd) {
        if (cmd === 'ss') {
          return {
            stdout: 'LISTEN 0 511 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=4210,fd=21))\n',
          };
        }
        if (cmd === 'ps') {
          return { stdout: '4210 1000 dev node server.js\n' };
        }
        throw new Error(`Unexpected command: ${cmd}`);
      },
      async readlink(target) {
        assert.equal(target, '/proc/4210/cwd');
        return '/workspace/billing-api';
      },
      async readFile() {
        return Buffer.from('node\0server.js\0');
      },
    });

    const stdout = createBufferStream();
    const stderr = createBufferStream();
    const code = await runCli(['list', '--port', '3000', '--json'], { stdout, stderr, provider });

    assert.equal(code, EXIT_CODES.OK);
    const data = JSON.parse(stdout.toString());
    assert.equal(data.length, 1);
    assert.equal(data[0].port, 3000);
    assert.equal(data[0].pid, 4210);
    assert.equal(data[0].cwd, '/workspace/billing-api');
    assert.equal(data[0].project, 'billing-api');
    assert.equal(data[0].command, 'node server.js');
  });

  it('returns EXIT_CODES.NOT_FOUND when killing an unoccupied port', async () => {
    const provider = {
      async listListening() {
        return [];
      },
    };

    const stdout = createBufferStream();
    const stderr = createBufferStream();
    const code = await runCli(['45678'], { stdout, stderr, provider });
    assert.equal(code, EXIT_CODES.NOT_FOUND);
    assert.match(stdout.toString(), /no listening process found/i);
  });

  it('emits watch state transitions (occupied -> freed)', async () => {
    let tick = 0;
    const provider = {
      async listListening() {
        tick += 1;
        if (tick === 1) {
          return [{ port: 3000, pid: 4210, process: 'node', project: 'demo', cwd: '/workspace/demo' }];
        }
        return [];
      },
    };

    const stdout = createBufferStream();
    const stderr = createBufferStream();
    const code = await runCli(['watch', '3000', '--interval', '50'], {
      stdout,
      stderr,
      provider,
      maxWatchChecks: 2,
    });

    assert.equal(code, EXIT_CODES.OK);
    const out = stdout.toString();
    assert.match(out, /port 3000 OCCUPIED by PID 4210 \(node · demo\)/);
    assert.match(out, /port 3000 FREED/);
  });
});
