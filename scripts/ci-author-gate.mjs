// CI's author check (.github/workflows/ci.yml, plan job): the merge gate's authorGate on the commits new to this push or pull request.
// Usage: node scripts/ci-author-gate.mjs, from the checkout. The range comes from the environment: BASE_BRANCH, BEFORE, PR_BASE and PR_HEAD
// (the step's env:), GITHUB_EVENT_NAME, GITHUB_REF_NAME and GITHUB_HEAD_REF (the runner's). Exit 1 on a placeholder author or a range it cannot read.
import { execFileSync } from 'node:child_process';
import { authorGate } from '../lib/author.mjs';
import { isMain } from '../lib/config.mjs';

const ZERO = '0'.repeat(40);

// { branch, base, head } of the commits new to the event; base is the left side of base..head. Throws when a value is missing or git cannot answer:
// an empty left side would read as HEAD..head, an empty range that passes.
export function ciRange(env, dir) {
  if (env.GITHUB_EVENT_NAME === 'pull_request') {
    if (!env.PR_BASE || !env.PR_HEAD) throw new Error('a pull request without PR_BASE and PR_HEAD: no range to read');
    return { branch: env.GITHUB_HEAD_REF, base: env.PR_BASE, head: env.PR_HEAD };
  }
  const main = env.BASE_BRANCH, branch = env.GITHUB_REF_NAME;
  if (!main) throw new Error('BASE_BRANCH is not set: no range to read');
  // A branch push reads from its merge-base, never from BEFORE: a second push would drop the first push's commits. main takes this form too.
  if (branch === main && env.BEFORE !== ZERO) {
    if (!env.BEFORE) throw new Error(`a push to ${main} without BEFORE: no range to read`);
    return { branch, base: env.BEFORE, head: 'HEAD' };
  }
  const base = execFileSync('git', ['-C', dir, 'merge-base', 'HEAD', `origin/${main}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  return { branch, base, head: 'HEAD' };
}

if (isMain(import.meta.url)) {
  try {
    const dir = process.cwd(), { branch, base, head } = ciRange(process.env, dir);
    authorGate(dir, branch, head, base);
    console.log(`commit authors of ${base}..${head}: none is a placeholder`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  }
}
