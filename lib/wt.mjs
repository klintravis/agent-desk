// Worktrees and streams, one per piece of work: `desk wt new|finish|check|rebase|merge|remove|discard <slug>` and
// `desk stream`. Same behaviour on every OS (git and gh only, no shell scripts).
//   wt new <slug> [--repo <id>] [--base <ref>] [--no-build] [--force] [--pr <repo>#<n>]
//        worktree <worktreesDir>/<worktreePrefix><slug> on <branchPrefix><slug> from origin/<defaultBranch>,
//        settings synced, claim posted, `copy` paths copied, then the repo's install and build (each skipped when empty)
//        refused (before fetch or claim) while `mergeWip` branches with a MERGE verdict wait; --force skips that
//        --pr: from a teammate's open PR onto the default branch (refs/pull/<n>/head), marked in git config
//        (branch.<branch>.deskPr); no copy, install or build, and every push path refuses it
//   wt finish <slug> [--no-wait] [--rebased]   the diff guard's warnings, its prePush command, push (--rebased: --force-with-lease --force-if-includes),
//        then the repo's check (in one of checkSlots machine-wide slots) while it waits for every CI run; board `check <sha7> running|passed|failed (full|quick)`; a failed check's log is kept under its own name; exit 0 only on a passing check and green (or unwaited) CI.
//        No origin: the check only
//   wt check <slug> [--quick] [--dir <path>] [-- <cmd...>]   the repo's check (--quick: quickCheck when set; after --: the words as one shell line)
//        in a check slot, in the worktree (uncommitted changes and all) or --dir; exit code = the command's; no board line;
//        log <scratchDir>/<slug>-wt-check.log (a failed run's copy is kept as <slug>-check-failed-<sha7>-<ms>.log); a later finish never stops it
//   wt ci <slug> [--max <minutes>]   the CI wait of finish on the worktree's head (default 30 min): exit 0 green, 1 red or no run, 2 still running; board `ci` line only for 0 and 1
//   wt drift <slug> [--repo <id>]   the tracked docs lines (openspec/specs, docs, agents, skills, README.md) that still hold a token the branch removed: exit 0 none, 1 hits; not a gate
//   wt rebase <slug> [--no-wait]   fetch, rebase on origin/<defaultBranch>, push as finish --rebased, range-diff vs the newest verdict's commit;
//        a MERGE on the reviewed commit with every patch equal (`=`) or changed only in context (`!`, own -U0 lines byte-equal),
//        a passing check and CI not known red is carried: `MERGE @<new> carried from @<reviewed>, ...; clean rebase, every patch equal|context changed`;
//        the check is skipped only when every patch is `=`
//   wt merge <slug>     pushed + no failed check + CI green + board `MERGE @<head>` -> push that sha to origin/<default>, ff the default branch to it, close todos, remove, commit the desk state
//        `merge: "review"` repo: same gates -> open or update the PR (--findings <file>); a re-run closes once the PR has merged
//   wt merge <slug> --into <other-slug> [--force]   merge into that worktree's branch, close the source; no CI or verdict gate
//   wt remove <slug>    remove the worktree once its branch is in origin/<defaultBranch>; posts `release`
//   wt discard <slug> [--force]   drop worktree + branch, uncommitted work included; refuses another session's claim; posts `release`; reopens the slug's active todos
//        merge and discard, in a desk that is its own git repo, commit todo.jsonl, decisions.jsonl (board.jsonl if tracked) as `<slug> merged|discarded`; a failure only warns
//   wt handoff <slug> --next "<step>" [--todo T-n]   write the slug's active todo's state from facts (head, clean, pushed, CI,
//        newest verdict without its `by` part) and next; post `release`. Refuses another session's claim.
// A repo without `gh` in desk.config.json has no CI: finish skips the wait and merge skips the CI gate.
// A clone without an `origin` remote is local-only: no fetch or push; merge fast-forwards its local
// default branch. A `kind: "folder"` entry has no worktrees: every wt command refuses it.
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { existsSync, rmSync, rmdirSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, openSync, realpathSync, cpSync, copyFileSync } from 'node:fs';
import { join, isAbsolute, resolve } from 'node:path';
import { devNull } from 'node:os';
import { SLUG, KIT, config, resolveSettings, repoFor, wtDir, worktreeList, gitRepos, hasOrigin, baseRef, prOf, resetGitMemo } from './config.mjs';
import { doneSlug, reopenSlug, todos, OPEN, needsClaim, writeTodo } from './todo.mjs';
import { mergeOk, headBlock, lastVerdict, BY, conclusion, PASS, openClaims, post, read } from './board.mjs';
import { runStep, stepTail, checkLimit } from './check.mjs';
import { inCheckSlot, stopOlder } from './slots.mjs';
import { me, clean } from './common.mjs';
import { diffGuard } from './guard.mjs';
import { overlaps, changedMap } from './overlap.mjs';
import { drift } from './drift.mjs';
import { syncCheckout, workspace, workspaceFile, parseFrontmatter } from './sync.mjs';
import { hasSecret } from '../hooks/secretpatterns.mjs';

// The .code-workspace lists open worktrees: keep it current when there is one.
const refreshWorkspace = (c) => { if (existsSync(workspaceFile(c))) workspace(); };

const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const gitOk = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { stdio: 'ignore' }).status === 0;
// Progress to the terminal; a non-zero exit throws with the message given.
const run = (cmd, args, cwd, msg) => { const r = spawnSync(cmd, args, { cwd, stdio: 'inherit' }); if (r.status !== 0) throw new Error(msg ?? `${cmd} ${args.join(' ')} failed`); };
// Config commands (install/build/check) are command lines: a shell runs them (npm.cmd needs one on Windows).
const sh = (line, cwd, what) => { console.log(`> ${line}`); const r = spawnSync(line, { cwd, stdio: 'inherit', shell: true }); if (r.status !== 0) throw new Error(`${what} failed: ${line}`); };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// The flags `wt` and `stream` each take: anything else is a typo, and a value flag needs its value.
const VALUE_FLAGS = ['repo', 'base', 'todo', 'max', 'maxTurns', 'budget', 'into', 'findings', 'next', 'pr', 'dir'];
const WT_FLAGS = ['repo', 'base', 'max', 'noBuild', 'noWait', 'rebased', 'force', 'into', 'findings', 'todo', 'next', 'pr', 'ready', 'quick', 'dir'];
const STREAM_FLAGS = ['repo', 'todo', 'maxTurns', 'budget', 'desk', 'dryRun'];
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

// The repo of a slug: --repo, else the repo whose worktree has that slug, else the only git repo.
function locate(c, slug, repoId) {
  if (!SLUG.test(slug ?? '')) throw new Error('slug must be lowercase letters, digits and dashes');
  const hits = worktreeList(c).filter((w) => w.slug === slug);
  const repo = repoId ? repoFor(c, repoId) : hits.length === 1 ? hits[0].repo : repoFor({ ...c, repos: gitRepos(c) });
  if (repo.kind !== 'git') throw new Error(`${repo.id} is a plain folder (kind "folder" in desk.config.json): no worktrees, work in ${repo.path} directly`);
  return repo;
}

