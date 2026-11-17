// The diff guard: `wt finish` prints one `guard: <file>: <what>` line per risky pattern a branch's diff against the
// merge base adds (suppressed type or lint checks, skipped tests, empty catch) or removes (more assertion lines than
// a test file adds). Two findings are refusals, not warnings: a test file that adds an .only, and a deleted or
// renamed-away test file (unless its code file went too, or the diff adds test files with at least as many assertion
// lines: a split). A test file is one whose name says so, not any file under test/. `diffGuard` throws on a refusal
// and when git fails, so `wt finish` stops first; `mergeGuard` runs the refusals again at merge.
import { baseRef } from './config.mjs';
import { git } from './common.mjs';
import { addedLines, headerPath, TEST_FILE, PROSE } from './lenses.mjs';

const SUPPRESS = /(\/\/|\/\*|#)\s*(@ts-(ignore|expect-error)|eslint-(disable))/;
const SKIP = /\.skip\(|\b(xit|xdescribe)\(|\{\s*skip:/;
const EMPTY_CATCH = /\bcatch\s*(\([^)]*\))?\s*\{\s*\}/;
const ONLY = /\.only\(|\bfit\(|\bfdescribe\(|(?<![\w-])only:\s*true/;
// Fixtures and helpers under test/ are not tests: only a name that says so counts.
const TEST_NAME = /\.(test|spec)\.|_test\.|(^|\/)test_[^/]*\.py$|(^|\/)(tests?|conftest)\.py$|Tests?\.(cs|java)$|[a-z\d]IT\.java$/;
export const isTest = (f) => TEST_FILE.test(f) && TEST_NAME.test(f);
// The name a test shares with its code file: foo.test.js, foo_test.go, test_foo.py, FooTests.cs, FooTest.java, FooIT.java -> foo / Foo.
const stem = (f) => f.split('/').pop().replace(/\.[^.]*$/, '').replace(/[._](test|spec)$|_test$|^test_|(Tests?|IT)$/, '');
const ASSERT = /\bassert[.(]|\bexpect\(/;
const count = (text, re) => text.split('\n').filter((l) => re.test(l)).length;

// Removed lines per file from a `git diff` patch, the files it deletes outright (a test renamed to a non-test name
// counts, and is also in `moved`), and the files it creates.
export function removedLines(patch) {
  const lines = new Map(), deleted = new Set(), moved = new Set(), created = new Set();
  let file = null, old = null, from = null, head = false;
  for (const l of patch.split('\n')) {
    if (l.startsWith('diff ')) { head = true; file = old = from = null; }
    else if (l.startsWith('@@')) head = false;
    else if (head && l.startsWith('rename from ')) from = l.slice(12);
    else if (head && l.startsWith('rename to ')) { if (from && isTest(from) && !isTest(l.slice(10))) { deleted.add(from); moved.add(from); } }
    else if (head && l.startsWith('--- ')) old = l.startsWith('--- a/') ? headerPath(l) : null;
    else if (head && l === '+++ /dev/null') { file = old; if (old) deleted.add(old); }
    else if (head && l.startsWith('+++ b/')) { file = headerPath(l); if (!old && !from) created.add(file); }
    else if (!head && file && l[0] === '-') lines.set(file, (lines.get(file) ?? '') + l.slice(1) + '\n');
  }
  return { lines, deleted, moved, created };
}

// Test files a patch deletes or renames away, without deleting a code file of the same stem and without a split:
// created test files whose added assertion lines are at least the deleted ones'. A rename has no split exemption.
function deletedTests(patch) {
  const { lines, deleted, moved, created } = removedLines(patch), added = addedLines(patch);
  const code = new Set([...deleted].filter((f) => !TEST_FILE.test(f) && !PROSE.test(f)).map(stem));
  const gone = [...deleted].filter((f) => isTest(f) && !code.has(stem(f)));
  const made = [...created].filter(isTest), sum = (fs, m) => fs.reduce((n, f) => n + count(m.get(f) ?? '', ASSERT), 0);
  return made.length && !gone.some((f) => moved.has(f)) && sum(gone, lines) <= sum(made, added) ? [] : gone;
}

// patch: a `git diff -U0` text. Returns the refusal lines: an added .only, a deleted test file.
export function guardRefusals(patch) {
  const out = [];
  for (const [f, text] of addedLines(patch)) if (isTest(f) && ONLY.test(text)) out.push(`guard: ${f}: refused: adds an .only test`);
  for (const f of deletedTests(patch)) out.push(`guard: ${f}: refused: deletes a test file`);
  return out;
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
  const refused = new Set(deletedTests(patch));
  for (const f of deleted) if (isTest(f) && !refused.has(f)) warn(f, 'deletes a test file');
  for (const [f, text] of removed) {
    if (deleted.has(f) || !TEST_FILE.test(f)) continue;
    const gone = count(text, ASSERT), kept = count(added.get(f) ?? '', ASSERT);
    if (gone > kept) warn(f, `removes ${gone} assertion lines and adds ${kept}`);
  }
  return out;
}

const patchOf = (dir, ...range) => git(dir, '-c', 'core.quotePath=false', 'diff', '--src-prefix=a/', '--dst-prefix=b/', '-U0', '-M', '--no-color', '--no-ext-diff', ...range);

function refuse(patch) {
  const refused = guardRefusals(patch);
  if (!refused.length) return;
  for (const r of refused) console.log(r);
  throw new Error(`diff guard refused: ${refused.map((r) => r.split(': ')[1]).join(', ')}`);
}

export function diffGuard(dir, repo) {
  const patch = patchOf(dir, '--merge-base', baseRef(repo));
  for (const w of guardWarnings(patch)) console.log(w);
  refuse(patch);
}

// At merge: the refusals on base...sha in the main checkout, no warnings (finish printed them).
export const mergeGuard = (repo, sha, base) => refuse(patchOf(repo.path, `${base}...${sha}`));
