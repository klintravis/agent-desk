// desk todo: one tracker for desk tooling and repo work (todo.jsonl, committed), and the todo rules wt, tidy, lenses, status and decide read.
import { readFileSync, existsSync, statSync, rmSync, openSync, closeSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, delimiter } from 'node:path';
import { deskHome, config, repoFor, baseRef } from './config.mjs';
import { schema } from './schema.mjs';
import { hasSecret } from '../hooks/secretpatterns.mjs';
import { at, me, clean, readJsonl, appendJsonl, tryOr } from './common.mjs';
import { readyNote, filesLine, bookkeeping } from './overlap.mjs';

export const TODO = at('todo.jsonl');

// shortcut: two waiters can both break the same stale lock in one instant; it only goes stale after a crash or a failed release.
export function takeLock(lock, staleMs = 5000, giveUpMs = 30000) {
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (const start = Date.now(); ;) {
    try {
      const fd = openSync(lock, 'wx'), token = randomUUID();
      try { writeSync(fd, token); } finally { closeSync(fd); }
      return token;
    } catch (e) { if (!['EEXIST', 'EPERM'].includes(e.code)) throw e; } // EPERM: Windows, a lock pending delete
    try { if (Date.now() - statSync(lock).mtimeMs > staleMs) rmSync(lock, { force: true }); } catch {} // gone or locked: just try again
    if (Date.now() - start > giveUpMs) throw new Error(`${lock} held over ${giveUpMs / 1000} s; delete it if no desk command is running`);
    Atomics.wait(nap, 0, 0, 5 + Math.random() * 15);
  }
}

// Release a lock only while it still holds our token: a holder stalled past staleMs had its lock broken and must not delete the successor's.
// shortcut: read-then-delete is not atomic, a lock broken between the read and the delete can still be lost; upgrade: rename it to our own name, check the token, then delete.
export function dropLock(lock, token) {
  try {
    if (readFileSync(lock, 'utf8') === token) rmSync(lock, { force: true });
  } catch (e) { if (!['ENOENT', 'EPERM', 'EBUSY'].includes(e.code)) throw e; } // Windows: an indexer can hold it; it goes stale
}

// Each line sets fields on one todo; a todo's state is all its lines merged in order. Never rewritten.
// An outside work item (later: a Jira issue) is a parent todo with its key in a field (a new schema field, e.g. `--jira PROJ-123`; the commands refuse a flag the schema lacks).
// Area: a repo id, `desk` (desk tooling), `owner` (owner decisions), `watch` (a shipped fact not yet
// verified live; closed with `todo done T-n --why "<verified how>"`) or `idea` (a thought, not work; promote
// with `todo set T-n --area <repo id>`). Legacy `repo` means the first repo.
// TODO: todo add <title words> [--area <repo id>|desk|owner|watch|idea] [--size tiny|small|medium|large] [--prio N]
//                         [--why ".."] [--summary "<~50 chars, the Desk pane's one row>"] [--parent T-n] [--after T-n[,T-n...]] [--change <spec change>] [--tasks 2.1-2.3] [--model sonnet/medium]
//                         [--kind fix|feature|refactor|perf|docs]
//                         [--option "<label>: <why>"]...   (an owner decision's choices, 2-4, recommendation first, label at most 60 characters; `why` is then the context)
//                         (--after T-1,T-2: the todo waits while any of them is open, none may be or wait on the todo or its parent; `set --after ""` clears them)
//                         (no --area: the only repo; with several repos --area is required; --prio must be an integer;
//                          `--` ends the flags, so a title may start with "--": todo add -- "--foo")
//        todo split T-n "<child title>" ["<child title>" ...]   (children inherit area/change/prio)
//        todo start T-n [--slug <worktree slug>] [--skip-prio]   (status active, owner = this session; a --kind other than docs needs an `accept:` note first;
//                                                  names each ready todo of the same area and higher prio it passes over, unless --skip-prio;
//                                                  refuses an open ready todo when a file on its brief's Files: line changed on the base ref since the ready sha)
//        todo done|drop|block|open T-n [--why ".."] [--note ".."]   (both are kept as one note)
//        todo set T-n --field value ...            (a schema field except id, created, notes: title, prio, size, slug, model, state, next, ...; an unknown flag exits 1)
//                                                  (handoff: --state "<built/reviewed, head, CI>" --next "<next step>")
//        todo note T-n <text words>   (all words are joined; empty text or over 1000 characters exits 1; a note is never cut)
//        todo list [--area x] [--all]   |   next [--area x]   |   show T-n
export const OPEN = new Set(['open', 'active', 'blocked']);
// The change kinds of the orchestrate skill's Approach by kind table. Every kind but docs needs an `accept:` note to start.
const CHANGE_KINDS = ['fix', 'feature', 'refactor', 'perf', 'docs'];
// The kinds `wt prove` compares with the base, and `wt merge` wants a validation line for.
export const KINDED = new Set(['fix', 'feature', 'refactor', 'perf']);
export const kindedOpen = (slug, t) => [...t.values()].some((x) => x.slug === slug && OPEN.has(x.status) && KINDED.has(x.kind));
export const needsClaim = (x) => !!x.kind && x.kind !== 'docs' && !claimsOf(x).some((c) => !c.retired);

