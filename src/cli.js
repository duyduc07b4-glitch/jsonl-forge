#!/usr/bin/env node
// jsonl-forge CLI: validate, convert, filter and summarize JSON Lines files.
// Processing is line-by-line (streaming): validate / count / stats / filter /
// to-array / to-csv never hold the whole input in memory. (from-csv reads the
// CSV text because quoted fields may contain newlines; rows still stream out.)
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { once } from 'node:events';
import {
  readLines,
  parseLine,
  parseCondition,
  matchesAll,
  pickFields,
  createStats,
  recordToCsvRow,
  escapeCsvCell,
  recordsToCsv,
  parseCsv,
  parseJsonArray,
  recordsToJsonl,
} from './jsonl.js';

const USAGE = `jsonl-forge — a scalpel for JSON Lines files (app logs, LLM logs)

Usage:
  jsonl-forge validate <file|->                 Check every line, report bad line numbers
  jsonl-forge count    <file|->                 Count records (valid lines)
  jsonl-forge stats    <file|->                 Quick stats: records, keys, types per key
  jsonl-forge filter   <file|-> [options]       Keep only matching records (JSONL out)
  jsonl-forge to-array <file|-> [options]       JSONL -> JSON array
  jsonl-forge to-jsonl <file.json|->            JSON array -> JSONL
  jsonl-forge to-csv   <file|-> [options]       JSONL -> CSV (columns = union of keys)
  jsonl-forge from-csv <file.csv|->             CSV -> JSONL (all values become strings)

Options:
  -o, --output <file>   Write to a file instead of stdout
      --where key=value Keep records matching the condition (filter only;
                        repeatable, combined with AND; operators =, !=, >, >=, <, <=)
      --pick a,b,c      Keep only these fields, in this order (filter only)
      --strict          Fail on the first invalid line instead of skipping it

Input "-" reads stdin. Blank lines are always skipped. Invalid lines are
skipped with a warning on stderr (validate reports them all and exits 1).
`;

// Piping into `head` closes stdout early: exit quietly instead of crashing.
process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') process.exit(0);
  throw err;
});

function fail(message) {
  process.stderr.write(`jsonl-forge: ${message}\n`);
  process.exit(1);
}

function openInput(path) {
  if (path === '-') return process.stdin;
  try {
    return createReadStream(path, { encoding: 'utf8' });
  } catch (err) {
    fail(`cannot read ${path}: ${err.message}`);
  }
  return null;
}

function openOutput(path) {
  if (!path) return process.stdout;
  const stream = createWriteStream(path, { encoding: 'utf8' });
  stream.on('error', (err) => fail(`cannot write ${path}: ${err.message}`));
  return stream;
}

async function writeChunk(out, chunk) {
  if (!out.write(chunk)) await once(out, 'drain');
}

async function closeOutput(out) {
  if (out !== process.stdout) {
    out.end();
    await once(out, 'finish');
  }
}

function readAllText(path) {
  if (path === '-') return readFileSync(0, 'utf8');
  try {
    return readFileSync(path, 'utf8');
  } catch (err) {
    fail(`cannot read ${path}: ${err.message}`);
  }
  return '';
}

// Shared line loop: calls onRecord(value) for each valid record.
// Returns { records, invalid, blankLines }. In strict mode the first invalid
// line aborts with its line number.
async function eachRecord(path, opts, onRecord) {
  const strict = opts.strict;
  let records = 0;
  let invalid = 0;
  let blankLines = 0;
  for await (const { lineNumber, text } of readLines(openInput(path))) {
    if (text.trim() === '') {
      blankLines += 1;
      continue;
    }
    const result = parseLine(text);
    if (!result.ok) {
      invalid += 1;
      if (strict) fail(`line ${lineNumber}: ${result.error}`);
      continue;
    }
    records += 1;
    await onRecord(result.value);
  }
  // Warn once per command even when a command scans the input twice (to-csv).
  if (invalid > 0 && !strict && !opts._warned) {
    opts._warned = true;
    process.stderr.write(`jsonl-forge: skipped ${invalid} invalid line(s)\n`);
  }
  return { records, invalid, blankLines };
}

function parseArgs(args) {
  const opts = { output: null, where: [], pick: null, strict: false, positional: [] };
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '-o' || a === '--output') {
      opts.output = args[i + 1];
      i += 1;
    } else if (a === '--where') {
      opts.where.push(args[i + 1]);
      i += 1;
    } else if (a === '--pick') {
      opts.pick = args[i + 1].split(',').map((s) => s.trim()).filter(Boolean);
      i += 1;
    } else if (a === '--strict') {
      opts.strict = true;
    } else {
      opts.positional.push(a);
    }
  }
  return opts;
}

