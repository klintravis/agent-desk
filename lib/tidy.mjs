// `desk tidy [--apply] [--json]`: what finished work leaves behind. By default it only reports. --apply
// clears `owner` of proved-dead sessions, deletes proved orphans, drops token filter rows older than 30 days,
// raises one owner question for the rest, and moves todos closed over 14 days ago that nothing live reads, with their
// context entries, to archive/<yyyy-mm>/ (the lines unchanged: a move, not a close).
// It also rmdirs empty stray folders directly in the worktrees folder (rmdir only, never recursive). It never closes a todo and never writes board.jsonl. Deletion is final, so a path is only ever a validated
// slug plus a fixed suffix inside the streams or scratch folder: never a slug read from a todo or board line.
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { SLUG, config, worktreeList, gitRepos, projectPrefixes, isDeskProject } from './config.mjs';
import { TODO, fold, todos, archivedTodos, archiveTodos, afters, OPEN, PARKED, addTodos, writeTodo, withTodoLock } from './todo.mjs';
import { read, openClaims } from './board.mjs';
import { clean, samePath, readJsonl, tryOr } from './common.mjs';
import { flags } from './wt.mjs';
import { oldSavings, dropOldSavings } from './tokenfilter.mjs';

const HOUR = 3600e3;
const DEAD_MS = 24 * HOUR; // a session away overnight must survive; also the age an orphan file must reach
const STALE_MS = 14 * 24 * HOUR;
const SAVINGS_MS = 30 * 24 * HOUR; // `desk settings` and `desk tokens` read 7 days at most
const SCRATCH_SUFFIXES = ['-prompt.txt', '-settings.json', '-run.jsonl', '-run.jsonl.err'];

// A real folder's entries; a missing folder or a link to one elsewhere counts as empty.
// `follow` is only for the worktrees folder, which is configured and only ever reported on, never deleted from.
const list = (dir, follow = false) => { try { return (follow ? statSync(dir) : lstatSync(dir)).isDirectory() ? readdirSync(dir, { withFileTypes: true }) : []; } catch { return []; } };
const hours = (ms) => Math.floor(ms / HOUR);

// Newest modification time per session id (first 8 characters, what `owner` holds). Names and times only.
// shortcut: its own walk, not tokenRows': tidy counts subagents/ under every session folder even without a main .jsonl (test/tidy.test.mjs:110) and lists with lstat, skipping links; tokenRows reaches subagents only through a main .jsonl inside its hours window. Upgrade when one walk with explicit options for orphan subagents and links is wanted.
function transcriptTimes(c) {
  const root = join(homedir(), '.claude', 'projects'), prefixes = projectPrefixes(c), newest = new Map();
  const see = (id, file) => { try { newest.set(id, Math.max(newest.get(id) ?? 0, statSync(file).mtimeMs)); } catch { /* gone since the listing */ } };
  for (const proj of list(root).filter((e) => e.isDirectory() && isDeskProject(prefixes, e.name))) {
    const dir = join(root, proj.name);
    for (const e of list(dir)) {
      if (e.isFile() && e.name.endsWith('.jsonl')) see(e.name.slice(0, 8), join(dir, e.name));
      else if (e.isDirectory()) for (const s of list(join(dir, e.name, 'subagents'))) if (s.isFile() && s.name.endsWith('.jsonl')) see(e.name.slice(0, 8), join(dir, e.name, 'subagents', s.name));
    }
  }
  return newest;
}

function owners(t, claims, times, now) {
  const dead = [], unknownOwners = [];
  for (const x of t.values()) {
    if (!OPEN.has(x.status) || !x.owner || x.owner === 'owner' || claims.some((c) => c.from === x.owner)) continue;
    const m = times.get(x.owner);
    if (m === undefined) unknownOwners.push({ id: x.id, owner: x.owner, title: x.title });
    else if (now - m >= DEAD_MS) dead.push({ id: x.id, owner: x.owner, title: x.title, hours: hours(now - m) });
  }
  return { dead, unknownOwners };
}

// The one place a candidate path is made: a regular file directly in `dir`, a valid slug, a fixed suffix.
function candidateFiles(dir, suffixes) {
  return list(dir).flatMap((e) => {
    const suffix = e.isFile() && suffixes.find((s) => e.name.endsWith(s));
    const slug = suffix ? e.name.slice(0, -suffix.length) : '';
    return SLUG.test(slug) ? [{ path: join(dir, slug + suffix), dir, slug }] : [];
  });
}

