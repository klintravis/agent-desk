// desk todo: one tracker for desk tooling and repo work (todo.jsonl, committed), and the todo rules wt, tidy, lenses, status and decide read.
import { readFileSync, readdirSync, existsSync, statSync, rmSync, openSync, closeSync, writeSync, fsyncSync, mkdirSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, delimiter } from 'node:path';
import { deskHome, config, repoFor, baseRef } from './config.mjs';
import { schema } from './schema.mjs';
import { secretShaped } from '../hooks/secretpatterns.mjs';
import { at, me, clean, readJsonl, appendJsonl, tryOr, jsonObjects } from './common.mjs';
import { readyNote, filesLine, bookkeeping } from './overlap.mjs';
import { resolveSettings } from './settings.mjs';
import { capsNow, worktreeKey } from './tokens.mjs';
import { capRefusal } from '../hooks/tokencap.mjs';

export const TODO = at('todo.jsonl');

// True only for a `<token> <pid>` lock whose pid is gone (ESRCH); an empty lock (created, not yet written) or EPERM is alive.
const deadHolder = (text) => {
  const pid = Number(/ (\d+)$/.exec(text)?.[1]);
  if (!pid) return false;
  try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
};

// The lock holds `<token> <pid>`: a lock past staleMs, or whose holder is dead (a killed run), is broken.
// shortcut: two waiters can both break the same stale lock in one instant; it only goes stale after a crash or a failed release.
export function takeLock(lock, staleMs = 5000, giveUpMs = 30000) {
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (const start = Date.now(); ;) {
    try {
      const fd = openSync(lock, 'wx'), token = `${randomUUID()} ${process.pid}`;
      try { writeSync(fd, token); } finally { closeSync(fd); }
      return token;
    } catch (e) { if (!['EEXIST', 'EPERM'].includes(e.code)) throw e; } // EPERM: Windows, a lock pending delete
    try {
      const text = readFileSync(lock, 'utf8');
      if (Date.now() - statSync(lock).mtimeMs > staleMs || (deadHolder(text) && readFileSync(lock, 'utf8') === text)) rmSync(lock, { force: true });
    } catch {} // gone or locked: just try again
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

// A caller that reads the todos, judges them and writes does all three in fn, so no write lands between its read and its write.
// Not re-entrant; never run a git or gh call in fn. fn(held): held() is true while the lock file still holds this run's token.
export function withTodoLock(fn) {
  const lock = `${TODO()}.lock`, token = takeLock(lock);
  try { return fn(() => tryOr(() => readFileSync(lock, 'utf8'), '') === token); } finally { dropLock(lock, token); }
}

// Each line sets fields on one todo; a todo's state is all its lines merged in order. Appended to, never edited; only
// archiveTodos (desk tidy --apply) rewrites the file, to move closed todos to archive/.
// An outside work item (later: a Jira issue) is a parent todo with its key in a field (a new schema field, e.g. `--jira PROJ-123`; the commands refuse a flag the schema lacks).
// Area: a repo id, `desk` (desk tooling), `owner` (owner decisions), `watch` (a shipped fact not yet
// verified live; closed with `todo done T-n --why "<verified how>"`), `idea` (a thought, not work) or `debt` (known debt,
// not picked up); promote either with `todo set T-n --area <repo id>`. Legacy `repo` means the first repo.
// TODO: todo add <title words> [--area <repo id>|desk|owner|watch|idea|debt] [--size tiny|small|medium|large] [--prio N]
//                         [--why ".."] [--summary "<~50 chars, the Desk pane's one row>"] [--parent T-n] [--after T-n[,T-n...]] [--change <spec change>] [--tasks 2.1-2.3] [--model sonnet/medium]
//                         [--kind fix|feature|refactor|perf|docs] [--home T-n] [--force]   (--force: past the ready gate, below;
//                          --home: this work's id on the desk it came from, its fragment's name; `set --home ""` clears it)
//                         [--option "<label>: <why>"]...   (an owner decision's choices, 2-4, recommendation first, label at most 60 characters; `why` is then the context)
//                         (--after T-1,T-2: the todo waits while any of them is open, none may be or wait on the todo or its parent; `set --after ""` clears them)
//                         (no --area: the only repo; with several repos --area is required; --prio must be an integer;
//                          `--` ends the flags, so a title may start with "--": todo add -- "--foo")
//        todo split T-n "<child title>" ["<child title>" ...] [--force]   (children inherit area/change/prio)
//        todo start T-n [--slug <worktree slug>] [--skip-prio] [--force]   (status active, owner = this session; a --kind other than docs needs an `accept:` note first;
//                                                  names each ready todo of the same area and higher prio it passes over, unless --skip-prio;
//                                                  refuses a brief stale since its ready sha, --force too;
//                                                  with homeIds on, refuses a repo todo with no --home or home field, --force too)
//                                                  (the ready gate, readyProblem: no start, add, split or set leaves a repo todo held with no `ready:` note
//                                                  unless --force, which notes the skip)
//        todo done|drop|block|open T-n [--why ".."] [--note ".."]   (both are kept as one note; open also clears the owner)
//        todo set T-n --field value ... [--force]   (a schema field except id, created, notes: title, prio, size, slug, model, state, next, ...; an unknown flag exits 1)
//                                                  (handoff: --state "<built/reviewed, head, CI>" --next "<next step>")
//        todo note T-n <text words>   (all words are joined; empty text or over 1000 characters exits 1; a note is never cut)
//        todo list [--area x] [--all|--archived]   |   next [--area x]   |   show T-n   (--archived: only the todos in archive/;
//                                                  show prints an archived todo with `archived: archive/<yyyy-mm>`; every write refuses one)
export const OPEN = new Set(['open', 'active', 'blocked']);
// Areas that hold thoughts and known debt, not work: out of next, list and status until promoted with set --area.
export const PARKED = new Set(['idea', 'debt']);
// The id a todo's changelog fragment is named after: its id on the desk it came from (`home`), else its own.
export const gateId = (x) => x.home || x.id;
// The change kinds of the orchestrate skill's Approach by kind table. Every kind but docs needs an `accept:` note to start.
const CHANGE_KINDS = ['fix', 'feature', 'refactor', 'perf', 'docs'];
// The kinds `wt prove` compares with the base, and `wt merge` wants a validation line for.
export const KINDED = new Set(['fix', 'feature', 'refactor', 'perf']);
export const kindedOpen = (slug, t) => [...t.values()].some((x) => x.slug === slug && OPEN.has(x.status) && KINDED.has(x.kind));
export const needsClaim = (x) => !!x.kind && x.kind !== 'docs' && !claimsOf(x).some((c) => !c.retired);
// The commit sha a ready note's `@` text starts with; notes may end it with punctuation (`@238d6e2;`).
const SHA = /^[0-9a-f]{7,40}(?![0-9a-z])/;
// The ready gate, an invariant on the row a write leaves: mutate and addTodos judge every row before the first write, and
// desk stream judges the row its child's todo start would leave. A write that sets status, owner, kind or area, and every
// todo start, is judged; the row it leaves must not be held (active, or open or blocked with an owner; a start holds it)
// while it is a gated kind of a repo area with no ready note. A start mark already on the row that survives the write
// passes (it was written past this gate); the one a start adds does not. --force passes, and FORCED notes it.
export const FORCED = 'started without a ready brief (--force)';
const WRITES = new Set(['add', 'set', 'start', 'split']); // the commands that take the gate's --force
// `pass` is how the refused command gets through: todo block, done, drop and open take no --force and name todo set.
export function readyProblem(x, set, start = false, pass = '--force starts it anyway') {
  if (!start && !['status', 'owner', 'kind', 'area'].some((k) => k in set)) return;
  const y = leaves(x, set);
  if ((start || y.status === 'active' || (OPEN.has(y.status) && y.owner)) && !y.started) return unready(y, pass);
}
// The row writing `set` to x leaves, x untouched; a start's own mark is not on it.
const leaves = (x, set) => merge({ ...x, notes: [...x.notes], noteTs: x.noteTs?.slice() }, { id: x.id, ts: new Date().toISOString(), from: me(), set });
// The desk repo a todo area names, or undefined; the legacy area `repo` is the first repo. A desk.config.json that exists
// but is refused throws: reading no repos would let every repo todo through the ready and stale checks.
function areaRepo(area) {
  let repos = [];
  try { repos = config().repos; } catch (e) { if (existsSync(join(deskHome(), 'desk.config.json'))) throw new Error(`desk.config.json refused: ${e.message}`); }
  return repos.find((r) => r.id === (area === 'repo' ? repos[0]?.id : area));
}
// todo start and desk stream: with homeIds on, this desk works on another desk's todos, so a repo todo starts only with
// that desk's id in `home` (its fragment is named after it). A refused desk.config.json throws in areaRepo first.
export function homeless(x) {
  if (!x.home && areaRepo(x.area) && resolveSettings(config()).homeIds.value) return `this desk works on another desk's todos: desk todo set ${x.id} --home T-<n>`;
}
// Why a todo of a repo area that needsClaim covers is not ready (no ready note with a sha), or undefined.
function unready(x, pass) {
  if (!KINDED.has(x.kind) || SHA.test(readyNote(x, 2) ?? '') || !areaRepo(x.area)) return;
  return `${x.id} has no ready brief: the planner writes one first, desk todo note ${x.id} "ready: context/${x.id}.md @<sha>"; ${pass}`;
}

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
// A retire note (`accept: <claim> | retired | <why>`) marks the claim `retired` with its `from`, `date` and `ts` (x.noteTs, from fold:
// undefined when the note has none). It counts only from a session that never held x (x.holders, from fold) and only after a claim of
// that text in x; any other retire leaves the claim as it was and is described in `ignored`.
export function claimsOf(x, ignored = []) {
  const out = new Map();
  for (const [i, n] of x.notes.entries()) {
    const [, date, from, rest] = ACCEPT_NOTE.exec(n) ?? [];
    if (rest === undefined) continue;
    const c = { ...splitClaim(rest), kind: x.kind }, was = out.get(c.name);
    if (c.cmd === 'retired') {
      const why = x.holders?.includes(from) ? 'a session that holds or held the todo cannot retire its claims' : !was ? 'no claim of that text before it' : '';
      if (why) { ignored.push(`a retire of "${c.name}" by ${from} on ${date}: ${why}`); continue; }
      Object.assign(c, { retired: true, from, date, ts: x.noteTs?.[i] });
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
  // wt prove compares a feature claim that is not pass-on-both with its red: receipt whatever the expected text says
  if (kind === 'feature' && c.cmd !== 'retired' && /\bhead only:/i.test(c.expected ?? '')) return 'a feature claim is judged against its red: receipt and head only: is not read there: restate the command to equal the red receipt; nothing was written';
  if (c.cmd !== 'retired') return '';
  if ([...(x?.holders ?? []), owner].includes(me())) return 'a claim is retired by the planner or the owner, not by the session that must prove it; nothing was written';
  const live = x ? claimsOf(x) : [];
  if (!live.some((o) => o.name === c.name)) return `no claim "${c.name}" on ${x?.id ?? 'the new todo'}; nothing was written`;
  const left = live.filter((o) => !o.retired && o.name !== c.name);
  const was = live.find((o) => o.name === c.name);
  if (kind === 'perf' && !was.retired && measured(was.expected) && !left.some((o) => measured(o.expected))) return `retiring "${c.name}" leaves perf todo ${x.id} with no measured claim; add the replacement measured claim first; nothing was written`;
  return '';
}
// A claim that expects a failure before the change: a test claim, judged like a fix even on a perf todo.
export const failsOnBase = (expected) => /\b(?:fails?|non-zero) on the (?:base|red commit)\b/i.test(expected ?? '');
// The why of a claim proved on the head alone (`head only: <why>` in the expected text), or undefined: a bare `head only:` is not one.
export const headOnly = (expected) => /\bhead only: (\S.*)/i.exec(expected ?? '')?.[1].trim();
// A perf claim the validator times: neither a test claim nor a head-only one.
export const measured = (expected) => !failsOnBase(expected) && !headOnly(expected);
// A perf todo that `todo start`, `stream --todo` and `wt prove` refuse: no live claim is a measured one (test and head-only claims may sit beside one).
export function perfUnmeasured(x) {
  return x.kind === 'perf' && !claimsOf(x).some((c) => !c.retired && measured(c.expected));
}
export const PERF_REFUSAL = 'perf claims are judged by a number: give the claim a measurement, or set the kind to fix or feature';

// The blockers of a todo: a list, or the one string an older row stored.
export const afters = (x) => [x?.after].flat().filter(Boolean);

// One todo.jsonl line merged into its todo: fold's step, and the ready gate's view of the row a write would leave.
function merge(cur, l) {
  // a bad old line may set `id` or `notes` (a string): `id` is ignored, `notes` text is kept as notes; `created` and
  // `updated` never come from a line either, nor `started`: only the row-level mark `todo start` writes sets it, and not
  // on a row it leaves open; a line that sets another kind or area, or status open, clears the mark (the ready gate trusts it)
  const { note, notes, id, created, updated, holders, started, noteTs, ...set } = l.set;
  const moved = ['kind', 'area'].some((k) => k in set && set[k] !== cur[k]);
  Object.assign(cur, set, { id: l.id, updated: l.ts });
  if (moved || set.status === 'open') delete cur.started;
  if (l.started === true && cur.status !== 'open') cur.started = true;
  if ('after' in set && !afters(set).length) delete cur.after; // an empty list or "" clears the blockers
  if ('home' in set && !set.home) delete cur.home;
  // every session ever set as owner: a cleared or handed-on owner still cannot retire the claims it had to prove
  if (set.owner && !cur.holders?.includes(set.owner)) cur.holders = [...cur.holders ?? [], set.owner];
  cur.notes.push(...[].concat(notes ?? []).filter(Boolean).map(String));
  // noteTs[i] is the full ts of the line that wrote notes[i] (the gate orders a retirement by it); a `notes` array entry has none
  if (note) {
    cur.notes.push(`${String(l.ts ?? '').slice(0, 10)} ${l.from}: ${note}`);
    (cur.noteTs ??= [])[cur.notes.length - 1] = l.ts;
  }
  return cur;
}

export function fold(lines) {
  const t = new Map();
  for (const l of lines) {
    if (typeof l?.id !== 'string' || !l.id || !l.set) continue;
    t.set(l.id, merge(t.get(l.id) ?? { id: l.id, created: l.ts, notes: [] }, l));
  }
  return t;
}
export const todos = () => fold(readJsonl(TODO()));
// The todos desk tidy moved to archive/<yyyy-mm>/todo.jsonl, months folded in order; an id `live` holds is not one (the live file wins).
// `archived` names the newest month holding a line of the todo.
export function archivedTodos(live = todos()) {
  const dir = join(deskHome(), 'archive'), lines = [], month = new Map();
  for (const m of tryOr(() => readdirSync(dir), []).filter((m) => /^\d{4}-\d{2}$/.test(m)).sort()) {
    for (const l of readJsonl(join(dir, m, 'todo.jsonl'))) { lines.push(l); if (typeof l?.id === 'string' && l.set) month.set(l.id, `archive/${m}`); }
  }
  const t = fold(lines);
  for (const [id, x] of t) if (live.has(id)) t.delete(id); else x.archived = month.get(id);
  return t;
}

// desk tidy --apply: under the todo lock, on one read, moves every line of the todos pick(lines) names (id -> 'yyyy-mm') to
// archive/<yyyy-mm>/todo.jsonl, then swaps todo.jsonl for the other lines. Lines move as the bytes they were. The archive is
// appended and fsynced first; the swap renames a complete temp file, only while the lock is still ours and the file still the
// size read (a waiter that broke a stale lock may have appended), and never writes in place. A line an archive file already
// holds (a stopped run's) is not appended again, but still leaves todo.jsonl. Returns the applied entry, or nothing to do.
// fsx (tests): beforeSwap() runs before that check, rename(from, to) stands in for renameSync.
export function archiveTodos(pick, { beforeSwap, rename = renameSync } = {}) {
  const file = TODO(), home = deskHome(), dir = join(home, 'archive'), tmp = `${file}.${process.pid}.tmp`;
  const failed = (error) => { rmSync(tmp, { force: true }); return { action: 'failed', file, error }; };
  return withTodoLock((held) => {
    for (const n of tryOr(() => readdirSync(home), [])) if (/^todo\.jsonl\..+\.tmp$/.test(n)) rmSync(join(home, n), { force: true }); // a killed run's
    // latin1 keeps each byte one character; 0x0A is never inside a UTF-8 sequence, so the utf8 split lines up with it
    const bytes = tryOr(() => readFileSync(file, 'latin1'), ''), lines = bytes.split('\n'), text = Buffer.from(bytes, 'latin1').toString().split('\n');
    if (lines.at(-1) === '') { lines.pop(); text.pop(); }
    const objs = text.map((l) => jsonObjects(l)[0]), ids = objs.map((o) => o?.id), months = pick(objs.filter(Boolean));
    if (!ids.some((id) => months.has(id))) return;
    const have = new Set(), ends = new Map(), out = new Map();
    for (const m of tryOr(() => readdirSync(dir), []).filter((m) => /^\d{4}-\d{2}$/.test(m))) {
      const a = tryOr(() => readFileSync(join(dir, m, 'todo.jsonl'), 'latin1'), '');
      for (const l of a.split('\n')) have.add(l);
      ends.set(m, a.at(-1));
    }
    lines.forEach((l, i) => { const m = months.get(ids[i]); if (m && !have.has(l)) (out.get(m) ?? out.set(m, []).get(m)).push(l); });
    for (const [m, ls] of out) {
      mkdirSync(join(dir, m), { recursive: true });
      // a torn last line (a killed append) must not swallow the first line appended after it
      writeSynced(join(dir, m, 'todo.jsonl'), 'a', `${ends.get(m) && ends.get(m) !== '\n' ? '\n' : ''}${ls.join('\n')}\n`);
    }
    writeSynced(tmp, 'w', lines.filter((_, i) => !months.has(ids[i])).map((l) => `${l}\n`).join(''));
    beforeSwap?.();
    for (let i = 0; ; i++) {
      // a writer that breaks the lock and appends between these checks and the rename loses its line (design 6 accepts the microseconds)
      if (!held()) return failed('the todo lock was broken while archiving; todo.jsonl was not replaced, the next run finishes the move');
      if (tryOr(() => statSync(file).size, -1) !== bytes.length) return failed('todo.jsonl changed while archiving; it was not replaced, the next run finishes the move');
      try { rename(tmp, file); break; } catch (e) { if (i === 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) return failed(e.code ?? e.message); } // Windows: another process holds it open
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (i + 1));
    }
    const moved = [...new Set(ids.filter((id) => months.has(id)))];
    return { action: 'archived', ids: moved, months: [...new Set(moved.map((id) => months.get(id)))] };
  });
}
const writeSynced = (f, flag, s) => { const fd = openSync(f, flag); try { writeSync(fd, s, null, 'latin1'); fsyncSync(fd); } finally { closeSync(fd); } };

export const nextId = (t) => `T-${Math.max(0, ...[...t.keys()].map((k) => Number(k.slice(2)) || 0)) + 1}`;
// `started` is todo start's alone: no other caller passes it, and fold reads it only from the row, never from `set`.
export const writeTodo = (id, set, started) => appendJsonl(TODO(), { ts: new Date().toISOString(), from: me(), id, ...(started && { started }), set });

// Appends new todos and returns their ids. Reading the highest id and appending happen under one desk-wide lock
// (todo.jsonl.lock), so parallel adds from several sessions never take the same id. A row the ready gate refuses
// throws before anything is written.
export function addTodos(sets, current = todos, write = writeTodo, force = false) {
  sets.forEach(refuseSecrets);
  // The lock guards todo.jsonl; an injected writer (a test) writes no file.
  const lock = write === writeTodo && `${TODO()}.lock`;
  const token = lock && takeLock(lock);
  try {
    const t = current();
    const rows = sets.map((set) => { const id = nextId(t); t.set(id, set); return [id, set]; });
    const forced = rows.filter(([id, set]) => {
      const why = readyProblem({ id, notes: [] }, set);
      if (why && !force) throw new Error(why);
      return why;
    });
    for (const [id, set] of rows) write(id, set);
    for (const [id] of forced) write(id, { note: FORCED });
    return rows.map(([id]) => id);
  } finally {
    if (lock) dropLock(lock, token);
  }
}
// An area filter is one area or a list (a repo id plus legacy `repo`); none = every area.
const inArea = (x, area) => !area || [].concat(area).includes(x.area);

const children = (t, id) => [...t.values()].filter((x) => x.parent === id);
export const order = (a, b) => (a.prio ?? 50) - (b.prio ?? 50) || Number(a.id.slice(2)) - Number(b.id.slice(2));

// The next todo to pick: open (not active/blocked), no open children (an idea or debt child counts only under the same area), no open `after` blocker
// (a blocker id that names no todo does not block), highest priority.
// Owner decisions, watch items, ideas and debt are not work: only `next --area owner|watch|idea|debt` returns them.
export function next(t, area) {
  return [...t.values()].filter((x) => x.status === 'open' && !afters(x).some((a) => OPEN.has(t.get(a)?.status)) && (area ? inArea(x, area) : x.area !== 'owner' && x.area !== 'watch' && !PARKED.has(x.area)) && !children(t, x.id).some((c) => OPEN.has(c.status) && (!PARKED.has(c.area) || c.area === x.area))).sort(order)[0]; // a parked child never holds back its work parent
}

export const todoLine = (x) => `${x.id}${x.home ? ` (home ${x.home})` : ''} [${x.status}${x.owner && x.status === 'active' ? ' ' + x.owner : ''}] ${x.title}` +
  [x.area, x.kind, x.size, x.prio !== undefined && `p${x.prio}`, x.change && `${x.change}${x.tasks ? ' ' + x.tasks : ''}`, x.slug && `wt:${x.slug}`, afters(x).length > 0 && `after ${afters(x).join(',')}`, x.model].filter(Boolean).map((s) => ` · ${s}`).join('');

export function tree(t, { area, all } = {}) {
  // Kickoff reads the plain list for work, so ideas and debt stay out of it unless asked for.
  const shown = (x) => (all || OPEN.has(x.status)) && inArea(x, area) && (all || area || !PARKED.has(x.area));
  const out = [];
  const walk = (x, depth) => { out.push('  '.repeat(depth) + todoLine(x)); for (const c of children(t, x.id).sort(order)) if (shown(c)) walk(c, depth + 1); };
  // A todo whose parent is not shown starts its own tree, so a filter never hides it behind that parent.
  for (const x of [...t.values()].filter((x) => !x.parent || !t.has(x.parent) || !shown(t.get(x.parent))).sort(order)) if (shown(x)) walk(x, 0);
  return out.join('\n') || 'no todos';
}

// A refusal: todo() prints its message bare to stderr and exits 1 through bin/desk.mjs.
const refuse = (m) => { throw Object.assign(new Error(m), { refusal: true }); };

const SWITCHES = ['all', 'archived', 'skip-prio', 'force']; // value-less: never eat the next argument
function flags(argv) {
  const f = Object.create(null), rest = [], option = []; // no prototype: `--__proto__ x` is a flag like any other
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--') { rest.push(...argv.slice(i + 1)); break; } // end of flags: what follows is text, even "--foo"
    if (!argv[i].startsWith('--')) { rest.push(argv[i]); continue; }
    const k = argv[i].slice(2);
    if (SWITCHES.includes(k)) { f[k] = true; continue; }
    if (k === 'options') refuse('--options is not a flag: give each option with --option "<label>: <why>"');
    const v = argv[i + 1];
    // After clean: a label is stored cleaned, so a leading space or control character must not carry `--pick 3` past this.
    if (v === undefined || clean(v).startsWith('--')) refuse(`--${k} needs a value; a title starting with -- goes after --`);
    if (k === 'option') option.push(v); else f[k] = v;
    i++;
  }
  if (option.length) f.options = parseOptions(option);
  if ('preview' in f) f.preview = parsePreview(f.preview);
  if ('kind' in f && !CHANGE_KINDS.includes(f.kind)) refuse(`--kind is one of ${CHANGE_KINDS.join(', ')}; got "${f.kind}"`);
  if ('home' in f && !/^(T-\d+)?$/.test(f.home)) refuse('--home is a todo id (T-<n>), or "" to clear it');
  if ('prio' in f) {
    if (!/^-?\d+$/.test(f.prio ?? '')) refuse(`--prio needs an integer, got ${f.prio === undefined ? 'nothing' : `"${f.prio}"`}`);
    f.prio = Number(f.prio);
  }
  if ('status' in f) {
    const states = schema('todo').properties.set.properties.status.enum;
    if (!states.includes(f.status)) refuse(`--status must be one of ${states.join(', ')}`);
  }
  for (const k of ['id', 'created', 'notes']) if (k in f) refuse(`--${k} is the todo's own bookkeeping and cannot be set${k === 'notes' ? '; add a note with `todo note`' : ''}`);
  // A note is never cut (an `accept:` claim would lose its expected result): over 1000 characters writes nothing.
  if (typeof f.note === 'string' && clean(f.note, Infinity).length > 1000) refuse(`the note is ${clean(f.note, Infinity).length} characters, over 1000; nothing was written`);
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
  const die = (m) => refuse(`--option: ${m}`);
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

// Every todo write lands in todo.jsonl, which is committed: text shaped like a secret writes nothing. The message names
// the field, never the value. Judged raw too: clean() turns a U+FEFF into a space and a cap cuts, either can hide a key.
function refuseSecret(field, v) {
  if (typeof v === 'string' && secretShaped(v, clean(v, Infinity))) refuse(`the ${field} holds something shaped like a secret, and todo.jsonl is committed; remove it. Nothing was written`);
  else if (v && typeof v === 'object') for (const w of Object.values(v)) refuseSecret(field, w); // notes, options, preview rows
}
const refuseSecrets = (set) => { for (const [k, v] of Object.entries(set)) refuseSecret(k, v); };

// `--preview <file>`: the rows an owner decision's Confirm selects from. Refused whole, never cut (a cut id would name another row),
// and a message names the row and field, never the value. A preview lands in todo.jsonl, which is committed: so secretShaped runs on every string.
const ROW_ID = /^[^,\s]{1,40}$/; // ids cross argv joined by "," and typed /decide splits on whitespace
function parsePreview(path) {
  const die = (m) => refuse(`--preview: ${m}; nothing was written`);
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
      const s = clean(v, Infinity);
      if (secretShaped(v, s)) at(field, 'holds something shaped like a secret, and todo.jsonl is committed');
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
    refuse(`todo ${cmd} does not take ${bad.join(', ')}${hint}`);
  }
}

// todo start and desk stream, after readyProblem: why x's ready brief is stale (a file on its Files: line changed on the base ref since the ready sha), or
// undefined. A todo with the start mark is not checked: taking over or resuming started work never is. A brief with no Files: line,
// or one that cannot be read, warns and passes; a git failure refuses.
// What a start's stale-brief check judged on the row the start leaves (kind too, which the ready gate judges).
const briefKey = (x) => JSON.stringify([x.kind, x.area, !!x.started, readyNote(x), readyNote(x, 2)]);
export function staleBrief(x) {
  if (x.started) return;
  const brief = readyNote(x), repo = brief && areaRepo(x.area);
  if (repo?.kind !== 'git') return;
  let text;
  try { text = readFileSync(join(deskHome(), brief), 'utf8'); } catch { console.error(`${x.id}: brief ${brief} cannot be read, staleness not checked`); return; }
  const listed = filesLine(text);
  if (!listed) { console.error(`${x.id}: brief has no Files: line, staleness not checked`); return; }
  // An absolute or dot-dot path is no repo file, and git refuses it.
  const files = listed.filter((f) => !/^([A-Za-z]:)?[\\/]/.test(f) && !f.includes('..') && !bookkeeping(f));
  if (!files.length) return;
  // Anything but a sha is never handed to git as an option.
  const sha = SHA.exec(readyNote(x, 2))?.[0], ref = baseRef(repo);
  if (!sha) return `${x.id}: the ready note's "@${readyNote(x, 2)}" is not a commit sha: the planner writes a new ready: note`;
  let changed;
  try { // shortcut: reads the last fetched ref, fetch here if a stale start gets through
    changed = execFileSync('git', ['--literal-pathspecs', '-C', repo.path, 'diff', '--name-only', sha, ref, '--', ...files], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10e3 }).trim();
  } catch (e) { return `${x.id}: cannot check ${brief} @${sha} against ${ref}: ${String(e.stderr || e.message).trim()}`; }
  if (changed) return `${x.id}: brief ${brief} @${sha} is stale, ${ref} changed ${changed.split('\n').join(', ')} since; nothing started: the planner checks the brief and writes a new ready: note`;
}

// A command gets one context: its name, parsed flags and words, the todo map (mutate refreshes it under the lock) and --force.
// An archived todo is read only: the refusal names its month, the archive is read only on a miss.
const need = (c, id) => {
  if (c.t.has(id)) return c.t.get(id);
  const month = archivedTodos(c.t).get(id)?.archived;
  refuse(month ? `${id} is archived in ${month}: nothing was written; desk todo show ${id} prints it` : `no todo ${id}`);
};
// x undefined: add and split make the todo; owner: who holds x once the note lands.
const check = (x, note, owner, kind = x?.kind) => { const p = noteProblem(x, note, owner, kind); if (p) refuse(p); };
// does `from` wait, through `after` links and its children, on `target`? (the graph is static: statuses do not matter)
const waitsOn = (t, from, target, seen = new Set()) => !!target && !seen.has(from) && (from === target || [...afters(t.get(from)), ...children(t, from).map((x) => x.id)].some((n) => waitsOn(t, n, target, seen.add(from))));
// addTodos throws the ready gate's refusal (and frees its lock); a refusal here prints it as the others do
const addAll = (c, sets) => { try { return addTodos(sets, todos, writeTodo, c.force); } catch (e) { refuse(e.message); } };

// Writes `set` to each id, all or none: every refusal is checked before the first write. Under the todo.jsonl lock addTodos
// takes, the rows are read again and judged (judge first: a caller's own refusals on the fresh rows), so no write lands
// between the judging and the writing. A start's stale-brief check runs its git diff before the lock, which goes stale
// after 5 s; under the lock the start is refused if a row changed what that check judged. A todo the ready gate refuses
// is not stale-checked: it has no brief to judge. Returns the todo lines the write leaves.
function mutate(c, ids, set, started, judge) {
  const { cmd, force } = c, lock = `${TODO()}.lock`;
  refuseSecrets(set);
  const briefs = started ? ids.map((id) => {
    const x = need(c, id), y = leaves(x, set);
    return { key: briefKey(y), why: (force || !readyProblem(x, set, true)) && staleBrief(y) };
  }) : [];
  const held = takeLock(lock); // the todo.jsonl lock token while mutate judges and writes
  try {
    c.t = todos();
    const t = c.t;
    const xs = ids.map((id) => need(c, id)); // a todo archived while this command waited is refused here
    judge?.(xs);
    for (const id of ids) {
      // the parent must exist and must not be the todo or one of its descendants; `seen` stops a loop already in the file
      if (set.parent) need(c, set.parent);
      for (let p = set.parent, seen = new Set(); p && !seen.has(p); p = t.get(p)?.parent) {
        if (p === id) refuse(`${id} cannot be its own ancestor`);
        seen.add(p);
      }
      // its own old `after` is replaced when `after` is also set
      if (set.parent && [...children(t, id).map((x) => x.id), ...('after' in set ? [] : afters(t.get(id)))].some((n) => waitsOn(t, n, set.parent))) refuse(`${id} waits on ${set.parent}: it cannot become its child`);
      if ('after' in set) afters(set).forEach((a) => need(c, a));
      if (afters(set).includes(id)) refuse(`${id} cannot be its own blocker`);
      for (const blocker of 'after' in set ? afters(set) : set.parent ? afters(t.get(id)) : []) {
        if (waitsOn(t, blocker, id)) refuse(`${id} after ${blocker} would make a loop`);
        if (waitsOn(t, blocker, set.parent ?? t.get(id)?.parent)) refuse(`${id} cannot wait on ${blocker}: it is or waits on ${id}'s parent`);
      }
      check(t.get(id), set.note, 'owner' in set ? set.owner : t.get(id).owner, set.kind ?? t.get(id).kind);
    }
    // the ready gate, last before writing; ready before stale: a todo with no ready note has no brief to judge.
    // Both judge the row the write leaves: a ready: note given with the start is the one checked for staleness.
    const pass = (id) => WRITES.has(cmd) ? undefined : `desk todo set ${id} --status ${set.status} --force passes it`;
    const forced = ids.filter((id) => { const why = readyProblem(t.get(id), set, started, pass(id)); if (why && !force) refuse(why); return why; });
    briefs.forEach(({ key, why }, i) => {
      if (briefKey(leaves(t.get(ids[i]), set)) !== key) refuse(`${ids[i]} changed while its brief was checked; nothing was written: run it again`);
      if (why) refuse(why);
    });
    // a holder stalled past the lock's stale age lost it to a waiter, which may have written since this read
    if (tryOr(() => readFileSync(lock, 'utf8'), '') !== held) refuse(`lock lost: ${lock} was broken while this command held it; nothing was written: run it again`);
    for (const id of ids) writeTodo(id, set, started);
    for (const id of forced) writeTodo(id, { note: FORCED }); // its own note: a --note keeps its text
  } finally { dropLock(lock, held); }
  const now = todos();
  return ids.map((id) => todoLine(now.get(id))).join('\n');
}

function addCmd(c) {
  const { f, rest } = c;
  const title = capped('title', rest.join(' '), 160);
  if (!title) refuse('add needs a title');
  let area = f.area, why = 'several repos, or no desk.config.json';
  if (!area) {
    let cfg = null;
    try { cfg = config(); } catch (e) { if (existsSync(join(deskHome(), 'desk.config.json'))) why = `desk.config.json refused: ${e.message}`; }
    area = cfg && tryOr(() => repoFor(cfg).id, null);
  }
  if (!area) refuse(`add needs --area <repo id>|desk|owner|watch|idea|debt (${why})`);
  if (f.parent) need(c, f.parent);
  afters(f).forEach((a) => need(c, a));
  for (const a of afters(f)) if (f.parent && waitsOn(c.t, a, f.parent)) refuse(`${a} is or waits on the parent ${f.parent}: the new todo cannot wait on it`);
  if (f.preview && !f.options) refuse('--preview goes with --option: a preview is the rows option 1 selects from');
  const [id] = addAll(c, [{ title, status: 'open', area, size: 'small', ...f }]);
  return todoLine(todos().get(id));
}

function splitCmd(c) {
  const { f, rest } = c;
  const p = need(c, rest[0]);
  const titles = rest.slice(1).map((s) => capped('title', s, 160)); // all checked before anything is written
  if (titles.some((s) => !s)) refuse('split needs a non-empty title for each child');
  afters(f).forEach((a) => need(c, a));
  for (const a of afters(f)) if (waitsOn(c.t, a, p.id)) refuse(`${a} is or waits on ${p.id}: its children cannot wait on it`);
  const made = addAll(c, titles.map((title) => ({ title, status: 'open', area: p.area, prio: p.prio, ...(p.change && { change: p.change }), ...f, parent: p.id })));
  const now = todos();
  return [todoLine(now.get(p.id)), ...made.map((id) => '  ' + todoLine(now.get(id)))].join('\n');
}

function startCmd(c) {
  const { f, rest } = c;
  const skipPrio = f['skip-prio'];
  delete f['skip-prio']; // a switch, not a todo field: f is stored below
  const xs = [...new Set(rest)].map((id) => need(c, id));
  if (!xs.length) need(c, undefined);
  if (xs.length > 1 && (!f.slug || 'parent' in f || 'after' in f)) refuse('several todos start only with --slug (no --parent or --after): they share one worktree');
  if (xs.some((x) => x.area !== xs[0].area)) refuse(`${xs.map((x) => x.id).join(', ')} are of more than one area: a bundle is of one repo`);
  // The token caps, read before mutate's lock (a week's tally can outlast its 5 s stale age), each started todo with the slug
  // it takes. No reading (caps 0, unreadable rows or settings) refuses nothing; --force does not pass one.
  const cfg = tryOr(() => config(), null), slugOf = (x) => f.slug ?? x.slug;
  const caps = cfg && tryOr(() => capsNow({ settings: resolveSettings(cfg), todos: [...c.t.values()].map((x) => (xs.includes(x) ? { ...x, status: 'active', slug: slugOf(x) } : x)) }), null);
  // all or none: every refusal is checked before the first write, on the rows mutate reads under its lock
  const judge = (xs) => {
    for (const x of xs) {
      // Retyping the todo in the same command does not skip its claim.
      if (needsClaim(x) || needsClaim({ ...x, ...f })) refuse(`${x.id} is a ${f.kind ?? x.kind} with no acceptance claim: add one first, desk todo note ${x.id} "accept: <claim> | <command> | <expected>"`);
      if (perfUnmeasured({ ...x, ...f })) refuse(PERF_REFUSAL);
      const away = homeless({ ...x, ...f });
      if (away) refuse(away);
      const capped = caps && capRefusal(caps, slugOf(x) && worktreeKey(cfg, x.area, slugOf(x)));
      if (capped) refuse(capped);
    }
    if (f.slug) {
      const holds = new Set([...c.t.values()].filter((x) => x.slug === f.slug && (x.status === 'active' || (x.status === 'blocked' && x.owner))).map((x) => x.id));
      for (const x of xs) holds.add(x.id);
      if (holds.size > 3) refuse(`${f.slug} would hold ${holds.size} todos: a worktree takes at most 3`);
    }
  };
  // mutate runs the ready gate and the stale-brief check; these notices follow its refusals
  const ids = xs.map((x) => x.id), floor = f.prio ?? Math.min(...xs.map((x) => x.prio ?? 50));
  const out = mutate(c, ids, { status: 'active', owner: me(), ...f }, true, judge);
  for (const x of xs) if (x.owner && x.owner !== me()) console.error(`taking over ${x.id} from ${x.owner}`);
  // Warn, not refuse: an overlap hold is a real reason to start a lower-prio todo first.
  if (!skipPrio) for (const y of [...c.t.values()].sort(order)) {
    if (y.status === 'open' && y.area === xs[0].area && !ids.includes(y.id) && (y.prio ?? 50) < floor && readyNote(y) && !afters(y).some((a) => OPEN.has(c.t.get(a)?.status)))
      console.error(`passing over ${y.id} p${y.prio ?? 50} ${y.summary ?? y.title}: ready and ahead of ${ids.join(', ')}`);
  }
  return out;
}

// done, drop, block and open: one status write
function statusCmd(c) {
  const { cmd, f, rest } = c;
  const status = { done: 'done', drop: 'dropped', block: 'blocked', open: 'open' }[cmd];
  const x = need(c, rest[0]), note = [f.why, f.note].filter(Boolean).join('; ');
  check(x, f.note, x.owner); // the --note itself: joined to --why, an accept: no longer opens the text
  // reopened, it is nobody's: an owner would keep it held for the ready gate
  return mutate(c, [x.id], { status, ...(status === 'open' && { owner: '' }), ...(note && { note }) });
}

function setCmd(c) {
  const { f, rest } = c;
  const x = need(c, rest[0]);
  if (!Object.keys(f).length) refuse('set needs at least one --<field> <value>');
  if ('note' in f && !f.note) refuse('set --note needs text'); // --slug "" and --owner "" clear their fields; an empty note adds nothing
  if (f.preview && !(f.options ?? x.options)?.length) refuse(`${x.id} has no options: --preview goes with --option`);
  return mutate(c, [x.id], f);
}

function noteCmd(c) {
  const { rest } = c;
  // A note is never cut: an `accept:` claim loses its expected result if it is. Over 1000 characters writes nothing.
  const x = need(c, rest[0]), note = clean(rest.slice(1).join(' '), Infinity);
  if (!note) refuse('note needs text');
  if (note.length > 1000) refuse(`the note is ${note.length} characters, over 1000; nothing was written`);
  return mutate(c, [x.id], { note });
}

const listCmd = ({ t, f }) => (f.archived ? tree(archivedTodos(t), { area: f.area, all: true }) : tree(t, { area: f.area, all: 'all' in f }));
const nextCmd = ({ t, f }) => { const x = next(t, f.area); return x ? todoLine(x) + (x.why ? `\n  why: ${x.why}` : '') : 'nothing open'; };
const showCmd = (c) => JSON.stringify(c.t.get(c.rest[0]) ?? archivedTodos(c.t).get(c.rest[0]) ?? need(c, c.rest[0]), null, 2);

// Each takes the context and returns the stdout text; a refusal throws (refuse), it is never printed here.
export const TODO_COMMANDS = {
  add: addCmd, split: splitCmd, start: startCmd,
  done: statusCmd, drop: statusCmd, block: statusCmd, open: statusCmd,
  set: setCmd, note: noteCmd, list: listCmd, next: nextCmd, show: showCmd,
};

// Per-command argument checks that run before the command: what add, set, start and split store as fields is refused if unknown
// (--option is stored as options); the status commands and note take no fields.
function checkArgs(cmd, f, rest) {
  const fields = Object.keys(schema('todo').properties.set.properties).map((k) => k === 'options' ? 'option' : k);
  if (cmd === 'set') onlyArgs(cmd, f, rest, [...fields, 'force'], 1);
  else if (cmd === 'start') onlyArgs(cmd, f, rest, [...fields, 'skip-prio', 'force'], 3);
  else if (cmd === 'add' || cmd === 'split') { onlyArgs(cmd, f, rest, [...fields, 'force'], Infinity); check(undefined, f.note, undefined, f.kind); } // the words are the title / the child titles
  else if (['done', 'drop', 'block', 'open'].includes(cmd)) onlyArgs(cmd, f, rest, ['why', 'note'], 1);
  else if (cmd === 'note') onlyArgs(cmd, f, rest, [], Infinity); // the words after the id are the text
}

export function todo([cmd, ...argv]) {
  try {
    // each word as given, before flags() cleans and caps it: a flag's value is named by its flag, any other word is the title or note
    const fieldOf = (p = '') => p.startsWith('--') && p.length > 2 && !SWITCHES.includes(p.slice(2)) ? clean(p.slice(2), 40) : cmd === 'note' ? 'note' : 'title';
    argv.forEach((w, i) => refuseSecret(fieldOf(argv[i - 1]), w));
    const { f, rest } = flags(argv);
    refuseSecret(cmd === 'note' ? 'note' : 'title', rest.join(' ')); // a key split over two words, before the title cap cuts it
    const t = todos();
    if (f.area && tryOr(() => config().repos, [])[0]?.id === f.area && ['list', 'next'].includes(cmd)) f.area = [f.area, 'repo'];
    checkArgs(cmd, f, rest);
    const force = WRITES.has(cmd) && f.force;
    if (WRITES.has(cmd)) delete f.force; // a switch, not a todo field: f is stored below
    if (!Object.hasOwn(TODO_COMMANDS, cmd)) refuse('usage: desk todo add|split|start|done|drop|block|open|set|note|list|next|show');
    console.log(TODO_COMMANDS[cmd]({ cmd, f, rest, t, force }));
  } catch (e) {
    if (!e.refusal) throw e;
    console.error(e.message);
    e.exitCode = 1; // bin/desk.mjs exits with it and prints nothing more
    throw e;
  }
}

// wt merge: the todos started with --slug close with the merge (active, or blocked after it was started), and so do
// their open steps (children from `split`, which carry no slug or the same one). An open todo merely tagged with the slug stays.
export function doneSlug(slug, note = `merged (${slug})`) {
  const hit = withTodoLock(() => {
    const t = todos(), hit = [];
    const close = (x) => { hit.push(x); for (const c of children(t, x.id)) if (OPEN.has(c.status) && (!c.slug || c.slug === slug) && !(c.status === 'active' && c.owner !== x.owner) && !hit.includes(c)) close(c); }; // a step another session works on stays
    for (const x of t.values()) if (x.slug === slug && (x.status === 'active' || (x.status === 'blocked' && x.owner)) && !hit.includes(x)) close(x);
    for (const x of hit) writeTodo(x.id, { status: 'done', note });
    return hit;
  });
  console.log(hit.length ? `done: ${hit.map((x) => x.id).join(', ')}` : `no open todos for ${slug}`);
}

// wt discard: the slug's started todos (active, or blocked with an owner) go back to open with no worktree, owner, state or next; notes stay.
export function reopenSlug(slug) {
  const hit = withTodoLock(() => {
    const hit = [...todos().values()].filter((x) => x.slug === slug && (x.status === 'active' || (x.status === 'blocked' && x.owner)));
    for (const x of hit) writeTodo(x.id, { status: 'open', slug: '', owner: '', state: '', next: '', note: `worktree ${slug} discarded` });
    return hit;
  });
  console.log(hit.length ? `reopened: ${hit.map((x) => x.id).join(', ')}` : `no started todos for ${slug}`);
}
