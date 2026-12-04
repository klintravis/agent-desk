// Worktrees, one per piece of work: `desk wt new|finish|check|rebase|merge|remove|discard|hold|unhold <slug>`
// (`desk stream` lives in lib/stream.mjs, the merge code in lib/wt-merge.mjs). Same behaviour on every OS (git and gh only, no shell scripts).
//   wt new <slug> [--repo <id>] [--base <ref>] [--no-build] [--force] [--pr <repo>#<n>]
//        worktree <worktreesDir>/<worktreePrefix><slug> on <branchPrefix><slug> from origin/<defaultBranch>,
//        settings synced, claim posted, `copy` paths copied, then the repo's install and build (each skipped when empty)
//        refused (before fetch or claim) while `mergeWip` branches with a MERGE verdict wait (held ones not counted); --force skips that
//        --pr: from a teammate's open PR onto the default branch (refs/pull/<n>/head), marked in git config
//        (branch.<branch>.deskPr); no copy, install or build, and every push path refuses it;
//        writes <scratchDir>/<slug>-pr-base.md (the base branch's CLAUDE.md and AGENTS.md) and <slug>-pr.diff (origin/<default>...head), named on the Ready line
//        with repos[].portBase: a block of 10 ports unique among the desk's worktrees, in branch.<branch>.deskPort, `, port <p>` on the Ready line, DESK_PORT in the worktree's steps
//   wt finish|check|rebase|prove <slug>   start only while the slug has an open claim (openClaims), else refuse before anything runs or posts:
//        `<slug> has no open claim (released or merged): claim it first, desk board post claim <slug> "<why>" --repo <id>` (prove: `unproven: ` first, exit 3);
//        wt finish of a held slug (wt hold) refuses the same way: `stopped: <slug> is held: <why>`. wt check --cancel needs no claim; no worktree or an unreadable board refuses nothing
//   wt finish <slug> [--no-wait] [--rebased]   the diff guard's warnings, its prePush command, push (--rebased: --force-with-lease --force-if-includes),
//        then the repo's check (in one of checkSlots machine-wide slots) while it waits for every CI run; board `check <sha7> queued|running|passed|failed (full|quick)` (queued until the check holds a slot), a full run's final line `(whole)`/`(selected)` when the check reports its scope in DESK_CHECK_SCOPE; a failed check's log is kept under its own name; exit 0 only on a passing check and green (or unwaited) CI.
//        A second finish on a head whose newest check line is `skipped: clean rebase` (whose links lead to a passed check, and a counted MERGE names it, no blocker) reuses that line and runs no check.
//        A finish on a head whose check is already queued or running refuses (exit 1, `desk wt ci <slug>`) and leaves it; a later finish on another head stops the older one.
//        With an origin and no --rebased, a branch behind its base is rebased first (as wt rebase); a rebase that does not apply finishes the old head.
//        A check whose worktree head moved, or that was stopped while queued, posts no passed or failed line (a moved head: `stopped: head moved`, lib/slots.mjs).
//        Before any slot or push: the merge's fragment gate, then (after the fetch; in wt rebase before the local rebase) the repo's .agent-desk/checks.json keys, then bookkeepingCheck when the diff names a bookkeeping file, then (from wt rebase:
//        by hand or a changed patch) the repo's rebaseTest with DESK_REBASE_PATHS (lib/rebase-test.mjs) in a check slot of its own; a refusal pushes and posts nothing.
//        No origin: the check only
//   wt check <slug> [--quick|--whole] [--dir <path>] [-- <cmd...>]   the repo's check (--quick: quickCheck when set; --whole: check with DESK_CHECK_WHOLE=1
//        and no DESK_CHECK_SINCE; after --: one word is a shell line, several keep their boundaries (shellLine))
//        in a check slot, in the worktree (uncommitted changes and all) or --dir; exit code = the command's; no board line, except the plain or --whole form on a clean tree:
//        it reuses a `passed (whole)` line for HEAD (any slug, same repo; nothing runs) and posts one after a pass that reports `whole`;
//        a passed run also posts a `check <sha7> retried: <path>` note per flake-retried file;
//        log <scratchDir>/<slug>-wt-check.log (a failed run's copy is kept as <slug>-check-failed-<sha7>-<ms>.log); a later finish never stops it
//   wt check <slug> --cancel   stops every queued or running check, finish and prove of the slug (not a whole run) and prints each (stopOlder any)
//   wt whole [--repo <id>]   the repo's check on the default branch's head in the detached worktree <worktreePrefix>whole (slug whole is reserved), as a whole run:
//        reuses a `passed (whole)` line for that head (any slug); else posts `<sha7> passed|failed (whole)` under slug whole; a check that reports `selected` or nothing fails, no line (lib/whole.mjs)
//   wt ci <slug> [--max <minutes>]   the CI wait of finish on the worktree's head (default 30 min): exit 0 green, 1 red or no run, 2 still running; board `ci` line only for 0 and 1
//   wt drift <slug> [--repo <id>]   the tracked docs lines (openspec/specs, docs, agents, skills, README.md) that still hold a token the branch removed: exit 0 none, 1 hits; not a gate
//   wt prove <slug> [--repo <id>] [--fresh] [--max <minutes>]   run the slug's todos' `accept:` notes on detached head and base copies (lib/prove.mjs), board `validation <n>/<m>/<k> @<sha7>`; merge refuses a kinded todo without one or with m > 0; reuses a proof that counts for the head unless --fresh; exit 0 all verified, 1 not, 3 nothing proven or posted (slot wait past --max, cancelled)
//   wt prove <slug> --measured "<claim>: <base> -> <head>"   run nothing, post the validation line `measured @<sha7> <claim>: <base> -> <head>` for the head; it clears a head at 0/0/<k> only from a validator
//   wt rebase <slug> [--no-wait]   fetch, rebase on origin/<defaultBranch>, push as finish --rebased, range-diff vs the newest verdict's commit;
//        a MERGE on the reviewed commit with every patch equal (`=`) or changed only in context (`!`, own -U0 lines byte-equal),
//        a passing check and CI not known red is carried: `MERGE @<new> carried from @<reviewed>, ...; clean rebase, every patch equal|context changed|equal, <n> landed` (n leading commits main holds equal, left out);
//        the check is skipped only when every patch is `=`; an owner's unstamped MERGE is carried and posted `from: owner`
//   wt merge <slug>     not held (wt hold) + pushed + no failed check + CI green + board `MERGE @<head>` -> push that sha to origin/<default>, ff the default branch to it, close todos, remove, commit the desk state
//        `merge: "review"` repo: same gates -> open or update the PR (--findings <file>); a re-run closes once the PR has merged
//        repos[].afterMerge runs once per wt merge call and repo, in the main checkout after the worktrees are closed (DESK_MERGED, DESK_BASE, DESK_HEAD; 300 s; a failure only warns),
//        only when that checkout is clean on the default branch at the landed head; what it leaves is one commit `<default>: <first stdout line>`, pushed before the
//        default branch moves to it, board `note afterMerge commit <sha7>`; a failed commit or push is reset away
//   wt merge <slug> --into <other-slug> [--force]   merge into that worktree's branch, close the source; no CI or verdict gate, refused while either is held
//   wt remove <slug>    remove the worktree once its branch is in origin/<defaultBranch>; posts `release`
//        repos[].teardown runs first in the worktree (DESK_SLUG, DESK_PORT; 60 s; skipped in a --pr worktree; a failure only warns)
//   wt discard <slug> [--force]   drop worktree + branch, uncommitted work included; refuses another session's claim; posts `release`; reopens the slug's active todos; runs teardown as remove does
//        merge and discard, in a desk that is its own git repo, commit todo.jsonl, decisions.jsonl (board.jsonl if tracked) as `<slug> merged|discarded`; a failure only warns
//   wt handoff <slug> --next "<step>" [--todo T-n]   write the slug's active todo's state from facts (head, clean, pushed, CI,
//        newest verdict without its `by` part) and next; post `release`. Refuses another session's claim.
//   wt hold <slug> "<why>"   post the note `hold: <why>`: wt merge refuses the branch and --ready skips it until wt unhold; any session may hold
//        on an http comms backend also sent to the team channel (other desks' merges refuse it for 8 h), there with no worktree needed
//   wt unhold <slug>    post `hold lifted`; prints `<slug> is not held` and posts nothing when there is no hold; on an http backend sends the lift every time
//   wt hold --all "<why>" / wt unhold --all   the team channel's hold on every merge of the repo (slug merge-hold), no board line
// A repo without `gh` in desk.config.json has no CI: finish skips the wait and merge skips the CI gate.
// A clone without an `origin` remote is local-only: no fetch or push; merge fast-forwards its local
// default branch. A `kind: "folder"` entry has no worktrees: every wt command refuses it.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, rmSync, rmdirSync, mkdirSync, readFileSync, appendFileSync, cpSync } from 'node:fs';
import { join, isAbsolute, resolve } from 'node:path';
import { devNull } from 'node:os';
import { config, locate, wtDir, workflow, worktreeList, hasOrigin, baseRef, prOf, resetGitMemo } from './config.mjs';
import { pickPort, wtEnv, teardown, landed, runAfterMerge } from './wt-env.mjs';
import { resolveSettings } from './settings.mjs';
import { reopenSlug, todos, writeTodo, withTodoLock, OPEN } from './todo.mjs';
import { mergeOk, headBlock, lastVerdict, parseVerdict, floorRank, openClaims, claimExists, post, read, checkText, parseCheck, checkFor, checkStandsOn, skippedAt, cyclePasses, cycle, proofFor, holdOf } from './board.mjs';
import { runStep, stepTail } from './check.mjs';
import { inCheckSlot, liveGate, stopOlder } from './slots.mjs';
import { wholeCmd, headSha, finishLimit, keepFailedLog, scopeFile, readScope, noteRetried } from './whole.mjs';
import { me, clean, samePath, wtState } from './common.mjs';
import { diffGuard } from './guard.mjs';
import { checkRank } from './checklock.mjs';
import { bookkeeping } from './overlap.mjs';
import { remoteLines } from './comms-events.mjs';
import { rebasePaths, sameRange, contextOnly, PAIR, same } from './rebase-test.mjs';
import { drift } from './drift.mjs';
import { prove, validationLine, claims } from './prove.mjs';
import { prFaults } from './pr-body.mjs';
import { syncCheckout, workspace, workspaceFile, repoChecks, checksDiff } from './sync.mjs';
import { globMatch } from './lenses.mjs';
import { stackCmd, parentRecord, stackedRef } from './stack.mjs';
import { ciConclusion, ciWait, ciCmd, CI_WATCH_MS } from './wt-ci.mjs';
import { wtNewPr } from './wt-pr.mjs';
import { fragmentGate, commitDeskState, merge, mergeReady, readyBranches, hold, unhold } from './wt-merge.mjs';
import { authorGate } from './author.mjs';