// shortcut: age is per file, so a `desk stream --desk` run past 24 hours with no todo can lose its prompt and idle .err, keep a slug's files together if streams run that long.
function orphans(c, t, lines, wtSlugs, now) {
  const wtsExist = existsSync(c.worktreesDir);
  const openSlugs = new Set([...t.values()].filter((x) => OPEN.has(x.status)).map((x) => x.slug));
  const history = new Set([...t.values()].map((x) => x.slug));
  for (const l of lines) { history.add(l.slug); if (typeof l.slug === 'string' && l.slug.startsWith('desk-')) history.add(l.slug.slice(5)); }
  const found = [], kept = [];
  for (const f of [...candidateFiles(join(c.home, 'streams'), ['.md']), ...candidateFiles(c.scratchDir, SCRATCH_SUFFIXES)]) {
    const keep = (reason) => kept.push({ file: f.path, slug: f.slug, reason });
    let m;
    try { m = lstatSync(f.path).mtimeMs; } catch { continue; } // gone since the listing
    if (!wtsExist) keep('worktrees folder missing: the absence of a worktree proves nothing');
    else if (wtSlugs.has(f.slug) || openSlugs.has(f.slug)) continue; // in use: normal, not listed
    else if (now - m < DEAD_MS) keep('modified less than 24 hours ago');
    else if (!history.has(f.slug)) keep("no board line or todo carries this slug: not provably the desk's own");
    else found.push({ file: f.path, dir: f.dir, slug: f.slug });
  }
  return { orphans: found, kept };
}