// The text after `accept: `: claim | command | expected, split on the first and last `|` (`cmd` is absent with fewer than two).
export function splitClaim(rest) {
  const a = rest.indexOf('|'), z = rest.lastIndexOf('|');
  return { name: (a < 0 ? rest : rest.slice(0, a)).trim(), ...(a >= 0 && a < z && { cmd: rest.slice(a + 1, z).trim(), expected: rest.slice(z + 1).trim() }) };
}
// The first reason an `accept:` note cannot run as written, or '' (also for any other text). Judges the text, and the PATH in `env`.
export function acceptProblem(text, env = process.env) {
  const m = /^accept: ?([\s\S]*)$/.exec(text.trim());
  if (!m) return '';
  const { name, cmd, expected } = splitClaim(m[1]);
  if (cmd === undefined) return 'an accept note needs two |';
  const empty = !name ? 'claim' : !cmd ? 'command' : !expected ? 'expected' : '';
  if (empty) return `the ${empty} is empty`;
  const ph = /<[A-Za-z][\w.-]*>/.exec(cmd);
  return ph ? `the command holds a placeholder ${ph[0]}` : separatorProblem(cmd) || specValidateProblem(cmd, expected) || programProblem(cmd, env) || expectedProblem(cmd, expected);
}
// wt prove judges exit codes on a base and the head, nothing else: output, other codes and a third commit are claims it cannot judge.
// `head only:` is the validator's to judge.
function expectedProblem(cmd, expected) {
  if (cmd === 'retired' || /\bhead only:/i.test(expected)) return '';
  const asked = /\b(?:empty output|no output|exit -?(?!0\b)\d+|a count of|red commit)\b/i.exec(expected);
  return asked ? `the expected text asks for "${asked[0]}", which wt prove cannot judge: it reads exit codes on the base and the head. Write "exit 0 on the head; fails on the base" (a test new in the branch can be claimed so), "exit 0 on the head and on the base", or "head only: <why>"` : '';
}
// Prose or a typo exits non-zero on the base, which `wt prove` would read as a fix: each `&&` / `||` / `|` segment must start with a
// path, `cd` or a program on PATH. `retired` is the whole command of a retire note.
function programProblem(cmd, { PATH = '', PATHEXT } = {}) {
  if (cmd === 'retired') return '';
  const exts = ['', ...(PATHEXT ? PATHEXT.split(';') : [])];
  const isProgram = (w) => /[\\/]/.test(w) || w.startsWith('.') || w === 'cd'
    || PATH.split(delimiter).some((d) => d && exts.some((e) => tryOr(() => statSync(join(d, w + e)).isFile(), false)));
  let from = 0;
  const cuts = [];
  for (const i of unquoted(cmd)) {
    if (cmd[i] === '|') { cuts.push(cmd.slice(from, i)); from = i + 1; }
    else if (cmd[i] === '&' && cmd[i + 1] === '&') { cuts.push(cmd.slice(from, i)); from = i + 2; }
  }
  cuts.push(cmd.slice(from));
  for (const seg of cuts) {
    const word = seg.trim().split(/\s+/).find((w) => !/^[A-Za-z_]\w*=/.test(w));
    if (word && !isProgram(word)) return `the command starts with "${word}", which is no program here: write the command that proves the claim`;
  }
  return '';
}
// shortcut: knows only the `openspec validate` command, not a repo's configured spec check; upgrade when a second spec workflow ships
function specValidateProblem(cmd, expected) {
  const after = /\bopenspec validate(?=\s|$)([^&|;<>]*)/.exec(cmd);
  if (!after) return '';
  const words = after[1].split(/\s+/).filter(Boolean);
  const named = words.some((w, i) => !w.startsWith('-') && !/^--(type|concurrency)$/.test(words[i - 1] ?? ''));
  if (named) return 'the command validates one change by name, and the change is gone once it is archived in the branch: use openspec validate --specs --strict';
  return /\bon the (head and on the base|base and on the head)\b/i.test(expected) ? '' : 'a spec validation passes on the base too: write the expected as "exit 0 on the head and on the base"';
}
// The indexes of cmd's characters outside single and double quotes (POSIX quoting, `\` escapes inside "...").
function* unquoted(cmd) {
  let q = '';
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q === '"' && ch === '\\') i++;
    else if (q) { if (ch === q) q = ''; }
    else if (ch === '"' || ch === "'") q = ch;
    else yield i;
  }
}
// A `;` outside quotes: a claim chains with `&&` so a failing step fails the claim; `;` would let the last command's exit code hide it.
export function separatorProblem(cmd) {
  for (const i of unquoted(cmd)) if (cmd[i] === ';') return "the command uses ';' as a separator: write && (cmd.exe runs it as an argument)";
  return '';
}
// A note is `<date> <from>: <text>`.
const ACCEPT_NOTE = /^(\S+) ([^:]*): accept: (.*)$/;
// The claims of todo x in note order: the newest note of a claim text wins, and a newer malformed note never replaces a well-formed one.
// A retire note (`accept: <claim> | retired | <why>`) marks the claim `retired` with its `from` and `date`. It counts only from a session
// that never held x (x.holders, from fold) and only after a claim of that text in x; any other retire leaves the claim as it was and is described in `ignored`.
export function claimsOf(x, ignored = []) {
  const out = new Map();
  for (const n of x.notes) {
    const [, date, from, rest] = ACCEPT_NOTE.exec(n) ?? [];
    if (rest === undefined) continue;
    const c = { ...splitClaim(rest), kind: x.kind }, was = out.get(c.name);
    if (c.cmd === 'retired') {
      const why = x.holders?.includes(from) ? 'a session that holds or held the todo cannot retire its claims' : !was ? 'no claim of that text before it' : '';
      if (why) { ignored.push(`a retire of "${c.name}" by ${from} on ${date}: ${why}`); continue; }
      Object.assign(c, { retired: true, from, date });
    } else if (c.cmd === undefined && was?.cmd !== undefined) continue;
    out.delete(c.name);
    out.set(c.name, c);
  }
  return [...out.values()];
}
// A new note's refusal, '' when it may be written: a broken accept note, or a retire by a holder (any session in x.holders, or `owner`,
// who holds x once the note lands) or of a claim x lacks (x undefined: a todo the command makes). The holder check trusts the session id.
// `kind` is the todo's kind once the command lands (a --kind given with the note wins).
export function noteProblem(x, note, owner, kind = x?.kind) {
  if (!note) return '';
  const bad = acceptProblem(note);
  if (bad) return `${bad}; the form is accept: <claim> | <command> | <expected>; nothing was written`;
  const rest = /^accept: ?([\s\S]*)$/.exec(note.trim())?.[1];
  const c = rest === undefined ? {} : splitClaim(rest);
  // wt prove compares a feature claim with its red: receipt whatever the expected text says
  if (kind === 'feature' && c.cmd !== 'retired' && /\bhead only:/i.test(c.expected ?? '')) return 'a feature claim is judged against its red: receipt and head only: is not read there: restate the command to equal the red receipt; nothing was written';
  if (c.cmd !== 'retired') return '';
  if ([...(x?.holders ?? []), owner].includes(me())) return 'a claim is retired by the planner or the owner, not by the session that must prove it; nothing was written';
  return x && claimsOf(x).some((o) => o.name === c.name) ? '' : `no claim "${c.name}" on ${x?.id ?? 'the new todo'}; nothing was written`;
}
// A claim that expects a failure before the change: a test claim, judged like a fix even on a perf todo.
export const failsOnBase = (expected) => /\bfails? on the (base|red commit)\b/i.test(expected ?? '');
// A perf todo that `todo start` and `stream --todo` refuse: no live claim is a measured one (a test claim may sit beside one).
export function perfUnmeasured(x) {
  return x.kind === 'perf' && !claimsOf(x).some((c) => !c.retired && !failsOnBase(c.expected));
}
export const PERF_REFUSAL = 'perf claims are judged by a number: give the claim a measurement, or set the kind to fix or feature';

