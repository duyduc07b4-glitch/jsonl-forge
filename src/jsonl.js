// jsonl-forge core: validate, convert, filter, pick and summarize JSON Lines.
// Zero dependencies. Record processing is line-by-line (streaming) so large
// log files never need to fit in memory; only the CSV writer scans keys in a
// first pass instead of buffering records.
import { createInterface } from 'node:readline';

/** Type label used in stats: 'null' and 'array' are split out of typeof. */
export function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/** Parse one line. Returns { ok: true, value } or { ok: false, error }. */
export function parseLine(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Async generator over a readable stream, yielding { lineNumber, text }.
 * Uses node:readline so arbitrarily large files stream line by line.
 */
export async function* readLines(stream) {
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let lineNumber = 0;
  for await (const text of rl) {
    lineNumber += 1;
    yield { lineNumber, text };
  }
}

/**
 * Validate an iterable of raw line strings.
 * Blank lines are skipped (counted separately), never treated as errors.
 * Returns { records, valid, invalid, blankLines, errors } where each error
 * is { line, message, text } with the exact 1-based line number.
 */
export function validateLines(lines) {
  const errors = [];
  let valid = 0;
  let blankLines = 0;
  let line = 0;
  for (const raw of lines) {
    line += 1;
    if (raw.trim() === '') {
      blankLines += 1;
      continue;
    }
    const result = parseLine(raw);
    if (result.ok) {
      valid += 1;
    } else {
      errors.push({ line, message: result.error, text: raw });
    }
  }
  return {
    records: valid + errors.length,
    valid,
    invalid: errors.length,
    blankLines,
    errors,
  };
}

/** Parse an iterable of raw lines into values, throwing on the first bad line. */
export function linesToRecords(lines) {
  const records = [];
  let line = 0;
  for (const raw of lines) {
    line += 1;
    if (raw.trim() === '') continue;
    const result = parseLine(raw);
    if (!result.ok) {
      throw new Error(`line ${line}: ${result.error}`);
    }
    records.push(result.value);
  }
  return records;
}

/** Serialize values as JSON Lines text (one JSON value per line). */
export function recordsToJsonl(values) {
  if (values.length === 0) return '';
  return values.map((v) => JSON.stringify(v)).join('\n') + '\n';
}

/** Parse JSON-array text into an array of values. Throws if not an array. */
export function parseJsonArray(text) {
  const value = JSON.parse(text);
  if (!Array.isArray(value)) {
    throw new Error('expected a JSON array at the top level');
  }
  return value;
}

// ---------------------------------------------------------------------------
// Filtering: simple conditions of the form key<op>value.
// Operators: = != > >= < <=. '=' compares numerically when both sides look
// numeric, otherwise as strings (booleans compare as 'true'/'false').
// ---------------------------------------------------------------------------

const CONDITION_RE = /^([^<>=!]+)(>=|<=|!=|=|>|<)([\s\S]*)$/;

export function parseCondition(expr) {
  const match = CONDITION_RE.exec(String(expr).trim());
  if (!match) {
    throw new Error(`invalid condition "${expr}" (expected key=value)`);
  }
  return { key: match[1].trim(), op: match[2], raw: match[3].trim() };
}

function asNumber(x) {
  if (typeof x === 'number') return x;
  if (typeof x === 'string' && x.trim() !== '' && !Number.isNaN(Number(x))) {
    return Number(x);
  }
  return NaN;
}

function equalsValue(value, raw) {
  const numValue = asNumber(value);
  const numRaw = asNumber(raw);
  if (!Number.isNaN(numValue) && !Number.isNaN(numRaw)) {
    return numValue === numRaw;
  }
  return String(value) === raw;
}

export function matchesCondition(record, condition) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    return false;
  }
  if (!Object.hasOwn(record, condition.key)) return false;
  const value = record[condition.key];
  const { op, raw } = condition;
  if (op === '=') return equalsValue(value, raw);
  if (op === '!=') return !equalsValue(value, raw);
  const numValue = asNumber(value);
  const numRaw = asNumber(raw);
  if (Number.isNaN(numValue) || Number.isNaN(numRaw)) return false;
  if (op === '>') return numValue > numRaw;
  if (op === '>=') return numValue >= numRaw;
  if (op === '<') return numValue < numRaw;
  if (op === '<=') return numValue <= numRaw;
  return false;
}

