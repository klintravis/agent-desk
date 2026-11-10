// desk todo: one tracker for desk tooling and repo work (todo.jsonl, committed), and the todo rules wt, tidy, lenses, status and decide read.
import { readFileSync, existsSync, statSync, rmSync, openSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { deskHome, config, repoFor } from './config.mjs';
import { schema } from './schema.mjs';
import { hasSecret } from '../hooks/secretpatterns.mjs';
import { at, me, clean, readJsonl, appendJsonl, tryOr } from './common.mjs';

export const TODO = at('todo.jsonl');

// shortcut: two waiters can both break the same stale lock in one instant; it only goes stale after a crash or a failed release.
export function takeLock(lock, staleMs = 5000, giveUpMs = 30000) {
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (const start = Date.now(); ;) {
    try { closeSync(openSync(lock, 'wx')); return; } catch (e) { if (!['EEXIST', 'EPERM'].includes(e.code)) throw e; } // EPERM: Windows, a lock pending delete
    try { if (Date.now() - statSync(lock).mtimeMs > staleMs) rmSync(lock, { force: true }); } catch {} // gone or locked: just try again
    if (Date.now() - start > giveUpMs) throw new Error(`${lock} held over ${giveUpMs / 1000} s; delete it if no desk command is running`);
    Atomics.wait(nap, 0, 0, 5 + Math.random() * 15);
  }
}

// Each line sets fields on one todo; a todo's state is all its lines merged in order. Never rewritten.
// An outside work item (later: a Jira issue) is a parent todo with its key in a field (a new schema field, e.g. `--jira PROJ-123`; the commands refuse a flag the schema lacks).
// Area: a repo id, `desk` (desk tooling), `owner` (owner decisions), `watch` (a shipped fact not yet
// verified live; closed with `todo done T-n --why "<verified how>"`) or `idea` (a thought, not work; promote
// with `todo set T-n --area <repo id>`). Legacy `repo` means the first repo.
// TODO: todo add <title words> [--area <repo id>|desk|owner|watch|idea] [--size tiny|small|medium|large] [--prio N]
//                         [--why ".."] [--summary "<~50 chars, the Desk pane's one row>"] [--parent T-n] [--after T-n] [--change <spec change>] [--tasks 2.1-2.3] [--model sonnet/medium]
//                         [--kind fix|feature|refactor|perf|docs]
//                         [--option "<label>: <why>"]...   (an owner decision's choices, 2-4, recommendation first, label at most 60 characters; `why` is then the context)
//                         (--after T-n: the todo waits while T-n is open, T-n must not be or wait on the todo or its parent; `set --after ""` clears it)
//                         (no --area: the only repo; with several repos --area is required; --prio must be an integer;
//                          `--` ends the flags, so a title may start with "--": todo add -- "--foo")
//        todo split T-n "<child title>" ["<child title>" ...]   (children inherit area/change/prio)
//        todo start T-n [--slug <worktree slug>]   (status active, owner = this session; a --kind other than docs needs an `accept:` note first)
//        todo done|drop|block|open T-n [--why ".."] [--note ".."]   (both are kept as one note)
//        todo set T-n --field value ...            (a schema field except id, created, notes: title, prio, size, slug, model, state, next, ...; an unknown flag exits 1)
//                                                  (handoff: --state "<built/reviewed, head, CI>" --next "<next step>")
//        todo note T-n <text words>   (all words are joined; empty text or over 1000 characters exits 1; a note is never cut)
//        todo list [--area x] [--all]   |   next [--area x]   |   show T-n
export const OPEN = new Set(['open', 'active', 'blocked']);
// The change kinds of the orchestrate skill's Approach by kind table. Every kind but docs needs an `accept:` note to start.
const CHANGE_KINDS = ['fix', 'feature', 'refactor', 'perf', 'docs'];
export const needsClaim = (x) => !!x.kind && x.kind !== 'docs' && !x.notes.some((n) => /^\S+ [^:]*: accept: /.test(n)); // a note is `<date> <from>: <text>`

export function fold(lines) {
  const t = new Map();
  for (const l of lines) {
    if (typeof l?.id !== 'string' || !l.id || !l.set) continue;
    const cur = t.get(l.id) ?? { id: l.id, created: l.ts, notes: [] };
    // a bad old line may set `id` or `notes` (a string): `id` is ignored, `notes` text is kept as notes; `created` and
    // `updated` never come from a line either
    const { note, notes, id, created, updated, ...set } = l.set;
    Object.assign(cur, set, { id: l.id, updated: l.ts });
    cur.notes.push(...[].concat(notes ?? []).filter(Boolean).map(String));
    if (note) cur.notes.push(`${String(l.ts ?? '').slice(0, 10)} ${l.from}: ${note}`);
    t.set(l.id, cur);
  }
  return t;
}
export const todos = () => fold(readJsonl(TODO()));

export const nextId = (t) => `T-${Math.max(0, ...[...t.keys()].map((k) => Number(k.slice(2)) || 0)) + 1}`;
export const writeTodo = (id, set) => appendJsonl(TODO(), { ts: new Date().toISOString(), from: me(), id, set });

// Appends new todos and returns their ids. Reading the highest id and appending happen under one desk-wide lock
// (todo.jsonl.lock), so parallel adds from several sessions never take the same id.
export function addTodos(sets, current = todos, write = writeTodo) {
  // The lock guards todo.jsonl; an injected writer (a test) writes no file.
  const lock = write === writeTodo && `${TODO()}.lock`;
  if (lock) takeLock(lock);
  try {
    const t = current();
    return sets.map((set) => { const id = nextId(t); write(id, set); t.set(id, set); return id; });
  } finally {
    if (lock) try { rmSync(lock, { force: true }); } catch (e) { if (!['EPERM', 'EBUSY'].includes(e.code)) throw e; } // Windows: an indexer can hold it; it goes stale
  }
}
// An area filter is one area or a list (a repo id plus legacy `repo`); none = every area.
const inArea = (x, area) => !area || [].concat(area).includes(x.area);

const children = (t, id) => [...t.values()].filter((x) => x.parent === id);
export const order = (a, b) => (a.prio ?? 50) - (b.prio ?? 50) || Number(a.id.slice(2)) - Number(b.id.slice(2));

// The next todo to pick: open (not active/blocked), no open children (an idea child counts only under an idea), no open `after` blocker
// (a blocker id that names no todo does not block), highest priority.
// Owner decisions, watch items and ideas are not work: only `next --area owner|watch|idea` returns them.
export function next(t, area) {
  return [...t.values()].filter((x) => x.status === 'open' && !OPEN.has(t.get(x.after)?.status) &&(area ? inArea(x, area) : !['owner', 'watch', 'idea'].includes(x.area)) && !children(t, x.id).some((c) => OPEN.has(c.status) && (c.area !== 'idea' || x.area === 'idea'))).sort(order)[0]; // an idea child never holds back its work parent
}

export const todoLine = (x) => `${x.id} [${x.status}${x.owner && x.status === 'active' ? ' ' + x.owner : ''}] ${x.title}` +
  [x.area, x.kind, x.size, x.prio !== undefined && `p${x.prio}`, x.change && `${x.change}${x.tasks ? ' ' + x.tasks : ''}`, x.slug && `wt:${x.slug}`, x.after && `after ${x.after}`, x.model].filter(Boolean).map((s) => ` · ${s}`).join('');

export function tree(t, { area, all } = {}) {
  // Kickoff reads the plain list for work, so ideas stay out of it unless asked for.
  const shown = (x) => (all || OPEN.has(x.status)) && inArea(x, area) && (all || area || x.area !== 'idea');
  const out = [];
  const walk = (x, depth) => { out.push('  '.repeat(depth) + todoLine(x)); for (const c of children(t, x.id).sort(order)) if (shown(c)) walk(c, depth + 1); };
  // A todo whose parent is not shown starts its own tree, so a filter never hides it behind that parent.
  for (const x of [...t.values()].filter((x) => !x.parent || !t.has(x.parent) || !shown(t.get(x.parent))).sort(order)) if (shown(x)) walk(x, 0);
  return out.join('\n') || 'no todos';
}

function flags(argv) {
  const f = Object.create(null), rest = [], option = []; // no prototype: `--__proto__ x` is a flag like any other
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--') { rest.push(...argv.slice(i + 1)); break; } // end of flags: what follows is text, even "--foo"
    if (!argv[i].startsWith('--')) { rest.push(argv[i]); continue; }
    const k = argv[i].slice(2);
    if (k === 'all') { f.all = true; continue; } // value-less: never eats the next argument
    if (k === 'options') { console.error('--options is not a flag: give each option with --option "<label>: <why>"'); process.exit(1); }
    const v = argv[i + 1];
    // After clean: a label is stored cleaned, so a leading space or control character must not carry `--pick 3` past this.
    if (v === undefined || clean(v).startsWith('--')) { console.error(`--${k} needs a value; a title starting with -- goes after --`); process.exit(1); }
    if (k === 'option') option.push(v); else f[k] = v;
    i++;
  }
  if (option.length) f.options = parseOptions(option);
  if ('preview' in f) f.preview = parsePreview(f.preview);
  if ('kind' in f && !CHANGE_KINDS.includes(f.kind)) { console.error(`--kind is one of ${CHANGE_KINDS.join(', ')}; got "${f.kind}"`); process.exit(1); }
  if ('prio' in f) {
    if (!/^-?\d+$/.test(f.prio ?? '')) { console.error(`--prio needs an integer, got ${f.prio === undefined ? 'nothing' : `"${f.prio}"`}`); process.exit(1); }
    f.prio = Number(f.prio);
  }
  if ('status' in f) {
    const states = schema('todo').properties.set.properties.status.enum;
    if (!states.includes(f.status)) { console.error(`--status must be one of ${states.join(', ')}`); process.exit(1); }
  }
  for (const k of ['id', 'created', 'notes']) if (k in f) { console.error(`--${k} is the todo's own bookkeeping and cannot be set${k === 'notes' ? '; add a note with `todo note`' : ''}`); process.exit(1); }
  // A note is never cut (an `accept:` claim would lose its expected result): over 1000 characters writes nothing.
  if (typeof f.note === 'string' && clean(f.note, Infinity).length > 1000) { console.error(`the note is ${clean(f.note, Infinity).length} characters, over 1000; nothing was written`); process.exit(1); }
  for (const k of Object.keys(f)) if (typeof f[k] === 'string') f[k] = capped(k, f[k], k === 'title' ? 160 : (k === 'why' || k === 'note') ? 1000 : k === 'summary' ? 60 : 300); // an old owner question's why holds its options; a summary is one pane row
  return { f, rest };
}

