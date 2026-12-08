import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '../bin/portkill.js');

function startEphemeralServer(cwd) {
  return new Promise((resolve, reject) => {
    const serverScript = [
      "const net = require('node:net');",
      'const server = net.createServer();',
      "server.listen(0, '127.0.0.1', () => {",
      '  console.log(JSON.stringify({ port: server.address().port, pid: process.pid }));',
      '});',
      "process.on('SIGTERM', () => { server.close(() => process.exit(0)); });",
    ].join(' ');

    const child = spawn(process.execPath, ['-e', serverScript], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Ephemeral server timed out. stderr=${stderr}`));
    }, 5000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      const nl = stdout.indexOf('\n');
      if (nl !== -1) {
        clearTimeout(timeout);
        try {
          const info = JSON.parse(stdout.slice(0, nl));
          resolve({ child, port: info.port, pid: info.pid });
        } catch (err) {
          child.kill('SIGKILL');
          reject(err);
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.once('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

describe('live integration with ephemeral TCP server', () => {
  it('inspects a live listening port with cwd and safely terminates it', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'portkill-it-'));
    const realTempDir = await fs.realpath(tempDir);
    const { child, port, pid } = await startEphemeralServer(realTempDir);

    try {
      // 1. Inspect via `portkill list --port <port> --json`
      const listRes = await execFileAsync(process.execPath, [
        BIN_PATH,
        'list',
        '--port',
        String(port),
        '--json',
      ]);

      const entries = JSON.parse(listRes.stdout);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].port, port);
      assert.equal(entries[0].pid, pid);
      assert.equal(entries[0].cwd, realTempDir);
      assert.equal(entries[0].project, path.basename(realTempDir));
      assert.ok(entries[0].command.length > 0);

      // 2. Dry-run does not terminate the server
      const dryRes = await execFileAsync(process.execPath, [
        BIN_PATH,
        String(port),
        '--dry-run',
        '--json',
      ]);
      const dryOutcome = JSON.parse(dryRes.stdout);
      assert.equal(dryOutcome.results[0].status, 'dry_run');
      assert.doesNotThrow(() => process.kill(pid, 0));

      // 3. Graceful kill terminates the server
      const killRes = await execFileAsync(process.execPath, [
        BIN_PATH,
        String(port),
        '--json',
      ]);
      const killOutcome = JSON.parse(killRes.stdout);
      assert.equal(killOutcome.results[0].status, 'killed');
      assert.equal(killOutcome.results[0].signal, 'SIGTERM');
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