/** True when the record satisfies every condition (logical AND). */
export function matchesAll(record, conditions) {
  return conditions.every((c) => matchesCondition(record, c));
}

/** Return a new object holding only the given fields, in the given order. */
export function pickFields(record, fields) {
  const out = {};
  if (record !== null && typeof record === 'object' && !Array.isArray(record)) {
    for (const field of fields) {
      if (Object.hasOwn(record, field)) out[field] = record[field];
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// CSV conversion. Columns are the union of keys across records, in first
// appearance order. Nested objects/arrays are JSON-stringified into the cell;
// null/undefined become empty cells.
// ---------------------------------------------------------------------------

export function collectColumns(records) {
  const seen = new Set();
  const columns = [];
  for (const record of records) {
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
      continue;
    }
    for (const key of Object.keys(record)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
  }
  return columns;
}

export function cellText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function escapeCsvCell(text) {
  if (/[",\n\r]/.test(text)) {
    return '"' + text.replace(/"/g, '""') + '"';
  }
  return text;
}

export function recordToCsvRow(record, columns) {
  return columns
    .map((col) => escapeCsvCell(cellText(record == null ? undefined : record[col])))
    .join(',');
}

export function recordsToCsv(records) {
  const columns = collectColumns(records);
  const lines = [columns.map(escapeCsvCell).join(',')];
  for (const record of records) {
    lines.push(recordToCsvRow(record, columns));
  }
  return lines.join('\n') + '\n';
}

/**
 * Parse CSV text (header row + data rows) into { columns, records }.
 * Handles quoted fields with embedded commas, quotes ("") and newlines.
 * All cell values come back as strings — CSV carries no type information.
 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const pushField = () => {
    row.push(field);
    field = '';
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      pushField();
      i += 1;
      continue;
    }
    if (ch === '\n') {
      pushRow();
      i += 1;
      continue;
    }
    if (ch === '\r') {
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field !== '' || row.length > 0) pushRow();
  const nonEmpty = rows.filter(
    (r) => !(r.length === 1 && r[0] === ''),
  );
  if (nonEmpty.length === 0) return { columns: [], records: [] };
  const columns = nonEmpty[0];
  const records = nonEmpty.slice(1).map((cells) => {
    const record = {};
    columns.forEach((col, idx) => {
      record[col] = cells[idx] === undefined ? '' : cells[idx];
    });
    return record;
  });
  return { columns, records };
}

// ---------------------------------------------------------------------------
// Streaming statistics accumulator: record count, the set of keys, the data
// type(s) seen for each key, and min/max/average for numeric keys.
// ---------------------------------------------------------------------------

export function createStats() {
  const keyInfo = new Map();
  const stats = {
    records: 0,
    invalid: 0,
    blankLines: 0,
    addBlank() {
      stats.blankLines += 1;
    },
    addInvalid() {
      stats.invalid += 1;
    },
    add(value) {
      stats.records += 1;
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return;
      }
      for (const [key, v] of Object.entries(value)) {
        let info = keyInfo.get(key);
        if (!info) {
          info = { count: 0, types: new Set(), numCount: 0, min: Infinity, max: -Infinity, sum: 0 };
          keyInfo.set(key, info);
        }
        info.count += 1;
        info.types.add(typeOf(v));
        if (typeof v === 'number' && Number.isFinite(v)) {
          info.numCount += 1;
          info.sum += v;
          if (v < info.min) info.min = v;
          if (v > info.max) info.max = v;
        }
      }
    },
    result() {
      const keys = {};
      for (const [key, info] of keyInfo) {
        const entry = { count: info.count, types: [...info.types].sort() };
        if (info.numCount > 0) {
          entry.numeric = {
            min: info.min,
            max: info.max,
            avg: info.sum / info.numCount,
          };
        }
        keys[key] = entry;
      }
      return {
        records: stats.records,
        invalid: stats.invalid,
        blankLines: stats.blankLines,
        keys,
      };
    },
  };
  return stats;
}