// clean() plus a stderr warning when the cap cut text off.
function capped(field, s, n) {
  const all = clean(s, Infinity);
  if (all.length > n) console.error(`warn: ${field} cut to its ${n}-character cap`);
  return all.slice(0, n);
}

// `--option "<label>: <why>"`, split at the first `: `. The dialogs take 2-4 short labels, and a label is what a choice records.
function parseOptions(raw) {
  const die = (m) => { console.error(`--option: ${m}`); process.exit(1); };
  if (raw.length < 2 || raw.length > 4) die(`give 2 to 4 options, recommendation first; got ${raw.length}`);
  const opts = raw.map((v) => {
    const s = clean(v, Infinity), i = s.indexOf(': ');
    const label = (i < 0 ? s : s.slice(0, i)).trim(), why = i < 0 ? '' : capped('option why', s.slice(i + 2), 1000);
    if (!label) die(`an option needs a label before the first ": ": ${clean(v, 60)}`);
    if (label.length > 60) die(`the label is over 60 characters, put the rationale after the first ": ": ${label.slice(0, 60)}...`);
    return why ? { label, why } : { label };
  });
  if (new Set(opts.map((o) => o.label)).size !== opts.length) die('two options have the same label');
  return opts;
}

// `--preview <file>`: the rows an owner decision's Confirm selects from. Refused whole, never cut (a cut id would name another row),
// and a message names the row and field, never the value. A preview lands in todo.jsonl, which is committed: so hasSecret runs on every string.
const ROW_ID = /^[^,\s]{1,40}$/; // ids cross argv joined by "," and typed /decide splits on whitespace
function parsePreview(path) {
  const die = (m) => { console.error(`--preview: ${m}; nothing was written`); process.exit(1); };
  let rows;
  try { rows = JSON.parse(readFileSync(path, 'utf8')); } catch { die(`${clean(path, 100)} cannot be read as JSON`); }
  if (!Array.isArray(rows) || !rows.length || rows.length > 500) die('the file must hold an array of 1 to 500 rows');
  const seen = new Set();
  return rows.map((r, i) => {
    const at = (field, why) => die(`row ${i + 1}, ${field}: ${why}`);
    if (r === null || typeof r !== 'object' || Array.isArray(r)) at('row', 'must be an object');
    for (const k of Object.keys(r)) if (!['id', 'kind', 'title', 'parent', 'labels'].includes(k)) at(clean(k, 40), 'is not a preview field');
    const str = (field, v, max) => {
      if (typeof v !== 'string') at(field, 'must be a string');
      if (hasSecret(v)) at(field, 'holds something shaped like a secret, and todo.jsonl is committed');
      const s = clean(v, Infinity);
      if (!s || s.length > max) at(field, `must be 1 to ${max} characters`);
      return s;
    };
    const out = { id: str('id', r.id, 40), kind: str('kind', r.kind, 40), title: str('title', r.title, 160) };
    if (!ROW_ID.test(out.id)) at('id', 'must not hold a comma or whitespace');
    if (seen.has(out.id)) at('id', 'is a duplicate');
    seen.add(out.id);
    if ('parent' in r) { out.parent = str('parent', r.parent, 40); if (!ROW_ID.test(out.parent)) at('parent', 'must not hold a comma or whitespace'); }
    if ('labels' in r) {
      if (!Array.isArray(r.labels) || r.labels.length > 10) at('labels', 'must be an array of at most 10 strings');
      out.labels = r.labels.map((l) => str('labels', l, 40));
    }
    return out;
  });
}

