// The commit author rule of the merge gates (lib/wt-merge.mjs, lib/wt.mjs) and of CI (scripts/ci-author-gate.mjs). A leaf: imports nothing from lib/.
import { execFileSync } from 'node:child_process';

// Every commit of base..sha has a real author: a name that is not empty or "Your Name", an email that is not empty or at example.com.
// %an/%ae, not %aN/%aE: a .mailmap must not hide a new placeholder.
export function authorGate(dir, branch, sha, base) {
  const placeholder = (name, email) => !name.trim() || name.trim().toLowerCase() === 'your name' || !email.trim() || email.slice(email.lastIndexOf('@') + 1).toLowerCase() === 'example.com';
  const log = execFileSync('git', ['-C', dir, 'log', '--format=%H%x00%an%x00%ae', `${base}..${sha}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const bad = log.split('\n').filter(Boolean).map((l) => l.split('\0')).find(([, name, email]) => placeholder(name, email));
  if (bad) throw new Error(`commit ${bad[0].slice(0, 7)} on ${branch} has the placeholder author "${bad[1]} <${bad[2]}>": set git user.name and user.email, then rewrite the branch's commits (git rebase --exec "git commit --amend --reset-author --no-edit" ${base})`);
}