// The blockers of a todo: a list, or the one string an older row stored.
export const afters = (x) => [x?.after].flat().filter(Boolean);

export function fold(lines) {
  const t = new Map();
  for (const l of lines) {
    if (typeof l?.id !== 'string' || !l.id || !l.set) continue;
    const cur = t.get(l.id) ?? { id: l.id, created: l.ts, notes: [] };
    // a bad old line may set `id` or `notes` (a string): `id` is ignored, `notes` text is kept as notes; `created` and
    // `updated` never come from a line either
    const { note, notes, id, created, updated, holders, ...set } = l.set;
    Object.assign(cur, set, { id: l.id, updated: l.ts });
    if ('after' in set && !afters(set).length) delete cur.after; // an empty list or "" clears the blockers
    // every session ever set as owner: a cleared or handed-on owner still cannot retire the claims it had to prove
    if (set.owner && !cur.holders?.includes(set.owner)) cur.holders = [...cur.holders ?? [], set.owner];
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
  const token = lock && takeLock(lock);
  try {
    const t = current();
    return sets.map((set) => { const id = nextId(t); write(id, set); t.set(id, set); return id; });
  } finally {
    if (lock) dropLock(lock, token);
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
  return [...t.values()].filter((x) => x.status === 'open' && !afters(x).some((a) => OPEN.has(t.get(a)?.status)) && (area ? inArea(x, area) : !['owner', 'watch', 'idea'].includes(x.area)) && !children(t, x.id).some((c) => OPEN.has(c.status) && (c.area !== 'idea' || x.area === 'idea'))).sort(order)[0]; // an idea child never holds back its work parent
}

export const todoLine = (x) => `${x.id} [${x.status}${x.owner && x.status === 'active' ? ' ' + x.owner : ''}] ${x.title}` +
  [x.area, x.kind, x.size, x.prio !== undefined && `p${x.prio}`, x.change && `${x.change}${x.tasks ? ' ' + x.tasks : ''}`, x.slug && `wt:${x.slug}`, afters(x).length > 0 && `after ${afters(x).join(',')}`, x.model].filter(Boolean).map((s) => ` · ${s}`).join('');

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
    if (k === 'all' || k === 'skip-prio') { f[k] = true; continue; } // value-less: never eats the next argument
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
  if ('after' in f) f.after = [...new Set(f.after.split(',').map((s) => s.trim()).filter(Boolean))]; // a list from here on: `'after' in f` still means set or clear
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

// todo start: why x's ready brief is stale (a file on its Files: line changed on the base ref since the ready sha), or
// undefined. Only an open todo is checked: taking over or resuming started work never is. A brief with no Files: line,
// or one that cannot be read, warns and passes; a git failure refuses.
function staleBrief(x) {
  if (x.status !== 'open') return;
  const brief = readyNote(x), repo = brief && tryOr(() => config().repos, []).find((r) => r.id === x.area && r.kind === 'git');
  if (!repo) return;
  let text;
  try { text = readFileSync(join(deskHome(), brief), 'utf8'); } catch { console.error(`${x.id}: brief ${brief} cannot be read, staleness not checked`); return; }
  const listed = filesLine(text);
  if (!listed) { console.error(`${x.id}: brief has no Files: line, staleness not checked`); return; }
  // An absolute or dot-dot path is no repo file, and git refuses it.
  const files = listed.filter((f) => !/^([A-Za-z]:)?[\\/]/.test(f) && !f.includes('..') && !bookkeeping(f));
  if (!files.length) return;
  // Notes may end the sha with punctuation (`@238d6e2;`); anything else is never handed to git as an option.
  const sha = /^[0-9a-f]{7,40}(?![0-9a-z])/.exec(readyNote(x, 2))?.[0], ref = baseRef(repo);
  if (!sha) return `${x.id}: the ready note's "@${readyNote(x, 2)}" is not a commit sha: the planner writes a new ready: note`;
  let changed;
  try { // shortcut: reads the last fetched ref, fetch here if a stale start gets through
    changed = execFileSync('git', ['--literal-pathspecs', '-C', repo.path, 'diff', '--name-only', sha, ref, '--', ...files], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10e3 }).trim();
  } catch (e) { return `${x.id}: cannot check ${brief} @${sha} against ${ref}: ${String(e.stderr || e.message).trim()}`; }
  if (changed) return `${x.id}: brief ${brief} @${sha} is stale, ${ref} changed ${changed.split('\n').join(', ')} since; nothing started: the planner checks the brief and writes a new ready: note`;
}

export function todo([cmd, ...argv]) {
  const { f, rest } = flags(argv);
  const t = todos();
  const need = (id) => { if (!t.has(id)) { console.error(`no todo ${id}`); process.exit(1); } return t.get(id); };
  const refuse = (m) => { console.error(m); process.exit(1); };
  // x undefined: add and split make the todo; owner: who holds x once the note lands.
  const check = (x, note, owner, kind = x?.kind) => { const p = noteProblem(x, note, owner, kind); if (p) refuse(p); };
  // does `from` wait, through `after` links and its children, on `target`? (the graph is static: statuses do not matter)
  const waitsOn = (from, target, seen = new Set()) => !!target && !seen.has(from) && (from === target || [...afters(t.get(from)), ...children(t, from).map((c) => c.id)].some((n) => waitsOn(n, target, seen.add(from))));
  // Writes `set` to each id, all or none: every refusal is checked before the first write.
  const mutate = (ids, set) => {
    for (const id of ids) {
      // the parent must exist and must not be the todo or one of its descendants; `seen` stops a loop already in the file
      if (set.parent) need(set.parent);
      for (let p = set.parent, seen = new Set(); p && !seen.has(p); p = t.get(p)?.parent) {
        if (p === id) { console.error(`${id} cannot be its own ancestor`); process.exit(1); }
        seen.add(p);
      }
      // its own old `after` is replaced when `after` is also set
      if (set.parent && [...children(t, id).map((c) => c.id), ...('after' in set ? [] : afters(t.get(id)))].some((n) => waitsOn(n, set.parent))) refuse(`${id} waits on ${set.parent}: it cannot become its child`);
      if ('after' in set) afters(set).forEach(need);
      if (afters(set).includes(id)) refuse(`${id} cannot be its own blocker`);
      for (const blocker of 'after' in set ? afters(set) : set.parent ? afters(t.get(id)) : []) {
        if (waitsOn(blocker, id)) refuse(`${id} after ${blocker} would make a loop`);
        if (waitsOn(blocker, set.parent ?? t.get(id)?.parent)) refuse(`${id} cannot wait on ${blocker}: it is or waits on ${id}'s parent`);
      }
      check(t.get(id), set.note, 'owner' in set ? set.owner : t.get(id).owner, set.kind ?? t.get(id).kind);
    }
    for (const id of ids) writeTodo(id, set);
    const now = todos();
    for (const id of ids) console.log(todoLine(now.get(id)));
  };
  if (f.area && tryOr(() => config().repos, [])[0]?.id === f.area && ['list', 'next'].includes(cmd)) f.area = [f.area, 'repo'];
  // add, set, start and split store their flags as fields: an unknown one would be stored as junk, so it is refused (--option is stored as options)
  const fields = Object.keys(schema('todo').properties.set.properties).map((k) => k === 'options' ? 'option' : k);
  if (cmd === 'set') onlyArgs(cmd, f, rest, fields, 1);
  else if (cmd === 'start') onlyArgs(cmd, f, rest, [...fields, 'skip-prio'], 3);
  else if (cmd === 'add' || cmd === 'split') { onlyArgs(cmd, f, rest, fields, Infinity); check(undefined, f.note, undefined, f.kind); } // the words are the title / the child titles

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
    afters(f).forEach(need);
    for (const a of afters(f)) if (f.parent && waitsOn(a, f.parent)) refuse(`${a} is or waits on the parent ${f.parent}: the new todo cannot wait on it`);
    if (f.preview && !f.options) refuse('--preview goes with --option: a preview is the rows option 1 selects from');
    const [id] = addTodos([{ title, status: 'open', area, size: 'small', ...f }]);
    console.log(todoLine(todos().get(id)));
  } else if (cmd === 'split') {
    const p = need(rest[0]);
    const titles = rest.slice(1).map((s) => capped('title', s, 160)); // all checked before anything is written
    if (titles.some((s) => !s)) refuse('split needs a non-empty title for each child');
    afters(f).forEach(need);
    for (const a of afters(f)) if (waitsOn(a, p.id)) refuse(`${a} is or waits on ${p.id}: its children cannot wait on it`);
    const made = addTodos(titles.map((title) => ({ title, status: 'open', area: p.area, prio: p.prio, ...(p.change && { change: p.change }), ...f, parent: p.id })));
    const now = todos();
    console.log([todoLine(now.get(p.id)), ...made.map((id) => '  ' + todoLine(now.get(id)))].join('\n'));
  } else if (cmd === 'start') {
    const skipPrio = f['skip-prio'];
    delete f['skip-prio']; // a switch, not a todo field: f is stored below
    const xs = [...new Set(rest)].map(need);
    if (!xs.length) need(undefined);
    if (xs.length > 1 && (!f.slug || 'parent' in f || 'after' in f)) refuse('several todos start only with --slug (no --parent or --after): they share one worktree');
    if (xs.some((x) => x.area !== xs[0].area)) refuse(`${xs.map((x) => x.id).join(', ')} are of more than one area: a bundle is of one repo`);
    // all or none: every refusal is checked before the first write
    for (const x of xs) {
      // Retyping the todo in the same command does not skip its claim.
      if (needsClaim(x) || needsClaim({ ...x, ...f })) refuse(`${x.id} is a ${f.kind ?? x.kind} with no acceptance claim: add one first, desk todo note ${x.id} "accept: <claim> | <command> | <expected>"`);
      if (perfUnmeasured({ ...x, ...f })) refuse(PERF_REFUSAL);
    }
    if (f.slug) {
      const held = new Set([...t.values()].filter((x) => x.slug === f.slug && (x.status === 'active' || (x.status === 'blocked' && x.owner))).map((x) => x.id));
      for (const x of xs) held.add(x.id);
      if (held.size > 3) refuse(`${f.slug} would hold ${held.size} todos: a worktree takes at most 3`);
    }
    for (const x of xs) { const why = staleBrief(x); if (why) refuse(why); }
    for (const x of xs) if (x.owner && x.owner !== me()) console.error(`taking over ${x.id} from ${x.owner}`);
    // Warn, not refuse: an overlap hold is a real reason to start a lower-prio todo first.
    const ids = xs.map((x) => x.id), floor = f.prio ?? Math.min(...xs.map((x) => x.prio ?? 50));
    if (!skipPrio) for (const y of [...t.values()].sort(order)) {
      if (y.status === 'open' && y.area === xs[0].area && !ids.includes(y.id) && (y.prio ?? 50) < floor && readyNote(y) && !afters(y).some((a) => OPEN.has(t.get(a)?.status)))
        console.error(`passing over ${y.id} p${y.prio ?? 50} ${y.summary ?? y.title}: ready and ahead of ${ids.join(', ')}`);
    }
    mutate(xs.map((x) => x.id), { status: 'active', owner: me(), ...f });
  } else if (['done', 'drop', 'block', 'open'].includes(cmd)) {
    const status = { done: 'done', drop: 'dropped', block: 'blocked', open: 'open' }[cmd];
    onlyArgs(cmd, f, rest, ['why', 'note'], 1);
    const x = need(rest[0]), note = [f.why, f.note].filter(Boolean).join('; ');
    check(x, f.note, x.owner); // the --note itself: joined to --why, an accept: no longer opens the text
    mutate([x.id],{ status, ...(note && { note }) });
  } else if (cmd === 'set') {
    const x = need(rest[0]);
    if (!Object.keys(f).length) refuse('set needs at least one --<field> <value>');
    if ('note' in f && !f.note) refuse('set --note needs text'); // --slug "" and --owner "" clear their fields; an empty note adds nothing
    if (f.preview && !(f.options ?? x.options)?.length) refuse(`${x.id} has no options: --preview goes with --option`);
    mutate([x.id], f);
  } else if (cmd === 'note') {
    onlyArgs(cmd, f, rest, [], Infinity); // the words after the id are the text
    // A note is never cut: an `accept:` claim loses its expected result if it is. Over 1000 characters writes nothing.
    const x = need(rest[0]), note = clean(rest.slice(1).join(' '), Infinity);
    if (!note) refuse('note needs text');
    if (note.length > 1000) refuse(`the note is ${note.length} characters, over 1000; nothing was written`);
    mutate([x.id], { note });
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
