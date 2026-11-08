// The diff guard: `wt finish` prints one `guard: <file>: <what>` line per risky pattern a branch's diff against the
// merge base adds (suppressed type or lint checks, skipped tests, empty catch) or removes (a test file, or more
// assertion lines than a test file adds). Warn-only: it never changes an exit code and swallows its own failures.
import { baseRef } from './config.mjs';
import { gitIn } from '../bin/desk.mjs';
import { addedLines, headerPath, TEST_FILE, PROSE } from './lenses.mjs';

const SUPPRESS = /(\/\/|\/\*|#)\s*(@ts-(ignore|expect-error)|eslint-(disable))/;
const SKIP = /\.skip\(|\b(xit|xdescribe)\(|\{\s*skip:/;
const EMPTY_CATCH = /\bcatch\s*(\([^)]*\))?\s*\{\s*\}/;
const ASSERT = /\bassert[.(]|\bexpect\(/;
const count = (text, re) => text.split('\n').filter((l) => re.test(l)).length;

// Removed lines per file from a `git diff` patch, and the files it deletes outright.
export function removedLines(patch) {
  const lines = new Map(), deleted = new Set();
  let file = null, old = null, head = false;
  for (const l of patch.split('\n')) {
    if (l.startsWith('diff ')) { head = true; file = old = null; }
    else if (l.startsWith('@@')) head = false;
    else if (head && l.startsWith('--- ')) old = l.startsWith('--- a/') ? headerPath(l) : null;
    else if (head && l === '+++ /dev/null') { file = old; if (old) deleted.add(old); }
    else if (head && l.startsWith('+++ b/')) file = headerPath(l);
    else if (!head && file && l[0] === '-') lines.set(file, (lines.get(file) ?? '') + l.slice(1) + '\n');
  }
  return { lines, deleted };
}

// patch: a `git diff -U0` text. Returns the warning lines, in file order within each kind.
export function guardWarnings(patch) {
  const added = addedLines(patch), { lines: removed, deleted } = removedLines(patch), out = [];
  const warn = (f, what) => out.push(`guard: ${f}: ${what}`);
  for (const [f, text] of added) {
    if (PROSE.test(f)) continue;
    if (text.split('\n').some((l) => SUPPRESS.test(l))) warn(f, 'adds a ts-ignore, ts-expect-error or eslint-disable');
    if (text.split('\n').some((l) => EMPTY_CATCH.test(l))) warn(f, 'adds an empty catch');
    if (TEST_FILE.test(f) && SKIP.test(text)) warn(f, 'adds a skipped test');
  }
  for (const f of deleted) if (TEST_FILE.test(f)) warn(f, 'deletes a test file');
  for (const [f, text] of removed) {
    if (deleted.has(f) || !TEST_FILE.test(f)) continue;
    const gone = count(text, ASSERT), kept = count(added.get(f) ?? '', ASSERT);
    if (gone > kept) warn(f, `removes ${gone} assertion lines and adds ${kept}`);
  }
  return out;
}

export function diffGuard(dir, repo) {
  try {
    const patch = gitIn(dir, '-c', 'core.quotePath=false', 'diff', '--src-prefix=a/', '--dst-prefix=b/', '-U0', '--no-color', '--no-ext-diff', '--merge-base', baseRef(repo));
    for (const w of guardWarnings(patch)) console.log(w);
  } catch { /* warn-only: finish behaves as before when the guard cannot run */ }
}
