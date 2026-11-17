// desk lenses <slug> [--json]: the stack lenses (skills/stack-lens/SKILL.md) a worktree's change matches,
// one `<lens>: <reason>` line each (none when none match). The `big` and `review` lines always follow and are not lenses. The orchestrator starts one extra reviewer per
// matched lens other than typescript, and names the lenses in implementer briefs.
// Matching is three kinds of rule, kept simple on purpose: a path regex on every changed file, a regex on
// the added lines of code files (never docs, whose prose names locks and secrets freely), and the todo's kind.
// After the lenses, a `critical` line when a changed file matches the repo's `critical` globs (desk.config.json):
// not a lens, it raises the review level (skills/orchestrate).
// Then `big: yes|no (...)` (sizing: lines outside tests, files pushed past 1000) and `review: <set>` (reviewSet): also not lenses.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { SLUG, config, worktreeList, baseRef } from './config.mjs';
import { changedFiles } from './overlap.mjs';
import { todos, OPEN } from './todo.mjs';
import { git, tryOr } from './common.mjs';
import { globMatch } from './glob.mjs';
export { globMatch };

// A test file path: JS/TS, Python, Go, C# and Java forms. Takes repo-relative, /-separated (git) paths; the
// diff guard (lib/guard.mjs) reuses it.
export const TEST_FILE = new RegExp([
  /(^|\/)(tests?|__tests__)\//,           // test dirs, also src/test/
  /\.(test|spec)\.[cm]?[jt]sx?$/,         // JS/TS
  /(^|\/)(test_[^/]*|tests?|conftest|[^/]*_test)\.py$/, // Python, Django tests.py
  /_test\.go$/,                           // Go
  /Tests?\.(cs|java)$|[a-z\d]IT\.java$/,  // C# and Java: FooTest, FooTests, FooIT, not Contest
  /\.\w*Tests?\//,                        // C# test projects: Foo.Tests/, Foo.UnitTests/
].map((r) => r.source).join('|'));