// The .code-workspace lists open worktrees: keep it current when there is one.
const refreshWorkspace = (c) => { if (existsSync(workspaceFile(c))) workspace(); };

// Trimmed, stderr kept in the error, no timeout; common.mjs's git drops stderr and times out.
export const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export const gitOk = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { stdio: 'ignore' }).status === 0;
// Progress to the terminal; a non-zero exit throws with the message given.
export const run = (cmd, args, cwd, msg) => { const r = spawnSync(cmd, args, { cwd, stdio: 'inherit' }); if (r.status !== 0) throw new Error(msg ?? `${cmd} ${args.join(' ')} failed`); };
// The worktree a command acts on; a missing folder throws.
export const worktreeOf = (c, slug, f) => {
  const repo = locate(c, slug, f.repo), dir = wtDir(c, repo, slug);
  if (!existsSync(dir)) throw new Error(`no worktree at ${dir}`);
  return { repo, dir, branch: repo.branchPrefix + slug };
};
// Config commands (install/build/check) are command lines: a shell runs them (npm.cmd needs one on Windows).
const sh = (line, cwd, what, env) => { console.log(`> ${line}`); const r = spawnSync(line, { cwd, env, stdio: 'inherit', shell: true }); if (r.status !== 0) throw new Error(`${what} failed: ${line}`); };

// The flags `wt` and `stream` each take: anything else is a typo, and a value flag needs its value.
const VALUE_FLAGS = ['repo', 'base', 'todo', 'max', 'maxTurns', 'budget', 'into', 'findings', 'next', 'pr', 'dir', 'measured', 'skip'];
const RESERVED = new Map([['whole', 'desk wt whole'], ['stack', 'the stack branch of wt merge --ready'], ['merge-hold', 'desk wt hold --all']]); // slugs wt new refuses
const WT_FLAGS = ['repo', 'base', 'max', 'noBuild', 'noWait', 'rebased', 'force', 'into', 'findings', 'todo', 'next', 'pr', 'ready', 'skip', 'quick', 'whole', 'dir', 'fresh', 'measured', 'cancel', 'all'];
export function flags(argv, allowed) {
  const f = {}, rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { rest.push(a); continue; }
    const k = a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase());
    if (!allowed.includes(k)) throw new Error(`unknown flag ${a}`);
    if (VALUE_FLAGS.includes(k)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      f[k] = v;
    } else f[k] = true;
  }
  return { f, rest };
}

