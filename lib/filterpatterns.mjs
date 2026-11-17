// The token filter's command patterns: which Bash commands it may shorten. Imports nothing: the hook
// (scripts/token-filter.mjs) loads it before its fast exit, and lib/sync.mjs builds the handlers' `if` rules from it.

// Ordered: the lowest index that matches answers. Indexes are stable: settings written by `desk sync` hold them, so
// new patterns are appended and 0 to 5 never move.
export const PATTERNS = [
  { rule: 'Bash(npm test*)', prefix: 'npm test', kind: 'test' },
  { rule: 'Bash(npm run test*)', prefix: 'npm run test', kind: 'test' },
  { rule: 'Bash(node --test*)', prefix: 'node --test', kind: 'test' },
  { rule: 'Bash(grep *)', prefix: 'grep', kind: 'grep' },
  { rule: 'Bash(rg *)', prefix: 'rg', kind: 'grep' },
  { rule: 'Bash(git grep *)', prefix: 'git grep', kind: 'grep' },
  { rule: 'Bash(cat *)', prefix: 'cat', kind: 'read' },
  { rule: 'Bash(head *)', prefix: 'head', kind: 'read' },
  { rule: 'Bash(sed -n *)', prefix: 'sed -n', kind: 'read' },
  { rule: 'Bash(git status*)', prefix: 'git status', kind: 'git-status' },
  { rule: 'Bash(git log*)', prefix: 'git log', kind: 'git-log' },
  { rule: 'Bash(git diff*)', prefix: 'git diff', kind: 'git-diff' },
];

// A pipe, redirect, `;`, `||`, substitution, newline or --json means the agent shaped the output itself;
// DESK_FILTER=0 is the per-command opt-out.
const LEAVE = /[|<>;`\n\r]|\$\(|--json|DESK_FILTER=0/;
// The index of the first pattern whose prefix starts any `&&` segment, or -1.
export function classify(command) {
  if (LEAVE.test(command)) return -1;
  const segments = command.split('&&').map((s) => s.trim());
  if (segments.some((s) => s.includes('&'))) return -1; // a lone & backgrounds a command
  return PATTERNS.findIndex(({ prefix }) => segments.some((s) => s === prefix || s.startsWith(`${prefix} `)));
}