// Todo commands refuse what they would ignore or store as junk: a flag not in `ok`, or words past the id (`max` = words in all).
// The message names the junk, cut by clean(), and exits 1 before anything is written.
function onlyArgs(cmd, f, rest, ok, max) {
  const bad = Object.keys(f).map((k) => k === 'options' ? 'option' : k).filter((k) => !ok.includes(k)).map((k) => `--${clean(k, 40)}`); // flags() turns --option into f.options
  if (rest.length > max) bad.push(...rest.slice(max).map((w) => `"${clean(w, 40)}"`));
  if (bad.length) {
    const hint = ok.length ? `; it takes ${ok.length > 4 ? `a todo field: ${ok.join(', ')}` : ok.map((k) => `--${k}`).join(' and ')}` : cmd === 'note' ? '; text with a word starting with -- goes after --' : '';
    console.error(`todo ${cmd} does not take ${bad.join(', ')}${hint}`); process.exit(1);
  }
}

export function todo([cmd, ...argv]) {
  const { f, rest } = flags(argv);
  const t = todos();
  const need = (id) => { if (!t.has(id)) { console.error(`no todo ${id}`); process.exit(1); } return t.get(id); };
  const refuse = (m) => { console.error(m); process.exit(1); };
  // does `from` wait, through `after` links and its children, on `target`? (the graph is static: statuses do not matter)
  const waitsOn = (from, target, seen = new Set()) => !!target && !seen.has(from) && (from === target || [t.get(from)?.after, ...children(t, from).map((c) => c.id)].some((n) => n && waitsOn(n, target, seen.add(from))));
  const mutate = (id, set) => {
    // the parent must exist and must not be the todo or one of its descendants; `seen` stops a loop already in the file
    if (set.parent) need(set.parent);
    for (let p = set.parent, seen = new Set(); p && !seen.has(p); p = t.get(p)?.parent) {
      if (p === id) { console.error(`${id} cannot be its own ancestor`); process.exit(1); }
      seen.add(p);
    }
    // its own old `after` is replaced when `after` is also set
    if (set.parent && [...children(t, id).map((c) => c.id), 'after' in set ? '' : t.get(id)?.after].some((n) => n && waitsOn(n, set.parent))) refuse(`${id} waits on ${set.parent}: it cannot become its child`);
    const blocker = 'after' in set ? set.after : set.parent && t.get(id)?.after;
    if (set.after) need(set.after);
    if (set.after === id) refuse(`${id} cannot be its own blocker`);
    if (blocker && waitsOn(blocker, id)) refuse(`${id} after ${blocker} would make a loop`);
    if (blocker && waitsOn(blocker, set.parent ?? t.get(id)?.parent)) refuse(`${id} cannot wait on ${blocker}: it is or waits on ${id}'s parent`);
    writeTodo(id, set);
    console.log(todoLine(todos().get(id)));
  };
  if (f.area && tryOr(() => config().repos, [])[0]?.id === f.area && ['list', 'next'].includes(cmd)) f.area = [f.area, 'repo'];
  // add, set, start and split store their flags as fields: an unknown one would be stored as junk, so it is refused (--option is stored as options)
  const fields = Object.keys(schema('todo').properties.set.properties).map((k) => k === 'options' ? 'option' : k);
  if (cmd === 'set' || cmd === 'start') onlyArgs(cmd, f, rest, fields, 1);
  else if (cmd === 'add' || cmd === 'split') onlyArgs(cmd, f, rest, fields, Infinity); // the words are the title / the child titles

  if (cmd === 'add') {
    const title = capped('title', rest.join(' '), 160);
    if (!title) refuse('add needs a title');
    let area = f.area, why = 'several repos, or no desk.config.json';
    if (!area) {
      let c = null;
      try { c = config(); } catch (e) { if (existsSync(join(deskHome(), 'desk.config.json'))) why = `desk.config.json refused: ${e.message}`; }
      area = c && tryOr(() => repoFor(c).id, null);
    }
    if (!area) refuse(`add needs --area <repo id>|desk|owner|watch|idea (${why})`);
    if (f.parent) need(f.parent);
    if (f.after) need(f.after);
    if (f.parent && f.after && waitsOn(f.after, f.parent)) refuse(`${f.after} is or waits on the parent ${f.parent}: the new todo cannot wait on it`);
    if (f.preview && !f.options) refuse('--preview goes with --option: a preview is the rows option 1 selects from');
    const [id] = addTodos([{ title, status: 'open', area, size: 'small', ...f }]);
    console.log(todoLine(todos().get(id)));
  } else if (cmd === 'split') {
    const p = need(rest[0]);
    const titles = rest.slice(1).map((s) => capped('title', s, 160)); // all checked before anything is written
    if (titles.some((s) => !s)) refuse('split needs a non-empty title for each child');
    if (f.after) need(f.after);
    if (f.after && waitsOn(f.after, p.id)) refuse(`${f.after} is or waits on ${p.id}: its children cannot wait on it`);
    const made = addTodos(titles.map((title) => ({ title, status: 'open', area: p.area, prio: p.prio, ...(p.change && { change: p.change }), ...f, parent: p.id })));
    const now = todos();
    console.log([todoLine(now.get(p.id)), ...made.map((id) => '  ' + todoLine(now.get(id)))].join('\n'));
  } else if (cmd === 'start') {
    const x = need(rest[0]);
    // Retyping the todo in the same command does not skip its claim.
    if (needsClaim(x) || needsClaim({ ...x, ...f })) refuse(`${x.id} is a ${f.kind ?? x.kind} with no acceptance claim: add one first, desk todo note ${x.id} "accept: <claim> | <command> | <expected>"`);
    if (x.owner && x.owner !== me()) console.error(`taking over ${x.id} from ${x.owner}`);
    mutate(x.id, { status: 'active', owner: me(), ...f });
  } else if (['done', 'drop', 'block', 'open'].includes(cmd)) {
    const status = { done: 'done', drop: 'dropped', block: 'blocked', open: 'open' }[cmd];
    onlyArgs(cmd, f, rest, ['why', 'note'], 1);
    const note = [f.why, f.note].filter(Boolean).join('; ');
    mutate(need(rest[0]).id, { status, ...(note && { note }) });
  } else if (cmd === 'set') {
    const x = need(rest[0]);
    if (!Object.keys(f).length) refuse('set needs at least one --<field> <value>');
    if ('note' in f && !f.note) refuse('set --note needs text'); // --slug "" and --owner "" clear their fields; an empty note adds nothing
    if (f.preview && !(f.options ?? x.options)?.length) refuse(`${x.id} has no options: --preview goes with --option`);
    mutate(x.id, f);
  } else if (cmd === 'note') {
    onlyArgs(cmd, f, rest, [], Infinity); // the words after the id are the text
    // A note is never cut: an `accept:` claim loses its expected result if it is. Over 1000 characters writes nothing.
    const x = need(rest[0]), note = clean(rest.slice(1).join(' '), Infinity);
    if (!note) refuse('note needs text');
    if (note.length > 1000) refuse(`the note is ${note.length} characters, over 1000; nothing was written`);
    mutate(x.id, { note });
  }
  else if (cmd === 'list') console.log(tree(t, { area: f.area, all: 'all' in f }));
  else if (cmd === 'next') { const x = next(t, f.area); console.log(x ? todoLine(x) + (x.why ? `\n  why: ${x.why}` : '') : 'nothing open'); }
  else if (cmd === 'show') { const x = need(rest[0]); console.log(JSON.stringify(x, null, 2)); }
  else { console.error('usage: desk todo add|split|start|done|drop|block|open|set|note|list|next|show'); process.exit(1); }
}

