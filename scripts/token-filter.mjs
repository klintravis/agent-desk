// PostToolUse hook on Claude Code's Bash tool: shrinks the stdout of a passing test run, a search, a file read or
// git status/log/diff before the model reads it. It only replaces the output (updatedToolOutput), never the command, so the exit code, the
// permission check and the shell stay as the agent wrote them.
// Usage: node token-filter.mjs <desk> <i>. `desk sync` registers one handler per PATTERNS entry, <i> its index.
// Prints one JSON object or nothing and always exits 0: VS Code Copilot runs settings hooks under PowerShell 5.1,
// fires this Bash matcher for its own shell tool too, and denies the call when a hook errors.
// An unmatched command loads only node: built-ins and lib/filterpatterns.mjs (which imports nothing) and reads
// only stdin; the other kit modules load after the size check.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { PATTERNS, classify } from '../lib/filterpatterns.mjs';

const MIN_CHARS = 2000;

async function main() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  if (input?.hook_event_name !== 'PostToolUse' || input.tool_name !== 'Bash') return;
  const command = input.tool_input?.command, response = input.tool_response;
  if (typeof command !== 'string' || typeof response?.stdout !== 'string') return;
  if (process.env.DESK_FILTER === '0') return;
  const [, , desk, own] = process.argv;
  // `if` starts a handler for each pattern a subcommand matches: only the lowest index answers.
  const i = classify(command);
  if (i < 0 || String(i) !== own) return;
  const raw = response.stdout;
  if (raw.length < MIN_CHARS) return;
  const [tf, { loadConfig }] = await Promise.all([import('../lib/tokenfilter.mjs'), import('../lib/config.mjs')]);
  const { filterState, scrub, appendSaving } = tf;
  const filters = { test: tf.filterTest, grep: tf.filterGrep, read: tf.filterRead,
    'git-status': tf.filterGitStatus, 'git-log': tf.filterGitLog, 'git-diff': tf.filterGitDiff };
  let c = {};
  try { c = loadConfig(desk, { strict: false }); } catch { /* no desk config: the user file still decides */ }
  if (filterState(c, homedir(), typeof input.cwd === 'string' ? input.cwd : process.cwd()) !== 'on') return;
  // Scrubbed before the filter: a key the 200-character cut splits would no longer match its pattern.
  const clean = scrub(raw), { kind } = PATTERNS[i];
  const kept = filters[kind](clean, scrub(command));
  if (kept.length >= clean.length) return; // masking alone is no saving: the mod's own redaction covers that output
  const updatedToolOutput = { ...response, stdout: kept, ...(typeof response.stderr === 'string' && { stderr: scrub(response.stderr) }) };
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput } }));
  appendSaving(desk, { kind, rawChars: clean.length, keptChars: kept.length });
}

process.stdout.on('error', () => {});
main().catch(() => {}); // any error: print nothing, so the raw output reaches the model
