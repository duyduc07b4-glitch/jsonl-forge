import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');

function run(args, input) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    input,
  });
}

function tmpFile(name, content) {
  const dir = mkdtempSync(join(tmpdir(), 'jsonl-forge-'));
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

const SAMPLE = '{"id":1,"level":"info","status":200}\n{"id":2,"level":"error","status":500}\n{"id":3,"level":"error","status":404}\n';

test('validate exits 1 and names the exact bad lines', () => {
  const file = tmpFile('bad.jsonl', '{"a":1}\n{oops}\n{"a":3}\nnope\n');
  const res = run(['validate', file]);
  assert.equal(res.status, 1);
  assert.match(res.stdout, /line 2:/);
  assert.match(res.stdout, /line 4:/);
  assert.match(res.stdout, /2 valid, 2 invalid/);
});

test('validate exits 0 on a clean file', () => {
  const file = tmpFile('ok.jsonl', SAMPLE);
  const res = run(['validate', file]);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /3 valid, 0 invalid/);
});

test('count prints the number of valid records and skips bad lines', () => {
  const file = tmpFile('mixed.jsonl', '{"a":1}\nbroken\n{"a":2}\n\n{"a":3}\n');
  const res = run(['count', file]);
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), '3');
  assert.match(res.stderr, /skipped 1 invalid/);
});

test('filter --where keeps only matching records', () => {
  const file = tmpFile('log.jsonl', SAMPLE);
  const res = run(['filter', file, '--where', 'level=error']);
  assert.equal(res.status, 0);
  const lines = res.stdout.trimEnd().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((r) => r.id), [2, 3]);
});

test('filter --pick trims each record to the chosen fields', () => {
  const file = tmpFile('log.jsonl', SAMPLE);
  const res = run(['filter', file, '--pick', 'id,status']);
  const lines = res.stdout.trimEnd().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines[0], { id: 1, status: 200 });
  assert.deepEqual(Object.keys(lines[0]), ['id', 'status']);
});

test('to-array produces a parseable JSON array with the same records', () => {
  const file = tmpFile('log.jsonl', SAMPLE);
  const res = run(['to-array', file]);
  assert.equal(res.status, 0);
  const arr = JSON.parse(res.stdout);
  assert.equal(arr.length, 3);
  assert.equal(arr[1].status, 500);
});

test('to-jsonl converts a JSON array file back to JSONL', () => {
  const file = tmpFile('data.json', '[{"a":1},{"a":2}]');
  const res = run(['to-jsonl', file]);
  assert.equal(res.status, 0);
  assert.equal(res.stdout, '{"a":1}\n{"a":2}\n');
});

test('to-csv unions keys and from-csv reads them back', () => {
  const file = tmpFile('het.jsonl', '{"id":1,"a":"x"}\n{"id":2,"b":"y"}\n');
  const csvRes = run(['to-csv', file]);
  assert.equal(csvRes.status, 0);
  assert.match(csvRes.stdout, /^id,a,b$/m);
  const csvFile = tmpFile('het.csv', csvRes.stdout);
  const backRes = run(['from-csv', csvFile]);
  assert.equal(backRes.status, 0);
  const lines = backRes.stdout.trimEnd().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines, [
    { id: '1', a: 'x', b: '' },
    { id: '2', a: '', b: 'y' },
  ]);
});

test('stats prints JSON with record count and per-key types', () => {
  const file = tmpFile('log.jsonl', SAMPLE);
  const res = run(['stats', file]);
  assert.equal(res.status, 0);
  const stats = JSON.parse(res.stdout);
  assert.equal(stats.records, 3);
  assert.deepEqual(stats.keys.status.types, ['number']);
  assert.deepEqual(stats.keys.status.numeric, { min: 200, max: 500, avg: 368 });
});

test('reads stdin when the input is -', () => {
  const res = run(['count', '-'], '{"a":1}\n{"a":2}\n');
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), '2');
});

test('-o writes to a file instead of stdout', () => {
  const file = tmpFile('log.jsonl', SAMPLE);
  const dir = mkdtempSync(join(tmpdir(), 'jsonl-forge-out-'));
  const out = join(dir, 'errors.jsonl');
  const res = run(['filter', file, '--where', 'status>=400', '-o', out]);
  assert.equal(res.status, 0);
  assert.equal(res.stdout, '');
  const lines = readFileSync(out, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((r) => r.id), [2, 3]);
});

test('--strict aborts on the first invalid line', () => {
  const file = tmpFile('mixed.jsonl', '{"a":1}\nbroken\n{"a":2}\n');
  const res = run(['count', file, '--strict']);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /line 2/);
});
