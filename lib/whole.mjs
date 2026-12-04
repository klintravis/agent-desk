// desk wt whole: the repo's whole check on the default branch's head, in its own detached worktree, plus the check helpers
// wt.mjs shares with it (the scope file, the kept failed log). wt.mjs imports this module, never the other way: what a whole
// run needs from wt.mjs (locate, copyIn, run, sh) comes in as `h`.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, readFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { wtDir, hasOrigin, baseRef } from './config.mjs';
import { checkFor, checkText, parseCheck, post, read } from './board.mjs';
import { runStep, stepTail, checkLimit } from './check.mjs';
import { inCheckSlot, wholeRunIn } from './slots.mjs';
import { todos, OPEN, addTodos } from './todo.mjs';
import { me, clean } from './common.mjs';
import { maskSecrets } from '../hooks/secretpatterns.mjs';

const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }).trim();
export const headSha = (dir) => { try { return git(dir, 'rev-parse', 'HEAD'); } catch { return ''; } };

// DESK_CHECK_TIMEOUT, else the config's checkTimeout, else 3600: a repo check can run 40 minutes under load.
export const finishLimit = (c) => checkLimit(process.env.DESK_CHECK_TIMEOUT, c.checkTimeout ?? 3600);

// A failed run's log copied to a name no later run overwrites: <slug>-<word>-failed-<sha7>-<ms>.log (wt check runs on uncommitted edits, so the sha is not enough).
export function keepFailedLog(log, scratchDir, slug, word, dir) {
  const kept = join(scratchDir, `${slug}-${word}-failed-${headSha(dir).slice(0, 7)}-${Date.now()}.log`);
  try { copyFileSync(log, kept); return kept; } catch { return log; } // no log written (the command never started): the live path is all there is
}

// The file a check reports its scope in (DESK_CHECK_SCOPE: `whole` or `selected`): fresh per run, never an inherited value.
export function scopeFile(c, slug, word) {
  const file = join(c.scratchDir, `${slug}-${word}-scope-${process.pid}-${randomBytes(4).toString('hex')}`);
  mkdirSync(c.scratchDir, { recursive: true });
  rmSync(file, { force: true });
  process.env.DESK_CHECK_SCOPE = file;
  return file;
}
// Reads the file and deletes it: one per run. `word` is the first line when it is `whole` or `selected`; `retried` lists the paths of its
// `retried: <path>` lines (the test runner appends one per file a passed flake retry ran), each once.
export const readScope = (file) => {
  try {
    const [first, ...rest] = readFileSync(file, 'utf8').split(/\r?\n/), word = first.trim();
    const retried = [...new Set(rest.map((l) => /^retried:\s*(.+?)\s*$/.exec(l)?.[1]).filter(Boolean))];
    return { word: word === 'whole' || word === 'selected' ? word : undefined, retried };
  } catch { return { word: undefined, retried: [] }; } finally { rmSync(file, { force: true }); }
};
// One board note per retried file of a passed check.
export const noteRetried = (retried, slug, sha, repoId) => { for (const f of retried) post('note', slug, `check ${sha.slice(0, 7)} retried: ${f}`, repoId); };

// sha7 -> the newest same-repo `passed|failed (whole)` line: a later running, queued or selected line on that sha changes nothing.
const newestWhole = (repo, lines) => {
  const newest = new Map();
  for (const l of lines) {
    const p = l.repo === repo.id && l.kind === 'check' ? parseCheck(l.text) : undefined;
    if (p?.scope === 'whole' && (p.state === 'passed' || p.state === 'failed')) newest.set(p.sha.slice(0, 7), p);
  }
  return newest;
};

// { pass, tree }: the newest same-repo whole line (`passed` or `failed`) among all the shas with the head's git tree decides: a pass is a hit,
// a failure is none (a newer red on the same tree blocks an older pass). A sha7 git cannot resolve to one commit (unknown, ambiguous, a tree) is skipped, never an error.
function sameTreePass(repo, lines, sha) {
  const tree = git(repo.path, 'rev-parse', `${sha}^{tree}`), seen = new Set();
  for (const l of lines.toReversed()) { // newest first, so a sha's first whole line met is its newest
    const p = l.repo === repo.id && l.kind === 'check' ? parseCheck(l.text) : undefined, key = p?.sha.slice(0, 7);
    if (!key || p.scope !== 'whole' || (p.state !== 'passed' && p.state !== 'failed') || seen.has(key)) continue;
    // shortcut: only the newest 20 shas with a whole line are compared, raise if a pass is missed
    if (seen.add(key).size > 20) return;
    try {
      if (git(repo.path, 'rev-parse', '--verify', '--quiet', `${key}^{commit}^{tree}`) === tree) return p.state === 'passed' ? { pass: p, tree } : undefined;
    } catch { /* unknown or ambiguous sha7: skipped */ }
  }
}

