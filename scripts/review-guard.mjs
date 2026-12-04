// PreToolUse(Agent) hook: refuses a review-step spawn (reviewer, lens-reviewer, validator, structure-reviewer, bare or agent-desk:)
// whose prompt names exactly one open worktree, by folder path or branch, that is behind its base. The base is claimBase's
// (lib/wt.mjs), the one wt finish and wt rebase use, read as last fetched: no fetch. A worktree claimed `from pr` (a teammate's
// branch) is never refused. Fails open on every error: it saves a wasted review, it is not a merge gate.
// The plugin's tool.call hook runs it (hooks/register.ts); `desk sync` does not wire it, like merge-guard.
// Reads the hook JSON on stdin. Exit 0 with no output = allow.
// DESK_REVIEW_GUARD_GIT_MS (tests only, a positive whole number) replaces the 3 s git timeout: on a loaded run it fails open.
// Usage: node review-guard.mjs
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { findDesk } from '../lib/config.mjs';
import { bareType, REVIEW_STEPS } from '../hooks/agenttypes.mjs';
import { useRealGit } from '../lib/common.mjs';

const msEnv = process.env.DESK_REVIEW_GUARD_GIT_MS ?? '';
const GIT_MS = /^[1-9]\d*$/.test(msEnv) ? Number(msEnv) : 3000; // under the hook's own timeout (hooks/register.ts)

const norm = (s) => s.replaceAll('\\', '/').toLowerCase();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// `foo` must not match inside `foo-bar`: the needle may not run on into a slug or path character.
const names = (text, needle) => new RegExp(`${esc(norm(needle))}(?![\\w-])`).test(text);

async function check(input) {
  if (!REVIEW_STEPS.has(bareType(input?.tool_input?.subagent_type))) return null;
  const home = findDesk(input?.cwd || process.cwd()) ?? findDesk(process.cwd());
  if (!home) return null;
  // The lib readers find the desk through deskHome(): with no inherited DESK_HOME it uses the desk found from the stdin cwd.
  process.env.DESK_HOME = home;
  process.env.DESK_LENIENT = '1';
  const { config, worktreeList } = await import('../lib/config.mjs');
  const { claimBase } = await import('../lib/wt.mjs');
  const prompt = norm(String(input.tool_input.prompt ?? ''));
  const named = worktreeList(config()).filter((w) => names(prompt, w.dir) || (w.repo.branchPrefix && names(prompt, w.repo.branchPrefix + w.slug)));
  if (named.length !== 1) return null;
  const [{ repo, dir, slug }] = named;
  const { from, base } = claimBase(repo, dir, slug);
  if (from.startsWith('pr ')) return null;
  const r = spawnSync('git', ['-C', dir, 'rev-list', '--count', `HEAD..${base}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: GIT_MS });
  const n = r.status === 0 ? Number(r.stdout.trim()) : 0;
  return n > 0 ? `${slug} is behind ${base} by ${n}: run desk wt rebase ${slug} first, then start the review set on the new head` : null;
}

let why = null;
useRealGit();
try { why = await check(JSON.parse(readFileSync(0, 'utf8'))); } catch {}
if (why) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } }));
