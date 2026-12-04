// desk overlap: files changed by more than one open worktree of the same repo (committed vs
// origin/<defaultBranch>, plus uncommitted) or claimed by a teammate over comms, and changedFiles, which status and lenses read.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, worktreeList, baseRef, deskHome } from './config.mjs';
import { git } from './common.mjs';
import { todos } from './todo.mjs';

// Every branch touches these shared tables and fragments, so two branches or briefs naming them is no clash worth a warning.
// A repo tag `<id>:` (changedMap on a desk of several repos) is not part of the path.
const BOOKKEEPING = ['test/spawn-budget.json', 'docs/commands.md', 'openspec/inventory.md'];
const untag = (f) => f.replace(/^[^/:]+:/, '');
export const bookkeeping = (f) => {
  const p = untag(f);
  return BOOKKEEPING.includes(p) || p.startsWith('changelog.d/');
};

// "<head>: file, file": the files both sets hold, bookkeeping left out, sorted, at most 6 then (+n); undefined with none. `show` words each file.
function pairLine(head, a, b, show = (f) => f) {
  const both = [...a].filter((f) => b.has(f) && !bookkeeping(f)).sort();
  if (both.length) return `${head}: ${both.slice(0, 6).map(show).join(', ')}${both.length > 6 ? ` (+${both.length - 6})` : ''}`;
}

// The second branch to merge will need a rebase there. One line per pair: "a + b: file, file", bookkeeping files left out.
export function overlaps(changed) {
  const slugs = [...changed.keys()].sort();
  const out = [];
  for (let i = 0; i < slugs.length; i++)
    for (let j = i + 1; j < slugs.length; j++) out.push(pairLine(`${slugs[i]} + ${slugs[j]}`, changed.get(slugs[i]), changed.get(slugs[j])));
  return out.filter(Boolean);
}

// A teammate's live claim (comms events) sharing files with a local worktree: "x + y (alice, comms): file", as overlaps() words it, repo tag cut.
export function remoteOverlaps(changed, claims) {
  const out = [];
  for (const slug of [...changed.keys()].sort())
    for (const c of claims) out.push(pairLine(`${slug} + ${c.slug} (${c.author}, comms)`, changed.get(slug), c.files, untag));
  return out.filter(Boolean);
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
// `base` and `run` (a git runner): comms events pass a known base and a deadline-bound git.
export function changedFiles(dir, repo, base = baseRef(repo), run = git) {
  const files = new Set(run(dir, 'diff', '--name-only', '--no-renames', '-z', `${base}...HEAD`).split('\0').filter(Boolean));
  // shortcut: only statusPaths' parsing is tested, not the git flags; add a git-backed overlap test if they regress
  for (const f of statusPaths(run(dir, 'status', '--porcelain', '-z', '-uall'))) files.add(f);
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

// Repo paths a brief names: backticked words with a `/` and a file extension, `:line` / `:a-b` cut, `context/` dropped.
export function briefFiles(text) {
  const out = new Set();
  for (const [, w] of text.matchAll(/`([^`\s]+)`/g)) {
    const f = w.replace(/:\d+(-\d+)?$/, '');
    if (f.includes('/') && /\.\w+$/.test(f) && !f.startsWith('context/')) out.add(f);
  }
  return [...out];
}

// The paths on a brief's `Files:` line (its first line that starts `Files:`, after an optional `- `), `:line` / `:a-b` cut, a bare line ref (`:37`) left empty and dropped; undefined with no such line (todo start).
export function filesLine(text) {
  const line = /^(?:- )?Files:(.*)$/m.exec(text)?.[1];
  return line === undefined ? undefined : [...line.matchAll(/`([^`\s]+)`/g)].map(([, w]) => w.replace(/:\d+(-\d+)?$/, '')).filter(Boolean);
}

// The brief path (part 1) or the sha (part 2) of a todo's newest `ready: context/<file> @<sha>` note, or undefined (also `todo start`).
export const readyNote = (x, part = 1) => x.notes.map((n) => /^\S+ [^:]*: ready: (context\/\S+) @(\S*)/.exec(n)).filter(Boolean).pop()?.[part];

// T-id -> brief files of each open, unstarted todo with a ready note; an unreadable brief gives no entry.
export function readyMap(todos, read, multi) {
  const map = new Map();
  for (const x of todos.values()) {
    if (x.status !== 'open') continue;
    const file = readyNote(x);
    if (!file) continue;
    let text;
    try { text = read(file.slice('context/'.length)); } catch { continue; }
    const tag = multi ? `${x.area}:` : '';
    map.set(x.id, new Set(briefFiles(text).filter((f) => !bookkeeping(f)).map((f) => tag + f)));
  }
  return map;
}

export async function overlap() {
  const changed = changedMap(), { remoteClaims } = await import('./comms-events.mjs'); // dynamic: comms-events imports this file
  const lines = [...overlaps(changed), ...remoteOverlaps(changed, await remoteClaims())];
  if (lines.length) console.log(lines.join('\n'));
  const ready = overlaps(readyMap(todos(), (f) => readFileSync(join(deskHome(), 'context', f), 'utf8'), config().repos.length > 1));
  if (ready.length) console.log(`Ready briefs sharing files:\n${ready.join('\n')}`);
}
