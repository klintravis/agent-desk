// Test file order of scripts/test.mjs: pure functions, nothing runs on import. test/timings.json maps a test file name to whole seconds.
import { readFileSync } from 'node:fs';

const base = (file) => file.split(/[\\/]/).pop();

// { timings } with a { name: seconds } map, or { warning } when the file is missing or not such a map.
export function readTimings(path) {
  let timings;
  try { timings = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { return { warning: `warning: ${path} unreadable (${e.code ?? 'invalid JSON'}): running test files in name order` }; }
  if (!timings || typeof timings !== 'object' || Array.isArray(timings) || !Object.values(timings).every((s) => Number.isFinite(s) && s >= 0)) return { warning: `warning: ${path} is not a { file: seconds } map: running test files in name order` };
  return { timings };
}

// Files absent from the map first (a new test runs first until measured), then longest first, ties by name. No map: name order.
export function orderFiles(files, timings) {
  const seconds = (f) => timings?.[base(f)] ?? Infinity;
  return [...files].sort((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : a > b ? 1 : 0));
}

// The text of test/timings.json from the reporter's `<file>\t<duration_ms>` lines: a file's top-level tests summed, whole seconds (at least 1), keys sorted.
export function renderTimings(lines) {
  const ms = {};
  for (const line of lines.split(/\r?\n/).filter(Boolean)) {
    const [file, d] = line.split('\t');
    ms[base(file)] = (ms[base(file)] ?? 0) + Number(d);
  }
  const out = {};
  for (const k of Object.keys(ms).sort()) out[k] = Math.max(1, Math.round(ms[k] / 1000));
  return `${JSON.stringify(out, null, 2)}\n`;
}
