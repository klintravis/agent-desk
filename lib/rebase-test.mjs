// The range-diff of a rebase, for lib/wt.mjs rebaseOnto and rebase: sameRange compares a reviewed or passed range with the rebased one,
// rebasePaths picks the paths wt rebase hands the repo's rebaseTest in DESK_REBASE_PATHS (finish runs it before the push).
// Runs git only: it pushes, posts and tests nothing.
import { execFileSync, spawnSync } from 'node:child_process';
import { fullSha, gitOnce } from './common.mjs';

const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }).trim();
const gitOk = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { stdio: 'ignore' }).status === 0;
const names = (dir, cmd, ...a) => git(dir, cmd, '--name-only', '--no-renames', ...a).split('\n').filter(Boolean);
// A range-diff pair: `1:  abc1234 = 1:  def5678 s` (equal patches), `!` (they differ), `1:  abc1234 < -:  ------- s`, `-:  ------- > 1:  def5678 s`.
export const PAIR = /^\s*(?:-|\d+):\s+(\S+)\s+([=!<>])\s+(?:-|\d+):\s+(\S+)/;
export const same = (l) => PAIR.exec(l)?.[2] === '=';

// A commit's own lines: its -U0 patch without the `index` and `@@` lines (they hold blob ids and line numbers).
// null when it cannot be compared: not exactly one parent, binary content, or any git error (output too big included).
function ownLines(dir, sha) {
  try {
    if (git(dir, 'rev-list', '--parents', '-n', '1', sha).split(' ').length !== 2) return null;
    const out = execFileSync('git', ['-C', dir, 'diff-tree', '-r', '-p', '-U0', '--no-color', '--no-commit-id', sha], { encoding: 'latin1', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).split('\n');
    if (out.some((l) => l.startsWith('Binary files ') || l.startsWith('GIT binary patch'))) return null;
    return out.filter((l) => !l.startsWith('index ')).map((l) => l.replace(/^@@ .*/, '@@')).join('\n'); // header ranges and trailing text are both context: git fills the text from the nearest earlier heading
  } catch { return null; }
}
// A `!` pair whose commits' own lines are byte-equal: only the context around the hunks changed.
export function contextOnly(dir, l) {
  const m = PAIR.exec(l);
  if (m?.[2] !== '!') return false;
  const a = ownLines(dir, m[1]);
  return a != null && a === ownLines(dir, m[3]);
}

const memo = new Map();
// The range-diff of the commits `sha` adds over its merge base with `head` against <base>..<head>: `out` (null when it did not run), its
// non-empty lines `pairs`, `noMerges` (no merge commit in the first range: range-diff skips them and rebase drops them), `equal` (noMerges,
// at least one pair, every pair `=`; a context-only `!` is not) and `error`, the first line of a git error. An unknown sha or an empty
// first range (range-diff exits 129) is an error, so not equal. Cached by dir, sha, the resolved base and head.
// `from`: the first range starts there instead (a member stacked on a parent: its own commits, not the parent's).
// `cut` (rebaseOnto's MERGE carry; never with `from`): when the whole range is not equal and has no merge commit, the leading commits that
// pair `=` with <mb>..<base> (they landed) are left out and the rest is compared; that result, with `cut: <n>`, replaces the whole-range
// one only when the rest is non-empty and equal. Else the whole-range result with `cut: 0`.
export function sameRange(dir, sha, base, head, opts = {}) {
  let resolved;
  try { resolved = fullSha(base) ? base : git(dir, 'rev-parse', base); } catch (e) { return failed(e); } // rev-parse echoes a full sha unchecked
  return compare(dir, sha, resolved, head, opts); // base resolved once per call: the cut's inner compares reuse it
}
const failed = (e) => ({ out: null, pairs: [], noMerges: false, equal: false, error: String(e.stderr || e.message).trim().split('\n')[0] });
// Full shas never move, so their merge base is read once per process.
const mergeBase = (dir, a, b) => (fullSha(a) && fullSha(b) ? gitOnce(dir, 'merge-base', a, b) : git(dir, 'merge-base', a, b));
function compare(dir, sha, base, head, { from, cut } = {}) {
  const key = [dir, sha, base, head, from, cut].join(' ');
  if (memo.has(key)) return memo.get(key);
  let r;
  try {
    if (cut) {
      const whole = compare(dir, sha, base, head, { from });
      r = (!from && !whole.error && whole.noMerges && !whole.equal && landedPrefix(dir, sha, base, head)) || { ...whole, cut: 0 };
      memo.set(key, r);
      return r;
    }
    const mb = from ?? mergeBase(dir, sha, head);
    const out = git(dir, 'range-diff', '--no-color', '--no-patch', `${mb}..${sha}`, `${base}..${head}`);
    const noMerges = git(dir, 'rev-list', '--merges', '--count', `${mb}..${sha}`) === '0';
    const pairs = out.split(/\r?\n/).filter((l) => l.trim());
    r = { out, pairs, noMerges, equal: noMerges && pairs.length > 0 && pairs.every(same) };
  } catch (e) { r = failed(e); }
  memo.set(key, r);
  return r;
}
// sameRange's cut: the rest's result with `cut: <n>`, or null. The leading run is read by the first range's index (1 = oldest), not line
// order: range-diff prints in the second range's order.
function landedPrefix(dir, sha, base, head) {
  try {
    const mb = mergeBase(dir, sha, head), list = git(dir, 'rev-list', '--reverse', `${mb}..${sha}`).split('\n');
    const landed = new Set(git(dir, 'range-diff', '--no-color', '--no-patch', `${mb}..${sha}`, `${mb}..${base}`).split(/\r?\n/).filter(same).map((l) => Number(/^\s*(\d+):/.exec(l)[1])));
    let n = 0;
    while (landed.has(n + 1)) n++;
    if (n === 0 || n >= list.length) return null;
    const rest = compare(dir, sha, base, head, { from: list[n - 1] });
    return rest.equal ? { ...rest, cut: n } : null;
  } catch { return null; }
}

// `from`: the head before the rebase (by hand: origin/<branch>, the pushed head; else the old head). undefined: desk's own rebase with
// every pair `=` (sameRange of from), nothing to test. By hand with `from` an ancestor of the head (nothing rebased): the files of
// from..head. Else the files of the `!`, `<` and `>` pairs; with no `from` or no pairs, every file of the branch's diff (fail closed).
// A by-hand rebase with every pair `=` gives [], which still runs.
export function rebasePaths(dir, base, head, from, byHand) {
  const sha = gitOk(dir, 'rev-parse', '--verify', '-q', `${from}^{commit}`) && git(dir, 'rev-parse', '--verify', `${from}^{commit}`);
  if (sha && byHand && gitOk(dir, 'merge-base', '--is-ancestor', sha, head)) return names(dir, 'diff', `${sha}..${head}`);
  const { pairs, equal } = sha ? sameRange(dir, sha, base, head) : { pairs: [] };
  if (equal && !byHand) return undefined;
  if (!pairs.length) return names(dir, 'diff', `${base}...${head}`);
  const shas = pairs.map((l) => PAIR.exec(l)).filter((m) => m && m[2] !== '=').flatMap((m) => [m[1], m[3]]).filter((s) => /^[0-9a-f]+$/.test(s));
  return [...new Set(shas.flatMap((s) => names(dir, 'diff-tree', '--no-commit-id', '-r', s)))].sort();
}
