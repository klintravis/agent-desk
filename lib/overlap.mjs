// desk overlap: files changed by more than one open worktree of the same repo (committed vs
// origin/<defaultBranch>, plus uncommitted), and changedFiles, which status and lenses read.
import { config, worktreeList, baseRef } from './config.mjs';
import { git } from './common.mjs';

// The second branch to merge will need a rebase there. One line per pair: "a + b: file, file".
export function overlaps(changed) {
  const slugs = [...changed.keys()].sort();
  const out = [];
  for (let i = 0; i < slugs.length; i++)
    for (let j = i + 1; j < slugs.length; j++) {
      const b = changed.get(slugs[j]);
      const both = [...changed.get(slugs[i])].filter((f) => b.has(f)).sort();
      if (both.length) out.push(`${slugs[i]} + ${slugs[j]}: ${both.slice(0, 6).join(', ')}${both.length > 6 ? ` (+${both.length - 6})` : ''}`);
    }
  return out;
}

// `git status --porcelain -z` paths: unquoted, the new name of a rename (its old name is the next entry).
export function statusPaths(z) {
  const e = z.split('\0'), out = [];
  for (let i = 0; i < e.length; i++) {
    if (e[i].length < 4) continue;
    out.push(e[i].slice(3));
    if (/[RC]/.test(e[i].slice(0, 2))) i++;
  }
  return out;
}

// Files a worktree changed: committed against its base ref, plus uncommitted and untracked (also `desk lenses`).
export function changedFiles(dir, repo) {
  const files = new Set(git(dir, 'diff', '--name-only', '--no-renames', '-z', `${baseRef(repo)}...HEAD`).split('\0').filter(Boolean));
  // shortcut: only statusPaths' parsing is tested, not the git flags; add a git-backed overlap test if they regress
  for (const f of statusPaths(git(dir, 'status', '--porcelain', '-z', '-uall'))) files.add(f);
  return files;
}

// slug -> files each open worktree changed (repo-tagged when the desk has several repos).
export function changedMap() {
  const changed = new Map(), cf = config();
  for (const { slug, dir, repo } of worktreeList(cf)) {
    const tag = cf.repos.length > 1 ? `${repo.id}:` : ''; // same path in two repos is no overlap
    try { changed.set(slug, new Set([...changedFiles(dir, repo)].map((f) => tag + f))); } catch { /* a worktree mid-removal */ }
  }
  return changed;
}

export const currentOverlaps = () => overlaps(changedMap());

export function overlap() {
  const lines = currentOverlaps();
  if (lines.length) console.log(lines.join('\n'));
}