// The red state of `ref`, for every repo: walk the first-parent chain newest first, reading per sha only its newestWhole line.
// `red`: the sha of a `failed (whole)` met before any pass, else null; `since`: the first `passed (whole)` sha met (walking on past
// a red one), else null.
export function wholeRed(repo, lines, ref, run = git) {
  const whole = newestWhole(repo, lines);
  if (!whole.size) return { red: null, since: null }; // no whole line for the repo: no walk (status and every merge call this)
  let red = null;
  for (const sha of run(repo.path, 'rev-list', '--first-parent', ref).split('\n').filter(Boolean)) {
    const state = whole.get(sha.slice(0, 7))?.state;
    if (state === 'passed') return { red, since: sha };
    if (state === 'failed') red ??= sha;
  }
  return { red, since: null };
}

// The open fix todo a red run filed (title `Red <what> <repo id> ...`), or undefined. For `whole` it must also hold the
// `range: <since>..` note of this broken range (`since` from wholeRed): a todo left open after a pass lifted an earlier red never
// stands for a later one. Any other `what` (afterMerge) has one open todo per repo.
export const redTodo = (repoId, t, since, what = 'whole') => {
  const range = what === 'whole' && `: range: ${since ?? 'no whole pass yet'}..`;
  return [...t.values()].find((x) => OPEN.has(x.status) && x.title?.startsWith(`Red ${what} ${repoId} `) && (!range || x.notes?.some((n) => n.includes(range))))?.id;
};

// Files one open fix todo `Red <what> <repo id> <sha7>: <first line of tail>` unless redTodo finds one open. `notes(since)` gives the
// note texts, `since()` the range start of a whole run; `fallback` is the title text when tail has no line. A failed write only warns.
// shortcut: the open-todo check runs outside addTodos' lock, so two red runs at once can each file one; move it inside the lock if that happens.
export function fileRed(what, repoId, sha, tail, fallback, notes, since = () => undefined) {
  try {
    const from = since();
    if (redTodo(repoId, todos(), from, what)) return;
    // The title is committed in todo.jsonl: mask secrets before the cut, so a cut never leaves half a secret unmasked.
    const first = clean(maskSecrets(tail.split(/\r?\n/).find((l) => clean(l)) ?? '', () => '***'), 80) || fallback;
    const at = `${new Date().toISOString().slice(0, 10)} ${me()}: `; // the form fold gives a `note`
    addTodos([{ title: `Red ${what} ${repoId} ${sha.slice(0, 7)}: ${first}`, status: 'open', area: repoId, kind: 'fix', size: 'small', notes: notes(from).map((n) => at + n) }]);
  } catch (e) { console.error(`warning: fix todo not filed: ${e.message}`); }
}

// The merge gate: a head with its own same-repo whole pass goes through; otherwise refuse under a red whole run (every repo).
// No merge count holds a merge: the stack tip's whole check is the live test.
export function wholeGate(repo, lines, sha, ref, slug) {
  if (newestWhole(repo, lines).get(sha.slice(0, 7))?.state === 'passed') return; // wt finish's later selected line on the head hides no pass
  const { red, since } = wholeRed(repo, lines, ref);
  if (!red) return;
  const t = redTodo(repo.id, todos(), since);
  throw new Error(`merge blocked: whole run red on ${repo.defaultBranch} @${red.slice(0, 7)}${t ? ` (${t})` : ''}: only a head with its own passed (whole) line merges; run desk wt check ${slug} --whole`);
}

