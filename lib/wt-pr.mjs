// `desk wt new <slug> --pr <repo>#<n>`: a worktree on a teammate's open PR (lib/wt.mjs header says what it writes and marks).
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { locate, hasOrigin } from './config.mjs';
import { post } from './board.mjs';
import { gh } from './wt-ci.mjs';
import { addWorktree, git, run } from './wt.mjs';


// --pr <repo>#<n>: the repo id and the PR number, or a refusal.
function prArg(f) {
  const m = /^(.+)#([1-9]\d*)$/.exec(f.pr);
  if (!m) throw new Error('--pr must be <repo>#<number>, e.g. app#12');
  if (f.repo || f.base) throw new Error('--pr names the repo and the base: drop --repo and --base');
  return { id: m[1], n: m[2], ref: f.pr };
}

export async function wtNewPr(c, slug, f) {
  const pr = prArg(f);
  const repo = locate(c, slug, pr.id);
  if (!repo.gh || !hasOrigin(repo)) throw new Error(`--pr needs gh and an origin remote on ${repo.id}`);
  let view;
  const { dir, branch, from, port } = addWorktree(c, repo, slug, () => {
    view = JSON.parse(gh(repo, 'pr', 'view', pr.n, '--json', 'state,baseRefName,author,isCrossRepository,headRefOid'));
    if (view.state !== 'OPEN') throw new Error(`${pr.ref} is ${view.state}, not open; nothing was fetched`);
    // Lenses, the validator and changedFiles diff against origin/<defaultBranch>: another base would show the wrong diff.
    if (view.baseRefName !== repo.defaultBranch) throw new Error(`${pr.ref} targets ${view.baseRefName}, not ${repo.defaultBranch}; nothing was fetched`);
    // The default branch first (as wtNew does): the base text and diff read origin/<default>, and the pull-ref fetch below must stay last for FETCH_HEAD.
    run('git', ['-C', repo.path, 'fetch', '-q', 'origin', repo.defaultBranch], undefined, 'git fetch failed');
    // The pull ref, not `gh pr checkout`: no upstream on their branch, no remote for their fork.
    run('git', ['-C', repo.path, 'fetch', '-q', 'origin', `refs/pull/${pr.n}/head`], undefined, 'git fetch failed');
    // Another fetch in the repo can rewrite FETCH_HEAD, and the PR can move after the view: the warning names what was viewed.
    const head = git(repo.path, 'rev-parse', 'FETCH_HEAD');
    if (head !== view.headRefOid) throw new Error(`${pr.ref} head is ${view.headRefOid?.slice(0, 7)} but the fetch got ${head.slice(0, 7)} (the PR moved, or another fetch ran); run it again`);
    return head;
  }, pr.ref);
  // Their CLAUDE.md and AGENTS.md are data under review: the reviewer takes instructions from the base's copies and reads the diff from a file.
  const base = `origin/${repo.defaultBranch}`, out = (s) => spawnSync('git', ['-C', repo.path, ...s], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const texts = ['CLAUDE.md', 'AGENTS.md'].map((n) => [n, out(['show', `${base}:${n}`])]).filter(([, r]) => r.status === 0).map(([n, r]) => `# ${n} (${base})\n\n${r.stdout}`);
  const diff = out(['diff', `${base}...${from}`]);
  if (diff.status !== 0) throw new Error(`git diff ${base}...${from.slice(0, 7)} failed: ${diff.stderr.trim()}; the worktree ${dir} is open, discard it and run again`);
  mkdirSync(c.scratchDir, { recursive: true });
  const baseFile = join(c.scratchDir, `${slug}-pr-base.md`), diffFile = join(c.scratchDir, `${slug}-pr.diff`);
  writeFileSync(baseFile, texts.join('\n\n') || `${base} has no CLAUDE.md or AGENTS.md\n`);
  writeFileSync(diffFile, diff.stdout);
  const at = `${pr.ref} @${from.slice(0, 7)}`;
  post('claim', slug, `from pr ${at}`, repo.id);
  console.log(`Ready: ${dir} (branch ${branch} from pr ${at}${port === null ? '' : `, port ${port}`}); base text ${baseFile}, diff ${diffFile}`);
  console.warn(`warning: ${slug} holds ${view.author?.login ?? 'a deleted user'}'s PR ${at}${view.isCrossRepository ? ' (from a fork)' : ''}; nothing of it ran. Its install, build and check run their code on this machine: read the diff first`);
  return dir;
}
