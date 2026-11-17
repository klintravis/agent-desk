// The CI side of `desk wt`: gh calls, the run wait finish and `wt ci` share (lib/wt.mjs holds the rest).
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { locate, wtDir } from './config.mjs';
import { conclusion, PASS, post } from './board.mjs';

const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// gh, always against the repo's GitHub name (the desk itself has no remote).
export const gh = (repo, ...a) => execFileSync('gh', ['-R', repo.gh, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
// A PR body goes on stdin, never in argv, and no shell reads it.
export const ghBody = (repo, body, ...a) => execFileSync('gh', ['-R', repo.gh, ...a, '--body-file', '-'], { input: body, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const ciRuns = (repo, sha) => JSON.parse(gh(repo, 'run', 'list', '--commit', sha, '--json', 'conclusion,status,databaseId'));
export const ciConclusion = (repo, sha) => conclusion(ciRuns(repo, sha));

// Longest wait for all of a commit's runs together: a dead runner never finishes; a repo with slow CI can hit it too.
export const CI_WATCH_MS = 30 * 60 * 1000;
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

// Find the head's runs, watch them for at most `ms`, print the result and the log/watch commands of the runs that did not pass.
// `total` caps run lookup plus watch together (wt ci --max); finish leaves it open.
// Throws when no run shows up; returns the conclusion ('success', a failure kind, or 'running' at the bound). Posts nothing.
export async function ciWait(repo, branch, sha, ms, total = Infinity) {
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
export async function ciCmd(c, slug, f) {
  const max = f.max === undefined ? CI_WATCH_MS / 60000 : Number(f.max);
  if (!(max > 0)) throw new Error('--max must be a positive number of minutes');
  const repo = locate(c, slug, f.repo), dir = wtDir(c, repo, slug), branch = repo.branchPrefix + slug;
  if (!existsSync(dir)) throw new Error(`no worktree at ${dir}`);
  if (!repo.gh) throw new Error(`${repo.id} has no gh value in desk.config.json: no CI to wait for`);
  const sha = git(dir, 'rev-parse', 'HEAD'), ci = await ciWait(repo, branch, sha, max * 60000, max * 60000);
  if (ci !== 'running') post('ci', slug, `${sha.slice(0, 7)} ${ci}`, repo.id);
  process.exitCode = ci === 'success' ? 0 : ci === 'running' ? 2 : 1;
}
