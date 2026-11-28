import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLine,
  validateLines,
  linesToRecords,
  recordsToJsonl,
  parseJsonArray,
  parseCondition,
  matchesAll,
  pickFields,
  collectColumns,
  recordsToCsv,
  parseCsv,
  createStats,
} from '../src/jsonl.js';

// ------------------------------------------------------------- validation

test('parseLine accepts valid JSON and rejects broken JSON', () => {
  assert.deepEqual(parseLine('{"a":1}'), { ok: true, value: { a: 1 } });
  const bad = parseLine('{"a":');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /JSON/);
});

test('validateLines reports the exact line numbers of bad lines', () => {
  const lines = [
    '{"id":1}',
    '{"id":2', // line 2: broken
    '{"id":3}',
    'not json', // line 4: broken
    '{"id":5}',
  ];
  const result = validateLines(lines);
  assert.equal(result.valid, 3);
  assert.equal(result.invalid, 2);
  assert.deepEqual(
    result.errors.map((e) => e.line),
    [2, 4],
  );
  assert.equal(result.errors[0].text, '{"id":2');
});

test('validateLines skips blank lines without calling them errors', () => {
  const result = validateLines(['{"a":1}', '', '   ', '{"a":2}']);
  assert.equal(result.valid, 2);
  assert.equal(result.invalid, 0);
  assert.equal(result.blankLines, 2);
});

test('validateLines on an all-valid file reports zero errors', () => {
  const result = validateLines(['1', '"two"', 'true', 'null', '[1,2]']);
  assert.equal(result.valid, 5);
  assert.equal(result.invalid, 0);
  assert.deepEqual(result.errors, []);
});

// ------------------------------------------------------------- conversion

test('JSONL -> records -> JSONL round trip preserves the data', () => {
  const text = '{"id":1,"name":"a"}\n{"id":2,"tags":["x","y"],"meta":{"n":1}}\n{"id":3,"ok":true,"v":null}\n';
  const records = linesToRecords(text.split('\n'));
  assert.equal(records.length, 3);
  const back = recordsToJsonl(records);
  assert.deepEqual(linesToRecords(back.split('\n')), records);
});

test('JSON array -> JSONL -> records round trip preserves the data', () => {
  const values = [{ a: 1 }, { b: [1, 2, 3] }, 'plain', 42];
  const jsonl = recordsToJsonl(values);
  assert.deepEqual(linesToRecords(jsonl.split('\n')), values);
  assert.deepEqual(parseJsonArray(JSON.stringify(values)), values);
});

test('parseJsonArray rejects a non-array top level', () => {
  assert.throws(() => parseJsonArray('{"a":1}'), /JSON array/);
});

test('linesToRecords throws with the offending line number', () => {
  assert.throws(
    () => linesToRecords(['{"a":1}', '{broken']),
    /line 2/,
  );
});

// ------------------------------------------------------------------- CSV

test('recordsToCsv unions keys across heterogeneous records', () => {
  const records = [
    { id: 1, name: 'alpha' },
    { id: 2, extra: 'only here' },
    { name: 'gamma', id: 3, extra: 'z' },
  ];
  assert.deepEqual(collectColumns(records), ['id', 'name', 'extra']);
  const csv = recordsToCsv(records);
  const lines = csv.trimEnd().split('\n');
  assert.equal(lines[0], 'id,name,extra');
  assert.equal(lines[1], '1,alpha,');
  assert.equal(lines[2], '2,,only here');
  assert.equal(lines[3], '3,gamma,z');
});

test('recordsToCsv JSON-stringifies nested values and quotes them', () => {
  const csv = recordsToCsv([{ id: 1, meta: { a: 1, b: [2, 3] } }]);
  const { records } = parseCsv(csv);
  assert.equal(records[0].meta, '{"a":1,"b":[2,3]}');
});

test('parseCsv reads back string values for every column', () => {
  const csv = recordsToCsv([
    { id: 1, ok: true, note: 'has, comma' },
    { id: 2, ok: false, note: 'says "hi"' },
  ]);
  const { columns, records } = parseCsv(csv);
  assert.deepEqual(columns, ['id', 'ok', 'note']);
  assert.deepEqual(records, [
    { id: '1', ok: 'true', note: 'has, comma' },
    { id: '2', ok: 'false', note: 'says "hi"' },
  ]);
});

