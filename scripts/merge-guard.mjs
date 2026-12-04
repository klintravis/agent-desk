// PreToolUse(Bash, PowerShell) hook: refuses pushes and merges into protected branches of a repo with
// merge "review". The rule lives in hooks/mergeguard.mjs; this finds the desk and maps each command's
// directory to a repo through its git common dir. A broken input allows: the server rule is the wall.
// Refused on any desk with a review repo: a command it cannot read that names push or merge, or has a backslash after $',
// and a push or merge whose directory git did not answer for (timed out or did not start). Refused on a desk whose
// desk.config.json does not load: every push or merge.
// `desk sync` does not wire it, like edit-guard: the plugin's tool.call hook runs it; wire it by hand where
// the plugin is not loaded. Reads the hook JSON on stdin. Exit 0 with no output = allow; exit 0 with the deny JSON = deny;
// exit 1 with one stderr line `agent-desk merge-guard: ...` = an error of its own (the plugin hook logs it and allows). Never exit 2.
// Usage: node merge-guard.mjs
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parse, judge, reason, verdict } from '../hooks/mergeguard.mjs';
import { findDesk, loadConfig } from '../lib/config.mjs';
import { samePath, useRealGit } from '../lib/common.mjs';

// What the shell would make of a path Node cannot read: ~, and Git Bash's /c/x on Windows.
function native(dir) {
  const d = dir.replace(/^~(?=$|[\\/])/, homedir());
  return process.platform === 'win32' ? d.replace(/^\/([a-zA-Z])(?=$|\/)/, '$1:') : d;
}

// Git's answer, whatever its exit code (128: not a repo, 1: detached head); null when git gave none: it timed out, was killed or did not start.
// A shorter wait only refuses more; a longer one must stay under the plugin hook's 15 s kill (hooks/register.ts), which then allows: from about 7000 a hung git can get through (cap: T-706).
const GIT_MS = ((n) => (Number.isSafeInteger(n) && n > 0 ? n : 5000))(Number(process.env.AGENT_DESK_GUARD_GIT_MS ?? ''));
function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: GIT_MS });
  return r.error || r.signal ? null : r;
}

/** @returns {{ why: string, prefix: string, where?: string } | null} */
function refusal(op, cwd, review) {
  if (op.kind === 'unreadable') return { why: judge(op, review[0].branchPrefix), prefix: review[0].branchPrefix, where: 'this desk has a review repo' }; // a `cd` in it is unread too, so cwd does not say which repo
  if (op.dirs.includes(null)) return null; // a `cd $X`: not knowable here
  const dir = op.dirs.reduce((from, to) => resolve(from, native(to)), cwd);
  // Fails closed (T-690): with no answer from git the repo is unknown, and it may be a review one.
  const unread = { why: `a push or merge in ${dir}`, prefix: review[0].branchPrefix, where: 'the guard could not read the repo because git did not answer; retry the command' };
  let repo;
  if (op.kind === 'gh' && op.repo) repo = review.find((r) => r.gh.toLowerCase() === op.repo.toLowerCase());
  else {
    const common = git(dir, 'rev-parse', '--git-common-dir');
    if (!common) return unread;
    if (common.status) return null; // not a repo: so not a review one
    repo = review.find((r) => samePath(r.path) === samePath(dirname(resolve(dir, common.stdout.trim()))));
  }
  if (!repo) return null;
  let current = '';
  if (op.kind !== 'gh') {
    const head = git(dir, 'symbolic-ref', '-q', '--short', 'HEAD');
    if (!head) return unread;
    current = head.stdout.trim();
  }
  const why = judge(op, repo.branchPrefix, current);
  return why && { why, prefix: repo.branchPrefix };
}

function check(input) {
  const cwd = input?.cwd || process.cwd();
  // A subagent's worktree sits outside the desk: without DESK_HOME, the session's own folder finds it.
  const home = findDesk(cwd) ?? findDesk(process.cwd());
  if (!home || !existsSync(join(home, 'desk.config.json'))) return null; // DESK_HOME at a folder with no config: not a desk
  const ops = parse(input?.tool_input?.command || '', input?.tool_name);
  let review;
  try { review = loadConfig(home, { strict: false }).repos.filter((r) => r.merge === 'review'); } catch (e) {
    // Fails closed: with no config any repo may be a review one, and its branchPrefix is unknown (agent/ is the default).
    // A parser message can quote the file's text.
    const error = e.cause instanceof SyntaxError ? 'does not parse' : e.message.split('\n')[0];
    return ops.length ? { why: 'a push or merge', prefix: 'agent/', where: `the guard could not load desk.config.json (${error}); fix the config, then retry` } : null;
  }
  if (!review.length) return null; // a direct desk spawns no git
  for (const op of ops) {
    try { const r = refusal(op, cwd, review); if (r) return r; } catch {} // an error of its own on this command; the next command still counts
  }
  return null;
}

let input, hit = null;
useRealGit();
try { input = JSON.parse(readFileSync(0, 'utf8')); } catch {} // no input is no command, not a guard error
try { hit = check(input); } catch (e) {
  process.stderr.write(`agent-desk merge-guard: ${String(e?.message ?? e).split('\n')[0]}\n`);
  process.exitCode = 1;
}
if (hit) process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason(hit.why, hit.prefix, hit.where) },
}));
