# jsonl-forge

A scalpel for **JSON Lines** files — application logs, LLM call logs, event
streams. Validate a file and learn *exactly which lines* are broken, convert
between JSONL, JSON arrays and CSV, filter records by field, pick the fields
you need, and get quick statistics — all in one zero-dependency Node.js tool.

Processing is **line-by-line (streaming)**: `validate`, `count`, `stats`,
`filter`, `to-array` and `to-csv` never hold the whole file in memory, so a
multi-gigabyte log is fine.

## Install

```sh
# from a checkout of this repository
node src/cli.js <command> <file>

# once published to npm
npx jsonl-forge <command> <file>
```

Requires Node.js >= 18. No dependencies.

## Commands

| Command | What it does |
|---|---|
| `validate <file>` | Parse every line; print each bad line's number and error. Exit code 1 if any line is invalid — made for CI. |
| `count <file>` | Print the number of records (valid lines). |
| `stats <file>` | Print JSON stats: record count, the set of keys, the data type(s) seen per key, and min/max/average for numeric keys. |
| `filter <file>` | Keep only records matching `--where` conditions; optionally trim each record with `--pick`. Writes JSONL. |
| `to-array <file>` | Convert JSONL to a JSON array. |
| `to-jsonl <file.json>` | Convert a JSON array to JSONL. |
| `to-csv <file>` | Convert JSONL to CSV. Columns are the union of all keys; nested objects/arrays are JSON-stringified into the cell. |
| `from-csv <file.csv>` | Convert CSV back to JSONL (all values become strings — CSV carries no types). |

Input `-` reads stdin. `-o <file>` writes to a file instead of stdout.

Shared behavior:

- Blank lines are always skipped.
- Invalid lines are skipped with a warning on stderr; `--strict` aborts on
  the first one, naming its line number.

### Filtering

`--where` takes a simple condition `key=value`, repeatable (combined with
AND). Operators: `=`, `!=`, `>`, `>=`, `<`, `<=`. Values compare numerically
when both sides look numeric, otherwise as strings.

```sh
# only the errors, only the fields you need
jsonl-forge filter app.jsonl --where level=error --pick ts,status,ms

# slow, failed LLM calls
jsonl-forge filter llm.jsonl --where status>=400 --where ms>1000 -o slow.jsonl
```

### Examples

```sh
$ jsonl-forge validate app.jsonl
line 418: Unexpected token } in JSON at position 12
line 902: Unexpected end of JSON input
10422 record line(s): 10420 valid, 2 invalid, 0 blank

$ jsonl-forge stats llm.jsonl
{
  "records": 10420,
  "invalid": 2,
  "blankLines": 0,
  "keys": {
    "model":    { "count": 10420, "types": ["string"] },
    "tokens":   { "count": 10420, "types": ["number"],
                  "numeric": { "min": 3, "max": 8192, "avg": 412.6 } },
    "cached":   { "count": 9310,  "types": ["boolean"] }
  }
}

$ jsonl-forge to-csv events.jsonl -o events.csv
$ jsonl-forge from-csv events.csv -o events-again.jsonl
```

## Library use

```js
import {
  validateLines, linesToRecords, recordsToJsonl,
  parseCondition, matchesAll, pickFields,
  recordsToCsv, parseCsv, createStats,
} from 'jsonl-forge';

const { errors } = validateLines(text.split('\n'));
const errorsOnly = records.filter((r) =>
  matchesAll(r, [parseCondition('level=error')]));
const csv = recordsToCsv(records);
```

## Notes

- `to-csv` on a file scans it twice — once for the union of keys, once for
  the rows — instead of buffering every record. From stdin it buffers,
  because stdin cannot be rewound.
- `from-csv` reads the CSV text into memory (quoted fields may contain
  newlines) but streams records out one by one.

## Limitations

- `stats` reports counts, key types and numeric min/max/mean, but not the most
  frequent values per key.
- `--where` conditions combine with AND only (no OR), and keys are top-level
  only — nested filters such as `a.b=1` are not supported.
- `to-csv` column order is first-appearance order; a custom column order
  cannot be specified.

## License

MIT © 2026 Nguyen Duy Duc
