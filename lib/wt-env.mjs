// A worktree's port block and its teardown line (repos[].portBase, repos[].teardown), used by wt.mjs.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitRepos, heldPorts, portOf, prOf, resetGitMemo } from './config.mjs';
import { takeLock, dropLock } from './todo.mjs';
import { runStep } from './check.mjs';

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
