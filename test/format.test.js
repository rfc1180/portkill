import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatJson, formatTable, shortenHome } from '../src/format.js';

describe('format helpers', () => {
  it('shortens home directory paths', () => {
    assert.equal(shortenHome('/home/dev/projects/api', '/home/dev'), '~/projects/api');
    assert.equal(shortenHome('/home/dev', '/home/dev'), '~');
    assert.equal(shortenHome('/var/log', '/home/dev'), '/var/log');
    assert.equal(shortenHome('', '/home/dev'), '-');
  });

  it('renders an aligned table with headers and entries', () => {
    const table = formatTable(
      [
        {
          port: 3000,
          host: '127.0.0.1',
          pid: 4210,
          process: 'node',
          project: 'web-app',
          cwd: '/home/dev/projects/web-app',
          user: 'dev',
          uid: 501,
          command: 'node server.js --port 3000',
        },
      ],
      { homeDir: '/home/dev' },
    );

    const lines = table.split('\n');
    assert.equal(lines.length, 3);
    assert.match(lines[0], /PORT\s+PID\s+PROCESS\s+PROJECT\s+CWD\s+USER\s+COMMAND/);
    assert.match(lines[2], /3000\s+4210\s+node\s+web-app\s+~\/projects\/web-app\s+dev\s+node server\.js --port 3000/);
  });

  it('renders a clear empty state', () => {
    assert.equal(formatTable([]), 'No listening TCP ports found.');
  });

  it('formats valid JSON output', () => {
    const sample = [{ port: 3000, pid: 123, process: 'node', cwd: '/workspace/app' }];
    const out = formatJson(sample);
    assert.deepEqual(JSON.parse(out), sample);
  });
});