async function cmdValidate(path) {
  let valid = 0;
  let blankLines = 0;
  const errors = [];
  for await (const { lineNumber, text } of readLines(openInput(path))) {
    if (text.trim() === '') {
      blankLines += 1;
      continue;
    }
    const result = parseLine(text);
    if (result.ok) valid += 1;
    else errors.push({ line: lineNumber, message: result.error });
  }
  for (const e of errors) {
    process.stdout.write(`line ${e.line}: ${e.message}\n`);
  }
  process.stdout.write(
    `${valid + errors.length} record line(s): ${valid} valid, ${errors.length} invalid, ${blankLines} blank\n`,
  );
  if (errors.length > 0) process.exit(1);
}

async function cmdCount(path, opts) {
  const { records } = await eachRecord(path, opts, async () => {});
  process.stdout.write(`${records}\n`);
}

async function cmdStats(path, opts) {
  const stats = createStats();
  await eachRecord(path, opts, async (value) => stats.add(value));
  const result = stats.result();
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

async function cmdFilter(path, opts) {
  let conditions;
  try {
    conditions = opts.where.map(parseCondition);
  } catch (err) {
    fail(err.message);
  }
  const out = openOutput(opts.output);
  await eachRecord(path, opts, async (value) => {
    if (!matchesAll(value, conditions)) return;
    const record = opts.pick ? pickFields(value, opts.pick) : value;
    await writeChunk(out, JSON.stringify(record) + '\n');
  });
  await closeOutput(out);
}

async function cmdToArray(path, opts) {
  const out = openOutput(opts.output);
  let first = true;
  await eachRecord(path, opts, async (value) => {
    await writeChunk(out, (first ? '[\n' : ',\n') + JSON.stringify(value));
    first = false;
  });
  await writeChunk(out, first ? '[]\n' : '\n]\n');
  await closeOutput(out);
}

async function cmdToJsonl(path, opts) {
  let values;
  try {
    values = parseJsonArray(readAllText(path));
  } catch (err) {
    fail(err.message);
  }
  const out = openOutput(opts.output);
  await writeChunk(out, recordsToJsonl(values));
  await closeOutput(out);
}

async function cmdToCsv(path, opts) {
  const out = openOutput(opts.output);
  if (path === '-') {
    // stdin cannot be rewound for the key scan, so buffer records (only here).
    const buffered = [];
    await eachRecord(path, opts, async (value) => buffered.push(value));
    await writeChunk(out, recordsToCsv(buffered));
  } else {
    // Pass 1: collect the union of keys only (records are not retained).
    const columns = [];
    const seen = new Set();
    await eachRecord(path, opts, async (value) => {
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        for (const key of Object.keys(value)) {
          if (!seen.has(key)) {
            seen.add(key);
            columns.push(key);
          }
        }
      }
    });
    await writeChunk(out, columns.map(escapeCsvCell).join(',') + '\n');
    // Pass 2: stream the rows out.
    await eachRecord(path, opts, async (value) => {
      await writeChunk(out, recordToCsvRow(value, columns) + '\n');
    });
  }
  await closeOutput(out);
}

async function cmdFromCsv(path, opts) {
  const { records } = parseCsv(readAllText(path));
  const out = openOutput(opts.output);
  for (const record of records) {
    await writeChunk(out, JSON.stringify(record) + '\n');
  }
  await closeOutput(out);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const opts = parseArgs(rest);
  const path = opts.positional[0];
  const commands = {
    validate: cmdValidate,
    count: cmdCount,
    stats: cmdStats,
    filter: cmdFilter,
    'to-array': cmdToArray,
    'to-jsonl': cmdToJsonl,
    'to-csv': cmdToCsv,
    'from-csv': cmdFromCsv,
  };
  if (!command || command === '-h' || command === '--help' || !commands[command]) {
    process.stdout.write(USAGE);
    process.exit(command && !commands[command] ? 1 : 0);
  }
  if (!path) fail(`${command}: missing input file (use - for stdin)`);
  try {
    await commands[command](path, opts);
  } catch (err) {
    if (err && err.code === 'ENOENT') fail(`cannot read ${path}: no such file`);
    throw err;
  }
}

main();
