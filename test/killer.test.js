import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assessSafety, killPorts } from '../src/killer.js';

function createMockProvider(entries, opts = {}) {
  const aliveSet = new Set(entries.map((e) => e.pid));
  const signals = [];

  return {
    signals,
    aliveSet,
    async listListening({ ports } = {}) {
      if (!ports || ports.length === 0) return entries;
      const set = new Set(ports);
      return entries.filter((e) => set.has(e.port));
    },
    sendSignal(pid, signal) {
      signals.push({ pid, signal });
      if (opts.epermPids?.has(pid)) {
        const err = new Error('Operation not permitted');
        err.code = 'EPERM';
        throw err;
      }
      if (signal === 'SIGTERM' && !opts.ignoreTermPids?.has(pid)) {
        aliveSet.delete(pid);
      }
      if (signal === 'SIGKILL') {
        aliveSet.delete(pid);
      }
    },
    isAlive(pid) {
      return aliveSet.has(pid);
    },
  };
}

const noopSleep = async () => {};

describe('assessSafety', () => {
  it('hard-blocks PID 1 and self PID', () => {
    assert.equal(assessSafety({ pid: 1, process: 'launchd', uid: 0, user: 'root' }).hardBlock, true);
    assert.equal(
      assessSafety({ pid: 5555, process: 'node', uid: 501, user: 'dev' }, { selfPid: 5555 }).hardBlock,
      true,
    );
  });

  it('flags root and system daemons for explicit confirmation', () => {
    const rootRes = assessSafety({ pid: 88, process: 'nginx', uid: 0, user: 'root' });
    assert.equal(rootRes.safe, false);
    assert.equal(rootRes.hardBlock, false);

    const daemonRes = assessSafety({ pid: 99, process: 'sshd', uid: 501, user: 'dev' });
    assert.equal(daemonRes.safe, false);
    assert.equal(daemonRes.hardBlock, false);
  });

  it('allows normal user dev processes', () => {
    const res = assessSafety({ pid: 4210, process: 'node', uid: 501, user: 'dev' });
    assert.equal(res.safe, true);
    assert.equal(res.hardBlock, false);
  });
});

describe('killPorts', () => {
  it('does not send signals in --dry-run mode', async () => {
    const provider = createMockProvider([
      { port: 3000, pid: 4210, process: 'node', uid: 501, user: 'dev', cwd: '/workspace/app' },
    ]);

    const outcome = await killPorts([3000], { dryRun: true, sleep: noopSleep }, provider);
    assert.equal(provider.signals.length, 0);
    assert.equal(outcome.results.length, 1);
    assert.equal(outcome.results[0].status, 'dry_run');
  });

  it('refuses to kill PID 1 even when --yes is passed', async () => {
    const provider = createMockProvider([
      { port: 80, pid: 1, process: 'launchd', uid: 0, user: 'root', cwd: '/' },
    ]);

    const outcome = await killPorts([80], { yes: true, force: true, sleep: noopSleep }, provider);
    assert.equal(provider.signals.length, 0);
    assert.equal(outcome.results[0].status, 'blocked');
  });

  it('refuses root/system processes without --yes and allows them with --yes', async () => {
    const entry = { port: 80, pid: 500, process: 'nginx', uid: 0, user: 'root', cwd: '/etc/nginx' };

    const p1 = createMockProvider([entry]);
    const r1 = await killPorts([80], { yes: false, sleep: noopSleep }, p1);
    assert.equal(p1.signals.length, 0);
    assert.equal(r1.results[0].status, 'refused');

    const p2 = createMockProvider([entry]);
    const r2 = await killPorts([80], { yes: true, sleep: noopSleep }, p2);
    assert.deepEqual(p2.signals, [{ pid: 500, signal: 'SIGTERM' }]);
    assert.equal(r2.results[0].status, 'killed');
  });

  it('sends SIGTERM gracefully and only falls back to SIGKILL with --force', async () => {
    const entry = { port: 3000, pid: 4210, process: 'node', uid: 501, user: 'dev', cwd: '/workspace/app' };

    // Without --force on stubborn process
    const p1 = createMockProvider([entry], { ignoreTermPids: new Set([4210]) });
    const r1 = await killPorts([3000], { force: false, graceMs: 10, pollMs: 5, sleep: noopSleep }, p1);
    assert.deepEqual(p1.signals, [{ pid: 4210, signal: 'SIGTERM' }]);
    assert.equal(r1.results[0].status, 'still_running');

    // With --force on stubborn process
    const p2 = createMockProvider([entry], { ignoreTermPids: new Set([4210]) });
    const r2 = await killPorts([3000], { force: true, graceMs: 10, pollMs: 5, sleep: noopSleep }, p2);
    assert.deepEqual(p2.signals, [
      { pid: 4210, signal: 'SIGTERM' },
      { pid: 4210, signal: 'SIGKILL' },
    ]);
    assert.equal(r2.results[0].status, 'killed_force');
  });

  it('deduplicates signals when one PID listens on multiple requested ports', async () => {
    const provider = createMockProvider([
      { port: 3000, pid: 4210, process: 'node', uid: 501, user: 'dev', cwd: '/workspace/app' },
      { port: 3001, pid: 4210, process: 'node', uid: 501, user: 'dev', cwd: '/workspace/app' },
    ]);

    const outcome = await killPorts([3000, 3001, 9999], { sleep: noopSleep }, provider);
    assert.deepEqual(provider.signals, [{ pid: 4210, signal: 'SIGTERM' }]);
    assert.deepEqual(outcome.notFoundPorts, [9999]);
    assert.deepEqual(outcome.results[0].ports, [3000, 3001]);
  });
});
