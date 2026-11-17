// agent-desk's own fastLane answer (desk.config.json repos[].fastLane): exit 0 when the quick check would run only
// typecheck, plugin validate and at most 6 test files, so it may take the reserved fast slot. Anything it cannot read
// (a failed or reworded `check.mjs --quick --list`) exits 1: a heavy check must never skip the queue by mistake.
import { execFileSync } from 'node:child_process';
import { isMain } from '../lib/config.mjs';

const TESTS = /^node scripts\/test\.mjs((?: \S+)+)$/; // a bare `node scripts/test.mjs` runs every test
export function small(cmds) {
  if (!Array.isArray(cmds) || !cmds.length) return false;
  let files = 0;
  for (const c of cmds) {
    if (c === 'npm run typecheck' || c === 'claude plugin validate .') continue;
    const m = typeof c === 'string' && TESTS.exec(c);
    if (!m) return false;
    files += m[1].trim().split(' ').length;
  }
  return files <= 6;
}

if (isMain(import.meta.url)) {
  let cmds;
  try { cmds = JSON.parse(execFileSync(process.execPath, ['scripts/check.mjs', '--quick', '--list'], { encoding: 'utf8' })); } catch { process.exit(1); }
  process.exit(small(cmds) ? 0 : 1);
}
