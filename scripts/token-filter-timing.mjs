// What the token filter hook costs on a Bash call it does not filter: 50 rounds, each starting `node -e 0` and the
// hook on an `ls -la` payload, interleaved so both see the same machine load. Prints every timing, both p50s
// and both p95s; exits 1 when the hook's p50 is more than 30 ms above node's. p95 is reported, not gated.
// Usage: node scripts/token-filter-timing.mjs. Not part of `npm test`: timings depend on the machine.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROUNDS = 50, LIMIT_MS = 30;
const hook = join(dirname(fileURLToPath(import.meta.url)), 'token-filter.mjs');
const desk = mkdtempSync(join(tmpdir(), 'token-filter-timing-'));
const payload = JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', cwd: desk, tool_input: { command: 'ls -la' },
  tool_response: { stdout: 'x'.repeat(3000), stderr: '', interrupted: false, isImage: false, noOutputExpected: false } });

const time = (args, input) => {
  const t = performance.now();
  const r = spawnSync(process.execPath, args, { input, stdio: ['pipe', 'ignore', 'ignore'] });
  if (r.status !== 0) throw new Error(`node ${args.join(' ')} exited ${r.status}`);
  return performance.now() - t;
};
const node = [], hooked = [];
for (let i = 0; i < ROUNDS; i++) {
  node.push(time(['-e', '0'], ''));
  hooked.push(time([hook, desk, '0'], payload));
  console.log(`round ${String(i + 1).padStart(2)}: node -e 0 ${node[i].toFixed(1)} ms, hook ${hooked[i].toFixed(1)} ms`);
}
rmSync(desk, { recursive: true, force: true });

// Nearest-rank percentile.
const pct = (list, p) => [...list].sort((a, b) => a - b)[Math.ceil((p / 100) * list.length) - 1];
const [n50, h50, n95, h95] = [pct(node, 50), pct(hooked, 50), pct(node, 95), pct(hooked, 95)];
console.log(`p50: node -e 0 ${n50.toFixed(1)} ms, hook ${h50.toFixed(1)} ms (${h50 >= n50 ? '+' : ''}${(h50 - n50).toFixed(1)} ms, limit +${LIMIT_MS})`);
console.log(`p95: node -e 0 ${n95.toFixed(1)} ms, hook ${h95.toFixed(1)} ms (reported, not gated)`);
process.exitCode = h50 - n50 > LIMIT_MS ? 1 : 0;