// The review loop's `## Must-fix @<sha>` rounds outlive the stream file: one line each in <desk>/findings.jsonl.
function dropStream(c, slug) {
  const file = join(c.home, 'streams', `${slug}.md`);
  if (existsSync(file)) {
    const todo = [...todos().values()].findLast((t) => t.slug === slug)?.id ?? null, ts = new Date().toISOString();
    const lines = [...readFileSync(file, 'utf8').matchAll(/^## Must-fix @(\S+)[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)]
      .map((m) => JSON.stringify({ ts, slug, todo, sha: m[1], text: m[2].trim() }) + '\n');
    if (lines.length) appendFileSync(join(c.home, 'findings.jsonl'), lines.join(''));
  }
  rmSync(file, { force: true });
  refreshWorkspace(c);
}

// The worktree of a new slug, shared by wtNew and wtNewPr: refuses a taken dir or slug, then base() (the fetch) gives the start.
// pr: the branch is marked as that PR before the add, so a crash leaves the tree marked, and no hook runs, since
// post-checkout runs in the new tree (theirs, or the repo's own running an install there).
export function addWorktree(c, repo, slug, base, pr) {
  const dir = wtDir(c, repo, slug), branch = repo.branchPrefix + slug;
  if (existsSync(dir)) throw new Error(`${dir} already exists`);
  const other = worktreeList(c).find((w) => w.slug === slug);
  if (other) throw new Error(`slug ${slug} is already open in repo ${other.repo.id} (${other.dir}); slugs are desk-wide`);
  // Before the mark: a failed add must not unset the mark an older PR branch of this name holds.
  if (gitOk(repo.path, 'show-ref', '--verify', '-q', `refs/heads/${branch}`)) throw new Error(`branch ${branch} already exists in ${repo.id}; nothing was fetched or marked`);
  const from = base();
  mkdirSync(c.worktreesDir, { recursive: true });
  const mark = `branch.${branch}.deskPr`;
  if (pr) { run('git', ['-C', repo.path, 'config', mark, pr], undefined, 'git config failed'); resetGitMemo(); }
  // --no-track: a branch made from origin/<default> would track it, and a bare `git push` (push.default=upstream) would land on main.
  let port = null;
  try {
    if (repo.portBase !== undefined) port = pickPort(c, repo, branch);
    run('git', ['-C', repo.path, ...(pr ? ['-c', `core.hooksPath=${devNull}`] : []), 'worktree', 'add', '--no-track', dir, '-b', branch, from], undefined, 'git worktree add failed');
  } catch (e) {
    if (pr) gitOk(repo.path, 'config', '--unset', mark);
    if (port !== null) gitOk(repo.path, 'config', '--unset', `branch.${branch}.deskPort`);
    resetGitMemo();
    throw e;
  }
  refreshWorkspace(c); // the workspace leaves a PR tree out (sync.mjs)
  return { dir, branch, from, port };
}

// The repo's `copy` paths, checked: relative and inside the repo.
function copyPaths(repo) {
  if (repo.copy !== undefined && !Array.isArray(repo.copy)) throw new Error('copy must be an array of relative paths');
  for (const p of repo.copy ?? []) if (typeof p !== 'string' || isAbsolute(p) || p.split(/[\\/]/).includes('..') || resolve(repo.path, p) === resolve(repo.path)) throw new Error(`copy path must be relative and stay inside the repo: ${p}`);
  return repo.copy ?? [];
}
// Gitignored, machine-local files a new worktree (or a wt prove copy) would lack.
export function copyIn(repo, dir) {
  for (const p of copyPaths(repo))
    if (existsSync(join(repo.path, p))) cpSync(join(repo.path, p), join(dir, p), { recursive: true });
    else console.log(`copy: ${p} not in ${repo.path}, skipped`);
}

async function wtNew(c, slug, f) {
  const repo = locate(c, slug, f.repo);
  const remote = hasOrigin(repo);
  if (!f.force) {
    const lines = read(); // a held branch is parked on purpose, not merge work in progress
    const waiting = readyBranches(c, lines).filter((w) => w.repo.merge !== 'review' && !prOf(w.repo, w.repo.branchPrefix + w.slug) && !holdOf(lines, w.slug)), limit = resolveSettings(c).mergeWip.value;
    if (waiting.length >= limit) throw new Error(`${waiting.length} branches wait to merge (${waiting.map((w) => w.repo.branchPrefix + w.slug).join(', ')}): run desk wt merge --ready, or pass --force`);
  }
  copyPaths(repo); // before the worktree exists: a bad path leaves nothing behind
  const { dir, branch, from: base, port } = addWorktree(c, repo, slug, () => {
    if (remote) run('git', ['-C', repo.path, 'fetch', '-q', 'origin'], undefined, 'git fetch failed');
    return f.base ?? baseRef(repo, remote);
  });
  syncCheckout(c, dir);
  post('claim', slug, `from ${base}`, repo.id); // never fails
  copyIn(repo, dir);
  const env = wtEnv(repo, branch);
  if (repo.install) sh(repo.install, dir, 'install', env);
  if (repo.build && !f.noBuild) sh(repo.build, dir, 'build', env);
  console.log(`Ready: ${dir} (branch ${branch} from ${base}${port === null ? '' : `, port ${port}`})`);
  await remoteLines(slug);
  return dir;
}

// A push git refused because the remote branch has commits this one lacks (after a rebase or amend).
// --rebased cannot force over commits this branch never had (--force-if-includes), so both messages give that way out.
const pushFailed = (stderr = '', rebased = false, branch) => {
  if (!/non-fast-forward|\[rejected\]|fetch first/.test(stderr)) return 'git push failed';
  const out = `if origin/${branch} holds commits this branch never had (an old branch of the same name), integrate them (git fetch origin && git rebase origin/${branch}) or, only if nobody else pushed to it, delete the remote branch (git push origin --delete ${branch}); --rebased will not overwrite them`;
  return rebased ? `git push failed: ${out}` : `git push failed: the remote branch has other commits. If you rebased or amended this branch, rerun with --rebased; ${out}`;
};

// A teammate's PR is reviewed, never pushed, merged or worked on unattended.
export function notPr(slug, repo) {
  const pr = prOf(repo, repo.branchPrefix + slug);
  if (pr) throw new Error(`${slug} is ${pr}, a teammate's PR: not ours to push or merge. Review it, then desk wt discard ${slug}`);
}

// The slug's worktree, on its branch and clean, or the reason it is not; `head` is its HEAD sha ('' on an unborn branch).
export function cleanWt(c, slug, f) {
  const repo = locate(c, slug, f.repo), dir = wtDir(c, repo, slug), branch = repo.branchPrefix + slug;
  notPr(slug, repo); // before every other test: finish and rebase refuse a PR worktree, clean or not
  if (!existsSync(dir)) throw new Error(`no worktree at ${dir}`);
  const { branch: on, head, dirty } = wtState(dir);
  if (on !== branch) throw new Error(`${dir} is on '${on || 'a detached HEAD'}', not ${branch}; check out ${branch} first`);
  if (dirty) throw new Error(`uncommitted changes in ${dir}`);
  return { repo, dir, branch, head };
}

// A desk-owner command (check, prePush) run like desk check: past `limit` seconds, or when `signal` aborts, the process tree dies. Its output goes to
// <scratchDir>/<slug>-check.log or -prepush.log (kept after a pass; the next run overwrites it); throws `<name> failed: <line>`, the kept
// copy of a failed run's log and the output tail.
// With `sha` (wt finish's pushed head), a moved or unreadable head cancels the step: it throws {cancelled} before running, or instead of keeping a failed log.
async function runConfigStep(name, line, dir, limit, slug, scratchDir, signal, sha, env) {
  const moved = () => {
    if (sha === undefined || headSha(dir) === sha) return;
    throw Object.assign(new Error(`${name} cancelled: the worktree head is ${headSha(dir).slice(0, 7) || 'unreadable'}, not the pushed ${sha.slice(0, 7)}; nothing posted`), { cancelled: true });
  };
  moved();
  mkdirSync(scratchDir, { recursive: true });
  const word = name.toLowerCase(), log = join(scratchDir, `${slug}-${word}.log`);
  console.log(`> ${line}`);
  console.log(`${word} log: ${log}`);
  const r = await runStep(line, [], { cwd: dir, shell: true, signal, env }, limit * 1000, log);
  if (r.status !== 0) moved();
  if (r.status !== 0) throw new Error(`${name} failed: ${line}\n${word} log: ${keepFailedLog(log, scratchDir, slug, word, dir)}\n${stepTail(name, r, limit)}`);
}
// wt finish's check in a slot (lib/slots.mjs); `mode` is pickCheck's, 'quick' or 'full'. `onStart` runs once the slot is held, before the check.
// `tip` (a stack tip's repo id): the record is a whole run's (via whole, its repo and its log), as before: no newer finish or red remote run stops it.
const slotCheck = (c, slug, cmd, dir, limit, mode, sha, onStart, rank, tip, env) => inCheckSlot(c, slug, dir, limit, (signal) => { onStart(); return runConfigStep('check', cmd, dir, limit, slug, c.scratchDir, signal, sha, env); },
  { sha: sha ?? headSha(dir), kind: mode, rank, ...(tip ? { via: 'whole', repo: tip, log: join(c.scratchDir, `${slug}-check.log`) } : { via: 'finish' }) });

// wt check's words after --, as the line runStep's shell (cmd.exe on Windows, sh elsewhere) runs: one word is a shell line as written;
// several keep their boundaries, a whole-word operator left bare so `'&&'` still chains. sh leaves bare only a word of SH_BARE's characters;
// cmd.exe quotes a word with whitespace or | & ; < > ( ) (or an empty one).
const OPS = new Set(['&&', '||', '|', ';', '>', '>>', '<']), SH_BARE = /^[\w@%+=:,./-]+$/;
export function shellLine(words, win = process.platform === 'win32') {
  if (words.length === 1) return words[0];
  return words.map((w) => {
    if (OPS.has(w) || (win ? w && !/[\s|&;<>()]/.test(w) : SH_BARE.test(w))) return w;
    if (!win) return `'${w.replaceAll("'", "'\\''")}'`;
    if (w.includes('"')) throw new Error(`wt check: cannot quote ${w} for cmd.exe; pass the whole command as one quoted word`);
    return `"${w}"`;
  }).join(' ');
}

// wt check: one command in a check slot, in the worktree or --dir, uncommitted changes and all; exits with the command's code.
// The plain form (no --quick, no command; --whole is plain too) on a clean tree reuses the newest board line for HEAD's sha in this repo when it is
// `passed (whole)` (any slug): prints it, exits 0, takes no slot. A plain clean pass whose check reports `whole` posts that line.
// --whole runs the check with DESK_CHECK_WHOLE=1 and no DESK_CHECK_SINCE, so a selecting check runs (and reports) whole, in a numbered slot like every
// other form. Every other form clears an inherited DESK_CHECK_WHOLE.
// A passed run also posts a `retried:` note per retried file. Nothing else posts a board line, and no stopOlder: a later finish never stops it. Output in <scratchDir>/<slug>-wt-check.log (wt finish owns -check.log).
async function checkCmd(c, slug, f, words) {
  if (f.whole && (f.quick || words.length)) throw new Error('--whole runs the repo\'s check: it takes no --quick and no -- <cmd>');
  const repo = locate(c, slug, f.repo), dir = f.dir ? resolve(f.dir) : wtDir(c, repo, slug);
  if (f.cancel) return stopOlder(dir, slug, { any: true }); // before the folder test: a slug whose folder is gone can still be cancelled (locate may then need --repo)
  if (!existsSync(dir)) throw new Error(`no worktree at ${dir}`);
  const [line, kind] = words.length ? [shellLine(words), 'cmd'] : f.quick && repo.quickCheck ? [repo.quickCheck, 'quick'] : [repo.check, 'full'];
  if (!line) throw new Error(`${repo.id} has no check in desk.config.json: pass the command after --`);
  const plain = !words.length && !f.quick, sha = headSha(dir), isClean = plain && sha && git(dir, 'status', '--porcelain') === '';
  if (isClean) {
    const hit = checkFor(read(), null, sha, repo.id);
    if (hit?.state === 'passed' && hit.scope === 'whole') {
      console.log(`check reused: ${hit.text} (posted under ${hit.slug}); nothing ran`);
      return;
    }
  }
  process.env.DESK_WHOLE_CHECK = repo.wholeCheck;
  if (f.whole) { process.env.DESK_CHECK_WHOLE = '1'; delete process.env.DESK_CHECK_SINCE; } else delete process.env.DESK_CHECK_WHOLE;
  const limit = finishLimit(c), log = join(c.scratchDir, `${slug}-wt-check.log`), scope = scopeFile(c, slug, 'wt-check');
  mkdirSync(c.scratchDir, { recursive: true });
  const r = await inCheckSlot(c, slug, dir, limit, (signal) => {
    console.log(`> ${line}`);
    console.log(`check log: ${log}`);
    return runStep(line, [], { cwd: dir, shell: true, signal, env: wtEnv(repo, repo.branchPrefix + slug) }, limit * 1000, log);
  }, { sha, kind, via: 'check' }).catch((e) => { rmSync(scope, { force: true }); throw e; });
  if (r.status !== 0) console.error(`check failed: ${line}\ncheck log: ${keepFailedLog(log, c.scratchDir, slug, 'check', dir)}\n${stepTail('check', r, limit)}`);
  process.exitCode = r.status ?? 1;
  const { word, retried } = readScope(scope);
  if (isClean && r.status === 0 && word === 'whole' && headSha(dir) === sha && git(dir, 'status', '--porcelain') === '') post('check', slug, checkText({ sha, state: 'passed', scope: 'whole' }), repo.id);
  if (r.status === 0) noteRetried(retried, slug, sha, repo.id);
}
// The local check wt finish runs, by the repo's finishCheck: quickCheck under `quick`, and under `first-full` once the slug has a
// full `check <sha> passed` line (`passed (full|whole|selected)`, or a bare one from an older kit; a `(quick)` line is no full pass). No quickCheck set: check.
// `mode` is 'quick' or 'full'; it is the scope of the board line unless a full run reports another. `since` is the sha of the newest `passed` line of any suffix in the
// slug's cycle (undefined for a first check): finish hands it to the check as DESK_CHECK_SINCE. A stack tip (`tip`) runs the repo's check, full, with no since.
// After a clean rebase, the rebased head instead (rebasedSince).
function pickCheck(repo, slug, tip) {
  if (tip) return { cmd: repo.check, mode: 'full', since: undefined };
  const lines = read(), passed = cyclePasses(lines, slug); // a reused slug starts over after a merge, discard or remove
  const fullDone = passed.some((p) => p.scope !== 'quick');
  const quick = repo.quickCheck && (repo.finishCheck === 'quick' || (repo.finishCheck === 'first-full' && fullDone));
  const mode = quick ? 'quick' : 'full';
  return { cmd: quick ? repo.quickCheck : repo.check, mode, since: rebasedSince(lines, slug) ?? passed.at(-1)?.sha };
}
// rebase() posts it after a clean rebase of the passed head: every pair of the passed range against the rebased one is `=`.
const EQUALS = /^rebased @([0-9a-f]{40}) equals passed @[0-9a-f]{40}$/;
// The head of the cycle's newest EQUALS note when no `passed` line follows it and that head stands on a passed check (its skipped
// line leads to one), else undefined. A hand-posted note moves only the selection base, and only to a head the board calls passed.
function rebasedSince(lines, slug) {
  const mine = cycle(lines, slug), i = mine.findLastIndex((l) => l.kind === 'note' && EQUALS.test(l.text ?? ''));
  if (i < 0 || mine.slice(i + 1).some((l) => l.kind === 'check' && parseCheck(l.text)?.state === 'passed')) return;
  const head = EQUALS.exec(mine[i].text)[1];
  return checkStandsOn(lines, slug, head) === 'passed' ? head : undefined;
}

// The OpenSpec change the branch adds and has not archived: a folder openspec/changes/<name>/ (not archive/) that gains files since the merge
// base with `base` and is absent there. None when the branch's whole diff is under openspec/changes/ (a proposal-only branch). No openspec/: no git call.
function openChange(dir, base) {
  if (!existsSync(join(dir, 'openspec'))) return;
  const mb = git(dir, 'merge-base', 'HEAD', base);
  const name = git(dir, 'diff', '--name-only', '--no-renames', '--diff-filter=A', `${mb}..HEAD`, '--', 'openspec/changes').split('\n')
    .map((p) => p.split('/')).filter((p) => p.length > 3 && p[2] !== 'archive').map((p) => p[2])
    .find((n) => !gitOk(dir, 'cat-file', '-e', `${mb}:openspec/changes/${n}`));
  if (name && !git(dir, 'diff', '--name-only', `${mb}..HEAD`).split('\n').every((p) => p.startsWith('openspec/changes/'))) return name;
}
// wt finish and wt rebase, before either fetches, rebases, pushes or posts: the close-out commit moves the head, so a full check before it is spent.
// `base` is the branch's base.
function closeOutGate(repo, dir, slug, base) {
  if (!workflow(repo, dir)?.closeOut) return;
  const name = openChange(dir, base);
  if (name) throw new Error(`the spec change ${name} is not closed out yet; the close-out commit moves the head and this check would be spent. Close it out (the archiver), then run desk wt finish ${slug}. A mid-work check: desk wt check ${slug} -- <cmd>.`);
}

// wt finish and wt rebase, after the fetch and before the head moves: a check key that differs from the repo's .agent-desk/checks.json
// on its base ref refuses. No file or a refused one goes on (desk sync names the fault); no flag skips it.
function checksGate(repo) {
  const f = repoChecks(repo), k = f && checksDiff(repo, f)[0];
  if (k) throw new Error(`finish blocked: ${repo.id}'s ${k} differs from .agent-desk/checks.json on ${f.ref}; run desk sync --checks`);
}

// wt finish, after any rebase and before the check slot and the push (a skipped check included): the repo's bookkeepingCheck when the
// branch changes a bookkeeping file. A refusal posts no check line and takes no slot. True when the command ran (it may have committed).
async function bookkeepingGate(c, repo, dir, slug, base) {
  if (!repo.bookkeepingCheck || !git(dir, 'diff', '--name-only', '--no-renames', `${base}...HEAD`).split('\n').some(bookkeeping)) return false;
  await runConfigStep('bookkeeping', repo.bookkeepingCheck, dir, finishLimit(c), slug, c.scratchDir, undefined, undefined, wtEnv(repo, repo.branchPrefix + slug))
    .catch((e) => { throw new Error(`${e.message}\nbookkeeping check failed: fix the fragment or inventory row, then run wt finish again`); });
  return true;
}

// The slug's base for finish and rebase: `from` is its newest `from <ref>` claim in the cycle, else the default branch; `base` is `from`
// unless that names no commit (a `from pr` claim, a merged parent whose branch is gone) or a merged parent, then the default branch. A parent
// branch (<branchPrefix><parent>) is unmerged while its worktree exists: an empty one is an ancestor of the default branch too. Any other ref
// counts as merged once it is an ancestor of the default branch.
export function claimBase(repo, dir, slug) {
  const def = baseRef(repo), from = cycle(read(), slug).findLast((l) => l.kind === 'claim' && l.text?.startsWith('from '))?.text.slice(5) ?? def;
  const ref = from.replace(/^origin\//, ''), parent = repo.branchPrefix && ref.startsWith(repo.branchPrefix) && ref.slice(repo.branchPrefix.length);
  const open = from !== def && gitOk(dir, 'rev-parse', '--verify', '-q', `${from}^{commit}`)
    && (parent ? claimExists({ slug: parent, repo: repo.id }) : !gitOk(dir, 'merge-base', '--is-ancestor', from, def));
  return { from, base: open ? from : def };
}

// A review repo's merge refuses a branch whose PR text has faults; the session that can still write the note reads them here.
function prNote(repo, slug, f) {
  if (repo.merge !== 'review' || f.stackTip) return;
  const mine = [...todos().values()].filter((x) => x.slug === slug && OPEN.has(x.status));
  for (const fault of prFaults({ todos: mine, claims: claims(mine), slug })) console.log(`desk wt merge will refuse: ${fault}`);
}

// Push first, then the repo check while CI runs on the pushed head. Returns { ci } (undefined when not waited for).
// `f.stackTip` (lib/stack.mjs only; no CLI flag sets it): the check runs whole, with DESK_CHECK_WHOLE=1, in a numbered slot, its record a whole run's (slotCheck's `tip`);
// `f.stackParent` (with it) is the tip's parent in the stack, the fragment gate's base: the lower members' fragments are theirs, as in mergeGates.
export async function finish(c, slug, f) {
  if (!f.fromRebase) await remoteLines(slug);
  const { repo, dir, branch, head: start } = cleanWt(c, slug, f), limit = finishLimit(c), { cmd, mode, since } = pickCheck(repo, slug, f.stackTip);
  if (since) process.env.DESK_CHECK_SINCE = since; else delete process.env.DESK_CHECK_SINCE; // the check inherits it; never a caller's stale one
  process.env.DESK_WHOLE_CHECK = repo.wholeCheck; // likewise, and before the origin split: wt rebase gets it too
  if (f.stackTip) process.env.DESK_CHECK_WHOLE = '1'; else delete process.env.DESK_CHECK_WHOLE; // only wt check --whole, wt whole and a stack tip run whole on purpose
  delete process.env.DESK_CHECK_SCOPE; // the rebase test and prePush must not inherit a path they could write `whole` to; scopeFile sets it just before the check
  const mark = (sha, state, scope) => post('check', slug, checkText({ sha, state, scope }), repo.id);
  const { from, base } = claimBase(repo, dir, slug);
  if (cmd && mode === 'full' && !f.fromRebase) closeOutGate(repo, dir, slug, base); // from a rebase (a stack tip too): rebase() asked before it moved the head
  fragmentGate(repo, slug, branch, start, f.stackParent ?? base); // before the rebase below: its answer does not move with the head, a refusal after it would leave the head rebased and unpushed
  authorGate(repo.path, branch, start, base);
  stopOlder(dir, slug, { sha: start, wait: true }); // first: a check of this head already queued or running refuses
  let head = start, behind, gated = f.fromRebase && !f.stackTip; // rebase() ran checksGate (a stack tip's finish did not); cleanWt's reads stand until a rebase attempt or a configured command below (a fetch moves no HEAD)
  if (hasOrigin(repo) && !f.rebased && from === baseRef(repo)) { // a stacked worktree (--base <branch>: its newest `from` claim, released or not) keeps its base // behind its base: wt rebase's path (carry, check skip, lease push); a lock that stays or a conflict, under a quick check, finishes on the old head
    run('git', ['-C', dir, 'fetch', 'origin'], undefined, 'git fetch failed');
    const n = git(dir, 'rev-list', '--count', `HEAD..${baseRef(repo)}`);
    if (n === '0') behind = 0; else head = undefined; // the rebase below may move HEAD
    if (n !== '0') try { return await rebase(c, slug, { ...f, fetched: true }); } catch (e) {
      if (!e.rebaseAborted?.back) throw e;
      gated = true; // rebase() ran checksGate before its rebase was aborted
      const { lock } = e.rebaseAborted;
      if (cmd && mode === 'full') throw new Error(lock // the old head cannot merge (fast-forward only)
        ? `behind ${baseRef(repo)} by ${n} and git could not take the lock ${lock} after ${LOCK_TRIES} tries: another git process holds it, or a crashed one left it. Run desk wt finish ${slug} again once it is gone; a check on this head would be spent.`
        : `behind ${baseRef(repo)} by ${n} and the rebase conflicts; a check on this head would be spent. Resolve it (git rebase ${baseRef(repo)} in the worktree), then run desk wt rebase ${slug}.`);
      console.log(`Behind ${baseRef(repo)} by ${n}; ${lock ? `git could not take the lock ${lock}` : 'the rebase conflicts'}, finishing on the old base`);
    }
  }
  if (!gated) checksGate(repo); // after the fetch: a file that arrived upstream counts
  if (await bookkeepingGate(c, repo, dir, slug, base)) head = behind = undefined; // after the rebase: on the head that is pushed
  if (!f.stackTip) parentRecord(repo, dir, slug);
  const rank = repo.check && !f.skipCheck && mode === 'full' ? checkRank({ slug, dir, head: head ??= headSha(dir), base: baseRef(repo, hasOrigin(repo)), behind }) : undefined;
  if (f.rebasePaths) { // rebase(): by hand or a changed patch ([] still runs); in its own slot (the check queues again after it), no check line
    process.env.DESK_REBASE_PATHS = f.rebasePaths.join('\n');
    try {
      await inCheckSlot(c, slug, dir, limit, (signal) => runConfigStep('rebaseTest', repo.rebaseTest, dir, limit, slug, c.scratchDir, signal, undefined, wtEnv(repo, branch)),
        { sha: head ??= headSha(dir), kind: mode, via: 'finish', rank, noLine: true });
    } catch (e) { if (e.cancelled) throw e; throw new Error(`${e.message}\nrebase test failed: fix the resolution, then run desk wt rebase ${slug}`); } // cancelled: nothing ran (a full disk)
    finally { delete process.env.DESK_REBASE_PATHS; }
  }
  const tip = f.stackTip && repo.id;
  diffGuard(dir, repo);
  if (!hasOrigin(repo)) {
    if (repo.check) { // the same check lines as the pushed path: wt merge needs a passed one
      const sha = git(dir, 'rev-parse', 'HEAD'), scope = scopeFile(c, slug, 'finish');
      const line = (r) => { const { word, retried } = readScope(scope); mark(sha, r, (mode === 'full' && word) || mode); if (r === 'passed') noteRetried(retried, slug, sha, repo.id); }; // read always: it deletes the file
      mark(sha, 'queued');
      try { await slotCheck(c, slug, cmd, dir, limit, mode, sha, () => mark(sha, 'running'), rank, tip, wtEnv(repo, branch)); } catch (e) { if (e.cancelled) rmSync(scope, { force: true }); else line('failed'); throw e; }
      line('passed');
      if (!f.fromRebase) bookkeepingCarry(repo, dir, slug, sha);
    }
    console.log(`Checked ${branch}. No origin remote: nothing to push, no CI.`);
    prNote(repo, slug, f);
    return {};
  }
  if (repo.prePush) { // the desk owner's command, like check; the same runner as desk check, so a hung script is killed
    await runConfigStep('prePush', repo.prePush, dir, limit, slug, c.scratchDir, undefined, undefined, wtEnv(repo, branch));
    console.log('prePush ok');
  }
  const push = spawnSync('git', ['-C', dir, 'push', ...(f.rebased ? ['--force-with-lease', '--force-if-includes'] : []) /* includes: a bare lease always passes after a fetch */, '-u', 'origin', branch], { stdio: ['inherit', 'inherit', 'pipe'], encoding: 'utf8' });
  process.stderr.write(push.stderr ?? '');
  if (push.status !== 0) throw new Error(pushFailed(push.stderr, f.rebased, branch));
  const sha = git(dir, 'rev-parse', 'HEAD');
  // A stack tip's skip names the head it passed whole; a commit since (prePush, another session) must not get a skipped line linking it to that pass.
  if (f.stackTip && f.skipCheck && f.skipCheck !== sha.slice(0, 7)) throw new Error(`tip head moved to ${sha.slice(0, 7)} during the tip run; its pass on ${f.skipCheck} does not cover it`);
  const was = repo.check && repo.gh && !f.skipCheck && !f.fromRebase && checkStandsOn(read(), slug, sha) === 'passed' && skippedAt(read(), slug, sha); // a second finish on a skipped head that stands on a passed check, with a counted MERGE on it: CI still decides
  const skip = repo.check && (f.skipCheck || (was && !mergeOk(read(), slug, sha))); // a clean rebase (a carried MERGE or no verdict yet): CI decides; the line is none of queued|running|passed|failed, so the merge gate counts no check
  if (skip && !f.skipCheck) console.log(`check skipped: ${sha.slice(0, 7)} stays skipped after a clean rebase of ${was}; CI decides`);
  else if (skip) { if (f.skipCheck !== sha.slice(0, 7)) post('check', slug, checkText({ sha, state: 'skipped', of: f.skipCheck }), repo.id); } // an unmoved head already has its own line: a self-skip would mask its link
  else if (repo.check) mark(sha, 'queued'); // the branch is on origin before its check ends: wt merge refuses this head until passed
  const scope = repo.check && !skip ? scopeFile(c, slug, 'finish') : undefined;
  const checking = scope && slotCheck(c, slug, cmd, dir, limit, mode, sha, () => mark(sha, 'running'), rank, tip, wtEnv(repo, branch)).then(() => null, (e) => e); // runs beside the CI wait
  let ci, ciErr;
  if (!repo.gh) console.log(`Pushed ${branch}. No gh repo in desk.config.json: no CI wait.`);
  else if (f.noWait) console.log(`Pushed ${branch}. Watch CI: gh run list -R ${repo.gh} --branch ${branch}`);
  else {
    try {
      ci = await ciWait(repo, branch, sha, CI_WATCH_MS);
      if (ci !== 'running') post('ci', slug, `${sha.slice(0, 7)} ${ci}`, repo.id);
      if (ci !== 'success') process.exitCode = 1;
    } catch (e) { ciErr = e; }
  }
  if (checking) {
    const failed = await checking;
    if (failed?.cancelled) { rmSync(scope, { force: true }); throw failed; }
    const { word, retried } = readScope(scope);
    mark(sha, failed ? 'failed' : 'passed', (mode === 'full' && word) || mode); // quick keeps its scope; a full run says what the check says it ran
    if (!failed) noteRetried(retried, slug, sha, repo.id);
    if (failed) throw new Error(`${failed.message}${ciErr ? `\nCI wait failed too: ${ciErr.message}` : ''}`);
    if (!f.fromRebase) bookkeepingCarry(repo, dir, slug, sha);
  }
  if (ciErr) throw ciErr;
  prNote(repo, slug, f);
  return { ci };
}

// wt drift: exit 1 when a net-removed token is still in a searched doc (grep's convention); not part of finish or merge.
function driftCmd(c, slug, f) {
  const { repo, dir } = worktreeOf(c, slug, f);
  process.exitCode = drift(dir, repo) ? 1 : 0;
}

// Post the reviewed commit's MERGE for the new head after a clean rebase or a bookkeeping commit, or return null. The board is
// read fresh, so a blocker posted during the check or CI wait stops it. The text holds no old free text (see CARRIED in board.mjs).
export const carryBlocked = (lines, slug, reviewed, old) => mergeOk(lines, slug, reviewed) || (old !== reviewed && headBlock(lines, slug, old));
// The line carry() posts, built on `lines` without posting (the stack gates on it first), or null when carryBlocked.
export function carryLine(lines, slug, reviewed, head, old, ending) {
  if (carryBlocked(lines, slug, reviewed, old)) return null;
  const v = lastVerdict(lines, slug);
  const { carriedBy: reviewer, by: said } = parseVerdict(v.text), by = floorRank(v, said);
  const from = reviewer ?? (/^[\w.-]{1,40}$/.test(v.from ?? '') ? v.from : '?');
  const text = clean(`MERGE @${head.slice(0, 7)} carried from @${reviewed.slice(0, 7)}, verdict of ${from}${by ? ` (${by})` : ''}; ${ending}`, 120);
  const agent = v.agent ?? 'unknown';
  return { ts: new Date().toISOString(), from: agent === 'unknown' ? 'owner' : me(), kind: 'verdict', slug, text, agent }; // lastVerdict returns counted lines only: an unknown one is the owner's
}
function carry(repo, slug, reviewed, head, old, ending) {
  const line = carryLine(read(), slug, reviewed, head, old, ending);
  if (line) post('verdict', slug, line.text, repo.id, line.agent, line.from);
  return line?.text ?? null;
}
// wt finish, once its check passed on `head`: carry the MERGE of the reviewed head `old` when the commits since it only touch the
// repo's carryPaths (desk config). The one candidate is the newest counted verdict of the slug's cycle: a reused slug's old MERGE never counts.
function bookkeepingCarry(repo, dir, slug, head) {
  if (!repo.carryPaths.length) return;
  const lines = read();
  if (!mergeOk(lines, slug, head)) return; // already mergeable: nothing to carry
  const sha = /^MERGE @([0-9a-f]{7,40})\b/.exec(lastVerdict(cycle(lines, slug), slug)?.text ?? '')?.[1];
  if (!sha || !gitOk(dir, 'cat-file', '-e', `${sha}^{commit}`)) return;
  const old = git(dir, 'rev-parse', '--verify', `${sha}^{commit}`);
  if (old === head || mergeOk(lines, slug, old) || !gitOk(dir, 'merge-base', '--is-ancestor', old, head) || git(dir, 'rev-list', '--merges', '--count', `${old}..${head}`) !== '0') return;
  // no renames: a move out of code lists its source; ignore-submodules=none: a config or .gitmodules `ignore = all` hides no gitlink bump
  const files = git(dir, 'diff', '--name-only', '--no-renames', '--ignore-submodules=none', `${old}..${head}`).split('\n').filter(Boolean);
  if (!files.every((p) => repo.carryPaths.some((g) => globMatch(g, p)))) return;
  const text = carry(repo, slug, old, head, head, 'bookkeeping only');
  if (text) console.log(`Carried MERGE to the new head: ${text}`);
}

const LOCK_TRIES = 3, LOCK_WAIT_MS = 2000;
// The pause DESK_LOCK_WAIT_MS asks for; NaN would make Atomics.wait wait forever.
export function lockWaitMs(value) {
  const ms = value?.trim() ? Number(value) : NaN; // blank is the default, not Number('  ') = 0
  return Number.isFinite(ms) && ms >= 0 ? ms : LOCK_WAIT_MS;
}
// Sync, as rebaseOnto is (the stack calls it in a loop).
const lockWait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, lockWaitMs(process.env.DESK_LOCK_WAIT_MS));
// `run` (one git call: a spawnSync result or execFileSync's error) again while it fails on a held lock that touched nothing (back()): LOCK_TRIES tries, `wait` between.
export function lockTries(run, back, wait = lockWait) {
  for (let i = 1; ; i++, wait()) {
    const r = run(), lock = r.status !== 0 ? /Unable to create '([^']+\.lock)': File exists/.exec(r.stdout + r.stderr)?.[1] : undefined;
    if (!lock || i >= LOCK_TRIES || !back()) return { r, lock, i };
    console.log(`git lock ${lock} held; try ${i + 1}/${LOCK_TRIES} after a wait`);
  }
}