test('parseCsv handles quoted fields with embedded newlines', () => {
  const { records } = parseCsv('id,note\n1,"line one\nline two"\n2,plain\n');
  assert.equal(records.length, 2);
  assert.equal(records[0].note, 'line one\nline two');
  assert.equal(records[1].note, 'plain');
});

test('null cells become empty in CSV and empty strings coming back', () => {
  const csv = recordsToCsv([{ a: null, b: 1 }]);
  assert.equal(csv.trimEnd().split('\n')[1], ',1');
  const { records } = parseCsv(csv);
  assert.deepEqual(records, [{ a: '', b: '1' }]);
});

// ---------------------------------------------------------------- filter

const LOG = [
  { id: 1, status: 200, level: 'info', ms: 12 },
  { id: 2, status: 500, level: 'error', ms: 980 },
  { id: 3, status: 404, level: 'error', ms: 30 },
  { id: 4, status: 503, level: 'error', ms: 1500 },
];

test('filter with key=value keeps only exact matches', () => {
  const cond = [parseCondition('level=error')];
  assert.deepEqual(
    LOG.filter((r) => matchesAll(r, cond)).map((r) => r.id),
    [2, 3, 4],
  );
});

test('filter compares numeric values numerically, not as strings', () => {
  const cond = [parseCondition('status=500')];
  assert.deepEqual(
    LOG.filter((r) => matchesAll(r, cond)).map((r) => r.id),
    [2],
  );
});

test('filter supports comparison operators for log triage', () => {
  const cond = [parseCondition('status>=500')];
  assert.deepEqual(
    LOG.filter((r) => matchesAll(r, cond)).map((r) => r.id),
    [2, 4],
  );
});

test('filter combines multiple conditions with AND', () => {
  const conds = [parseCondition('level=error'), parseCondition('ms>100')];
  assert.deepEqual(
    LOG.filter((r) => matchesAll(r, conds)).map((r) => r.id),
    [2, 4],
  );
});

test('filter never matches a record missing the key', () => {
  const cond = [parseCondition('missing=1')];
  assert.equal(LOG.filter((r) => matchesAll(r, cond)).length, 0);
});

test('parseCondition rejects an expression without an operator', () => {
  assert.throws(() => parseCondition('justakey'), /key=value/);
});

// ------------------------------------------------------------------ pick

test('pickFields keeps only the requested fields, in order', () => {
  const picked = pickFields({ a: 1, b: 2, c: 3 }, ['c', 'a']);
  assert.deepEqual(picked, { c: 3, a: 1 });
  assert.deepEqual(Object.keys(picked), ['c', 'a']);
});

test('pickFields silently skips fields the record does not have', () => {
  assert.deepEqual(pickFields({ a: 1 }, ['a', 'nope']), { a: 1 });
});

test('pickFields on a non-object record returns an empty object', () => {
  assert.deepEqual(pickFields(42, ['a']), {});
  assert.deepEqual(pickFields(null, ['a']), {});
});

// ----------------------------------------------------------------- stats

test('stats counts records and inventories keys with their types', () => {
  const stats = createStats();
  for (const r of [
    { id: 1, name: 'a', score: 10 },
    { id: 2, name: 'b', score: 20, flag: true },
    { id: 3, name: 'c', score: 30, flag: null, tags: ['x'] },
  ]) {
    stats.add(r);
  }
  const result = stats.result();
  assert.equal(result.records, 3);
  assert.deepEqual(Object.keys(result.keys).sort(), ['flag', 'id', 'name', 'score', 'tags']);
  assert.equal(result.keys.id.count, 3);
  assert.deepEqual(result.keys.id.types, ['number']);
  assert.equal(result.keys.flag.count, 2);
  assert.deepEqual(result.keys.flag.types, ['boolean', 'null']);
  assert.deepEqual(result.keys.tags.types, ['array']);
});

test('stats reports min/max/average for numeric keys', () => {
  const stats = createStats();
  for (const r of [{ ms: 10 }, { ms: 20 }, { ms: 60 }, { other: 1 }]) {
    stats.add(r);
  }
  const result = stats.result();
  assert.deepEqual(result.keys.ms.numeric, { min: 10, max: 60, avg: 30 });
  assert.equal(result.keys.other.numeric.avg, 1);
});

test('stats counts invalid and blank lines fed to it', () => {
  const stats = createStats();
  stats.add({ a: 1 });
  stats.addInvalid();
  stats.addInvalid();
  stats.addBlank();
  const result = stats.result();
  assert.equal(result.records, 1);
  assert.equal(result.invalid, 2);
  assert.equal(result.blankLines, 1);
});
