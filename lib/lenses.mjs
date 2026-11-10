// desk lenses <slug> [--json]: the stack lenses (skills/stack-lens/SKILL.md) a worktree's change matches,
// one `<lens>: <reason>` line each, nothing when none. The orchestrator starts one extra reviewer per
// matched lens other than typescript, and names the lenses in implementer briefs.
// Matching is three kinds of rule, kept simple on purpose: a path regex on every changed file, a regex on
// the added lines of code files (never docs, whose prose names locks and secrets freely), and the todo's kind.
// After the lenses, a `critical` line when a changed file matches the repo's `critical` globs (desk.config.json):
// not a lens, it raises the review level (skills/orchestrate).
import { SLUG, config, worktreeList, baseRef } from './config.mjs';
import { changedFiles } from './overlap.mjs';
import { todos, OPEN } from './todo.mjs';
import { git } from './common.mjs';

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

// Glob match: `**/` is zero or more directories, `**` anything, `*` and `?` stay in a segment, all else literal.
// Walks a set of path positions per token (O(glob x path)): a RegExp backtracks catastrophically on hostile globs.
// shortcut: no {a,b}, [abc] or !, add them when a repo needs them.
export function globMatch(glob, path) {
  let at = new Set([0]);
  for (const t of glob.match(/\*\*\/|\*\*|[\s\S]/gu) ?? []) {
    const next = new Set();
    for (const p of at) {
      if (t === '**/') { next.add(p); for (let j = p; j < path.length; j++) if (path[j] === '/') next.add(j + 1); }
      else if (t === '**') for (let j = p; j <= path.length; j++) next.add(j);
      else if (t === '*') for (let j = p; j <= path.length && (j === p || path[j - 1] !== '/'); j++) next.add(j);
      else if (p < path.length && (t === '?' ? path[p] !== '/' : path[p] === t)) next.add(p + 1);
    }
    at = next;
  }
  return at.has(path.length);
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

export function lenses(argv) {
  const slug = argv.find((a) => !a.startsWith('--'));
  if (!SLUG.test(slug ?? '')) throw new Error('usage: desk lenses <slug> [--json]');
  const w = worktreeList(config()).find((x) => x.slug === slug);
  if (!w) throw new Error(`no worktree "${slug}"`);
  const files = changedFiles(w.dir, w.repo);
  // Committed and uncommitted tracked changes against the merge base; untracked files get path rules only.
  const added = addedLines(git(w.dir, '-c', 'core.quotePath=false', 'diff', '--src-prefix=a/', '--dst-prefix=b/', '-U0', '--no-color', '--no-ext-diff', '--merge-base', baseRef(w.repo)));
  const kind = [...todos().values()].find((t) => t.slug === slug && OPEN.has(t.status))?.kind;
  const out = matchLenses({ files, added, kind, critical: w.repo.critical });
  if (argv.includes('--json')) return console.log(JSON.stringify(out));
  if (out.length) console.log(out.map((x) => `${x.lens}: ${x.why}`).join('\n'));
}