// wt whole [--repo <id>]: the default branch's head in <worktreesDir>/<worktreePrefix>whole (detached; the main checkout is never touched),
// then the repo's check there with no DESK_CHECK_SINCE and DESK_CHECK_WHOLE=1, so a selecting check runs whole. A `passed (whole)` line for the head, from any
// slug, is reused; with no whole line of its own, so is a pass of a commit with the same git tree (a merge commit over a passed
// stack head), posting `<sha7> passed (whole)` for the head. Posts `<sha7> passed|failed (whole)` under slug `whole`; a check that reports `selected` or nothing posts no line and fails.
// A failed run also files one `Red whole <repo id> <sha7>: <first failed line>` fix todo (range and kept-log notes) unless one is open.
// The check waits for a numbered slot like any other; a second wt whole of the repo is refused while the first holds or waits for one.
export async function wholeCmd(c, f, h) {
  const repo = h.locate(c, 'whole', f.repo);
  if (!repo.check) throw new Error(`${repo.id} has no check in desk.config.json`);
  const remote = hasOrigin(repo), ref = baseRef(repo, remote), dir = wtDir(c, repo, 'whole');
  if (remote) h.run('git', ['-C', repo.path, 'fetch', '-q', 'origin'], undefined, 'git fetch failed');
  const sha = git(repo.path, 'rev-parse', ref);
  const other = wholeRunIn(dir); // before the checkout: it would move the tree under the other run's check
  if (other) throw new Error(`a whole run of ${repo.id} (${other.sha?.slice(0, 7) ?? '?'}, pid ${other.pid}) already uses ${dir}: wait for it to end`);
  if (existsSync(dir)) h.run('git', ['-C', dir, 'checkout', '-q', '--detach', ref], undefined, 'git checkout failed');
  else {
    mkdirSync(c.worktreesDir, { recursive: true });
    h.run('git', ['-C', repo.path, 'worktree', 'add', '-q', '--detach', dir, ref], undefined, 'git worktree add failed');
  }
  const lines = read(), hit = checkFor(lines, null, sha, repo.id); // lines: the board before this run's own line, for the fix todo's range
  if (hit?.state === 'passed' && hit.scope === 'whole') {
    console.log(`check reused: ${hit.text} (posted under ${hit.slug}); nothing ran`);
    return;
  }
  const same = !newestWhole(repo, lines).has(sha.slice(0, 7)) && sameTreePass(repo, lines, sha); // the head's own failed line wins
  if (same) {
    post('check', 'whole', checkText({ sha, state: 'passed', scope: 'whole' }), repo.id);
    console.log(`check reused: ${checkText(same.pass)} (same tree ${same.tree.slice(0, 7)}); nothing ran`);
    return;
  }
  h.copyIn(repo, dir); // a fresh tree has no node_modules or built files
  if (repo.install) h.sh(repo.install, dir, 'install');
  if (repo.build) h.sh(repo.build, dir, 'build');
  const limit = finishLimit(c), log = join(c.scratchDir, 'whole-check.log');
  delete process.env.DESK_CHECK_SINCE;
  process.env.DESK_WHOLE_CHECK = repo.wholeCheck;
  process.env.DESK_CHECK_WHOLE = '1';
  const scope = scopeFile(c, 'whole', 'whole');
  mkdirSync(c.scratchDir, { recursive: true });
  const r = await inCheckSlot(c, 'whole', dir, limit, (signal) => {
    console.log(`> ${repo.check}`);
    console.log(`check log: ${log}`);
    return runStep(repo.check, [], { cwd: dir, shell: true, signal }, limit * 1000, log);
  }, { sha, kind: 'full', via: 'whole', repo: repo.id }).catch((e) => { rmSync(scope, { force: true }); throw e; });
  const kept = r.status !== 0 && keepFailedLog(log, c.scratchDir, 'whole', 'check', dir);
  if (kept) console.error(`check failed: ${repo.check}\ncheck log: ${kept}\n${stepTail('check', r, limit)}`);
  process.exitCode = r.status ?? 1;
  const { word, retried } = readScope(scope);
  if (word !== 'whole') {
    console.error('the check did not report whole: write `whole` to $DESK_CHECK_SCOPE when DESK_CHECK_WHOLE=1; no line posted');
    process.exitCode = 1;
    return;
  }
  post('check', 'whole', checkText({ sha, state: r.status === 0 ? 'passed' : 'failed', scope: 'whole' }), repo.id);
  if (r.status === 0) { noteRetried(retried, 'whole', sha, repo.id); return; }
  // One open fix todo per broken range: a later red run on the same range files none.
  fileRed('whole', repo.id, sha, stepTail('check', r, limit), '', (since) => [`range: ${since ?? 'no whole pass yet'}..${sha}`, `log: ${kept}`], () => wholeRed(repo, lines, sha).since);
}