// `git rebase <base>` in the worktree, then the range-diff of the reviewed range against <base>..<head>: what rebase() (base: claimBase's)
// and the stack (lib/stack.mjs; base: the member below) decide the check skip and the carry on. Pushes, checks and carries nothing.
// Throws with `rebaseAborted` on a conflict or a held lock; posts `rebased @<head>` when the head moved; `noop`: git rebase moved nothing.
// A held lock that left the worktree back is tried LOCK_TRIES times in all, `wait` between tries. `from`: `git rebase --onto <base> <from>`, and the range-diff's first range starts there.
// `old`: the HEAD sha the caller read with nothing moved since.
export function rebaseOnto(repo, slug, dir, branch, base, { wait = lockWait, from, old = git(dir, 'rev-parse', 'HEAD') } = {}) {
  const isBack = () => { try { return git(dir, 'rev-parse', 'HEAD') === old && git(dir, 'branch', '--show-current') === branch; } catch { return false; } };
  const { r, lock, i } = lockTries(() => { const r = spawnSync('git', ['-C', dir, 'rebase', ...(from ? ['--onto', base, from] : [base])], { encoding: 'utf8' }); if (r.status !== 0) spawnSync('git', ['-C', dir, 'rebase', '--abort']); return r; }, isBack, wait); // the abort fails harmlessly when the rebase never started (a held lock)
  if (r.status !== 0) {
    const out = (r.stdout + r.stderr).trim(), back = isBack();
    const where = back ? `${dir} is back at ${old.slice(0, 7)}` : `${dir} is NOT back at ${old.slice(0, 7)} (maybe mid-rebase; check git status)`;
    const why = lock
      ? `rebase of ${branch} on ${base} ${back ? 'did not run' : 'stopped'}: git could not take the lock ${lock}${i > 1 ? ` after ${i} tries` : ''} (another git process holds it; ${where}). Rerun desk wt rebase ${slug} once it is gone; if it stays, a crashed git left it: remove it.`
      : `rebase of ${branch} on ${base} conflicts; aborted, ${where}. Rebase by hand (git rebase ${base}), then desk wt rebase ${slug}; a MERGE is then carried only if every patch is unchanged`;
    throw Object.assign(new Error(`${out}\n${why}`), { rebaseAborted: { back, lock } }); // finish reads it: on back it goes on with the old head
  }
  const head = git(dir, 'rev-parse', 'HEAD');
  console.log(`Rebased ${branch} on ${base}: ${old.slice(0, 7)} -> ${head.slice(0, 7)}`);
  if (head !== old) post('note', slug, `rebased @${head}`, repo.id); // before finish, which throws on a failed check: the retry reads it (byHand)
  const vm = lastVerdict(read(), slug)?.text.match(/^\s*(.*?)\s*@([0-9a-f]{7,40})\b/), v = vm?.[2];
  const known = v && gitOk(dir, 'cat-file', '-e', `${v}^{commit}`), reviewed = known ? git(dir, 'rev-parse', '--verify', `${v}^{commit}`) : old; // full sha: a blocker posted with 40 chars must still match (headBlock)
  const unchanged = gitOk(dir, 'merge-base', '--is-ancestor', reviewed, head); // an empty first range makes range-diff exit 129
  const { out, pairs, noMerges, equal, error, cut } = unchanged ? { out: null, pairs: [] } : sameRange(dir, reviewed, base, head, { from, cut: true });
  let note = error && `range-diff failed: ${error}`; // no return: the push and check still run
  if (unchanged) try {
    const n = git(dir, 'rev-list', '--count', `${reviewed}..${head}`);
    note = `Reviewed commit unchanged, with ${n} commit${n === '1' ? '' : 's'} on top: no range-diff.`;
  } catch (e) { note = `range-diff failed: ${String(e.stderr || e.message).trim().split('\n')[0]}`; }
  const lines = read(), oldState = checkStandsOn(lines, slug, old), none = !lastVerdict(lines, slug); // no verdict yet: the range-diff already compares with the old head
  // With no verdict nothing reviewed the old head, so a `skipped` link (anyone can post one) does not count: its own run-state line must be passed.
  const skipState = none ? checkFor(lines, slug, old)?.state : oldState;
  const ctx = new Set(pairs.filter((l) => contextOnly(dir, l)).map((l) => l.trim())), comparable = known && noMerges && pairs.length > 0, allSame = known && equal;
  // our own `git rebase` was a no-op: a person rebased (and resolved conflicts) before, and chose where the hunks went; a head whose check failed is a retry only when a `rebased @<head>` note says our rebase made it
  const byHand = head === old && (oldState !== 'failed' || !lines.some((l) => l.kind === 'note' && l.slug === slug && l.text === `rebased @${head}`));
  const carriable = comparable && pairs.every((l) => same(l) || (!byHand && ctx.has(l.trim())));
  const heldBack = byHand && vm?.[1] === 'MERGE' && comparable && pairs.some((l) => !same(l) && ctx.has(l.trim()));
  const conds = [ // in the order the reasons print; skipOk is their conjunction, so the report cannot drift from the rule
    [known || none, 'no usable board verdict'],
    [out === null || noMerges, 'the reviewed range has merge commits'],
    [pairs.length > 0, 'no patches to compare'],
    [pairs.every(same), 'a patch is not equal (`!`)'],
    [hasOrigin(repo), 'no origin remote'],
    [repo.gh, 'no gh repo'],
    [none || !carryBlocked(lines, slug, reviewed, old), 'a blocker on the board'],
    [skipState === 'passed', `the check ${old.slice(0, 7)} stands on is ${skipState ?? 'not on the board'}`],
  ];
  return { old, head, noop: head === old, vm, v, known, reviewed, out, byHand, oldState, note, ctx, carriable, allSame, heldBack, conds, cut };
}