// gh, always against the repo's GitHub name (the desk itself has no remote).
const gh = (repo, ...a) => execFileSync('gh', ['-R', repo.gh, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
// A PR body goes on stdin, never in argv, and no shell reads it.
const ghBody = (repo, body, ...a) => execFileSync('gh', ['-R', repo.gh, ...a, '--body-file', '-'], { input: body, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const ciRuns = (repo, sha) => JSON.parse(gh(repo, 'run', 'list', '--commit', sha, '--json', 'conclusion,status,databaseId'));
const ciConclusion = (repo, sha) => conclusion(ciRuns(repo, sha));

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

// --pr <repo>#<n>: the repo id and the PR number, or a refusal.
function prArg(f) {
  const m = /^(.+)#([1-9]\d*)$/.exec(f.pr);
  if (!m) throw new Error('--pr must be <repo>#<number>, e.g. app#12');
  if (f.repo || f.base) throw new Error('--pr names the repo and the base: drop --repo and --base');
  return { id: m[1], n: m[2], ref: f.pr };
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
  try {
    run('git', ['-C', repo.path, ...(pr ? ['-c', `core.hooksPath=${devNull}`] : []), 'worktree', 'add', '--no-track', dir, '-b', branch, from], undefined, 'git worktree add failed');
  } catch (e) {
    if (pr) { gitOk(repo.path, 'config', '--unset', mark); resetGitMemo(); }
    throw e;
  }
  refreshWorkspace(c); // the workspace leaves a PR tree out (sync.mjs)
  return { dir, branch, from };
}

async function wtNewPr(c, slug, f) {
  const pr = prArg(f);
  const repo = locate(c, slug, pr.id);
  if (!repo.gh || !hasOrigin(repo)) throw new Error(`--pr needs gh and an origin remote on ${repo.id}`);
  let view;
  const { dir, branch, from } = addWorktree(c, repo, slug, () => {
    view = JSON.parse(gh(repo, 'pr', 'view', pr.n, '--json', 'state,baseRefName,author,isCrossRepository,headRefOid'));
    if (view.state !== 'OPEN') throw new Error(`${pr.ref} is ${view.state}, not open; nothing was fetched`);
    // Lenses, the validator and changedFiles diff against origin/<defaultBranch>: another base would show the wrong diff.
    if (view.baseRefName !== repo.defaultBranch) throw new Error(`${pr.ref} targets ${view.baseRefName}, not ${repo.defaultBranch}; nothing was fetched`);
    // The pull ref, not `gh pr checkout`: no upstream on their branch, no remote for their fork.
    run('git', ['-C', repo.path, 'fetch', '-q', 'origin', `refs/pull/${pr.n}/head`], undefined, 'git fetch failed');
    // Another fetch in the repo can rewrite FETCH_HEAD, and the PR can move after the view: the warning names what was viewed.
    const head = git(repo.path, 'rev-parse', 'FETCH_HEAD');
    if (head !== view.headRefOid) throw new Error(`${pr.ref} head is ${view.headRefOid?.slice(0, 7)} but the fetch got ${head.slice(0, 7)} (the PR moved, or another fetch ran); run it again`);
    return head;
  }, pr.ref);
  const at = `${pr.ref} @${from.slice(0, 7)}`;
  post('claim', slug, `from pr ${at}`, repo.id);
  console.log(`Ready: ${dir} (branch ${branch} from pr ${at})`);
  console.warn(`warning: ${slug} holds ${view.author?.login ?? 'a deleted user'}'s PR ${at}${view.isCrossRepository ? ' (from a fork)' : ''}; nothing of it ran. Its install, build and check run their code on this machine: read the diff first`);
  return dir;
}

async function wtNew(c, slug, f) {
  const repo = locate(c, slug, f.repo);
  const remote = hasOrigin(repo);
  if (!f.force) {
    const waiting = readyBranches(c, read()).filter((w) => w.repo.merge !== 'review' && !prOf(w.repo, w.repo.branchPrefix + w.slug)), limit = resolveSettings(c).mergeWip.value;
    if (waiting.length >= limit) throw new Error(`${waiting.length} branches wait to merge (${waiting.map((w) => w.repo.branchPrefix + w.slug).join(', ')}): run desk wt merge --ready, or pass --force`);
  }
  if (repo.copy !== undefined && !Array.isArray(repo.copy)) throw new Error('copy must be an array of relative paths');
  for (const p of repo.copy ?? []) if (typeof p !== 'string' || isAbsolute(p) || p.split(/[\\/]/).includes('..') || resolve(repo.path, p) === resolve(repo.path)) throw new Error(`copy path must be relative and stay inside the repo: ${p}`);
  const { dir, branch, from: base } = addWorktree(c, repo, slug, () => {
    if (remote) run('git', ['-C', repo.path, 'fetch', '-q', 'origin'], undefined, 'git fetch failed');
    return f.base ?? baseRef(repo, remote);
  });
  syncCheckout(c, dir);
  post('claim', slug, `from ${base}`, repo.id); // never fails
  for (const p of repo.copy ?? []) // gitignored, machine-local files the worktree would lack
    if (existsSync(join(repo.path, p))) cpSync(join(repo.path, p), join(dir, p), { recursive: true });
    else console.log(`copy: ${p} not in ${repo.path}, skipped`);
  if (repo.install) sh(repo.install, dir, 'install');
  if (repo.build && !f.noBuild) sh(repo.build, dir, 'build');
  console.log(`Ready: ${dir} (branch ${branch} from ${base})`);
  return dir;
}

// A push git refused because the remote branch has commits this one lacks (after a rebase or amend).
// --rebased cannot force over commits this branch never had (--force-if-includes), so both messages give that way out.
const pushFailed = (stderr = '', rebased = false, branch) => {
  if (!/non-fast-forward|\[rejected\]|fetch first/.test(stderr)) return 'git push failed';
  const out = `if origin/${branch} holds commits this branch never had (an old branch of the same name), integrate them (git fetch origin && git rebase origin/${branch}) or, only if nobody else pushed to it, delete the remote branch (git push origin --delete ${branch}); --rebased will not overwrite them`;
  return rebased ? `git push failed: ${out}` : `git push failed: the remote branch has other commits. If you rebased or amended this branch, rerun with --rebased; ${out}`;
};

// Longest wait for all of a commit's runs together: a dead runner never finishes; a repo with slow CI can hit it too.
const CI_WATCH_MS = 30 * 60 * 1000;
// Longest wait for GitHub to register the first run after a push (it has been seen later than 60 s).
const CI_RUN_WAIT_MS = 5 * 60 * 1000;
// Watch each run until the shared deadline; a gh killed at the deadline leaves the run open, which finish then reports as running.
// `watch` resolves when gh exits, fails to start, or is killed by the `timeout` option.
const ghWatch = (cmd, args, opts) => new Promise((done) => spawn(cmd, args, opts).on('error', done).on('close', done));
export async function watchRuns(repo, ids, ms = CI_WATCH_MS, watch = ghWatch, now = Date.now) {
  const end = now() + ms;
  for (const id of ids) {
    const left = end - now();
    if (left <= 0) return;
    await watch('gh', ['-R', repo.gh, 'run', 'watch', String(id), '--exit-status', '--interval', '60'], { stdio: 'ignore', timeout: left });
  }
}

// A teammate's PR is reviewed, never pushed, merged or worked on unattended.
function notPr(slug, repo) {
  const pr = prOf(repo, repo.branchPrefix + slug);
  if (pr) throw new Error(`${slug} is ${pr}, a teammate's PR: not ours to push or merge. Review it, then desk wt discard ${slug}`);
}

// The slug's worktree, on its branch and clean, or the reason it is not.
function cleanWt(c, slug, f) {
  const repo = locate(c, slug, f.repo), dir = wtDir(c, repo, slug), branch = repo.branchPrefix + slug;
  notPr(slug, repo); // before every other test: finish and rebase refuse a PR worktree, clean or not
  if (!existsSync(dir)) throw new Error(`no worktree at ${dir}`);
  const on = git(dir, 'branch', '--show-current');
  if (on !== branch) throw new Error(`${dir} is on '${on || 'a detached HEAD'}', not ${branch}; check out ${branch} first`);
  if (git(dir, 'status', '--porcelain')) throw new Error(`uncommitted changes in ${dir}`);
  return { repo, dir, branch };
}

// A desk-owner command (check, prePush) run like desk check: past `limit` seconds, or when `signal` aborts, the process tree dies. Its output goes to
// <scratchDir>/<slug>-check.log or -prepush.log (kept after a pass; the next run overwrites it); throws `<name> failed: <line>`, the kept
// copy of a failed run's log and the output tail.
async function runConfigStep(name, line, dir, limit, slug, scratchDir, signal) {
  mkdirSync(scratchDir, { recursive: true });
  const word = name.toLowerCase(), log = join(scratchDir, `${slug}-${word}.log`);
  console.log(`> ${line}`);
  console.log(`${word} log: ${log}`);
  const r = await runStep(line, [], { cwd: dir, shell: true, signal }, limit * 1000, log);
  if (r.status !== 0) throw new Error(`${name} failed: ${line}\n${word} log: ${keepFailedLog(log, scratchDir, slug, word, dir)}\n${stepTail(name, r, limit)}`);
}
// A failed run's log copied to a name no later run overwrites: <slug>-<word>-failed-<sha7>-<ms>.log (wt check runs on uncommitted edits, so the sha is not enough).
function keepFailedLog(log, scratchDir, slug, word, dir) {
  const kept = join(scratchDir, `${slug}-${word}-failed-${headSha(dir).slice(0, 7)}-${Date.now()}.log`);
  try { copyFileSync(log, kept); return kept; } catch { return log; } // no log written (the command never started): the live path is all there is
}
// DESK_CHECK_TIMEOUT, else the config's checkTimeout, else 3600: a repo check can run 40 minutes under load.
const finishLimit = (c) => checkLimit(process.env.DESK_CHECK_TIMEOUT, c.checkTimeout ?? 3600);

// wt finish's check in a slot (lib/slots.mjs); `mode` is pickCheck's, 'quick' or 'full'.
const slotCheck = (c, slug, cmd, dir, limit, mode) => inCheckSlot(c, slug, dir, limit, (signal) => runConfigStep('check', cmd, dir, limit, slug, c.scratchDir, signal),
  { sha: headSha(dir), kind: mode, via: 'finish' });
const headSha = (dir) => { try { return git(dir, 'rev-parse', 'HEAD'); } catch { return ''; } };

// wt check: one command in a check slot, in the worktree or --dir, uncommitted changes and all; exits with the command's code.
// No board line, and no stopOlder: a later finish never stops it. Output in <scratchDir>/<slug>-wt-check.log (wt finish owns -check.log).
async function checkCmd(c, slug, f, words) {
  const repo = locate(c, slug, f.repo), dir = f.dir ? resolve(f.dir) : wtDir(c, repo, slug);
  if (!existsSync(dir)) throw new Error(`no worktree at ${dir}`);
  const [line, kind] = words.length ? [words.join(' '), 'cmd'] : f.quick && repo.quickCheck ? [repo.quickCheck, 'quick'] : [repo.check, 'full'];
  if (!line) throw new Error(`${repo.id} has no check in desk.config.json: pass the command after --`);
  const limit = finishLimit(c), log = join(c.scratchDir, `${slug}-wt-check.log`);
  mkdirSync(c.scratchDir, { recursive: true });
  const r = await inCheckSlot(c, slug, dir, limit, (signal) => {
    console.log(`> ${line}`);
    console.log(`check log: ${log}`);
    return runStep(line, [], { cwd: dir, shell: true, signal }, limit * 1000, log);
  }, { sha: headSha(dir), kind, via: 'check' });
  if (r.status !== 0) console.error(`check failed: ${line}\ncheck log: ${keepFailedLog(log, c.scratchDir, slug, 'check', dir)}\n${stepTail('check', r, limit)}`);
  process.exitCode = r.status ?? 1;
}
// The local check wt finish runs, by the repo's finishCheck: quickCheck under `quick`, and under `first-full` once the slug has a
// full `check <sha> passed` line (`passed (full)`, or a bare one from an older kit; a `(quick)` line is no full pass). No quickCheck set: check.
// `mode` is 'quick' or 'full'; `tag` ends the board line.
function pickCheck(repo, slug) {
  const mine = read().filter((l) => l.slug === slug); // a reused slug starts over after its newest `merged` line
  const fullDone = mine.slice(mine.findLastIndex((l) => l.kind === 'merged') + 1).some((l) => l.kind === 'check' && /^[0-9a-f]{7,40} passed(?: \(full\))?$/.test(l.text ?? ''));
  const quick = repo.quickCheck && (repo.finishCheck === 'quick' || (repo.finishCheck === 'first-full' && fullDone));
  const mode = quick ? 'quick' : 'full';
  return { cmd: quick ? repo.quickCheck : repo.check, mode, tag: ` (${mode})` };
}

// Push first, then the repo check while CI runs on the pushed head. Returns { ci } (undefined when not waited for).
async function finish(c, slug, f) {
  const { repo, dir, branch } = cleanWt(c, slug, f), limit = finishLimit(c), { cmd, mode, tag } = pickCheck(repo, slug);
  diffGuard(dir, repo);
  stopOlder(dir, slug);
  if (!hasOrigin(repo)) {
    if (repo.check) await slotCheck(c, slug, cmd, dir, limit, mode);
    console.log(`Checked ${branch}. No origin remote: nothing to push, no CI.`);
    return {};
  }
  if (repo.prePush) { // the desk owner's command, like check; the same runner as desk check, so a hung script is killed
    await runConfigStep('prePush', repo.prePush, dir, limit, slug, c.scratchDir);
    console.log('prePush ok');
  }
  const push = spawnSync('git', ['-C', dir, 'push', ...(f.rebased ? ['--force-with-lease', '--force-if-includes'] : []) /* includes: a bare lease always passes after a fetch */, '-u', 'origin', branch], { stdio: ['inherit', 'inherit', 'pipe'], encoding: 'utf8' });
  process.stderr.write(push.stderr ?? '');
  if (push.status !== 0) throw new Error(pushFailed(push.stderr, f.rebased, branch));
  const sha = git(dir, 'rev-parse', 'HEAD');
  const skip = repo.check && f.skipCheck; // a clean carried rebase: CI decides; the line is none of running|passed|failed, so the merge gate counts no check
  if (skip) post('check', slug, `${sha.slice(0, 7)} skipped: clean rebase of ${f.skipCheck}`, repo.id);
  else if (repo.check) post('check', slug, `${sha.slice(0, 7)} running${tag}`, repo.id); // the branch is on origin before its check ends: wt merge refuses this head until passed
  const checking = repo.check && !skip && slotCheck(c, slug, cmd, dir, limit, mode).then(() => null, (e) => e); // runs beside the CI wait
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
    post('check', slug, `${sha.slice(0, 7)} ${failed ? 'failed' : 'passed'}${tag}`, repo.id);
    if (failed) throw new Error(`${failed.message}${ciErr ? `\nCI wait failed too: ${ciErr.message}` : ''}`);
  }
  if (ciErr) throw ciErr;
  return { ci };
}

// Find the head's runs, watch them for at most `ms`, print the result and the log/watch commands of the runs that did not pass.
// `total` caps run lookup plus watch together (wt ci --max); finish leaves it open.
// Throws when no run shows up; returns the conclusion ('success', a failure kind, or 'running' at the bound). Posts nothing.
async function ciWait(repo, branch, sha, ms, total = Infinity) {
  const t0 = Date.now(), runWait = Math.min(CI_RUN_WAIT_MS, total), end = t0 + runWait;
  let ids = [], ghErr; // a failed gh call here is a blip: no run yet, keep polling
  while (!ids.length && Date.now() < end) {
    try { ids = ciRuns(repo, sha).map((r) => r.databaseId); ghErr = undefined; } catch (e) { if (e.code === 'ENOENT') throw e; ghErr = e; } // no gh at all is not a blip
    if (!ids.length) await sleep(3000); // usually seconds after the push
  }
  if (!ids.length) throw new Error(ghErr ? `no CI run found for ${sha}; gh failed: ${(ghErr.stderr || ghErr.message).trim()}` : `no CI run found for ${sha} after ${runWait / 60000} minutes`);
  const left = Math.max(0, Math.min(ms, total - (Date.now() - t0)));
  console.log(`Waiting for CI (up to ${Math.round(left / 6000) / 10} minutes)...`);
  await watchRuns(repo, ids, left);
  let runs;
  for (let i = 1; !runs; i++) { // the one read of the result: a failed gh call is a blip here too
    try { runs = ciRuns(repo, sha); } catch (e) {
      if (e.code === 'ENOENT') throw e;
      if (i === 3) throw new Error(`CI finished watching but its result for ${sha} is unknown; gh failed: ${(e.stderr || e.message).trim()}`);
      await sleep(3000);
    }
  }
  const ci = conclusion(runs);
  console.log(`CI for ${branch} (${sha}): ${ci} (${runs.length} run${runs.length === 1 ? '' : 's'})`);
  if (ci === 'running') console.log('Stopped waiting with CI still running; check that the runner is up.');
  for (const r of ci === 'success' ? [] : runs.filter((x) => !PASS.includes(x.conclusion))) {
    console.log(r.status === 'completed' ? `Failed logs: gh run view -R ${repo.gh} ${r.databaseId} --log-failed` : `Still running: gh run watch -R ${repo.gh} ${r.databaseId}`);
  }
  return ci;
}

// wt ci: the wait finish does after its push, on the worktree's head, for at most --max minutes. Exit 0 green, 1 red or no run, 2 still running.
// The board line only for a final result, so a lead that waits again does not repeat itself.
async function ciCmd(c, slug, f) {
  const max = f.max === undefined ? CI_WATCH_MS / 60000 : Number(f.max);
  if (!(max > 0)) throw new Error('--max must be a positive number of minutes');
  const repo = locate(c, slug, f.repo), dir = wtDir(c, repo, slug), branch = repo.branchPrefix + slug;
  if (!existsSync(dir)) throw new Error(`no worktree at ${dir}`);
  if (!repo.gh) throw new Error(`${repo.id} has no gh value in desk.config.json: no CI to wait for`);
  const sha = git(dir, 'rev-parse', 'HEAD'), ci = await ciWait(repo, branch, sha, max * 60000, max * 60000);
  if (ci !== 'running') post('ci', slug, `${sha.slice(0, 7)} ${ci}`, repo.id);
  process.exitCode = ci === 'success' ? 0 : ci === 'running' ? 2 : 1;
}

// wt drift: exit 1 when a net-removed token is still in a searched doc (grep's convention); not part of finish or merge.
function driftCmd(c, slug, f) {
  const repo = locate(c, slug, f.repo), dir = wtDir(c, repo, slug);
  if (!existsSync(dir)) throw new Error(`no worktree at ${dir}`);
  process.exitCode = drift(dir, repo) ? 1 : 0;
}

// The newest running|passed|failed check line for a head, or undefined (`skipped:` lines match nothing).
const checkLine = (lines, slug, sha) => lines.filter((l) => l.kind === 'check' && l.slug === slug).map((l) => /^([0-9a-f]{7,40}) (running|passed|failed)(?: \((?:quick|full)\))?$/.exec(l.text ?? '')).filter((m) => m && sha.startsWith(m[1])).at(-1);

// A range-diff line pairing two commits whose patches are equal: `1:  abc1234 = 1:  def5678 subject`.
const SAME = /^\s*\d+:\s+[0-9a-f]+\s+=\s+\d+:\s+[0-9a-f]+(\s|$)/;
// A pair whose patches differ (`!`), with both shas.
const CHANGED = /^\s*\d+:\s+([0-9a-f]+)\s+!\s+\d+:\s+([0-9a-f]+)(\s|$)/;
// A commit's own lines: its -U0 patch without the `index` and `@@` lines (they hold blob ids and line numbers).
// null when it cannot be compared: not exactly one parent, binary content, or any git error (output too big included).
function ownLines(dir, sha) {
  try {
    if (git(dir, 'rev-list', '--parents', '-n', '1', sha).split(' ').length !== 2) return null;
    const out = execFileSync('git', ['-C', dir, 'diff-tree', '-r', '-p', '-U0', '--no-color', '--no-commit-id', sha], { encoding: 'latin1', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).split('\n');
    if (out.some((l) => l.startsWith('Binary files ') || l.startsWith('GIT binary patch'))) return null;
    return out.filter((l) => !l.startsWith('index ')).map((l) => l.replace(/^@@ [^@]*@@/, '@@')).join('\n'); // the ranges move with the context; the function name after them stays
  } catch { return null; }
}
// A `!` pair whose commits' own lines are byte-equal: only the context around the hunks changed.
const contextOnly = (dir, l) => { const m = CHANGED.exec(l), a = m && ownLines(dir, m[1]); return a != null && a === ownLines(dir, m[2]); };
// Post the reviewed commit's MERGE for the new head after a clean rebase, or return null. The board is read fresh, so a
// blocker posted during the check or CI wait stops it. The text holds no old free text: an `overrides:` would
// change what headBlock clears, and `@<sha> by x` would count a review that did not happen (verdictStats).
const CARRIED = /^MERGE @[0-9a-f]{7} carried from @[0-9a-f]{7}, verdict of ([\w.?-]{1,40})(?: \(([\w.-]+(?:\/\w+)?)\))?; clean rebase, (?:every patch equal|context changed)$/;
const carryBlocked = (lines, slug, reviewed, old) => mergeOk(lines, slug, reviewed) || (old !== reviewed && headBlock(lines, slug, old));
function carry(repo, slug, reviewed, head, old, allSame) {
  const lines = read();
  if (carryBlocked(lines, slug, reviewed, old)) return null;
  const v = lastVerdict(lines, slug);
  // A carried line names the original reviewer; read it back with one anchored pattern. No `:` follows `from`,
  // so a `from` of `overrides` cannot form `overrides:` (headBlock).
  const prior = CARRIED.exec(v.text);
  const from = prior ? prior[1] : /^[\w.-]{1,40}$/.test(v.from ?? '') ? v.from : '?', by = prior ? prior[2] : BY.exec(v.text)?.[1];
  const text = clean(`MERGE @${head.slice(0, 7)} carried from @${reviewed.slice(0, 7)}, verdict of ${from}${by ? ` (${by})` : ''}; clean rebase, ${allSame ? 'every patch equal' : 'context changed'}`, 120);
  post('verdict', slug, text, repo.id);
  return text;
}

// Rebase on the repo's default branch, push like `finish --rebased` (check, CI wait), then say whether the
// patches changed since the reviewed commit. Posts a verdict only to carry the reviewed commit's MERGE (carry): every
// pair `=`, or a `!` pair whose own lines are equal (contextOnly). Only an all-`=` rebase may skip the check.
async function rebase(c, slug, f) {
  const { repo, dir, branch } = cleanWt(c, slug, f), old = git(dir, 'rev-parse', 'HEAD'), base = baseRef(repo);
  if (hasOrigin(repo)) run('git', ['-C', dir, 'fetch', 'origin'], undefined, 'git fetch failed');
  const r = spawnSync('git', ['-C', dir, 'rebase', base], { encoding: 'utf8' });
  if (r.status !== 0) {
    spawnSync('git', ['-C', dir, 'rebase', '--abort']); // fails harmlessly when the rebase never started (a held lock)
    const out = (r.stdout + r.stderr).trim(), lock = /Unable to create '([^']+\.lock)': File exists/.exec(out)?.[1];
    let back = false;
    try { back = git(dir, 'rev-parse', 'HEAD') === old && git(dir, 'branch', '--show-current') === branch; } catch { /* not back */ }
    const where = back ? `${dir} is back at ${old.slice(0, 7)}` : `${dir} is NOT back at ${old.slice(0, 7)} (maybe mid-rebase; check git status)`;
    throw new Error(`${out}\n${lock
      ? `rebase of ${branch} on ${base} ${back ? 'did not run' : 'stopped'}: git could not take the lock ${lock} (another git process holds it; ${where}). Rerun desk wt rebase ${slug} once it is gone; if it stays, a crashed git left it: remove it.`
      : `rebase of ${branch} on ${base} conflicts; aborted, ${where}. Rebase by hand (git rebase ${base}), then desk wt rebase ${slug}`}`);
  }
  const head = git(dir, 'rev-parse', 'HEAD');
  console.log(`Rebased ${branch} on ${base}: ${old.slice(0, 7)} -> ${head.slice(0, 7)}`);
  const pushed = !hasOrigin(repo) || (gitOk(dir, 'rev-parse', '--verify', '-q', `origin/${branch}`) && git(dir, 'rev-parse', `origin/${branch}`) === head);
  const vm = lastVerdict(read(), slug)?.text.match(/^\s*(.*?)\s*@([0-9a-f]{7,40})\b/), v = vm?.[2];
  const known = v && gitOk(dir, 'cat-file', '-e', `${v}^{commit}`), reviewed = known ? git(dir, 'rev-parse', '--verify', `${v}^{commit}`) : old; // full sha: a blocker posted with 40 chars must still match (headBlock)
  // A MERGE on an older commit still needs carrying: a pushed head whose check failed gets its retry here.
  if (head === old && pushed && (vm?.[1] !== 'MERGE' || reviewed === head || gitOk(dir, 'merge-base', '--is-ancestor', reviewed, head))) { console.log('Already up to date: nothing to push.'); return; }
  // The comparison runs before finish: a clean carried rebase (every patch equal, a carriable MERGE, old head not failed or running) skips the check and lets CI decide.
  let out = null, merges = null, note;
  try {
    if (gitOk(dir, 'merge-base', '--is-ancestor', reviewed, head)) { // an empty first range makes range-diff exit 129
      const n = git(dir, 'rev-list', '--count', `${reviewed}..${head}`);
      note = `Reviewed commit unchanged, with ${n} commit${n === '1' ? '' : 's'} on top: no range-diff.`;
    } else {
      const mb = git(dir, 'merge-base', reviewed, head);
      out = git(dir, 'range-diff', '--no-color', '--no-patch', `${mb}..${reviewed}`, `${base}..${head}`);
      merges = git(dir, 'rev-list', '--merges', '--count', `${mb}..${reviewed}`); // range-diff skips merges and rebase drops them
    }
  } catch (e) { note = `range-diff failed: ${String(e.stderr || e.message).trim().split('\n')[0]}`; } // no return: the push and check still run
  const pairs = (out ?? '').split(/\r?\n/).filter((l) => l.trim());
  const ctx = new Set(pairs.filter((l) => contextOnly(dir, l)).map((l) => l.trim()));
  const comparable = known && merges === '0' && pairs.length > 0;
  const allSame = comparable && pairs.every((l) => SAME.test(l));
  const carriable = comparable && pairs.every((l) => SAME.test(l) || ctx.has(l.trim()));
  const lines = read();
  const skipOk = allSame && hasOrigin(repo) && repo.gh && !carryBlocked(lines, slug, reviewed, old) && [undefined, 'passed'].includes(checkLine(lines, slug, old)?.[2]);
  let finished = false; // a passing check and CI not known red; running may carry, wt merge checks CI again
  try { const { ci } = await finish(c, slug, { ...f, rebased: true, skipCheck: skipOk ? old.slice(0, 7) : undefined }); finished = [undefined, 'success', 'running'].includes(ci); }
  finally { // the report is worth having even when the check or CI failed
    console.log(known ? `Reviewed commit (newest board verdict ${vm[1] || 'without a word'}): ${reviewed.slice(0, 7)}` : `No usable board verdict${v ? ` (${v} is not in this repo)` : ''}; compared with the head before the rebase: ${old.slice(0, 7)}`);
    if (note) console.log(note);
    const diff = (out ?? '').split('\n').filter((l) => /^\s*(-|\d+):\s+\S+\s+[=!<>]\s+(-|\d+):/.test(l)).map((l) => l.trim()).filter((l) => !/^(-|\d+):\s+\S+\s+=\s/.test(l) && !ctx.has(l));
    if (out !== null) console.log(diff.length ? `Patches differ from the reviewed commit:\n  ${diff.join('\n  ')}` : "Only context changed: every patch's own lines are the same as in the reviewed commit.");
    // The MERGE sits on the reviewed commit (the range-diff base), not on the old head: an earlier rebase whose check failed left a moved head.
    const carried = finished && carriable ? carry(repo, slug, reviewed, head, old, allSame) : null;
    console.log(`Old head ${old}\nNew head ${head}\n${carried ? `Carried MERGE to the new head: ${carried}` : `No verdict posted: wt merge still needs \`MERGE @${head} by <model>/<effort>\`.`}`);
  }
}

// The gates every merge passes: pushed, no failed check, CI green, a board verdict for exactly this head.
function mergeGates(repo, slug, branch, sha, remote) {
  if (remote && (!gitOk(repo.path, 'rev-parse', '--verify', '-q', `origin/${branch}`) || git(repo.path, 'rev-parse', `origin/${branch}`) !== sha))
    throw new Error(`${branch} has unpushed commits; run desk wt finish ${slug} first`);
  // finish pushes before its check ends, so a pushed head may be unchecked or have failed; a later `passed` on the same head clears it. No line: pushed by an older kit.
  const lines = read();
  const check = checkLine(lines, slug, sha);
  if (check?.[2] === 'failed') throw new Error(`check on ${branch} (${sha.slice(0, 7)}) failed; fix it and desk wt finish ${slug}`);
  if (check?.[2] === 'running') throw new Error(`check on ${branch} (${sha.slice(0, 7)}) is still running; wait for desk wt finish ${slug}, or re-run it if it died`);
  if (repo.gh) { const ci = ciConclusion(repo, sha); if (ci !== 'success') throw new Error(`CI on ${branch} (${sha}) is '${ci}', not success`); }
  else console.log(`No gh repo in desk.config.json for ${repo.id}: CI gate skipped.`);
  // The review gate: the newest board verdict must be MERGE for exactly this head.
  const why = mergeOk(lines, slug, sha);
  // A blocker on the head names its own way out (a new commit, or an override); a plain MERGE would not clear it.
  if (why) throw new Error(`merge blocked: ${why}${headBlock(lines, slug, sha) ? '' : `; after a clean review: desk board post verdict ${slug} "MERGE @${sha} by <model>/<effort>"`}`);
}

const FINDINGS_MAX = 60000;
// A fence longer than the longest backtick run in the text, so nothing inside can close it.
const fenced = (text) => { const tick = '`'.repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((r) => r.length + 1))); return `${tick}\n${text.trimEnd()}\n${tick}`; };

// The whole PR body: a person reads it on a server the desk does not own, so no board text but the sha,
// nothing live in the findings, and a secret is refused rather than masked.
export function prBody(sha, findings, commits) {
  if (findings.length > FINDINGS_MAX) throw new Error(`findings are ${findings.length} characters, over the ${FINDINGS_MAX} limit; nothing was sent`);
  const body = `Reviewed: MERGE @${sha}\n\n## Findings\n\n${fenced(findings)}\n\n## Commits\n\n${fenced(commits)}\n`;
  if (hasSecret(body)) throw new Error('the findings or a commit subject hold something shaped like a secret; remove it. Nothing was sent');
  return body;
}

// `gh pr list` answers [] with exit 0 for no PR, so any failure is a real one: stop, never go on without it.
function prsFor(repo, branch) {
  try { return JSON.parse(gh(repo, 'pr', 'list', '--head', branch, '--state', 'all', '--json', 'number,state,headRefOid,url,isCrossRepository')).filter((p) => !p.isCrossRepository); } // --head matches the branch name only: a fork's PR from the same name is not ours
  catch (e) { throw new Error(`${e.code === 'ENOENT' ? 'gh is not installed' : `gh pr list failed: ${String(e.stderr ?? e.message).trim()}`}; nothing was merged`); }
}

// When the desk is the top level of its own git repository, commit its state files (and board.jsonl if tracked) as `<slug> <word>`.
// Only those paths: `--only` leaves other staged files staged. Never fails the caller: the work is already closed.
function commitDeskState(c, slug, word) {
  const q = (...a) => spawnSync('git', ['-C', c.home, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const top = q('rev-parse', '--show-toplevel');
  if (top.status !== 0 || samePath(top.stdout.trim()) !== samePath(c.home)) return;
  const tracked = q('ls-files', '--', 'board.jsonl').stdout.trim() !== '';
  const listed = q('status', '--porcelain', '--', 'todo.jsonl', 'decisions.jsonl', ...(tracked ? ['board.jsonl'] : []));
  const paths = listed.stdout.split('\n').filter(Boolean).map((l) => l.slice(3));
  if (!paths.length) return;
  const steps = [['add', '--', ...paths], ['diff', '--cached', '--quiet', 'HEAD', '--', ...paths], ['commit', '-q', '--only', '-m', `${slug} ${word}`, '--', ...paths]];
  for (const [i, a] of steps.entries()) {
    const r = q(...a);
    if (i === 1 && r.status === 0) return; // a concurrent merge already committed these
    if (i === 1 ? r.status > 1 : r.status !== 0) return void console.warn(`warning: desk state not committed: ${(r.stderr || r.stdout || r.error?.message || '').split('\n')[0]}; commit ${paths.join(' ')} by hand`);
  }
}

// The close after the merge happened elsewhere: the local branch may share no commits with its base, hence merged.
function closeMerged(c, repo, slug, f, text, note) {
  post('merged', slug, text, repo.id);
  doneSlug(slug, note); // todos started with --slug close on merge
  remove(c, slug, { ...f, repo: repo.id, afterMerge: true, merged: true });
  commitDeskState(c, slug, 'merged');
}

// merge: "review": the desk opens the PR and a person merges it on the server. Returning here is what
// keeps this path off the fast-forward and push below.
function mergeReview(c, repo, slug, f) {
  const main = repo.defaultBranch, branch = repo.branchPrefix + slug, remote = hasOrigin(repo);
  if (!repo.gh || !remote) throw new Error(`merge: review needs gh and origin on ${repo.id}; nothing was merged`);
  run('git', ['-C', repo.path, 'fetch', '-q', 'origin'], undefined, 'git fetch failed; nothing was merged');
  const sha = git(repo.path, 'rev-parse', `refs/heads/${branch}`);
  const prs = prsFor(repo, branch);
  const pr = prs.find((p) => p.state === 'OPEN') ?? prs.toSorted((a, b) => b.number - a.number)[0];
  // A failed fetch counts as no proof: FETCH_HEAD would still be the previous fetch's.
  const holdsHead = pr?.state === 'MERGED' && gitOk(repo.path, 'fetch', '-q', 'origin', `pull/${pr.number}/head`) && gitOk(repo.path, 'merge-base', '--is-ancestor', sha, 'FETCH_HEAD');
  if (holdsHead) return closeMerged(c, repo, slug, f, `PR #${pr.number}`);
  if (pr?.state === 'CLOSED' && pr.headRefOid === sha) throw new Error(`PR #${pr.number} was closed unmerged at this head; add commits and get a new verdict, or desk wt discard ${slug}`);
  if (pr?.state === 'OPEN' && !f.findings) { console.log(`PR #${pr.number} is ${pr.state}: ${pr.url}`); return; }
  mergeGates(repo, slug, branch, sha, remote);
  if (!f.findings) throw new Error(`no open PR for ${branch}: pass --findings <file> with the review's findings; nothing was created`);
  let findings;
  try { findings = readFileSync(f.findings, 'utf8'); } catch (e) { throw new Error(`cannot read ${f.findings}: ${e.message}; nothing was sent`); }
  const body = prBody(sha, findings, git(repo.path, 'log', '--oneline', '--no-decorate', `origin/${main}..${sha}`));
  const title = git(repo.path, 'log', '--reverse', '--format=%s', `origin/${main}..${sha}`).split('\n')[0] || slug;
  if (pr?.state === 'OPEN') {
    ghBody(repo, body, 'pr', 'edit', String(pr.number));
    post('note', slug, `PR #${pr.number} updated @${sha.slice(0, 7)}`, repo.id);
    console.log(pr.url);
    return;
  }
  const url = ghBody(repo, body, 'pr', 'create', '--base', main, '--head', branch, '--title', title).trim();
  post('note', slug, `PR #${/\/pull\/(\d+)/.exec(url)?.[1] ?? '?'} opened @${sha.slice(0, 7)}`, repo.id);
  console.log(url);
}

// Merge one worktree's branch into another's, on any policy: the target's own wt merge gates the combined head.
function mergeInto(c, repo, slug, f) {
  if (f.findings) throw new Error('--findings goes with a PR, not with --into');
  if (!SLUG.test(f.into) || f.into === slug) throw new Error('--into needs the slug of another worktree');
  const source = wtDir(c, repo, slug), target = wtDir(c, repo, f.into), branch = repo.branchPrefix + slug, into = repo.branchPrefix + f.into;
  if (!existsSync(source)) throw new Error(`no worktree at ${source}`);
  if (!existsSync(target) || !registered(repo, target)) throw new Error(`no worktree of ${repo.id} at ${target}; --into needs both in the same repo`);
  notInside(source);
  for (const dir of [source, target]) if (git(dir, 'status', '--porcelain')) throw new Error(`${dir} has uncommitted changes`);
  if (git(target, 'branch', '--show-current') !== into) throw new Error(`${target} must be on ${into}`);
  const holder = openClaims(read()).find((x) => (x.slug === slug || x.slug === f.into) && x.from !== me());
  if (holder && !f.force) throw new Error(`${holder.slug} is claimed by session ${holder.from}; ask it, or pass --force`);
  // Already an ancestor: a person resolved the merge by hand, or a re-run after a failed close.
  if (!gitOk(repo.path, 'merge-base', '--is-ancestor', branch, into)) {
    const r = spawnSync('git', ['-C', target, 'merge', '--no-edit', branch], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status !== 0) {
      const files = git(target, 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
      // No MERGE_HEAD: git refused before starting (an untracked file in the way), so nothing to undo.
      if (gitOk(target, 'rev-parse', '-q', '--verify', 'MERGE_HEAD')) git(target, 'merge', '--abort');
      throw new Error(`${branch} does not merge into ${into}${files.length ? `: conflict in ${files.join(', ')}` : `: ${r.stderr.trim()}`}; both are as they were. Merge by hand in ${target}, then re-run`);
    }
  }
  closeMerged(c, repo, slug, f, `into ${into}`, `merged into ${into} (${slug})`);
}

// The other open worktrees that changed a file this one changed. A failure counts as none: it never blocks a merge.
function overlapping(slug) {
  try {
    return overlaps(changedMap()).map((l) => /^(\S+) \+ (\S+): /.exec(l)).filter((m) => m && (m[1] === slug || m[2] === slug)).map((m) => (m[1] === slug ? m[2] : m[1]));
  } catch { return []; }
}

function merge(c, slug, f) {
  const repo = locate(c, slug, f.repo), main = repo.defaultBranch, branch = repo.branchPrefix + slug;
  notPr(slug, repo);
  if (f.into) { notPr(f.into, repo); return mergeInto(c, repo, slug, f); }
  if (!existsSync(wtDir(c, repo, slug))) throw new Error(`no worktree at ${wtDir(c, repo, slug)}`);
  notInside(wtDir(c, repo, slug));
  if (repo.merge === 'review') return mergeReview(c, repo, slug, f);
  const remote = hasOrigin(repo);
  if (remote) run('git', ['-C', repo.path, 'fetch', '-q', 'origin'], undefined, 'git fetch failed');
  const sha = git(repo.path, 'rev-parse', `refs/heads/${branch}`); // the one sha every gate checks and the merge takes
  mergeGates(repo, slug, branch, sha, remote);
  if (git(repo.path, 'branch', '--show-current') !== main || git(repo.path, 'status', '--porcelain')) throw new Error(`main checkout ${repo.path} must be on ${main} and clean`);
  if (remote) run('git', ['-C', repo.path, 'merge', '-q', '--ff-only', `origin/${main}`], undefined, `main checkout cannot fast-forward to origin/${main}`);
  const others = overlapping(slug); // before the push: afterwards this branch's diff against the base is empty
  const notFf = `${branch} is not a fast-forward of ${main}; run desk wt rebase ${slug} (rebases on ${baseRef(repo, remote)}, pushes, waits for CI), then get a new review`;
  if (remote) {
    // Push first: a failed push leaves the default branch no further than origin. A sha origin already holds skips check and push, so a rerun after a failed local step closes the work even once origin moved on.
    if (!gitOk(repo.path, 'merge-base', '--is-ancestor', sha, `origin/${main}`)) {
      if (!gitOk(repo.path, 'merge-base', '--is-ancestor', main, sha)) throw new Error(notFf);
      run('git', ['-C', repo.path, 'push', 'origin', `${sha}:refs/heads/${main}`], undefined, `git push origin ${main} failed; the default branch was not moved past origin/${main} and the merge did not happen, so re-run desk wt merge ${slug} (run desk wt rebase ${slug} first if origin/${main} moved)`);
    }
  }
  run('git', ['-C', repo.path, 'merge', '--ff-only', sha], undefined, remote
    ? `${branch} is pushed to origin/${main} but the main checkout cannot fast-forward to it; re-run desk wt merge ${slug} (it catches up and closes the work), or fix ${repo.path} by hand`
    : notFf);
  post('merged', slug, `${main}=${sha.slice(0, 7)}; ${others.length ? `rebase before your own merge: overlaps ${others.join(', ')}` : 'no open branch overlaps'}`, repo.id);
  doneSlug(slug); // todos started with --slug close on merge
  remove(c, slug, { ...f, repo: repo.id, afterMerge: true });
  commitDeskState(c, slug, 'merged');
}

// Whether git still lists dir as a worktree of repo (paths compared resolved, with / and, on Windows, in lower case).
export const samePath = (p) => { try { p = realpathSync.native(p); } catch {} p = p.replace(/\\/g, '/'); return process.platform === 'win32' ? p.toLowerCase() : p; };
const registered = (repo, dir) => git(repo.path, 'worktree', 'list', '--porcelain').split(/\r?\n/)
  .some((l) => l.startsWith('worktree ') && samePath(l.slice(9)) === samePath(dir));

// A shell standing in the worktree locks the folder (Windows): refuse before anything changes.
const notInside = (dir) => { const d = samePath(dir), p = samePath(process.cwd()); if (p === d || p.startsWith(d + '/')) throw new Error(`cd out of ${dir} first`); };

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

function remove(c, slug, f) {
  const repo = locate(c, slug, f.repo), dir = wtDir(c, repo, slug), branch = repo.branchPrefix + slug;
  if (!existsSync(dir)) throw new Error(`no worktree at ${dir}`);
  notInside(dir);
  const remote = hasOrigin(repo), into = baseRef(repo, remote);
  // merged: a PR or --into already proved the commits landed, and a squash or a target branch never makes them ancestors of the base.
  const del = f.merged ? '-D' : '-d';
  if (remote && !f.merged) run('git', ['-C', repo.path, 'fetch', '-q', 'origin'], undefined, 'git fetch failed');
  if (!f.merged && !gitOk(repo.path, 'merge-base', '--is-ancestor', branch, into)) throw new Error(`${branch} is not in ${into} yet; merge it first${repo.merge === 'review' ? `. If its PR was merged on the server, close it with desk wt merge ${slug}` : ''}`);
  // git's reason (modified/untracked files, locked) reaches the terminal; stdin ignored so Git for Windows does not ask "try again? (y/n)".
  if (spawnSync('git', ['-C', repo.path, 'worktree', 'remove', dir], { stdio: ['ignore', 'inherit', 'inherit'] }).status !== 0) {
    gitOk(repo.path, 'worktree', 'prune');
    // Still registered: git refused before deleting anything, so the work and the claim stay.
    if (registered(repo, dir)) throw new Error(f.merged
      ? `git worktree remove failed; the merge is done: fix what git reports, then desk wt merge ${slug}${f.into ? ` --into ${f.into}` : ''}`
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

function discard(c, slug, f) {
  const repo = locate(c, slug, f.repo), dir = wtDir(c, repo, slug), branch = repo.branchPrefix + slug;
  if (!existsSync(dir)) throw new Error(`no worktree at ${dir}`);
  const holder = openClaims(read()).find((x) => x.slug === slug && x.from !== me());
  if (holder && !f.force) throw new Error(`${slug} is claimed by session ${holder.from}; discarding throws away its work. Ask it, or pass --force`);
  notInside(dir);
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
  const repo = locate(c, slug, f.repo), dir = wtDir(c, repo, slug), branch = repo.branchPrefix + slug;
  if (!existsSync(dir)) throw new Error(`no worktree at ${dir}`);
  const holder = openClaims(read()).find((x) => x.slug === slug && x.from !== me());
  if (holder) throw new Error(`${slug} is claimed by session ${holder.from}; only the holder hands it off`);
  const t = todos(), x = f.todo ? t.get(f.todo) : [...t.values()].find((y) => y.slug === slug && y.status === 'active');
  if (!x) throw new Error(f.todo ? `no todo ${f.todo}` : `no active todo for ${slug}: pass --todo T-n`);
  const head = git(dir, 'rev-parse', 'HEAD'), dirty = git(dir, 'status', '--porcelain') !== '';
  const review = prOf(repo, branch);
  const pushed = !hasOrigin(repo) || (gitOk(dir, 'rev-parse', '--verify', '-q', `origin/${branch}`) && git(dir, 'rev-parse', `origin/${branch}`) === head);
  let ci = review ? '-' : 'no CI';
  if (repo.gh && !review) try { ci = ciConclusion(repo, head) || 'none'; } catch { ci = 'unknown'; }
  const v = lastVerdict(read(), slug)?.text.replace(/( @\S+) by \S+/, '$1');
  const state = `head ${head.slice(0, 7)}, ${dirty ? 'uncommitted changes' : 'clean'}, ${review ? `review ${review}` : pushed ? 'pushed' : 'not pushed'}, CI ${ci}, verdict ${v ?? 'none'}`;
  writeTodo(x.id, { state, next: clean(f.next) });
  post('release', slug, 'handed off', repo.id);
  console.log(`${x.id} state: ${state}\n${x.id} next: ${clean(f.next)}\nReleased ${slug}`);
}

// wt merge --ready: every worktree whose newest verdict is MERGE, oldest verdict first, each rebased (waits for CI) then merged by the
// unchanged rebase() and merge(); a branch that fails a step is skipped with its reason and the train goes on.
const readyBranches = (c, board) => worktreeList(c).flatMap((w) => {
  const v = lastVerdict(board, w.slug);
  return /^MERGE @/.test(v?.text ?? '') ? [{ ...w, ts: v.ts }] : [];
}).sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));

async function mergeReady(c, f) {
  const done = [], skipped = [];
  const ready = readyBranches(c, read()).filter((w) => !f.repo || w.repo.id === f.repo);
  for (const { slug, repo } of ready) {
    const holder = openClaims(read()).find((x) => x.slug === slug && x.from !== me()); // fresh: a claim posted during an earlier branch's CI wait counts
    const why = repo.merge === 'review' ? `${repo.id} merges by review` : holder ? `claimed by session ${holder.from}` : '';
    if (why) { skipped.push(`${slug} (${why})`); continue; }
    try {
      await rebase(c, slug, { repo: repo.id }); // a red CI is refused by merge()'s own gate
      merge(c, slug, { repo: repo.id });
      done.push(slug);
    } catch (e) { skipped.push(`${slug} (${e.message.split('\n')[0]})`); }
  }
  console.log(`merged: ${done.join(', ') || '-'}; skipped: ${skipped.join(', ') || '-'}`);
  process.exitCode = skipped.length ? 1 : 0;
}

export async function wt([sub, slug, ...argv]) {
  if (slug?.startsWith('--')) { argv.unshift(slug); slug = undefined; }
  const dash = argv.indexOf('--'), words = dash < 0 ? [] : argv.splice(dash).slice(1); // wt check's command, never flags
  if (dash >= 0 && sub !== 'check') throw new Error('only wt check takes -- <cmd>');
  const { f, rest } = flags(argv, WT_FLAGS), c = config();
  const cmds = { new: f.pr === undefined ? wtNew : wtNewPr, finish, check: (c, slug, f) => checkCmd(c, slug, f, words), ci: ciCmd, drift: driftCmd, rebase, merge, remove, discard, handoff };
  if (sub === 'merge' && f.ready) {
    if (slug || rest.length) throw new Error('wt merge --ready takes no slug');
    return mergeReady(c, f);
  }
  if (!cmds[sub]) throw new Error('usage: desk wt new|finish|check|ci|drift|rebase|merge|remove|discard|handoff <slug> [--repo <id>] [--base <ref>] [--no-build] [--pr <repo>#<n>] [--no-wait] [--rebased] [--quick] [--dir <path>] [--max <minutes>] [--force] [--ready] [--into <slug>] [--findings <file>] [--todo T-n] [--next "<step>"] [-- <cmd...>]');
  await cmds[sub](c, slug, f);
}

// ---- stream: one unattended headless Claude session for a piece of work, detached ----
// desk stream <slug> <task-file> --budget <usd> [--todo T-n] [--desk] [--repo <id>] [--max-turns 80] [--dry-run]
//   --budget (or `budgetUsd:` in the task file's front matter): claude's --max-budget-usd; required.
//   --desk: work on the desk itself (no worktree pipeline). Log: <scratchDir>/<slug>-run.jsonl (stream-json).
function brief(c, slug, task, f) {
  const repo = f.desk ? null : locate(c, slug, f.repo);
  return [
    `Unattended run started by the desk manager; no human is watching. Read the rulings (\`desk decide --list\`) and follow the desk's`,
    `CLAUDE.md / AGENTS.md and the \`orchestrate\` skill. Your slug is \`${slug}\`${repo ? ` (repo ${repo.id}, worktree ${wtDir(c, repo, slug)})` : ''}.`,
    '', 'Task:', task.trim(),
    ...(f.todo ? ['', `Todo: ${f.todo}. First run \`desk todo start ${f.todo} --slug ${slug}\`; split it with \`desk todo split\` if it holds several steps; \`desk todo note\` decisions on it.`] : []),
    '',
    ...(f.desk ? [
      `Desk work: you edit the desk folder ${c.home} directly (no worktree, no CI). First post`,
      `\`desk board post claim desk-${slug}\`. Other sessions use the desk while you work: an existing command keeps`,
      'working (same name, same arguments) until every caller is moved. Commit each finished todo on its own, staging',
      'only the files you changed. Review: a fresh `general-purpose` agent following the `ponytail-review` skill reads',
      'your commits before you finish; fix what it finds.',
      'An owner decision is not yours: add it as an `--area owner` todo (`desk todo add "<question>" --why "<context>" --option "<label>: <why>" --option "<label>: <why>"`, recommendation first) and stop there.',
    ] : [
      `Pipeline: if the worktree does not exist, create it with \`desk wt new ${slug} --repo ${repo.id}\` and confirm`,
      '`desk board claims` shows it as yours. Then follow this agent description:',
      '', parseFrontmatter(readFileSync(join(KIT, 'agents', 'lead.md'), 'utf8')).body.trim(), '',
    ]),
    'End with the `handoff` skill, then the usage table from `desk tokens 24 --session self` (you and each of your agents).',
    ...(repo?.merge === 'review' ? ['This repo merges by review: the desk manager saves the report\'s `PR findings:` block to a file for `desk wt merge <slug> --findings <file>`.'] : []),
  ].join('\n') + '\n';
}

export const SESSION_ENV = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT'];
// What a stream may use when the desk sets no streamTools: the pipeline agents' tools, Bash narrowed by command.
const STREAM_TOOLS = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Agent', 'Skill', 'TodoWrite', 'Bash(git *)', 'Bash(npm *)', 'Bash(node *)'];
// The stream child's env is an allowlist (T-581). DESK_ knobs are named one by one: DESK_COMMS_URL could
// redirect a team token and DESK_TEAM_TOKEN is a secret.
const STREAM_ENV = new Set(['PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432', 'PROGRAMDATA', 'ALLUSERSPROFILE',
  'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'OS', 'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS', 'USER', 'LOGNAME', 'SHELL', 'TZ', 'LANG', 'TERM', 'HTTP_PROXY', 'HTTPS_PROXY',
  'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'SSH_AUTH_SOCK',
  'GH_CONFIG_DIR', 'CLOUD_ML_REGION', 'DESK_HOME', 'DESK_CHECK_TIMEOUT', 'DESK_CHECK_SLOTS_DIR', 'AGENT_DESK_SETTINGS', 'AGENT_DESK_COLD_GUARD']);
// CLAUDE_ and ANTHROPIC_ carry the model's own credentials: the child cannot run without them.
const STREAM_ENV_PREFIXES = ['LC_', 'XDG_', 'CLAUDE_', 'ANTHROPIC_', 'VERTEX_REGION_'];
// Cloud credentials pass only when the caller runs claude on that cloud.
const CLOUD_PREFIXES = [['AWS_', 'CLAUDE_CODE_USE_BEDROCK'], ['GOOGLE_', 'CLAUDE_CODE_USE_VERTEX']];
// Never passed, whatever matched: this session's identity and messaging pipe, and tokens a headless run must not hold.
const ENV_DENY = new Set([...SESSION_ENV, 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_PID',
  'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_CHILD_SESSION',
  'NODE_OPTIONS', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'DESK_TEAM_TOKEN']);
function childEnv(env, extra, home) {
  const listed = new Set(extra.map((k) => k.toUpperCase()));
  const upper = Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]));
  const prefixes = [...STREAM_ENV_PREFIXES, ...CLOUD_PREFIXES.filter(([, flag]) => upper[flag]).map(([p]) => p)];
  const pass = (k) => { const u = k.toUpperCase(); return !ENV_DENY.has(u) && (STREAM_ENV.has(u) || listed.has(u) || prefixes.some((p) => u.startsWith(p))); };
  return { ...Object.fromEntries(Object.entries(env).filter(([k]) => pass(k))), DESK_HOME: home };
}
// cmd.exe splits unquoted arguments on spaces and expands %VAR% even inside quotes; a `"` would end the quoting.
export function cmdArgs(args) {
  const bad = args.find((a) => /["%]/.test(a));
  if (bad !== undefined) throw new Error(`cannot pass ${bad} to claude through cmd.exe (it holds " or %); nothing was started`);
  return args.map((a) => `"${a}"`);
}
// A task file may open with a front matter block: `budgetUsd: 5` caps the run's spend (--budget wins).
function taskFile(raw, budgetFlag) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(raw), fm = m?.[1] ?? '';
  const budget = budgetFlag ?? /^budgetUsd:\s*(\S+)\s*$/m.exec(fm)?.[1];
  if (budget !== undefined && !(Number(budget) > 0)) throw new Error(`budget must be a positive dollar amount, got ${budget}`);
  return { task: m ? raw.slice(m[0].length) : raw, budget };
}

// How to start claude detached. On Windows a real claude.exe starts directly: through `shell: true` a
// detached cmd.exe has no console and exits at once with nothing written (T-71). A .cmd/.bat shim
// (npm install) needs cmd, so it runs undetached there.
// shortcut: that shim case is not tested on CI, move to a node entry point when claude ships one.
function claudeLauncher(platform = process.platform) {
  if (platform !== 'win32') return { cmd: 'claude', shell: false, detached: true };
  const exe = spawnSync('where', ['claude'], { encoding: 'utf8' }).stdout?.split(/\r?\n/).find((l) => /\.exe$/i.test(l.trim()));
  return exe ? { cmd: exe.trim(), shell: false, detached: true } : { cmd: 'claude', shell: true, detached: false };
}

export function stream([slug, taskPath, ...argv]) {
  const { f } = flags(argv, STREAM_FLAGS), c = config();
  if (!SLUG.test(slug ?? '')) throw new Error('slug must be lowercase letters, digits and dashes');
  if (!taskPath || !existsSync(taskPath)) throw new Error(`no task file ${taskPath ?? ''}`);
  const { task, budget } = taskFile(readFileSync(taskPath, 'utf8'), f.budget);
  // Refuse here what the child would only find out after a whole headless startup.
  const held = openClaims(read()).find((x) => x.slug === slug && x.from !== me());
  if (held) throw new Error(`${slug} is claimed by session ${held.from}; nothing was started`);
  // Unattended work in a PR worktree would run their code unread and commit on their branch.
  const open = worktreeList(c).find((w) => w.slug === slug);
  if (open) notPr(slug, open.repo);
  if (f.todo) {
    const x = todos().get(f.todo);
    if (!x || !OPEN.has(x.status)) throw new Error(`${f.todo} ${x ? `is ${x.status}` : 'does not exist'}; nothing was started`);
    if (needsClaim(x)) throw new Error(`${f.todo} is a ${x.kind} with no acceptance claim: desk todo note ${f.todo} "accept: <claim> | <command> | <expected>" first; nothing was started`);
  }
  if (budget === undefined) throw new Error('a stream needs a budget: pass --budget <usd> or put budgetUsd: <n> in the task file\'s front matter; nothing was started');
  if (c.streamTools?.length === 0) throw new Error('streamTools in desk.config.json is empty: list the permission rules a stream may use, or remove the key for the kit default; nothing was started');
  const text = brief(c, slug, task, f);
  mkdirSync(c.scratchDir, { recursive: true });
  const prompt = join(c.scratchDir, `${slug}-prompt.txt`), log = join(c.scratchDir, `${slug}-run.jsonl`);
  writeFileSync(prompt, text); // utf8, no BOM
  // dontAsk on the command line beats any settings defaultMode; --tools takes built-in names only.
  const rules = [...(c.streamTools ?? STREAM_TOOLS), 'Bash(./desk *)', `Bash(${c.home.replaceAll('\\', '/')}/desk *)`];
  const tools = [...new Set(rules.map((r) => r.split('(')[0]).filter((n) => !n.startsWith('mcp__')))];
  const args = ['-p', '--max-turns', String(f.maxTurns ?? 80), '--output-format', 'stream-json', '--verbose', '--permission-mode', 'dontAsk',
    '--tools', tools.join(','), '--allowedTools', rules.join(','), '--max-budget-usd', String(budget)];
  // The child must not inherit this session's identity (the board would credit its claim to the caller) or its tokens.
  const env = childEnv(process.env, c.streamEnv ?? [], c.home);
  if (f.dryRun) { console.log(`claude ${args.join(' ')} < ${prompt} > ${log}`); console.log(`env: ${Object.keys(env).sort().join(' ')}`); console.log(text); return; }
  const { cmd, shell, detached } = claudeLauncher();
  const p = spawn(cmd, shell ? cmdArgs(args) : args, { cwd: c.home, env, detached, windowsHide: true, shell,
    stdio: [openSync(prompt, 'r'), openSync(log, 'a'), openSync(`${log}.err`, 'a')] }); // append: a second run must not wipe a live run's log
  p.on('error', (e) => { console.error(`desk stream: cannot start claude: ${e.message}`); process.exitCode = 1; });
  p.unref();
  if (p.pid) console.log(`Started ${slug} (pid ${p.pid}). Log: ${log}`);
}
