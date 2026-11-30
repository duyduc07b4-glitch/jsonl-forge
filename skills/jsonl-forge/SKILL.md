---
name: jsonl-forge
description: Validate, convert, filter, and summarize JSON Lines files — application logs, LLM call logs, event streams — naming exactly which lines are broken instead of dying on the first parse error. Use when a .jsonl or .ndjson file needs CI validation, conversion to a JSON array or CSV (or back), record filtering by field values, or quick per-key statistics. Processing streams line by line, so multi-gigabyte logs are fine. Never use it for a single pretty-printed JSON document — that is not JSON Lines.
---

# jsonl-forge

`jsonl-forge` is a scalpel for **JSON Lines** files: validate a file
and learn *exactly which lines* are broken, convert between JSONL,
JSON arrays and CSV, filter records by field, pick the fields you
need, and get quick statistics — in one tool.

Processing is **line-by-line (streaming)**: `validate`, `count`,
`stats`, `filter`, `to-array` and `to-csv` never hold the whole file
in memory, so a multi-gigabyte log is fine.

Requires Node.js ≥ 18. Zero dependencies; not on npm — run it in
place from a clone of the repository.

## When to use

- A log or event export may contain corrupt lines and you need their
  line numbers, e.g. as a CI gate (`validate` exits 1 if any line is
  invalid).
- Converting JSONL to a JSON array or a spreadsheet-friendly CSV —
  or CSV / a JSON array back to JSONL.
- Slicing a large log down to the records that matter (errors, slow
  calls) without loading it into an editor or a database.
- A quick profile of an unfamiliar JSONL file: which keys exist,
  their types, numeric ranges.

## When NOT to use

- The input is one pretty-printed JSON document, not one object per
  line.
- Filters need OR logic or nested keys: `--where` conditions combine
  with AND only, and keys are top-level only (`a.b=1` is not
  supported).
- Per-key value frequencies are needed: `stats` reports counts,
  types, and numeric min/max/average, not top values.

## Commands

Run from the repository clone. Input `-` reads stdin; `-o <file>`
writes to a file instead of stdout.

```bash
node src/cli.js validate app.jsonl        # every bad line's number + error; exit 1 if any
node src/cli.js count app.jsonl           # number of records (valid lines)
node src/cli.js stats app.jsonl           # records, keys, types per key, numeric min/max/avg
node src/cli.js filter app.jsonl --where level=error --pick ts,status,ms
node src/cli.js filter llm.jsonl --where 'status>=400' --where 'ms>1000' -o slow.jsonl
node src/cli.js to-array app.jsonl        # JSONL -> JSON array
node src/cli.js to-jsonl data.json        # JSON array -> JSONL
node src/cli.js to-csv events.jsonl -o events.csv
node src/cli.js from-csv events.csv -o events-again.jsonl
```

Quote `--where` conditions that contain `>` or `<` (as above) so the
shell does not treat them as redirection.

Shared behavior: blank lines are always skipped. Invalid lines are
skipped with a warning on stderr; `--strict` aborts on the first
one, naming its line number. `--where` takes `key=value`, repeatable
(AND); operators `=`, `!=`, `>`, `>=`, `<`, `<=`; values compare
numerically when both sides look numeric, otherwise as strings.

Exit codes: `0` on success; `validate` exits `1` when any line is
invalid, and `--strict` failures also exit `1`.

## Verified behavior (smoke-tested 30/11/2026, fictional data)

A fictional 7-line service log (5 valid records, 1 broken line, 1
blank line):

- `validate` reported `line 4: Expected property name or '}' in JSON
  at position 1`, summarized `6 record line(s): 5 valid, 1 invalid,
  1 blank`, and exited 1.
- `count` printed `5`. `stats` matched hand computation: `ms`
  min 35 / max 2300 / avg 839.4, `status` avg 320.6.
- `filter --where level=error --pick ts,status,ms` returned exactly
  the 2 error records with only those fields; the quoted
  `status>=400` + `ms>1000` filter wrote the same 2 records to a
  file with `-o`.
- `count --strict` aborted at line 4, naming it, and exited 1.
- `to-csv` produced the union of keys as columns; `from-csv` on the
  result returned the records with numbers as strings, as documented
  (CSV carries no types).

## Notes

- `to-csv` columns are the union of all keys in first-appearance
  order; nested objects/arrays are JSON-stringified into the cell.
  On a file it scans twice (keys, then rows) instead of buffering;
  from stdin it buffers, because stdin cannot be rewound.
- `from-csv` reads the CSV text into memory (quoted fields may
  contain newlines) but streams records out one by one. All values
  come back as strings.

## Library use

```js
import {
  validateLines, linesToRecords, recordsToJsonl,
  parseCondition, matchesAll, pickFields,
  recordsToCsv, parseCsv, createStats,
} from './src/jsonl.js';
```

## Limitations

Honest list:

- `--where`: AND only, top-level keys only.
- `stats`: no most-frequent values per key.
- `to-csv`: column order is first-appearance order and cannot be
  customized.
