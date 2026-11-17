// desk wt whole: the repo's whole check on the default branch's head, in its own detached worktree, plus the check helpers
// wt.mjs shares with it (the scope file, the kept failed log). wt.mjs imports this module, never the other way: what a whole
// run needs from wt.mjs (locate, copyIn, run, sh) comes in as `h`.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, readFileSync, copyFileSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { KIT, wtDir, hasOrigin, baseRef } from './config.mjs';
import { checkFor, checkText, parseCheck, post, read, RUN_STATES } from './board.mjs';
import { runStep, stepTail, checkLimit } from './check.mjs';
import { inCheckSlot, wholeHolder } from './slots.mjs';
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

// sha7 -> the newest same-repo check line's parse that `keep` takes.
const newestChecks = (repo, lines, keep) => {
  const newest = new Map();
  for (const l of lines) if (l.repo === repo.id && l.kind === 'check') { const p = parseCheck(l.text); if (p && keep(p)) newest.set(p.sha.slice(0, 7), p); }
  return newest;
};

// sha7 -> the newest same-repo `passed|failed (whole)` line: a later running, queued or selected line on that sha changes nothing.
const newestWhole = (repo, lines) => newestChecks(repo, lines, (p) => p.scope === 'whole' && (p.state === 'passed' || p.state === 'failed'));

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

// The open fix todo a red whole run filed for this broken range (title `Red whole <repo id> ...` and a `range: <since>..` note,
// `since` from wholeRed), or undefined: a todo left open after a pass lifted an earlier red never stands for a later one.
export const redTodo = (repoId, t, since) => {
  const range = `: range: ${since ?? 'no whole pass yet'}..`;
  return [...t.values()].find((x) => OPEN.has(x.status) && x.title?.startsWith(`Red whole ${repoId} `) && x.notes?.some((n) => n.includes(range)))?.id;
};

// The merges due for a `batch` repo (null for a `branch` one): walk the first-parent chain of `ref` newest first up to the newest commit
// with a same-repo `passed (whole)` line (its 7-char prefix); count the walked commits a same-repo `merged` line `<default>=<sha7>` names
// (every walked commit in a `merge: "review"` repo, whose `merged` line names the PR). No pass: the whole chain, `since` null.
// Lines under another repo id never count, and a pass on a sha off the chain is never met by the walk.
export function wholeDue(repo, lines, ref, run = git) { // run: status passes its 30 s git
  if (repo.wholeCheck !== 'batch') return null;
  const mine = lines.filter((l) => l.repo === repo.id);
  const newest = newestChecks(repo, lines, (p) => RUN_STATES.includes(p.state)); // as checkFor reads it
  const named = new Set(mine.filter((l) => l.kind === 'merged').map((l) => l.text?.startsWith(`${repo.defaultBranch}=`) ? /^[^=]*=([0-9a-f]{7})\b/.exec(l.text)?.[1] : undefined).filter(Boolean));
  let n = 0;
  for (const sha of run(repo.path, 'rev-list', '--first-parent', ref).split('\n').filter(Boolean)) {
    const hit = newest.get(sha.slice(0, 7));
    if (hit?.state === 'passed' && hit.scope === 'whole') return { n, since: sha };
    if (repo.merge === 'review' || named.has(sha.slice(0, 7))) n++;
  }
  return { n, since: null };
}

// The merge gate: a head with its own same-repo whole pass goes through; otherwise refuse under a red whole run (every repo),
// then once `wholeAfter` merges are due (batch repos).
export function wholeGate(repo, lines, sha, ref, slug) {
  if (newestWhole(repo, lines).get(sha.slice(0, 7))?.state === 'passed') return; // wt finish's later selected line on the head hides no pass
  const { red, since } = wholeRed(repo, lines, ref);
  if (red) {
    const t = redTodo(repo.id, todos(), since);
    throw new Error(`merge blocked: whole run red on ${repo.defaultBranch} @${red.slice(0, 7)}${t ? ` (${t})` : ''}: only a head with its own passed (whole) line merges; run desk wt check ${slug} --whole`);
  }
  if (repo.wholeCheck !== 'batch') return;
  const { n } = wholeDue(repo, lines, ref);
  if (n >= repo.wholeAfter) throw new Error(`merge blocked: ${n} merges on ${repo.defaultBranch} since the last whole pass (wholeAfter ${repo.wholeAfter}): run desk wt whole`);
}

