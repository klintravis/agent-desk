// PreToolUse hook (matcher `Bash`) that `desk stream` writes into its settings file; the rule lives in hooks/streamgate.mjs.
// Claude Code runs the command when a hook fails, so every error, the imports' included, is a deny with exit 0.
// Usage: node stream-gate.mjs <base64url JSON array of the stream's Bash rules> <base64url start folder>, hook JSON on stdin. No output = no objection.
let why;
try {
  const [{ readFileSync }, { gate }] = await Promise.all([import('node:fs'), import('../hooks/streamgate.mjs')]);
  const rules = JSON.parse(Buffer.from(process.argv[2] ?? '', 'base64url').toString('utf8'));
  const input = JSON.parse(readFileSync(0, 'utf8')), command = input?.tool_input?.command;
  if (!Array.isArray(rules) || !rules.every((r) => typeof r === 'string')) throw new Error('bad rules argument');
  if (typeof command !== 'string') throw new Error('no Bash command in the hook input');
  // The desk home, the folder the stream starts in; empty when missing, which gate() reads as outside it.
  const start = Buffer.from(process.argv[3] ?? '', 'base64url').toString('utf8');
  why = gate(command, rules, typeof input.cwd === 'string' ? input.cwd : undefined, start);
} catch (e) {
  why = `stream gate: the call is refused, the gate could not judge it (${e instanceof Error ? e.message : 'unknown error'})`;
}
if (why) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } }));