// wt merge: the todos started with --slug close with the merge (active, or blocked after it was started), and so do
// their open steps (children from `split`, which carry no slug or the same one). An open todo merely tagged with the slug stays.
export function doneSlug(slug, note = `merged (${slug})`) {
  const t = todos(), hit = [];
  const close = (x) => { hit.push(x); for (const c of children(t, x.id)) if (OPEN.has(c.status) && (!c.slug || c.slug === slug) && !(c.status === 'active' && c.owner !== x.owner) && !hit.includes(c)) close(c); }; // a step another session works on stays
  for (const x of t.values()) if (x.slug === slug && (x.status === 'active' || (x.status === 'blocked' && x.owner)) && !hit.includes(x)) close(x);
  for (const x of hit) writeTodo(x.id, { status: 'done', note });
  console.log(hit.length ? `done: ${hit.map((x) => x.id).join(', ')}` : `no open todos for ${slug}`);
}

// wt discard: the slug's started todos (active, or blocked with an owner) go back to open with no worktree, owner, state or next; notes stay.
export function reopenSlug(slug) {
  const hit = [...todos().values()].filter((x) => x.slug === slug && (x.status === 'active' || (x.status === 'blocked' && x.owner)));
  for (const x of hit) writeTodo(x.id, { status: 'open', slug: '', owner: '', state: '', next: '', note: `worktree ${slug} discarded` });
  console.log(hit.length ? `reopened: ${hit.map((x) => x.id).join(', ')}` : `no started todos for ${slug}`);
}