// `desk wt whole --repo <id>` as a detached child that outlives this command (as lib/stream.mjs starts claude); returns its log.
function spawnWhole(c, repo) {
  mkdirSync(c.scratchDir, { recursive: true });
  const log = join(c.scratchDir, 'whole-start.log'), fd = openSync(log, 'a');
  const p = spawn(process.execPath, [join(KIT, 'bin', 'desk.mjs'), 'wt', 'whole', '--repo', repo.id],
    { cwd: c.home, env: { ...process.env, DESK_HOME: c.home }, detached: true, windowsHide: true, stdio: ['ignore', fd, fd] });
  p.on('error', (e) => console.warn(`warning: whole pass not started: ${e.message}; run desk wt whole --repo ${repo.id}`));
  p.unref();
  return log;
}

// After a merge moved the default branch: once wholeAfter merges are due on a batch repo with a check, start the whole run on the new
// head unless a whole run of this repo (any sha: they share the <prefix>whole worktree), or a whole check of that sha, holds the box.
// Never throws and never waits: the merge is done, and the gate still names the command.
// shortcut: the box is held only once the child reaches its check slot (after fetch, worktree, install, build), so a second call within
// that minute starts a second run whose checkout and install land in the shared worktree under the first. Take slot-whole before the spawn if that ever happens.
export function startWholeIfDue(c, repo, { start = spawnWhole, lines } = {}) {
  try {
    if (!repo.check) return; // wt whole refuses a repo with no check
    const ref = baseRef(repo, hasOrigin(repo)), due = wholeDue(repo, lines ?? read(), ref);
    if (!(due?.n >= repo.wholeAfter)) return;
    const sha = git(repo.path, 'rev-parse', ref), held = wholeHolder();
    if (held?.repo === repo.id && (held.via === 'whole' || held.sha === sha)) return;
    console.log(`whole pass started on ${sha.slice(0, 7)} (wholeAfter ${repo.wholeAfter} reached): log ${start(c, repo)}`);
  } catch (e) { console.warn(`warning: whole pass not started: ${e.message}; run desk wt whole --repo ${repo.id}`); }
}

// wt whole [--repo <id>]: the default branch's head in <worktreesDir>/<worktreePrefix>whole (detached; the main checkout is never touched),
// then the repo's check there with no DESK_CHECK_SINCE and DESK_CHECK_WHOLE=1, so a selecting check runs whole. A `passed (whole)` line for the head, from any
// slug, is reused. Posts `<sha7> passed|failed (whole)` under slug `whole`; a check that reports `selected` or nothing posts no line and fails.
// A failed run also files one `Red whole <repo id> <sha7>: <first failed line>` fix todo (range and kept-log notes) unless one is open.
export async function wholeCmd(c, f, h) {
  const repo = h.locate(c, 'whole', f.repo);
  if (!repo.check) throw new Error(`${repo.id} has no check in desk.config.json`);
  const remote = hasOrigin(repo), ref = baseRef(repo, remote), dir = wtDir(c, repo, 'whole');
  if (remote) h.run('git', ['-C', repo.path, 'fetch', '-q', 'origin'], undefined, 'git fetch failed');
  const sha = git(repo.path, 'rev-parse', ref);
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
  }, { sha, kind: 'full', via: 'whole', whole: true, repo: repo.id }).catch((e) => { rmSync(scope, { force: true }); throw e; });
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
  // One open fix todo per broken range: a later red run on the same range files none. A failed write only warns.
  // shortcut: the open-todo check runs outside addTodos' lock, so two red runs at once can each file one; move it inside the lock if that happens.
  try {
    const { since } = wholeRed(repo, lines, sha);
    if (redTodo(repo.id, todos(), since)) return;
    // The title is committed in todo.jsonl: mask secrets before the cut, so a cut never leaves half a secret unmasked.
    const first = clean(maskSecrets(stepTail('check', r, limit).split(/\r?\n/).find((l) => clean(l)) ?? '', () => '***'), 80);
    const at = `${new Date().toISOString().slice(0, 10)} ${me()}: `; // the form fold gives a `note`
    addTodos([{ title: `Red whole ${repo.id} ${sha.slice(0, 7)}: ${first}`, status: 'open', area: repo.id, kind: 'fix', size: 'small',
      notes: [`${at}range: ${since ?? 'no whole pass yet'}..${sha}`, `${at}log: ${kept}`] }]);
  } catch (e) { console.error(`warning: fix todo not filed: ${e.message}`); }
}
