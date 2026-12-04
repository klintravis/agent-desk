// A worktree's port block and its teardown line (repos[].portBase, repos[].teardown), and the afterMerge line (repos[].afterMerge)
// with the commit of what it leaves, used by wt.mjs.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitRepos, hasOrigin, heldPorts, portOf, prOf, resetGitMemo } from './config.mjs';
import { takeLock, dropLock } from './todo.mjs';
import { post } from './board.mjs';
import { runStep, stepTail } from './check.mjs';
import { fileRed } from './whole.mjs';
import { clean } from './common.mjs';
import { maskSecrets } from '../hooks/secretpatterns.mjs';

const TEARDOWN_LIMIT = 60; // seconds

const BLOCK = 10, TOP = 65535;

// The lowest portBase + 10n whose block of 10 overlaps no block of any worktree of the desk (every repo with a portBase),
// written to the branch's git config. Under one desk-wide lock: a block must be unique across repos.
// shortcut: unique among the desk's worktrees, not probed on the machine; a port another program holds is the repo's to handle.
export function pickPort(c, repo, branch) {
  mkdirSync(c.scratchDir, { recursive: true });
  const lock = join(c.scratchDir, 'ports.lock'), token = takeLock(lock);
  try {
    resetGitMemo(); // read the ports git holds now, under the lock
    // A second wt new of the same slug: its failed worktree add would unset the winner's key.
    const own = heldPorts(repo).get(branch);
    if (own !== undefined) throw new Error(`${branch} already holds port ${own} in ${repo.id}: another wt new of it is running, or the key is stale (git -C ${repo.path} config --unset branch.${branch}.deskPort)`);
    const held = gitRepos(c).filter((r) => r.portBase !== undefined).flatMap((r) => [...heldPorts(r).values()]);
    let p = repo.portBase;
    while (held.some((h) => Math.abs(h - p) < BLOCK)) p += BLOCK;
    if (p + BLOCK - 1 > TOP) throw new Error(`no free port block left from ${repo.portBase} in ${repo.id} (blocks of ${BLOCK} up to ${TOP}); nothing was added`);
    const r = spawnSync('git', ['-C', repo.path, 'config', `branch.${branch}.deskPort`, String(p)]);
    if (r.status !== 0) throw new Error('git config failed');
    resetGitMemo();
    return p;
  } finally { dropLock(lock, token); }
}

// The env of a step in a worktree: undefined (inherit, as before) unless there is a port or an extra to add.
// Passed per call, never through process.env: wt merge --ready handles several slugs in one process.
export function wtEnv(repo, branch, extra) {
  const port = portOf(repo, branch);
  return port === null && !extra ? undefined : { ...process.env, ...(port !== null && { DESK_PORT: String(port) }), ...extra };
}

// What this call landed per repo id: the main checkout's head before the call moved it, the merged slugs, the sha that landed.
const landings = new Map();
export function landed(repo, slug, base, head) {
  const l = landings.get(repo.id);
  if (l) { l.slugs.push(slug); l.head = head; } else landings.set(repo.id, { repo, base, slugs: [slug], head });
}