// Folders in the worktrees folder that no configured repo's `git worktree list` names. Only an `empty` one is ever
// deleted (deleteStrays). A repo whose listing fails cannot vouch for its folders, so they are kept, not stray.
// `outside`: registered worktrees that live elsewhere (not the main checkout, not bare). Report only.
function strayFolders(c) {
  const known = new Set(), failed = new Set(), repos = gitRepos(c), outside = [], wtsHome = samePath(c.worktreesDir);
  for (const r of repos) {
    const g = spawnSync('git', ['-C', r.path, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' });
    if (g.status !== 0) { failed.add(r.id); continue; }
    g.stdout.split(/\r?\n\r?\n/).forEach((rec, i) => {
      const lines = rec.split(/\r?\n/), path = lines.find((l) => l.startsWith('worktree '))?.slice(9);
      if (!path) return;
      known.add(samePath(path));
      if (i > 0 && !lines.includes('bare') && samePath(dirname(path)) !== wtsHome) outside.push({ dir: path, repo: r.id });
    });
  }
  const strays = [], kept = [];
  for (const e of list(c.worktreesDir, true)) {
    const repo = e.isDirectory() && repos.find((r) => e.name.startsWith(r.worktreePrefix) && SLUG.test(e.name.slice(r.worktreePrefix.length)));
    if (!repo) continue;
    const dir = join(c.worktreesDir, e.name);
    if (failed.has(repo.id)) kept.push({ file: dir, slug: e.name.slice(repo.worktreePrefix.length), reason: `git worktree list failed for repo ${repo.id}: cannot tell whether this folder is a leftover` });
    else if (!known.has(samePath(dir))) strays.push({ dir, repo: repo.id, empty: (() => { try { return readdirSync(dir).length === 0; } catch { return false; } })() });
  }
  return { strays, kept, outside };
}

// Report only. A git failure (or no head) skips the claim: no proof of "no commits since" means no listing.
function silentClaims(claims, lines, times, wts, now) {
  const out = [];
  for (const k of claims) {
    const w = wts.find((x) => x.slug === k.slug);
    if (!w || !SLUG.test(k.slug)) continue;
    const posted = Math.max(0, ...lines.filter((l) => l.from === k.from).map((l) => Date.parse(l.ts) || 0));
    const seen = Math.max(posted, times.get(k.from) ?? 0);
    if (now - seen < DEAD_MS) continue;
    const g = spawnSync('git', ['-C', w.dir, 'log', '-1', '--format=%ct', 'HEAD'], { encoding: 'utf8' });
    const commit = Number(g.stdout.trim()) * 1000;
    if (g.status !== 0 || !commit || !(commit <= Date.parse(k.ts))) continue;
    out.push({ slug: k.slug, from: clean(k.from, 40), hours: hours(now - seen), release: `desk board post release ${k.slug} "silent"` });
  }
  return out;
}

function candidates(t, lines, claims, wtSlugs, now) {
  const merged = new Set(lines.filter((l) => l.kind === 'merged').map((l) => l.slug));
  const out = [];
  for (const x of t.values()) {
    if (!OPEN.has(x.status)) continue;
    const kids = [...t.values()].filter((k) => k.parent === x.id);
    const old = now - Date.parse(x.updated) >= STALE_MS;
    const add = (kind, reason) => out.push({ id: x.id, title: x.title, kind, reason });
    // Also an open follow-up only tagged with the slug, which wt merge leaves open: tidy only lists it for the owner to close or keep.
    if (x.slug && merged.has(x.slug) && !wtSlugs.has(x.slug)) add('finished', `slug ${x.slug} is merged and has no worktree`);
    else if (kids.length && !kids.some((k) => OPEN.has(k.status))) add('finished', 'all its children are closed');
    else if (x.area === 'watch') {
      // shortcut: no done timestamp, so "done" is the source's `updated`; a later note on it restarts the clock. Upgrade: store `closed` on done/drop.
      const src = t.get(/\((T-\d+)\)\s*$/.exec(x.title)?.[1]);
      if (src?.status === 'done' && now - Date.parse(src.updated) >= STALE_MS) add('watch', `source ${src.id} done ${src.updated.slice(0, 10)}, over 14 days ago`);
      else if (old) add('watch', 'on watch, not updated for 14 days');
    }
    else if (old && x.area !== 'owner' && !PARKED.has(x.area) && !kids.length && !claims.some((c) => c.slug === x.slug)) add('stale', 'not updated for 14 days');
  }
  return out;
}

// The todos tidy --apply may move to the archive, id -> 'yyyy-mm' (the UTC month of the closing line). Closed: the newest
// line setting done or dropped has a readable ts over 14 days old and the todo still folds closed. Kept: an id not T-<n> or
// the highest; source tidy (raiseQuestion reads it); a slug with an open claim; merged into an open branch, or into a branch
// merged into one, and so on (fragmentGate walks the same chain); a ticket link. Then, until nothing changes, a todo that
// stays and names one as parent or after keeps it.
const INTO = /merged into (\S+) \([^()]*\)$/, TICKET = /context: tickets\/[^/]+\/ticket\.md$/;
function archivable(lines, claims, prefixes, now) {
  const t = fold(lines), closedAt = new Map(), slugs = new Set(claims.map((k) => k.slug));
  const branches = new Set(claims.flatMap((k) => prefixes.map((p) => p + k.slug)));
  for (let size = -1; size !== branches.size;) {
    size = branches.size;
    for (const x of t.values()) if (x.status === 'done' && x.slug && x.notes.some((n) => branches.has(INTO.exec(n)?.[1]))) for (const p of prefixes) branches.add(p + x.slug);
  }
  for (const l of lines) if (['done', 'dropped'].includes(l.set?.status)) closedAt.set(l.id, l.ts);
  const num = (id) => (/^T-\d+$/.test(id) ? Number(id.slice(2)) : NaN), top = Math.max(0, ...[...t.keys()].map(num).filter((n) => n >= 0));
  const out = new Map();
  for (const x of t.values()) {
    const ts = closedAt.get(x.id), at = typeof ts === 'string' ? Date.parse(ts) : NaN;
    if (!['done', 'dropped'].includes(x.status) || !(now - at > STALE_MS) || !(num(x.id) < top) || x.source === 'tidy' || (x.slug && slugs.has(x.slug))) continue;
    if (x.notes.some((n) => TICKET.test(n) || branches.has(INTO.exec(n)?.[1]))) continue;
    out.set(x.id, new Date(at).toISOString().slice(0, 7));
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const x of t.values()) if (!out.has(x.id)) for (const p of [x.parent, ...afters(x)]) if (out.delete(p)) changed = true;
  }
  return out;
}

// After the archive's lock: each entry directly in context/ named <id>.* or <id>-* of an archived todo that todo.jsonl no
// longer holds is renamed into its archive/<yyyy-mm>/context/ (never copied or deleted; a link moves as a link). Driven by
// the archive, so an entry an earlier run left behind moves too. A name taken there stays and is reported. An entry a note
// of a todo still in todo.jsonl names (`ready: context/T-5-brief.md`) stays: the stale-brief check and overlap read it.
function moveContext(home) {
  const dir = join(home, 'context'), names = list(dir).map((e) => e.name).filter((n) => /^T-\d+[.-]/.test(n));
  if (!names.length) return [];
  const live = todos(), arc = archivedTodos(live), moved = [], failed = [];
  const named = new Set([...live.values()].flatMap((x) => x.notes.flatMap((n) => [...n.matchAll(/context\/([^\s/]+)/g)].map((m) => m[1]))));
  for (const n of names) {
    const x = arc.get(/^T-\d+/.exec(n)[0]);
    if (!x || named.has(n)) continue;
    const from = join(dir, n), to = join(home, x.archived, 'context', n);
    if (tryOr(() => lstatSync(to), null)) { failed.push({ action: 'failed', file: from, error: `${x.archived}/context/${n} already exists; both left as they are` }); continue; }
    try { mkdirSync(dirname(to), { recursive: true }); renameSync(from, to); moved.push(n); } catch (e) { failed.push({ action: 'failed', file: from, error: e.code ?? e.message }); }
  }
  return [...(moved.length ? [{ action: 'moved', files: moved }] : []), ...failed];
}

// Re-reads each todo under the todo lock before clearing: an owner set since the snapshot (`desk todo start`) survives.
// An injected writer (a test) writes no file, so it takes no lock.
export function clearDead(dead, current = todos, write = writeTodo) {
  return (write === writeTodo ? withTodoLock : (fn) => fn())(() => {
    const out = [];
    for (const d of dead) {
      const x = current().get(d.id);
      if (!x || x.owner !== d.owner || !OPEN.has(x.status)) continue;
      write(d.id, { owner: '', note: `tidy: cleared owner ${clean(d.owner, 40)}, transcript last written ${d.hours} hours ago` });
      out.push({ action: 'cleared', id: d.id, owner: d.owner });
    }
    return out;
  });
}

// Refuses anything not directly inside its own folder, whatever built the path.
export function deleteOrphans(found, remove = unlinkSync) {
  return found.map((o) => {
    if (dirname(resolve(o.file)) !== resolve(o.dir)) return { action: 'failed', file: o.file, error: 'outside its folder, not deleted' };
    try { remove(o.file); return { action: 'deleted', file: o.file }; } catch (e) { return e.code === 'ENOENT' ? { action: 'deleted', file: o.file } : { action: 'failed', file: o.file, error: e.code ?? e.message }; } // ENOENT: another session's tidy got there first
  });
}

// Non-recursive rmdir: the OS refuses a folder that holds anything (a file or link that appeared since the listing),
// so nothing is lost and no link is followed. `parent` is the worktrees folder as configured (a link is fine).
export function deleteStrays(found, parent, remove = rmdirSync) {
  return found.filter((s) => s.empty).map((s) => {
    if (dirname(resolve(s.dir)) !== resolve(parent)) return { action: 'failed', file: s.dir, error: 'outside its folder, not deleted' };
    try { remove(s.dir); return { action: 'deleted', file: s.dir }; } catch (e) { return e.code === 'ENOENT' ? { action: 'deleted', file: s.dir } : { action: 'failed', file: s.dir, error: e.code ?? e.message }; }
  });
}

export function raiseQuestion(found, current = todos, write = writeTodo) {
  const t = current(); // fresh: a todo added since the snapshot keeps its id
  const earlier = [...t.values()].filter((x) => x.source === 'tidy');
  if (earlier.some((x) => OPEN.has(x.status))) return [];
  const asked = new Set(earlier.flatMap((x) => String(x.tidyIds ?? '').split(',')));
  const fresh = found.filter((c) => !asked.has(c.id));
  if (!fresh.length) return [];
  const tidyIds = fresh.map((c) => c.id).join(',');
  // tidyIds holds every id: the list in why may be cut.
  const names = clean(fresh.map((c) => `${c.id} ${c.kind}`).join(', '), 800);
  const [id] = addTodos([{ title: clean(`Tidy: ${fresh.length} ${fresh.length === 1 ? 'todo looks' : 'todos look'} finished, stale or forgotten`, 160), status: 'open', area: 'owner', size: 'small', source: 'tidy', tidyIds,
    summary: 'Review what desk tidy found',
    why: clean(`Tidy found: ${names}`, 1000),
    options: [{ label: 'Close them one by one', why: 'Close the ones that are over; desk tidy lists them' }, { label: 'Keep them all open', why: 'Tidy will not ask about these again' }] }], current, write);
  return [{ action: 'raised', id, tidyIds }];
}

const folders = (months) => [...new Set(months)].sort().map((m) => `archive/${m}`).join(', ');
function textReport(r) {
  const section = (title, rows) => (rows.length ? [title, ...rows.map((s) => `  ${s}`)] : []);
  const out = [
    ...section('Dead owners (--apply clears them):', r.dead.map((d) => `${d.id} ${d.owner}, transcript ${d.hours}h old: ${d.title}`)),
    ...section('Unknown owners (no transcript found, never cleared):', r.unknownOwners.map((d) => `${d.id} ${d.owner}: ${d.title}`)),
    ...section('Orphan files (--apply deletes them):', r.orphans.map((o) => o.file)),
    ...section('Kept:', r.kept.map((k) => `${k.file}: ${k.reason}`)),
    ...section('Stray worktree folders (git does not know them; --apply removes the empty ones, never one that holds files):', r.strayFolders.map((s) => `${s.dir} (repo ${s.repo}${s.empty ? ', empty' : ''})`)),
    ...section('Worktrees outside the worktrees folder (never removed; git worktree remove <dir> once done):', r.outsideWorktrees.map((s) => `${s.dir} (repo ${s.repo})`)),
    ...section('Silent claims (never released by tidy; run the command to release):', r.silentClaims.map((s) => `${s.slug} (${s.from}), silent ${s.hours}h: ${s.release}`)),
    ...section('Review candidates (never closed; --apply asks the owner once):', r.candidates.map((x) => `${x.id} ${x.kind}, ${x.reason}: ${x.title}`)),
    ...section('Old token filter rows (older than 30 days; --apply drops them):', r.filterSavings.old ? [`${r.filterSavings.file}: ${r.filterSavings.old} rows`] : []),
    ...(r.archivable.length ? [`Archivable: ${r.archivable.length} closed todos (--apply moves them to ${folders(r.archivable.map((x) => x.month))})`] : []),
    ...section('Applied:', r.applied.map((a) => (a.action === 'cleared' ? `cleared owner of ${a.id} (${a.owner})` : a.action === 'deleted' ? `deleted ${a.file}` : a.action === 'raised' ? `raised ${a.id} for ${a.tidyIds}` : a.action === 'pruned' ? `dropped ${a.rows} old rows from ${a.file}`
      : a.action === 'archived' ? `archived ${a.ids.length} todos to ${folders(a.months)}` : a.action === 'moved' ? `moved ${a.files.length} context entries to archive/` : `could not change ${a.file}: ${a.error}`))),
  ];
  return out.length ? out.join('\n') : 'Nothing to tidy.';
}

export function tidy(argv) {
  const { f, rest } = flags(argv, ['apply', 'json']);
  if (rest.length) throw new Error(`takes no arguments, got "${rest[0]}"`);
  // One snapshot before any write: a clear line resets `updated`, which must not hide a stale todo from this run's question.
  // The transcript walk comes first: it is slow, and a todo started or added during it must be in the snapshot.
  const c = config(), times = transcriptTimes(c), rows = readJsonl(TODO()), t = fold(rows), lines = read(), now = Date.now();
  const claims = openClaims(lines), wts = worktreeList(c), wtSlugs = new Set(wts.map((w) => w.slug));
  // the archive judges again under its lock, on the lines as they are then; the claims stay this snapshot's
  const prefixes = [...new Set(c.repos.map((r) => r.branchPrefix))], pick = (ls) => archivable(ls, claims, prefixes, now);
  const o = orphans(c, t, lines, wtSlugs, now), s = strayFolders(c);
  const savingsCutoff = now - SAVINGS_MS;
  const report = { ...owners(t, claims, times, now), orphans: o.orphans, kept: [...o.kept, ...s.kept], strayFolders: s.strays, outsideWorktrees: s.outside, silentClaims: silentClaims(claims, lines, times, wts, now), candidates: candidates(t, lines, claims, wtSlugs, now), archivable: [...pick(rows)].map(([id, month]) => ({ id, month })), filterSavings: oldSavings(c.home, savingsCutoff), applied: [] };
  if (f.apply) {
    report.applied.push(...clearDead(report.dead));
    report.applied.push(...deleteOrphans(report.orphans), ...deleteStrays(report.strayFolders, c.worktreesDir), ...raiseQuestion(report.candidates), ...dropOldSavings(c.home, savingsCutoff));
    // last: its one read under the lock sees what clearDead and raiseQuestion wrote
    report.applied.push(...[archiveTodos(pick)].filter(Boolean), ...moveContext(c.home));
  }
  console.log(f.json ? JSON.stringify(report, null, 2) : textReport(report));
}
