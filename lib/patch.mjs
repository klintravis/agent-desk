// Reading a `git diff` patch: test and prose paths, added and removed lines per file. A leaf: imports nothing from lib/.

// The `git diff` arguments of every patch reader (the lens matcher, the diff guard, `wt drift`); the guard adds -M.
export const DIFF_ARGS = Object.freeze(['-c', 'core.quotePath=false', 'diff', '--src-prefix=a/', '--dst-prefix=b/', '-U0', '--no-color', '--no-ext-diff']);

// A test file path: JS/TS, Python, Go, C# and Java forms. Takes repo-relative, /-separated (git) paths.
export const TEST_FILE = new RegExp([
  /(^|\/)(tests?|__tests__)\//,           // test dirs, also src/test/
  /\.(test|spec)\.[cm]?[jt]sx?$/,         // JS/TS
  /(^|\/)(test_[^/]*|tests?|conftest|[^/]*_test)\.py$/, // Python, Django tests.py
  /_test\.go$/,                           // Go
  /Tests?\.(cs|java)$|[a-z\d]IT\.java$/,  // C# and Java: FooTest, FooTests, FooIT, not Contest
  /\.\w*Tests?\//,                        // C# test projects: Foo.Tests/, Foo.UnitTests/
].map((r) => r.source).join('|'));

// Fixtures and helpers under test/ are not tests: only a name that says so counts.
const TEST_NAME = /\.(test|spec)\.|_test\.|(^|\/)test_[^/]*\.py$|(^|\/)(tests?|conftest)\.py$|Tests?\.(cs|java)$|[a-z\d]IT\.java$/;
export const isTest = (f) => TEST_FILE.test(f) && TEST_NAME.test(f);

export const PROSE = /\.(md|mdx|txt|rst|json|jsonl|ya?ml|lock|csv|svg)$/i;

// The path of a `--- a/<path>` or `+++ b/<path>` header line; git appends a tab after paths with spaces.
export const headerPath = (l) => l.slice(6).replace(/\t$/, '');

// Added lines per file from a `git diff` patch: `+++ b/<path>` names the file, `+` lines in hunks are added.
export function addedLines(patch) {
  const out = new Map();
  let file = null, head = false;
  for (const l of patch.split('\n')) {
    if (l.startsWith('diff ')) { head = true; file = null; }
    else if (l.startsWith('@@')) head = false;
    else if (head && l.startsWith('+++ ')) file = l.startsWith('+++ b/') ? headerPath(l) : null;
    else if (!head && file && l[0] === '+') out.set(file, (out.get(file) ?? '') + l.slice(1) + '\n');
  }
  return out;
}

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
