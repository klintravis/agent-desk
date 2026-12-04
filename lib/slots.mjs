// Machine-wide check slots, shared by every desk here: files slot-<i> of {pid, slug, wt, since, limit, sha, kind, via} in one
// temp folder (DESK_CHECK_SLOTS_DIR moves it, for tests). Every test run the desk starts holds one: wt finish (its rebase test too), wt rebase,
// wt check, wt prove (one record for the whole run), wt whole and a stack tip's whole check. kind: full|quick|cmd; via: finish (wt finish, wt rebase)
// check (wt check), prove (wt prove) or whole (wt whole, a stack tip; the record adds repo); a record from an older kit has neither and counts as a finish (and as full).
// A waiter keeps wait-<pid> (same shape, since = start of the wait); a newer finish, a merge, remove or discard of its worktree removes it (stopOlder) and the waiter exits,
// as does every record of a slug on wt check --cancel (stopOlder any). A record with a sha leaves the queue when its worktree's head moves or the folder goes
// (read every 10 polls and on the take; a wt prove reads its headDir), and a running finish or prove stops the same way; a whole run is never asked.
// Any waiter also leaves the queue (each poll and on the take) once the process that started its wait is dead: the shim's shell (DESK_SHELL_PID, lib/common.mjs shellPid), else the parent; one already dead when the wait began is never asked. A held slot never is.
// A record the wt start gate armed (liveGate; not a whole run's) stops once its slug's claim is released, at its start, waiting or running, and a waiter once the slug is held
// (one board read per head read; an unreadable board stops nothing). Each inCheckSlot start deletes the wait files of dead pids and those untouched for LOST.
// Order: a waiter leaves the numbered slots to a live full wait record of another pid ahead of it (one whose wait began strictly before its own, whatever its rank, when it is not full;
// one with a lower rank, or the same rank and a strictly older since, when it is: aheadOf); quick and cmd waiters race among themselves. A waiter touches its wait file each poll,
// so one untouched for STALE (a killed waiter's, its pid maybe reused) is never ahead.
// An older kit's fast or whole slot file (slot-<word>) is ignored: it holds nobody back and status does not show it.
// A holder is gone when its pid is dead or it is past its own limit plus a minute (its check was killed by then), so a pid
// Windows reused cannot hold a slot for ever. A wt prove record runs many commands: its since is refreshed each minute (its taken keeps the take time).
// A waiter is gone only when its pid is dead: its wait can outlast its limit, and STALE catches a reused pid.
// While wt merge --ready's tip run arms tipHold, a stack tip's failed whole check keeps its slot record (plus held: true, since = the failure) for its retry.
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, renameSync, linkSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { tmpdir, constants } from 'node:os';
import { checkText, holdOf, openClaims, post, read } from './board.mjs';
import { freeBytes, git, minFreeMb, shellPid } from './common.mjs';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const dead = (s) => { try { process.kill(s.pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } }; // EPERM: alive, another user's
// For a slot record. A wait record's since is the start of its wait, which may outlast its check's limit: read it through `ended`.
const gone = (s) => dead(s) || Date.now() > s.since + s.limit * 1000 + 60000;
const ended = ({ name, s }) => (name.startsWith('wait') ? dead(s) : gone(s));
// A complete file linked into place: link fails when the slot exists, and a reader never sees a half-written file.
// EPERM: on Windows a slot just deleted can linger a moment; it counts as taken.
const take = (file, text) => {
  const t = `${file}.${process.pid}.tmp`;
  writeFileSync(t, text);
  try { linkSync(t, file); return true; } catch (e) { if (e.code === 'EEXIST' || e.code === 'EPERM') return false; throw e; } finally { rmSync(t, { force: true }); }
};
export const slotsDir = () => process.env.DESK_CHECK_SLOTS_DIR || join(tmpdir(), 'agent-desk-check-slots');
// True only while `file` still holds `text`; any read error (gone, held open) is false.
const isMine = (file, text) => { try { return readFileSync(file, 'utf8') === text; } catch { return false; } };
// Delete `file` only if it still holds `text`, so a record another process took in between survives.
// shortcut: the window between this re-read and the rm is tiny but open; fine for a few slots, upgrade to a lock if it ever bites.
const rmIf = (file, text) => { try { if (isMine(file, text)) rmSync(file); } catch { /* gone already */ } };
// The names in `dir` that match `pattern`; a listing error (no slots yet) gives [].
const list = (dir, pattern) => { try { return readdirSync(dir).filter((n) => pattern.test(n)); } catch { return []; } };
// Every record of `names` (listed by the caller) in `dir` whose file reads and parses, as { name, file, text, s }.
// No liveness, staleness or delete here: each caller filters. `skip(name, file)` runs before the read, so the STALE test reads mtime before content.
const records = (dir, names, skip = () => false) => names.flatMap((name) => {
  const file = join(dir, name);
  try { if (skip(name, file)) return []; const text = readFileSync(file, 'utf8'); return [{ name, file, text, s: JSON.parse(text) }]; } catch { return []; }
});
// A wait file untouched for STALE: a killed waiter's, whose pid may be reused. Used as records' skip.
const staleWait = (name, file) => name.startsWith('wait') && Date.now() - statSync(file).mtimeMs > STALE;
// `text` renamed over `file` (atomic, unlike take's link, so no reader sees half of it). False when the rename failed (on Windows a reader can hold the file open a moment): the next poll tries again.
const swap = (file, text) => {
  const t = `${file}.${process.pid}.tmp`;
  try { writeFileSync(t, text); renameSync(t, file); return true; } catch (e) { if (!['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e; return false; } finally { rmSync(t, { force: true }); }
};
// Far above the 1 s gap between a waiter's polls, so a loaded box that stalls a poll does not make it stale.
const STALE = 120000;
// A live pid's wait file is deleted only past this: a finish whose event loop stalls past STALE (a gh call with no timeout) must keep its place.
const LOST = 10 * STALE;
// lib/wt.mjs's start gate arms this switch for its command once it saw the slug's claim open; wt merge --ready's own rebases and finishes run unarmed.
let live = false;
export function liveGate(on) { live = on; }
// lib/stack.mjs tipRun arms this switch for its run; `kept` is the held record of a failed tip check, { file, text, slug }, until its retry takes it over.
let tipHolds = false, kept;
const forget = () => { kept = undefined; process.off('exit', dropKept); };
const dropKept = () => { if (kept) rmIf(kept.file, kept.text); forget(); };
// true arms the switch; false removes a held record that is still this process's and disarms it.
export function tipHold(on) { tipHolds = on; if (!on) dropKept(); }
// The full record ahead of a waiter of `kind`, `rank` (lib/checklock.mjs; a record without one, from an older kit, is compared by `since` alone) whose wait began at `since`, or undefined:
// for a full waiter, one with a lower rank or the same rank and an older since; for any other, one whose wait began strictly before its own, whatever its rank. The first by rank, then since.
// shortcut: a rank 2 or 3 waiter can be passed over for ever while nearer branches keep arriving; add an aging bump if that ever starves one.
export const aheadOf = (records, kind, rank, since) => records
  .filter((s) => (s.kind ?? 'full') === 'full' && ((kind !== 'full' || s.rank === undefined) ? s.since < since : s.rank < rank || (s.rank === rank && s.since < since)))
  .sort((a, b) => (a.rank ?? 1) - (b.rank ?? 1) || a.since - b.since)[0];
// The live wait record of another pid from aheadOf, for a waiter of `kind`, `rank` whose wait began at `since`.
// shortcut: wait records carry no checkSlots, so a full waiter from a desk with fewer slots holds this one back from a slot it can never take; add a slots field when two desks on one machine set different checkSlots.
// Listed unguarded, once per poll before any take: a listing error rejects the take, it never reads as nobody ahead (inCheckSlot made the folder).
const fullAhead = (dir, kind, rank, since) => aheadOf(records(dir, readdirSync(dir).filter((n) => /^wait-\d+$/.test(n)), staleWait).map((r) => r.s)
  .filter((s) => s.pid !== process.pid && !dead(s)), kind, rank, since);
// A newer finish/rebase, a merge, remove or discard of the worktree: stop its finishes (and their checks) and free their slots.
// A wt check record is not a finish: it keeps its slot. `wait`: return only once the stopped finishes have exited (or after
// STOP_WAIT), for a caller that removes the worktree next: a dying check inside it would hold files there (Windows).
// `sha` (a finish): a live finish of this worktree on the same head is not stopped, it is the right check: throw before anything is removed.
// `any` (wt check --cancel): every record of this worktree or this slug whatever its via, a whole run's excepted; it names each by its via, or says there was none.
// shortcut: records carry no desk, so --cancel also stops a same-named slug of another desk on this machine; add the desk home to records if two desks share a slug.
const STOP_WAIT = 5000; // a stopped finish polls its record each second, then kills its check tree before it exits
export function stopOlder(wt, slug, { wait, sha, any } = {}) {
  const dir = slotsDir(), names = list(dir, /^(slot|wait)-\d+$/); // one listing for both passes
  if (sha) for (const r of records(dir, names, staleWait)) {
    const { name, s } = r;
    if (s.wt === wt && s.pid !== process.pid && (s.via ?? 'finish') === 'finish' && s.sha === sha && !ended(r)) {
      throw new Error(`a check of ${sha.slice(0, 7)} is already ${name.startsWith('wait') ? 'queued' : 'running'} for ${slug} (pid ${s.pid}, ${name}); wait for it: desk wt ci ${slug}`);
    }
  }
  const live = [];
  for (const r of records(dir, names)) {
    const { file, text, s } = r;
    if (s.pid === process.pid || (any ? s.via === 'whole' || (s.wt !== wt && s.slug !== slug) : s.wt !== wt || (s.via ?? 'finish') !== 'finish')) continue;
    // No pid is killed (pids get reused): the older finish sees its slot or wait file go and stops itself.
    // Staleness per record, before the rm (the stat needs the file): a stale wait file is removed, never counted live, its pid may be reused.
    // A failed stat is not stale: a live older finish caught mid-swap must still be printed and waited on.
    let stale = false;
    try { stale = staleWait(r.name, file); } catch { /* unreadable: not known stale */ }
    rmIf(file, text);
    if (ended(r) || stale) continue;
    live.push(r);
    console.log(any ? `stopped the ${s.via ?? 'finish'} of ${(s.sha || '?').slice(0, 7)} for ${slug} (pid ${s.pid})` : `stopped the older wt finish for ${slug} (pid ${s.pid})`);
  }
  if (any && !live.length) console.log(`no check queued or running for ${slug}`);
  for (const end = Date.now() + STOP_WAIT; wait && live.some((r) => !ended(r)) && Date.now() < end;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
}
// The live record (held or waiting) of another process with this `via` whose folder is `wt`, or undefined.
function runIn(via, wt) {
  const dir = slotsDir();
  return records(dir, list(dir, /^(slot|wait)-\d+$/), staleWait).filter((r) => !ended(r)).map((r) => r.s)
    .find((s) => s.via === via && typeof s.wt === 'string' && norm(s.wt) === norm(wt) && s.pid !== process.pid);
}
// wt whole runs one at a time per whole tree; wt prove one at a time per slug (its copies are named by the slug).
export const wholeRunIn = (wt) => runIn('whole', wt);
export const proveRunIn = (wt) => runIn('prove', wt);
// A path resolved, lower-cased on win32, for comparing.
const norm = (p) => { const r = resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };

// The refusal for the first of `paths` with under `floor` MB free, or null (an unknown free space counts as enough).
export function diskShort(paths, floor = minFreeMb()) {
  for (const p of paths) {
    const free = freeBytes(p);
    if (free !== null && free < floor * 2 ** 20) return `disk: ${Math.floor(free / 2 ** 20)} MB free on ${p}, a check needs ${floor} MB: free space, then run this again`;
  }
  return null;
}
// A check on a near-full drive dies as timeouts or ENOSPC and reads as a test failure: refuse it, as cancelled, so a finish posts no failed line.
// `stopped` posts `stopped: disk full` over a finish's queued line, which nothing would replace.
const diskGate = (wt, stopped) => {
  const why = diskShort([wt, tmpdir()]);
  if (!why) return;
  stopped('disk full');
  throw Object.assign(new Error(why), { cancelled: true });
};
// The head of the work tree `dir`: its sha, 'gone' when the folder is missing, '' (unknown) for anything else: a git that fails or hangs, no repo,
// or a folder below a work tree's top (--show-prefix prints its path on a second line: the outer repo's head is not this folder's). Unknown drops no run.
const headNow = (dir) => {
  try { statSync(dir); } catch (e) { return e.code === 'ENOENT' ? 'gone' : ''; }
  try { const out = git(dir, 'rev-parse', 'HEAD', '--show-prefix').trim(); return /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(out) ? out : ''; } catch { return ''; }
};

// Runs `job` once a slot is held; the wait polls without blocking (the CI wait runs meanwhile) and is outside the check limit.
// `meta` ({sha, kind, via, rank, repo}) goes into the slot and wait records. A poll with a full waiter ahead (see the header) takes no slot.
// A finish (meta.via 'finish') or whole run ('whole') that ends here with no result posts `<sha7> stopped: replaced|taken over|killed|remote run red|disk full|head moved|session gone|claim released|held`
// (lib/board.mjs parseCheck) over its queued or running line (a job that throws `cancelled` posts `head moved` unless a stopped line went out); a wt check ('check') posts none: it would mask the head's passed line.
// `noLine` (the rebase test: it has no queued line) posts none either.
// `headEvery`: polls (1 s each) between two head reads, for waiter and holder; tests shorten it (an option, not an env var: no agent can switch the rule off).
// shortcut: a hard kill (Windows) runs no handler and leaves the bare running line; add a sweeper if status must tell that from a live run.
export async function inCheckSlot(c, slug, wt, limit, job, { noLine, headEvery = 10, ...meta } = {}) {
  const whole = meta.via === 'whole';
  // The slug's newest check line holds the repo for a finish: it posted `queued` with it first.
  let posted = false; // a stopped line went out for this record: a cancelled job must not post a second
  const stopped = (why) => {
    posted = true;
    if (!noLine && (meta.via === 'finish' || whole)) post('check', slug, checkText({ sha: meta.sha, state: 'stopped', why }), meta.repo ?? read().findLast((l) => l.kind === 'check' && l.slug === slug)?.repo);
  };
  diskGate(wt, stopped); // before the mkdir below: on a full drive it can fail too
  // The head rule, armed only when the head now is the record's sha: a sha that names no head of the folder (a made-up one) is never asked.
  const headDir = meta.headDir ?? wt, asks = !!meta.sha && !whole && headNow(headDir) === meta.sha;
  // The stopped: line once the head moved or the folder went, else ''.
  const moved = () => {
    const h = asks ? headNow(headDir) : '';
    return h === 'gone' ? `stopped: ${slug} its worktree is gone` : h && h !== meta.sha ? `stopped: ${slug} moved from ${meta.sha.slice(0, 7)} to ${h.slice(0, 7)}` : '';
  };
  // The claim rule, armed by the start gate (liveGate) for a record that is not whole. One board read gives the claim and the hold; an unreadable board says nothing.
  const board = () => { try { const lines = read(); return { open: openClaims(lines).some((x) => x.slug === slug), hold: holdOf(lines, slug) }; } catch { return undefined; } };
  const claimed = !whole && live;
  // [stopped: line, check line why] once the claim is released or (`waiter` only) the slug is held, else undefined.
  const unlive = (waiter) => {
    const b = claimed && board();
    if (b && !b.open) return [`stopped: ${slug} its claim is released`, 'claim released'];
    if (b && waiter && b.hold) return [`stopped: ${slug} is held: ${b.hold}`, 'held'];
  };
  // A claim released since the gate passed (a handoff during finish's push): stop before any wait record or take. The hold is asked from the first poll on.
  const [gone0, why0] = unlive(false) || [];
  if (gone0) { console.error(gone0); stopped(why0); process.exit(1); }
  // A waiter, or a take before its job starts, whose starter (the shim's shell, else the parent; kept only if alive when the wait began: a detached start is never asked)
  // is gone or (with `head`) whose head moved, claim was released or slug is held: the exit handlers remove the wait record and free the slot.
  let starter;
  const leave = (head) => {
    const orphan = starter !== undefined && dead({ pid: starter }), m = !orphan && head ? moved() : '';
    const [line, why] = orphan ? [`stopped: ${slug} the session that started it is gone`, 'session gone'] : m ? [m, 'head moved'] : (head && unlive(true)) || [];
    if (line) { console.error(line); stopped(why); process.exit(1); }
  };
  const dir = slotsDir(), wait = join(dir, `wait-${process.pid}`), began = Date.now();
  mkdirSync(dir, { recursive: true });
  // Killed waiters' files go: a dead pid's at once, a live pid's (reused) once untouched for LOST. rmIf, so a record rewritten since the read stays.
  for (const r of records(dir, list(dir, /^wait-\d+$/))) try { if (dead(r.s) || Date.now() - statSync(r.file).mtimeMs > LOST) rmIf(r.file, r.text); } catch { /* gone meanwhile */ }
  let waiting = false; // not existsSync: a killed waiter's stale file with a reused pid must be overwritten
  let waitText = '', since, held = [], ctl, rank = meta.rank ?? 1;
  // A ranked waiter (wt finish, wt rebase, wt prove) re-reads its verdict each poll; loaded only here, so the test runners that import this file load nothing more.
  const ranker = meta.rank !== undefined && await import('./checklock.mjs');
  const record = (r) => JSON.stringify({ pid: process.pid, slug, wt, since, limit, ...meta, rank: r });
  // Registered only while waiting or holding a slot; it replaces Node's default exit, so it exits itself (after killing the check tree).
  const killed = (sig) => { stopped('killed'); ctl?.abort(); process.exit(128 + constants.signals[sig]); };
  let armed = false; // listeners count: a second `on` would outlive free() and post `killed` over a passed line
  const onKill = (on) => { if (on === armed) return; armed = on; for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process[on ? 'on' : 'off'](sig, killed); };
  const unwait = () => { waiting = false; rmSync(wait, { force: true }); process.off('exit', unwait); onKill(false); };
  const stopIfReplaced = () => { // stopOlder removed our wait file: stop before taking a slot
    if (!waiting || isMine(wait, waitText)) return;
    process.off('exit', unwait);
    console.error("stopped: this worktree's finish was replaced, merged or discarded");
    stopped(whole ? 'taken over' : 'replaced');
    process.exit(1);
  };
  let mine, mineFile; // the record this process holds, and its file
  const free = () => { if (mine) rmIf(mineFile, mine); mine = undefined; process.off('exit', free); onKill(false); };
  const slotRec = () => JSON.stringify({ pid: process.pid, slug, wt, since: Date.now(), limit, ...meta, ...(ranker && { rank }) });
  const own = (file, rec) => { unwait(); [mine, mineFile] = [rec, file]; process.on('exit', free); onKill(true); };
  // Takes `file` when free: true once it is ours (freed on exit); false when a live holder has it (pushed to `held`) or a taker won.
  const claim = (file) => {
    let text, s;
    try { text = readFileSync(file, 'utf8'); s = JSON.parse(text); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'EPERM') throw e; } // EPERM: as in take
    if (s && gone(s)) { rmIf(file, text); s = undefined; }
    const rec = slotRec();
    if (s || !take(file, rec)) { if (s) held.push(s); return false; }
    own(file, rec);
    return true;
  };
  // The retry takes over its held record in one rename: true once it is ours; false when the rename failed (the next poll tries again);
  // undefined when the record is no longer ours (taken as gone): it is forgotten and the retry waits like any waiter.
  const reclaim = () => {
    if (!isMine(kept.file, kept.text)) return forget();
    const { file } = kept, rec = slotRec();
    if (!swap(file, rec)) return false;
    forget();
    own(file, rec);
    return true;
  };
  // A failed tip check's record stays in its slot, marked held with a since from the failure (a failed swap keeps the old text); free() then removes nothing.
  const keep = () => {
    const text = JSON.stringify({ ...JSON.parse(mine), held: true, since: Date.now() });
    kept = { file: mineFile, text: swap(mineFile, text) ? text : mine, slug };
    process.on('exit', dropKept);
    mine = undefined;
  };
  const lost = () => !isMine(mineFile, mine);
  const stop = () => {
    process.off('exit', free);
    console.error(whole ? 'stopped: the whole-run record was taken over or removed' : "stopped: this worktree's finish was replaced, merged or discarded");
    stopped(whole ? 'taken over' : 'replaced');
    process.exit(1);
  };
  // A finish's head is red upstream: the slug's newest ci line, posted since this call began, says failure for it (wt finish's CI wait posts it).
  const remoteRed = () => {
    let ci;
    try { ci = read().findLast((l) => l.kind === 'ci' && l.slug === slug); } catch { return false; } // an unreadable board: keep checking
    return !!ci && Date.parse(ci.ts) >= began && ci.text === `${meta.sha.slice(0, 7)} failure`;
  };
  // The job's promise in the held slot. Our file was removed (stopOlder, or a record taken over as dead): kill the check tree and exit with only the stopped line posted.
  // A finish also stops on a red remote run of its head, read from the board every 10 s: it kills the check tree,
  // frees its record and rejects with a `cancelled` error (finish rethrows it and posts no result), so wt merge --ready's train goes on.
  // A wt prove record gets a fresh since every 60 s (its limit is one command's, and it runs many); only stopOlder's `any` (wt check --cancel) removes it.
  // A removed prove record rejects with a `cancelled` error instead of exiting, so prove's finally removes its copies.
  // shortcut: a --cancel removal between lost() and the 60 s swap's rename is undone by the rename; a tiny window, upgrade to a lock if it bites.
  const start = () => {
    ctl = new AbortController();
    let tick = 0, red;
    const halt = new Promise((_, no) => { red = no; });
    const watch = setInterval(() => {
      if (lost()) {
        ctl.abort();
        if (meta.via !== 'prove') stop();
        clearInterval(watch);
        return red(Object.assign(new Error('stopped: the prove was cancelled (its slot record was removed); nothing posted'), { cancelled: true }));
      }
      tick++;
      if (meta.via === 'prove' && tick % 60 === 0) {
        const s = JSON.parse(mine), text = JSON.stringify({ ...s, taken: s.taken ?? s.since, since: Date.now() });
        if (swap(mineFile, text)) mine = text; // a failed swap tries again in a minute
      }
      // A running finish or prove of a moved head stops like a red remote run; a wt check runs on (its caller asked for that tree).
      // A released claim stops any of them; a hold stops none (its result stands when the hold lifts).
      const due = tick % headEvery === 0, m = due && (meta.via === 'finish' || meta.via === 'prove') ? moved() : '';
      const [line, why] = m ? [m, 'head moved'] : (due && unlive(false)) || [];
      if (line) {
        clearInterval(watch);
        stopped(why);
        ctl.abort();
        return red(Object.assign(new Error(line), { cancelled: true }));
      }
      if (meta.via !== 'finish' || tick % 10 !== 1 || !remoteRed()) return;
      clearInterval(watch);
      stopped('remote run red');
      ctl.abort();
      red(Object.assign(new Error('stopped: the remote run of this head is red; a re-run that turns green needs desk wt finish again'), { cancelled: true }));
    }, 1000);
    // The race drops an aborted job's own later failure: no unhandled rejection.
    return (async () => {
      try { return await Promise.race([job(ctl.signal), halt]); } catch (e) { if (e.cancelled && !posted) stopped('head moved'); if (whole && tipHolds && !ctl.signal.aborted && !lost()) keep(); throw e; } finally { clearInterval(watch); free(); }
    })();
  };
  // A waiter asks again: the drive can fill and the head move during its wait (the finally frees the slot).
  const go = () => { if (since !== undefined) { diskGate(wt, stopped); leave(true); } return start(); };
  try {
    for (let said = 0, poll = 0; ; await sleep(1000)) {
      stopIfReplaced();
      if (waiting) leave(++poll % headEvery === 0);
      if (waiting) try { utimesSync(wait, new Date(), new Date()); } catch { /* removed since: the next poll stops */ }
      held = [];
      if (ranker) {
        let next = rank;
        try { next = ranker.rankNow(read(), slug, meta.sha, meta.rank); } catch { /* the board unreadable this poll: keep the last rank */ }
        if (next !== rank && waiting) {
          stopIfReplaced(); // shortcut: a stopOlder between this read and the rename is undone by it, as in rmIf; a tiny window, upgrade to a lock if it bites
          if (swap(wait, record(next))) [rank, waitText] = [next, record(next)];
        } else rank = next;
      }
      const back = whole && kept?.slug === slug ? reclaim() : undefined; // false: this poll takes no other slot
      if (back) return await go();
      const ahead = fullAhead(dir, meta.kind ?? 'full', rank, waiting ? since : Date.now());
      for (let i = 0; back === undefined && !ahead && i < c.checkSlots; i++) {
        if (claim(join(dir, `slot-${i}`))) return await go();
      }
      if (!waiting) {
        waiting = true;
        since = Date.now();
        waitText = record(rank);
        const pid = shellPid ?? process.ppid; if (!dead({ pid })) starter = pid;
        writeFileSync(wait, waitText);
        process.on('exit', unwait);
        onKill(true);
      }
      const first = held.sort((a, b) => a.since - b.since)[0];
      if ((ahead || first) && Date.now() - said >= 60000) {
        console.log(ahead ? `waiting for a check slot (full check of ${ahead.slug} first${ahead.rank !== undefined && ahead.rank < rank && (meta.kind ?? 'full') === 'full' ? ', nearer merge' : ''})` : `waiting for a check slot (held by ${first.slug}, ${Math.round((Date.now() - (first.taken ?? first.since)) / 60000)} min)`);
        said = Date.now();
      }
    }
  } finally { unwait(); free(); }
}

// Who holds a slot and who waits for one, for desk status. Reads only; dead and unparsable records are left out.
export function readChecks() {
  const dir = slotsDir(), slots = [], waiting = [];
  for (const r of records(dir, list(dir, /^(slot|wait)-\d+$/), staleWait)) {
    const { name, s } = r;
    if (ended(r)) continue;
    const kind = s.via === 'prove' ? 'prove' : s.kind; // a wt prove is a full check in the record (fairness reads it) but shows as prove
    if (name.startsWith('slot')) slots.push({ slot: Number(name.slice(5)), slug: s.slug, sha: s.sha || '?', kind: kind ?? '?', since: s.taken ?? s.since, via: s.via, repo: s.repo, log: s.log });
    else waiting.push({ slug: s.slug, since: s.since, ...(s.sha && { sha: s.sha }), ...(kind && { kind }) });
  }
  return { slots: slots.sort((a, b) => a.slot - b.slot), waiting: waiting.sort((a, b) => a.since - b.since) };
}

// True when a live slot record's wt is `cwd` or a parent of it (wait-* never counts; an older kit's fast and whole slot files still do). Paths compare resolved, lower-cased on win32.
export function slotCovers(cwd = process.cwd()) {
  const here = norm(cwd), dir = slotsDir();
  return records(dir, list(dir, /^slot-(\d+|fast|whole)$/)).some(({ s }) => {
    if (typeof s?.wt !== 'string' || gone(s)) return false;
    const wt = norm(s.wt);
    return here === wt || here.startsWith(wt.endsWith(sep) ? wt : wt + sep);
  });
}
// A whole suite may start in a covering slot, in CI, or with the owner's DESK_ALLOW_SUITE=1.
export const suiteAllowed = (env = process.env, cwd = process.cwd()) => !!(env.CI || env.GITHUB_ACTIONS || env.DESK_ALLOW_SUITE === '1' || slotCovers(cwd));
export const SUITE_REFUSAL = 'refused: a whole suite runs only in a check slot. Run it with `desk wt check <slug>` (the owner can set DESK_ALLOW_SUITE=1).';
// Gate for a whole run: prints the refusal and exits 1 unless allowed.
export function requireSuiteSlot() {
  if (suiteAllowed()) return;
  console.error(SUITE_REFUSAL);
  process.exit(1);
}
