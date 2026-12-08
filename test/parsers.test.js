import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  deriveProjectName,
  parseAddress,
  parseLsofCwd,
  parseLsofListen,
  parsePsOutput,
  parseSsListen,
} from '../src/parsers.js';

describe('parseAddress', () => {
  it('parses IPv4, IPv6, and wildcard addresses', () => {
    assert.deepEqual(parseAddress('127.0.0.1:3000'), { host: '127.0.0.1', port: 3000 });
    assert.deepEqual(parseAddress('*:8080'), { host: '*', port: 8080 });
    assert.deepEqual(parseAddress('[::1]:5173'), { host: '::1', port: 5173 });
    assert.deepEqual(parseAddress('[::]:4000'), { host: '::', port: 4000 });
    assert.deepEqual(parseAddress('0.0.0.0:9000'), { host: '0.0.0.0', port: 9000 });
  });

  it('returns null for invalid inputs', () => {
    assert.equal(parseAddress(''), null);
    assert.equal(parseAddress('localhost'), null);
    assert.equal(parseAddress('127.0.0.1:0'), null);
    assert.equal(parseAddress('127.0.0.1:70000'), null);
    assert.equal(parseAddress('127.0.0.1:abc'), null);
  });
});

describe('parseLsofListen', () => {
  it('parses lsof -F pcnLu output and deduplicates IPv4/IPv6 on same pid+port', () => {
    const sample = [
      'p4210',
      'cnode',
      'u501',
      'Ldev',
      'f21',
      'n127.0.0.1:3000',
      'f22',
      'n[::1]:3000',
      'p8120',
      'cpython3',
      'u501',
      'Ldev',
      'f5',
      'n*:8000',
    ].join('\n');

    const result = parseLsofListen(sample);
    assert.equal(result.length, 2);
    assert.deepEqual(result[0], {
      port: 3000,
      host: '127.0.0.1',
      pid: 4210,
      process: 'node',
      user: 'dev',
      uid: 501,
    });
    assert.deepEqual(result[1], {
      port: 8000,
      host: '*',
      pid: 8120,
      process: 'python3',
      user: 'dev',
      uid: 501,
    });
  });

  it('handles empty output gracefully', () => {
    assert.deepEqual(parseLsofListen(''), []);
  });
});

describe('parseLsofCwd', () => {
  it('maps PIDs to their working directories', () => {
    const sample = [
      'p4210',
      'fcwd',
      'n/workspace/web-app',
      'p8120',
      'fcwd',
      'n/workspace/api-service',
    ].join('\n');

    const cwdMap = parseLsofCwd(sample);
    assert.equal(cwdMap.get(4210), '/workspace/web-app');
    assert.equal(cwdMap.get(8120), '/workspace/api-service');
  });
});

describe('parseSsListen', () => {
  it('parses Linux ss -H -ltnp output including IPv6 and multiple PIDs', () => {
    const sample = [
      'LISTEN 0 511 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=1234,fd=21))',
      'LISTEN 0 128 [::]:8080 [::]:* users:(("nginx",pid=2001,fd=6),("nginx",pid=2002,fd=6))',
      'LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=900,fd=3))',
    ].join('\n');

    const result = parseSsListen(sample);
    assert.equal(result.length, 4);
    assert.deepEqual(result[0], {
      port: 3000,
      host: '127.0.0.1',
      pid: 1234,
      process: 'node',
      user: '',
      uid: null,
    });
    assert.equal(result[1].pid, 2001);
    assert.equal(result[1].port, 8080);
    assert.equal(result[2].pid, 2002);
    assert.equal(result[3].process, 'sshd');
    assert.equal(result[3].port, 22);
  });
});

describe('parsePsOutput', () => {
  it('parses ps -ww -o pid=,uid=,user=,args= lines', () => {
    const sample = [
      '  4210   501 dev      node ./node_modules/.bin/vite --port 3000',
      '   900     0 root     /usr/sbin/sshd -D',
    ].join('\n');

    const map = parsePsOutput(sample);
    assert.deepEqual(map.get(4210), {
      pid: 4210,
      uid: 501,
      user: 'dev',
      command: 'node ./node_modules/.bin/vite --port 3000',
    });
    assert.deepEqual(map.get(900), {
      pid: 900,
      uid: 0,
      user: 'root',
      command: '/usr/sbin/sshd -D',
    });
  });
});

describe('deriveProjectName', () => {
  it('extracts directory basename cleanly', () => {
    assert.equal(deriveProjectName('/workspace/payments-api'), 'payments-api');
    assert.equal(deriveProjectName('/workspace/payments-api/'), 'payments-api');
    assert.equal(deriveProjectName('/'), '/');
    assert.equal(deriveProjectName(''), '');
  });
});