// Rebase on the slug's base (claimBase: a stacked worktree's unmerged parent, else the default branch), push like `finish --rebased` (check, CI wait), then say whether the
// patches changed since the reviewed commit. Posts a verdict only to carry the reviewed commit's MERGE (carry): every pair `=`, or (desk's own rebase made the head: this
// call, or one with a failed check) a `!` pair whose own lines are equal (contextOnly); only all `=`, with a MERGE to carry or no verdict yet, skips the check. A stacked branch (stackedRef) carries nothing.
export async function rebase(c, slug, f) {
  const { repo, dir, branch, head: start } = cleanWt(c, slug, f); // `start` stands until rebaseOnto: only a claim post and a fetch run between
  const full = f.base && !f.base.startsWith(repo.branchPrefix) && claimExists({ slug: f.base, repo: repo.id }) ? repo.branchPrefix + f.base : f.base, parent = full?.startsWith(repo.branchPrefix) && full.slice(repo.branchPrefix.length); // a bare slug of an open worktree is its branch; claimBase takes the `from` ref as an open base
  if (f.base && !(parent && parent !== slug && claimExists({ slug: parent, repo: repo.id }) && gitOk(dir, 'rev-parse', '--verify', '-q', `${full}^{commit}`))) throw new Error(`--base ${f.base} is not the branch of another open worktree (${repo.branchPrefix}<slug>); nothing was posted`);
  if (f.base) post('claim', slug, `from ${full}`, repo.id); // re-parents the worktree: claimBase reads it, as after wt new --base
  if (repo.check && pickCheck(repo, slug).mode === 'full') closeOutGate(repo, dir, slug, claimBase(repo, dir, slug).base); // before the local rebase: a refusal in finish would leave a rebased, unpushed head
  if (hasOrigin(repo) && !f.fetched) run('git', ['-C', dir, 'fetch', 'origin'], undefined, 'git fetch failed');
  const { base } = claimBase(repo, dir, slug); // again after the fetch: an outside ref merged upstream since then counts as merged
  fragmentGate(repo, slug, branch, start, base); // before the local rebase too, on the fetched base
  authorGate(repo.path, branch, start, base);
  checksGate(repo);
  const { old, head, noop, vm, v, known, reviewed, out, byHand, oldState, note, ctx, carriable, allSame, heldBack, conds, cut } = rebaseOnto(repo, slug, dir, branch, base, { old: start });
  parentRecord(repo, dir, slug); // before the no-op return below: a hand-rebased child records its parent here
  // Our own rebase moved a passed head and every patch of the passed range is unchanged: the next check selects from the rebased head (pickCheck).
  // A stack is involved (--base, a `from` claim off the default branch no review on it cleared, an open parent): the range-diff never sees the parent's commits, so nothing carries.
  const stacked = f.base || stackedRef(repo, dir, read(), slug) || (base !== baseRef(repo) && base), last = !noop && !stacked && oldState === 'passed' && cyclePasses(read(), slug).at(-1)?.sha;
  if (stacked) conds.push([false, `stacked on ${stacked} (wt new or wt rebase --base): its new head needs a new review`]);
  const p = last && gitOk(dir, 'cat-file', '-e', `${last}^{commit}`) && git(dir, 'rev-parse', '--verify', `${last}^{commit}`);
  if (p && sameRange(dir, p, base, head).equal) post('note', slug, `rebased @${head} equals passed @${p}`, repo.id);
  // The same for the old head's proof: its counts line again for the new head (never the measured line, whose stamp is a validator's). Not
  // when a MERGE carries it (carriedTo counts the proof).
  const proof = !noop && !stacked && proofFor(read(), slug, old);
  if (/^[0-9a-f]{7,40}$/.test(proof?.sha ?? '') && old.startsWith(proof.sha) && !(vm?.[1] === 'MERGE' && carriable) && !proofFor(read(), slug, head).counts
    && sameRange(dir, old, base, head).equal) {
    post('validation', slug, validationLine(proof, head), repo.id);
    post('note', slug, `validation carried from @${proof.sha.slice(0, 7)}`, repo.id);
  }
  const pushed = !hasOrigin(repo) || (gitOk(dir, 'rev-parse', '--verify', '-q', `origin/${branch}`) && git(dir, 'rev-parse', `origin/${branch}`) === head);
  // A MERGE on an older commit still needs carrying: a pushed head whose check failed gets its retry here.
  if (noop && pushed && (vm?.[1] !== 'MERGE' || reviewed === head || gitOk(dir, 'merge-base', '--is-ancestor', reviewed, head))) { console.log('Already up to date: nothing to push.'); return; }
  // The comparison ran before finish: a clean rebase (every patch equal, a carriable MERGE or no verdict yet, old head passed) skips the check and lets CI decide.
  const skipOk = conds.every(([ok]) => ok);
  const paths = repo.rebaseTest && (byHand || !noop) ? rebasePaths(dir, base, head, byHand ? `origin/${branch}` : old, byHand) : undefined;
  let finished = false; // a passing check and CI not known red; running may carry, wt merge checks CI again
  try { const { ci } = await finish(c, slug, { ...f, rebased: true, fromRebase: true, skipCheck: skipOk ? old.slice(0, 7) : undefined, rebasePaths: paths }); finished = [undefined, 'success', 'running'].includes(ci); }
  finally { // the report is worth having even when the check or CI failed
    console.log(known ? `Reviewed commit (newest board verdict ${vm[1] || 'without a word'}): ${reviewed.slice(0, 7)}` : `No usable board verdict${v ? ` (${v} is not in this repo)` : ''}; compared with the head before the rebase: ${old.slice(0, 7)}`);
    if (note) console.log(note);
    const diff = (out ?? '').split('\n').filter((l) => PAIR.test(l) && !same(l)).map((l) => l.trim()).filter((l) => !ctx.has(l));
    if (out !== null) console.log(diff.length ? `Patches differ from the reviewed commit:\n  ${diff.join('\n  ')}` : "Only context changed: every patch's own lines are the same as in the reviewed commit.");
    if (!skipOk && repo.check) {
      const why = `Check not skipped: ${conds.filter(([ok]) => !ok).map(([, t]) => t).join('; ')}`;
      console.log(why);
      post('note', slug, why, repo.id);
    }
    if (heldBack) console.log(`Not carried: the rebase was done outside desk wt rebase and a patch's context changed; a verifier reads ${reviewed.slice(0, 7)}..${head.slice(0, 7)}`);
    // The MERGE sits on the reviewed commit (the range-diff base), not on the old head: an earlier rebase whose check failed left a moved head.
    const carried = finished && carriable && !stacked ? carry(repo, slug, reviewed, head, old, `clean rebase, ${cut ? `equal, ${cut} landed` : allSame ? 'every patch equal' : 'context changed'}`) : null;
    console.log(`Old head ${old}\nNew head ${head}\n${carried ? `Carried MERGE to the new head: ${carried}` : `No verdict posted: wt merge still needs \`MERGE @${head} by <model>/<effort>\`.`}`);
  }
}

// Whether git still lists dir as a worktree of repo.
export const registered = (repo, dir) => git(repo.path, 'worktree', 'list', '--porcelain').split(/\r?\n/)
  .some((l) => l.startsWith('worktree ') && samePath(l.slice(9)) === samePath(dir));

// A shell standing in the worktree locks the folder (Windows): refuse before anything changes.
export const notInside = (dir) => { const d = samePath(dir), p = samePath(process.cwd()); if (p === d || p.startsWith(d + '/')) throw new Error(`cd out of ${dir} first`); };

// After git unregistered a worktree: a process whose working folder is inside it holds the folder on Windows. Retry with a
// growing delay (200, 400 ... 1200 ms, about 4 s); false = still held. Own loop, rmdir only: a folder git left non-empty is never emptied.
const BUSY = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY']);
function rmHeld(dir) {
  for (let i = 0; ; i++) {
    try { rmdirSync(dir); return true; } catch (e) {
      if (e.code === 'ENOENT') return true;
      if (i === 6 || !BUSY.has(e.code)) return false;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200 * (i + 1));
    }
  }
}
const HELD = 'a process whose working folder is inside it (a shell, an orphaned test run) holds it; once it is free, desk tidy --apply removes it if empty, else remove it by hand';

export async function remove(c, slug, f) {
  const { repo, dir, branch } = worktreeOf(c, slug, f);
  notInside(dir);
  const remote = hasOrigin(repo), into = baseRef(repo, remote);
  // merged: a PR or --into already proved the commits landed, and a squash or a target branch never makes them ancestors of the base.
  const del = f.merged ? '-D' : '-d', discards = f.merged && repo.merge === 'review' && !f.into; // a stack member has no PR of its own to merge again
  if (remote && !f.merged) run('git', ['-C', repo.path, 'fetch', '-q', 'origin'], undefined, 'git fetch failed');
  if (!f.merged && !gitOk(repo.path, 'merge-base', '--is-ancestor', branch, into)) throw new Error(`${branch} is not in ${into} yet; merge it first${repo.merge === 'review' ? `. If its PR was merged on the server, close it with desk wt merge ${slug}` : ''}`);
  // git refuses a dirty tree, but only after the teardown stopped what it serves: refuse first (no spawn without a teardown).
  if (repo.teardown && existsSync(join(dir, '.git')) && git(dir, 'status', '--porcelain', '--ignore-submodules=none')) throw new Error(`'${dir}' contains modified or untracked files${f.afterMerge ? '; the merge is pushed' : ''}: ${discards ? `save them elsewhere or delete them, then desk wt discard ${slug}` : `commit or delete them, then desk wt ${f.merged ? `merge ${slug}${f.into ? ` --into ${f.into}` : ''}` : `remove ${slug}`}`}`);
  stopOlder(dir, slug, { wait: true }); // a finish on a merged or removed head holds a slot for nothing
  await teardown(c, repo, slug, dir);
  // git's reason (modified/untracked files, locked) reaches the terminal; stdin ignored so Git for Windows does not ask "try again? (y/n)".
  if (spawnSync('git', ['-C', repo.path, 'worktree', 'remove', dir], { stdio: ['ignore', 'inherit', 'inherit'] }).status !== 0) {
    gitOk(repo.path, 'worktree', 'prune');
    // Still registered: git refused before deleting anything, so the work and the claim stay.
    if (registered(repo, dir)) throw new Error(f.merged
      ? `git worktree remove failed; the merge is done: fix what git reports, then desk wt ${discards ? 'discard' : 'merge'} ${slug}${f.into ? ` --into ${f.into}` : ''}`
      : `git worktree remove failed${f.afterMerge ? '; the merge is pushed' : ''}: fix what git reports, then desk wt remove ${slug}`);
    // Unregistered but the folder stayed (a shell holds it on Windows): close it, don't strand the branch and the claim.
    if (!rmHeld(dir)) {
      const branchGone = gitOk(repo.path, 'branch', del, branch);
      dropStream(c, slug);
      post('release', slug, f.afterMerge ? 'merged; folder left' : 'removed; folder left', repo.id);
      console.warn(`warning: ${f.afterMerge ? 'merged and closed' : 'removed'}, but ${dir} could not be removed${branchGone ? '' : ` and branch ${branch} is still there`}: ${HELD}, then: git -C ${repo.path} worktree prune${branchGone ? '' : ` && git -C ${repo.path} branch ${del} ${branch}`}`);
      return;
    }
  }
  run('git', ['-C', repo.path, 'branch', del, branch], undefined, `git branch ${del} failed`);
  dropStream(c, slug);
  post('release', slug, 'removed', repo.id);
  console.log(`Removed ${dir} and ${branch}`);
}

async function discard(c, slug, f) {
  const { repo, dir, branch } = worktreeOf(c, slug, f);
  const holder = openClaims(read()).find((x) => x.slug === slug && x.from !== me());
  if (holder && !f.force) throw new Error(`${slug} is claimed by session ${holder.from}; discarding throws away its work. Ask it, or pass --force`);
  notInside(dir);
  stopOlder(dir, slug, { wait: true });
  await teardown(c, repo, slug, dir);
  if (spawnSync('git', ['-C', repo.path, 'worktree', 'remove', '--force', dir], { stdio: ['ignore', 'inherit', 'inherit'] }).status !== 0) {
    gitOk(repo.path, 'worktree', 'prune');
    // Still listed: git refused before deleting, so branch and claim stay. Unlisted: only the folder stayed; finish below.
    if (registered(repo, dir)) throw new Error('git worktree remove failed; branch and claim kept');
    if (!rmHeld(dir)) console.warn(`warning: ${dir} could not be removed: ${HELD}`);
  }
  run('git', ['-C', repo.path, 'branch', '-D', branch], undefined, 'git branch -D failed');
  dropStream(c, slug);
  post('release', slug, 'discarded', repo.id);
  console.log(`Discarded ${dir} and ${branch}`);
  reopenSlug(slug);
  commitDeskState(c, slug, 'discarded');
}

// The handoff skill's state line, from facts instead of hand-assembled: the next session reads it in `desk status`.
// The verdict loses its `by <model>/<effort>` part, because todo.jsonl is committed and the board is not.
export function handoff(c, slug, f) {
  if (!f.next) throw new Error('wt handoff needs --next "<the exact next step and stopping point>"');
  const { repo, dir, branch } = worktreeOf(c, slug, f);
  const holder = openClaims(read()).find((x) => x.slug === slug && x.from !== me());
  if (holder) throw new Error(`${slug} is claimed by session ${holder.from}; only the holder hands it off`);
  // Under the lock the todo must still be the one first read: another start, owner or close since then refuses.
  const find = (was) => {
    const t = todos(), x = f.todo ? t.get(f.todo) : [...t.values()].find((y) => y.slug === slug && y.status === 'active');
    if (!x || (was && (x.id !== was.id || x.owner !== was.owner || x.status !== was.status))) throw new Error(f.todo ? `no todo ${f.todo}` : `no active todo for ${slug}: pass --todo T-n`);
    return x;
  };
  const was = find(); // fail before the git and gh calls; the write re-finds under the lock
  const head = git(dir, 'rev-parse', 'HEAD'), dirty = git(dir, 'status', '--porcelain') !== '';
  const review = prOf(repo, branch);
  const pushed = !hasOrigin(repo) || (gitOk(dir, 'rev-parse', '--verify', '-q', `origin/${branch}`) && git(dir, 'rev-parse', `origin/${branch}`) === head);
  let ci = review ? '-' : 'no CI';
  if (repo.gh && !review) try { ci = ciConclusion(repo, head) || 'none'; } catch { ci = 'unknown'; }
  const v = lastVerdict(read(), slug)?.text.replace(/( @\S+) by \S+/, '$1');
  const state = `head ${head.slice(0, 7)}, ${dirty ? 'uncommitted changes' : 'clean'}, ${review ? `review ${review}` : pushed ? 'pushed' : 'not pushed'}, CI ${ci}, verdict ${v ?? 'none'}`;
  const x = withTodoLock(() => { const x = find(was); writeTodo(x.id, { state, next: clean(f.next) }); return x; });
  post('release', slug, 'handed off', repo.id);
  console.log(`${x.id} state: ${state}\n${x.id} next: ${clean(f.next)}\nReleased ${slug}`);
}

export async function wt([sub, slug, ...argv]) {
  if (slug?.startsWith('--')) { argv.unshift(slug); slug = undefined; }
  const dash = argv.indexOf('--'), words = dash < 0 ? [] : argv.splice(dash).slice(1); // wt check's command, never flags
  if (dash >= 0 && sub !== 'check') throw new Error('only wt check takes -- <cmd>');
  const { f, rest } = flags(argv, WT_FLAGS), c = config();
  if (f.all && sub !== 'hold' && sub !== 'unhold') throw new Error('--all goes only with wt hold and wt unhold');
  if (f.all) { if (slug) rest.unshift(slug); slug = 'merge-hold'; } // with --all every word is the why
  slug ??= rest.shift(); // a leading flag put the slug after it
  const cmds = { new: f.pr === undefined ? wtNew : wtNewPr, finish, check: (c, slug, f) => checkCmd(c, slug, f, words), whole: (c, _slug, f) => wholeCmd(c, f, { locate, copyIn, run, sh }), ci: ciCmd, drift: driftCmd, prove, rebase, stack: stackCmd, remove, discard, handoff, hold: (c, slug, f) => hold(c, slug, f, clean(rest.join(' '), 114)), unhold }; // 114: `hold: ` + why fits a note's 120
  if (sub === 'new' && RESERVED.has(slug)) throw new Error(`the slug ${slug} is reserved for ${RESERVED.get(slug)}; nothing was fetched or claimed`);
  if (f.skip && !(sub === 'merge' && f.ready)) throw new Error('--skip goes only with wt merge --ready');
  if (sub === 'merge') { // repos[].afterMerge runs once, after every close, also when one threw
    try {
      if (!f.ready) return await merge(c, slug, f);
      if (slug || rest.length) throw new Error('wt merge --ready takes no slug');
      return await mergeReady(c, f);
    } finally { await runAfterMerge(); }
  }
  if (!cmds[sub]) throw new Error('usage: desk wt new|finish|check|whole|ci|drift|prove|rebase|merge|stack|remove|discard|handoff|hold|unhold <slug> [--repo <id>] [--base <ref>] [--no-build] [--pr <repo>#<n>] [--no-wait] [--rebased] [--quick] [--whole] [--fresh] [--measured "<claim>: <base> -> <head>"] [--dir <path>] [--max <minutes>] [--force] [--ready] [--all] [--skip <slug>[,<slug>...]] [--into <slug>] [--findings <file>] [--todo T-n] [--next "<step>"] [-- <cmd...>]');
  liveGate((['finish', 'rebase', 'prove'].includes(sub) || (sub === 'check' && !f.cancel)) && liveWork(c, sub, slug, f));
  try { await cmds[sub](c, slug, f); } finally { liveGate(false); } // in-process callers (tests) share the switch
}

// The start gate of wt check, finish, rebase and prove: only a slug with an open claim takes a check slot, and a held slug's finish
// never queues. Here, not in finish()/rebase(): wt merge --ready rebases and finishes handed-off branches through those directly.
// Silent for a bad slug (the command's own error speaks), for a slug with no worktree (`no worktree at` speaks, and a
// `wt check --dir` copy has no claim that could be open) and when the board cannot be read.
// True arms the claim rule of its check slots (lib/slots.mjs liveGate): the claim was open, or the board unreadable (counted open).
function liveWork(c, sub, slug, f) {
  let repo, lines;
  try { repo = locate(c, slug, f.repo); } catch { return false; }
  if (!existsSync(wtDir(c, repo, slug))) return false;
  try { lines = read(); } catch { return true; }
  if (!openClaims(lines).some((x) => x.slug === slug)) {
    const msg = `${slug} has no open claim (released or merged): claim it first, desk board post claim ${slug} "<why>" --repo ${repo.id}`;
    if (sub !== 'prove') throw new Error(msg);
    console.log(`unproven: ${msg}`);
    throw Object.assign(new Error(msg), { exitCode: 3 });
  }
  const why = sub === 'finish' && holdOf(lines, slug);
  if (why) throw new Error(`stopped: ${slug} is held: ${why}`);
  return true;
}