// Runs each landed repo's afterMerge line once, in its main checkout, and empties the map. Never throws: a failure warns, and a
// failed or timed-out command also files one `Red afterMerge <repo id> <sha7>` fix todo (fileRed: none while one is open).
// The line runs only when the checkout is on the default branch at the landed head and clean (so the commit holds only what
// the line wrote, and a re-run of wt merge behind an earlier bump commit does not bump twice). What it leaves becomes one
// commit on the default branch, pushed to origin before the branch moves to it; a failed commit or push is reset away, so
// the next merge starts from a clean checkout at the landed head.
export async function runAfterMerge(ms = 300000) {
  const all = [...landings.values()];
  landings.clear();
  for (const { repo, base, slugs, head } of all) {
    if (!repo.afterMerge) continue;
    const def = repo.defaultBranch, g = (...a) => spawnSync('git', ['-C', repo.path, ...a], { encoding: 'utf8' });
    const state = () => { // all untracked files: status.showUntrackedFiles=no would hide one from this check and add -A would commit it
      const lines = (g('status', '--porcelain=v2', '--branch', '--untracked-files=all').stdout ?? '').split('\n');
      return { at: lines.includes(`# branch.oid ${head}`) && lines.includes(`# branch.head ${def}`), changed: lines.some((l) => l && !l.startsWith('#')) };
    };
    const start = state(), unclean = `${repo.path} was not clean on ${def} at ${head.slice(0, 7)}`;
    if (!start.at || start.changed) { console.warn(`warning: afterMerge of ${repo.id} skipped: ${unclean}`); continue; }
    console.log(`> ${repo.afterMerge}`);
    const env = { ...process.env, DESK_MERGED: slugs.join(' '), DESK_BASE: base, DESK_HEAD: head };
    const r = await runStep(repo.afterMerge, [], { cwd: repo.path, shell: true, echo: true, env }, ms);
    const why = r.error?.code === 'ETIMEDOUT' ? 'timed out' : r.status !== 0 ? (r.status ?? r.error?.code ?? 'killed') : '';
    if (why) {
      console.warn(`warning: afterMerge of ${repo.id} failed (${why}): the merge is pushed`);
      const tail = stepTail('afterMerge', { stdout: r.stdout, stderr: r.stderr }, 0), mask = (s) => clean(maskSecrets(s, () => '***'), 1000); // not r: its timeout advice names DESK_CHECK_TIMEOUT
      fileRed('afterMerge', repo.id, head, tail, String(why), () => [mask(`command: ${repo.afterMerge}`), `merged: ${slugs.join(' ')}`, ...(clean(tail) ? [mask(`output: ${tail}`)] : [])]);
      continue;
    }
    const end = state();
    if (!end.changed) continue;
    if (!end.at) { console.warn(`warning: afterMerge of ${repo.id} left changes, not committed: ${unclean}`); continue; }
    const subject = `${def}: ${r.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 72) || 'afterMerge'}`;
    // commit-tree, push, then move the branch: a kill before the push leaves the branch at the landed head, never ahead of origin.
    let step = 'commit', x = g('add', '-A');
    if (x.status === 0) x = g('write-tree');
    if (x.status === 0) x = g('commit-tree', x.stdout.trim(), '-p', head, '-m', subject);
    const sha = x.status === 0 ? x.stdout.trim() : '';
    if (sha && hasOrigin(repo)) { step = 'push'; x = g('push', '-q', 'origin', `${sha}:refs/heads/${def}`); }
    if (x.status === 0) { step = 'fast-forward'; x = g('update-ref', `refs/heads/${def}`, sha, head); }
    if (x.status !== 0) {
      g('reset', '-q', '--hard', head);
      const said = `${x.stderr ?? ''}${x.stdout ?? ''}`.trim().split('\n').at(-1) || x.error?.code || x.status;
      const left = step === 'fast-forward' && hasOrigin(repo) ? `${sha.slice(0, 7)} is on origin, the next wt merge fast-forwards to it` : 'its changes are dropped, the merge is pushed';
      console.warn(`warning: afterMerge of ${repo.id}: ${step} failed (${said}): ${left}`);
      continue;
    }
    post('note', slugs.at(-1), `afterMerge commit ${sha.slice(0, 7)} on ${def}`, repo.id);
    console.log(`afterMerge of ${repo.id}: committed ${sha.slice(0, 7)} (${subject})`);
  }
}

// Runs repo.teardown in dir just before the worktree goes. Never throws: a failure warns and the removal goes on.
export async function teardown(c, repo, slug, dir, ms = TEARDOWN_LIMIT * 1000) {
  const line = repo.teardown, branch = repo.branchPrefix + slug;
  if (!line || !existsSync(join(dir, '.git'))) return;
  if (prOf(repo, branch)) return void console.log(`teardown skipped: ${slug} is a --pr worktree`);
  console.log(`> ${line}`);
  mkdirSync(c.scratchDir, { recursive: true });
  const log = join(c.scratchDir, `${slug}-teardown.log`);
  const r = await runStep(line, [], { cwd: dir, shell: true, env: wtEnv(repo, branch, { DESK_SLUG: slug }) }, ms, log);
  const why = r.error?.code === 'ETIMEDOUT' ? `timed out after ${ms / 1000} s` : r.status !== 0 ? `failed (exit ${r.status})` : '';
  if (why) console.warn(`warning: teardown ${why}: ${line}; log ${log}; removing anyway`);
}