// In the order and with the names of the stack-lens table (test/lenses.test.mjs holds them together).
// A rule's added is one regex, or [ext|null, regex] pairs: ext limits a language's pattern to its files, and
// only the JS pair is case-insensitive. The reason is the first pair that matches, so the any-file JS pair goes last.
export const RULES = [
  { lens: 'typescript', path: /\.[cm]?tsx?$/ },
  { lens: 'testing', path: TEST_FILE, kind: 'fix' },
  { lens: 'state', added: [
    [/\.py$/, /\bopen\((.*,\s*)?(mode\s*=\s*)?['"]([wax]|r[bt]?\+)[bt+]*['"]|\.write_(text|bytes)\(|\bshutil\.|\bos\.(unlink|replace|rename|remove|makedirs)\b/],
    [/\.go$/, /\bos\.(WriteFile|Create(Temp)?|Rename|Remove(All)?|OpenFile|MkdirAll)\b/],
    [/\.cs$/, /\bFile\.(Write|Append)\w*|\bFile\.(Move|Delete|Create|Copy)\b|\bDirectory\.Delete\b|\bStreamWriter\b/],
    [/\.java$/, /\bFiles\.(write\w*|move|delete|copy|newBufferedWriter)\b|\b(FileWriter|FileOutputStream|PrintWriter)\b/],
    [null, /\b(write|append)File(Sync)?\b|\b(rename|rm|unlink|mkdir)Sync\b|\bcreateWriteStream\b|\b(lock|mutex|semaphore|retry|retries|queue)/i], // JS
  ] },
  { lens: 'perf', kind: 'perf' },
  { lens: 'security', path: /(^|\/)(hooks|\.husky|\.github\/workflows)\/|(^|\/)\.env|secret|auth|setup|install/i, notInTests: true,
    added: [
      [/\.py$/, /\bsubprocess\b|\bos\.(system\(|popen|environ|getenv|putenv|exec\w*|spawn\w*)|\basyncio\.create_subprocess_/],
      [/\.go$/, /\bexec\.Command|\bos\.(Getenv|LookupEnv|Setenv|Environ)\b/],
      [/\.cs$/, /\bProcess\.Start\b|\bProcessStartInfo\b|\bEnvironment\.(Get|Set)EnvironmentVariable/],
      [/\.java$/, /\bProcessBuilder\b|\bRuntime\.getRuntime\(\)\.exec|\bSystem\.getenv\b/],
      [null, /\bchild_process\b|\b(exec|execFile|spawn)(Sync)?\(|\bprocess\.env\b|\b(secret|password|credential|api[-_]?key)s?\b/i], // JS
    ] },
  { lens: 'ui', path: /\.(tsx|jsx|css|scss|html|vue|svelte)$/, added: /\bprocess\.std(out|err)\.write\(/ },
];
export const PROSE = /\.(md|mdx|txt|rst|json|jsonl|ya?ml|lock|csv|svg)$/i;
const COMMENT = /^\s*(\/\/|\/\*|\*|#)/;

// files: changed paths; added: Map path -> added text; kind: the todo's kind, if any. Returns [{ lens, why }]
// where why is the first reason (`kind fix`, a path, or `<path> adds <match>`) and `(+N)` more.
// `critical` globs add one more entry after the lenses, `{ lens: 'critical', why, files }`; it is not a lens.
const first = (why) => why[0] + (why.length > 1 ? ` (+${why.length - 1})` : '');
export function matchLenses({ files, added = new Map(), kind, critical = [] }) {
  const lenses = RULES.flatMap(({ lens, path, added: re, kind: k, notInTests }) => {
    const why = [];
    if (k && kind === k) why.push(`kind ${k}`);
    if (path) for (const f of files) if (path.test(f) && !(notInTests && TEST_FILE.test(f))) why.push(f);
    if (re) for (const [f, text] of added) {
      const code = text.split('\n').filter((l) => !COMMENT.test(l)).join('\n');
      if (PROSE.test(f) || TEST_FILE.test(f) || (path && path.test(f))) continue;
      const m = (Array.isArray(re) ? re : [[null, re]]).map(([ext, r]) => (!ext || ext.test(f)) && r.exec(code)).find(Boolean);
      if (m) why.push(`${f} adds ${m[0]}`);
    }
    return why.length ? [{ lens, why: first(why) }] : [];
  });
  const hit = [...files].filter((f) => critical.some((g) => globMatch(g, f)));
  return hit.length ? [...lenses, { lens: 'critical', why: first(hit), files: hit }] : lenses;
}

export const BIG_LINES = 300;
export const BIG_FILE = 1000;

// rows: { file, added, removed, head } per changed file (head: lines now, null when gone or binary). Big is over
// BIG_LINES changed lines outside test files, or a file (tests included) taken from <= BIG_FILE lines to more.
export function sizing(rows) {
  const lines = rows.filter((r) => !TEST_FILE.test(r.file)).reduce((n, r) => n + r.added + r.removed, 0);
  const pushed = rows.filter((r) => r.head > BIG_FILE && r.head - r.added + r.removed <= BIG_FILE);
  const big = lines > BIG_LINES || pushed.length > 0;
  const tail = pushed.map((r) => `, ${r.file} ${r.head - r.added + r.removed} -> ${r.head}`).join('');
  return { big, lines, files: pushed.map((r) => r.file), why: `${big ? 'yes' : 'no'} (${lines} lines outside tests${tail})` };
}

// The reviewers step 4 of skills/orchestrate starts. entries: matchLenses output; docs work gets no structure pass or validator.
// task: reviewTask's answer, the orchestrate row the main reviewer runs at.
export function reviewSet({ entries, big, kind, task }) {
  const critical = entries.some((e) => e.lens === 'critical');
  const names = entries.filter((e) => !['critical', 'big', 'review'].includes(e.lens)).map((e) => e.lens);
  const docs = kind === 'docs';
  const set = [`reviewer at ${task}`];
  if (names.length >= 2) {
    if (big || critical) set.push(...names.filter((l) => l !== 'typescript').map((l) => `${l} reviewer`));
    else if (names.includes('security')) set.push('security reviewer');
  }
  if (!docs && (big || critical || kind === 'refactor')) set.push('structure-reviewer');
  if (!docs) set.push('validator');
  return set;
}

// git diff --numstat -z rows: `<added>\t<removed>\t<path>\0`, a rename `<added>\t<removed>\t\0<old>\0<new>\0`.
// Lines as git counts them: a last line without a newline still counts. read(file) returns the text, or throws when gone.
const readHead = (dir) => (file) => readFileSync(join(dir, file), 'utf8');
export function numstatRows(dir, out, read = readHead(dir)) {
  const t = out.split('\0'), rows = [];
  for (let i = 0; i < t.length - 1; i++) {
    const [a, r, ...p] = t[i].split('\t');
    const file = p.join('\t') || t[(i += 2)]; // -z leaves a tab in a path as it is
    const binary = a === '-';
    let head = null;
    if (!binary) try { const s = read(file); head = s.split('\n').length - 1 + (s && !s.endsWith('\n') ? 1 : 0); } catch { /* deleted */ }
    rows.push({ file, binary, added: binary ? 0 : +a, removed: binary ? 0 : +r, head });
  }
  return rows;
}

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

const SMALL_LINES = 60;
const DOCS = /\.(md|mdx|rst)$/i; // not .txt: requirements.txt and CMakeLists.txt are build input

// The text of `<sha>:<file>` for each file, from one `git cat-file --batch`; null when the file is gone. Sizes are bytes,
// so the output stays a Buffer.
function headTexts(dir, sha, files) {
  if (files.some((f) => f.includes('\n'))) throw new Error('a path with a newline'); // one batch line per path
  const out = execFileSync('git', ['-C', dir, 'cat-file', '--batch'], { input: files.map((f) => `${sha}:${f}\n`).join(''), stdio: ['pipe', 'pipe', 'ignore'], timeout: 10e3, maxBuffer: 64 << 20 });
  const texts = new Map();
  let at = 0;
  for (const f of files) {
    const nl = out.indexOf(10, at), header = out.toString('utf8', at, nl);
    if (header.endsWith(' missing')) { texts.set(f, null); at = nl + 1; continue; }
    const [, type, size] = header.split(' ');
    if (type !== 'blob') throw new Error(`cat-file: ${header}`);
    texts.set(f, out.toString('utf8', nl + 1, nl + 1 + +size));
    at = nl + 1 + +size + 1;
  }
  return texts;
}

// The orchestrate task whose tier wt merge asks of the committed range from...sha: `review-sensitive` on a critical file,
// `review-light` for docs only or a small change, else `review`. It reads that one diff and the repo config, never the working
// tree, the board, verdict text or the todo (its kind is agent-set text). Any doubt (a git error, an empty diff, a file the
// patch does not name, a binary file) asks `review`. A rename counts as a delete and an add.
export function reviewTask(repo, from, sha) {
  const unread = () => { throw new Error('head not read'); };
  try {
    // --numstat -z first, then an empty field, then the patch
    const out = git(repo.path, '-c', 'core.quotePath=false', 'diff', '--numstat', '-z', '-p', '-U0', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', `${from}...${sha}`);
    const cut = out.indexOf('\0\0');
    if (cut < 0) return 'review';
    const numstat = out.slice(0, cut + 1), rows = numstatRows(repo.path, numstat, unread); // heads only for a light candidate
    const added = addedLines(out.slice(cut + 2)), files = rows.map((r) => r.file);
    const found = matchLenses({ files, added, critical: repo.critical ?? [] }).map((e) => e.lens);
    if (found.includes('critical')) return 'review-sensitive';
    // git shows no lines of a binary file: a NUL byte, or a -diff attribute the commit does not carry (info/attributes)
    if (rows.some((r) => r.binary)) return 'review';
    if (rows.some((r) => r.added && !added.has(r.file))) return 'review'; // a path git quotes in the patch was not scanned
    if (found.includes('security')) return 'review';
    if (rows.every((r) => DOCS.test(r.file))) return 'review-light';
    if (sizing(rows).lines > SMALL_LINES) return 'review';
    const heads = headTexts(repo.path, sha, rows.filter((r) => r.added > r.removed).map((r) => r.file)); // only these can pass BIG_FILE
    return sizing(numstatRows(repo.path, numstat, (f) => heads.get(f) ?? unread())).big ? 'review' : 'review-light';
  } catch { return 'review'; }
}

// The tier wt merge asks: the row of reviewTask's task in the resolved `tasks`, or the review row when that row has no
// model or effort.
export function tierOf(tasks, repo, from, sha) {
  const row = tasks[reviewTask(repo, from, sha)];
  return row?.model && row?.effort ? row : tasks.review;
}

// A head the base already holds passed its tier when it landed: null (the only falsy tier) on purpose, or a branch that
// landed on a light MERGE could never close on the rerun.
export const gateTier = (tasks, repo, from, sha, base) =>
  tryOr(() => (git(repo.path, 'merge-base', '--is-ancestor', sha, base), true), false) ? null : tierOf(tasks, repo, from, sha);

export function lenses(argv) {
  const slug = argv.find((a) => !a.startsWith('--'));
  if (!SLUG.test(slug ?? '')) throw new Error('usage: desk lenses <slug> [--json]');
  const w = worktreeList(config()).find((x) => x.slug === slug);
  if (!w) throw new Error(`no worktree "${slug}"`);
  const files = changedFiles(w.dir, w.repo);
  // Committed and uncommitted tracked changes against the merge base; untracked files get path rules only.
  const added = addedLines(git(w.dir, '-c', 'core.quotePath=false', 'diff', '--src-prefix=a/', '--dst-prefix=b/', '-U0', '--no-color', '--no-ext-diff', '--merge-base', baseRef(w.repo)));
  const kind = [...todos().values()].find((t) => t.slug === slug && OPEN.has(t.status))?.kind;
  const found = matchLenses({ files, added, kind, critical: w.repo.critical });
  const size = sizing(numstatRows(w.dir, git(w.dir, 'diff', '--numstat', '-z', '--merge-base', baseRef(w.repo))));
  const task = reviewTask(w.repo, baseRef(w.repo), git(w.dir, 'rev-parse', 'HEAD').trim()); // committed only, as wt merge asks
  const set = reviewSet({ entries: found, big: size.big, kind, task });
  const out = [...found, { lens: 'big', why: size.why, big: size.big, lines: size.lines, files: size.files }, { lens: 'review', why: set.join(', '), set, task }];
  if (argv.includes('--json')) return console.log(JSON.stringify(out));
  console.log(out.map((x) => `${x.lens}: ${x.why}`).join('\n'));
}
