// Machine-wide check slots, shared by every desk here: files slot-<i> of {pid, slug, wt, since, limit, sha, kind, via} in one
// temp folder (DESK_CHECK_SLOTS_DIR moves it, for tests). kind: full|quick|cmd; via: finish (wt finish, wt rebase) check (wt check) or whole (wt whole);
// a record from an older kit has neither and counts as a finish (and as full). A waiter keeps wait-<pid> (same shape, since = start of the wait); a newer finish, a merge, remove or discard of its worktree removes it (stopOlder) and the waiter exits.
// Order: a waiter leaves the numbered slots to a live full wait record of another pid ahead of it (any one when it is not full;
// one with a lower rank, or the same rank and a strictly older since, when it is: aheadOf); quick and cmd waiters race among themselves. A waiter touches its wait file each poll,
// so one untouched for STALE (a killed waiter's, its pid maybe reused) is never ahead.
// One more file, slot-fast, is reserved for a check its repo's fastLane command calls small (lib/wt.mjs fastProbe): at most one
// such check beyond checkSlots, machine-wide. Its record adds lane: 'fast' and follows every rule of a numbered slot.
// The quiet box: slot-whole is held by a whole run (wt whole, wt check --whole; its record adds repo, and taken, the take time its
// heartbeat never resets). The run takes it first, then waits for every live slot-<n> and slot-fast to end; while it is live no
// other check takes a slot, and wt new and desk stream refuse (requireNoWholeRun). stopOlder never removes it.
// A holder is gone when its pid is dead or it is past its own limit plus a minute (its check was killed by then), so a pid
// Windows reused cannot hold a slot for ever.
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, renameSync, linkSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { tmpdir, constants } from 'node:os';
import { checkText, post, read } from './board.mjs';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const gone = (s) => {
  try { process.kill(s.pid, 0); } catch (e) { if (e.code === 'ESRCH') return true; } // EPERM: alive, another user's
  return Date.now() > s.since + s.limit * 1000 + 60000;
};
// A complete file linked into place: link fails when the slot exists, and a reader never sees a half-written file.
// EPERM: on Windows a slot just deleted can linger a moment; it counts as taken.
const take = (file, text) => {
  const t = `${file}.${process.pid}.tmp`;
  writeFileSync(t, text);
  try { linkSync(t, file); return true; } catch (e) { if (e.code === 'EEXIST' || e.code === 'EPERM') return false; throw e; } finally { rmSync(t, { force: true }); }
};
const slotsDir = () => process.env.DESK_CHECK_SLOTS_DIR || join(tmpdir(), 'agent-desk-check-slots');
// Delete `file` only if it still holds `text`, so a record another process took in between survives.
// shortcut: the window between this re-read and the rm is tiny but open; fine for a few slots, upgrade to a lock if it ever bites.
const rmIf = (file, text) => { try { if (readFileSync(file, 'utf8') === text) rmSync(file); } catch { /* gone already */ } };
// `text` renamed over `file` (atomic, unlike take's link, so no reader sees half of it). False when the rename failed (on Windows a reader can hold the file open a moment): the next poll tries again.
const swap = (file, text) => {
  const t = `${file}.${process.pid}.tmp`;
  try { writeFileSync(t, text); renameSync(t, file); return true; } catch (e) { if (!['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e; return false; } finally { rmSync(t, { force: true }); }
};
// Above the longest gap between a waiter's polls: the up-to-60 s fastLane probe it awaits once.
const STALE = 120000;
// The full record ahead of a waiter of `kind`, `rank` (lib/checklock.mjs; a record without one, from an older kit, is compared by `since` alone) whose wait began at `since`, or undefined:
// for a full waiter, one with a lower rank or the same rank and an older since; for any other, any full one. The first by rank, then since.
// shortcut: a rank 2 or 3 waiter can be passed over for ever while nearer branches keep arriving; add an aging bump if that ever starves one.
export const aheadOf = (records, kind, rank, since) => records
  .filter((s) => (s.kind ?? 'full') === 'full' && (kind !== 'full' || (s.rank === undefined ? s.since < since : s.rank < rank || (s.rank === rank && s.since < since))))
  .sort((a, b) => (a.rank ?? 1) - (b.rank ?? 1) || a.since - b.since)[0];
// The live wait record of another pid from aheadOf, for a waiter of `kind`, `rank` whose wait began at `since`.
// shortcut: wait records carry no checkSlots, so a full waiter from a desk with fewer slots holds this one back from a slot it can never take; add a slots field when two desks on one machine set different checkSlots.
const fullAhead = (dir, kind, rank, since) => {
  let names = [];
  try { names = readdirSync(dir).filter((n) => /^wait-\d+$/.test(n)); } catch { /* no slots yet */ }
  return aheadOf(names.flatMap((n) => {
    const f = join(dir, n);
    try { return Date.now() - statSync(f).mtimeMs > STALE ? [] : [JSON.parse(readFileSync(f, 'utf8'))]; } catch { return []; }
  }).filter((s) => s.pid !== process.pid && !gone(s)), kind, rank, since);
};
// A newer finish/rebase, a merge, remove or discard of the worktree: stop its finishes (and their checks) and free their slots.
// A wt check record is not a finish: it keeps its slot. `wait`: return only once the stopped finishes have exited (or after
// STOP_WAIT), for a caller that removes the worktree next: a dying check inside it would hold files there (Windows).
// `sha` (a finish): a live finish of this worktree on the same head is not stopped, it is the right check: throw before anything is removed.
const STOP_WAIT = 5000; // a stopped finish polls its record each second, then kills its check tree before it exits
export function stopOlder(wt, slug, { wait, sha } = {}) {
  let names = [];
  try { names = readdirSync(slotsDir()).filter((n) => /^(slot|wait)-(\d+|fast)$/.test(n)); } catch { /* no slots yet */ }
  if (sha) for (const n of names) {
    let s;
    const f = join(slotsDir(), n);
    try { if (n.startsWith('wait') && Date.now() - statSync(f).mtimeMs > STALE) continue; s = JSON.parse(readFileSync(f, 'utf8')); } catch { continue; } // a killed waiter's pid may be reused
    if (s.wt === wt && s.pid !== process.pid && (s.via ?? 'finish') === 'finish' && s.sha === sha && !gone(s)) {
      throw new Error(`a check of ${sha.slice(0, 7)} is already ${n.startsWith('wait') ? 'queued' : 'running'} for ${slug} (pid ${s.pid}, ${n}); wait for it: desk wt ci ${slug}`);
    }
  }
  const live = [];
  for (const n of names) {
    const file = join(slotsDir(), n);
    let text, s;
    try { text = readFileSync(file, 'utf8'); s = JSON.parse(text); } catch { continue; }
    if (s.wt !== wt || s.pid === process.pid || (s.via ?? 'finish') !== 'finish') continue;
    // No pid is killed (pids get reused): the older finish sees its slot or wait file go and stops itself.
    rmIf(file, text);
    if (gone(s)) continue;
    live.push(s);
    console.log(`stopped the older wt finish for ${slug} (pid ${s.pid})`);
  }
  for (const end = Date.now() + STOP_WAIT; wait && live.some((s) => !gone(s)) && Date.now() < end;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
}
// The live slot-whole record (a whole run holds the box), or null. Read-only: a dead record is left for the next whole caller.
// EPERM (as in take: on Windows a file being renamed or deleted) counts as held for this read, with nothing known of the holder.
export function wholeHolder() {
  let s;
  try { s = JSON.parse(readFileSync(join(slotsDir(), 'slot-whole'), 'utf8')); } catch (e) { return e.code === 'EPERM' ? { since: Date.now() } : null; }
  return gone(s) ? null : s;
}
// `<repo> <sha7>, <n> min` of a slot-whole record; the minutes count from the take (`taken`), never from the since its heartbeat resets.
const boxText = (s) => `${s.repo ?? '?'} ${s.sha?.slice(0, 7) || '?'}, ${Math.round((Date.now() - (s.taken ?? s.since)) / 60000)} min`;
// wt new and desk stream start nothing while a whole run holds the box.
export function requireNoWholeRun() {
  const s = wholeHolder();
  if (s) throw new Error(`a whole run holds the box (${boxText(s)} so far): start after it`);
}

// Runs `job` once a slot is held; the wait polls without blocking (the CI wait runs meanwhile) and is outside the check limit.
// `meta` ({sha, kind, via}) goes into the slot and wait records. `fast`, when set, is a promise of a boolean, awaited once
// on the first poll that takes no numbered slot (a free slot ignores it); on a yes every poll also tries slot-fast.
// A poll with a full waiter ahead (see the header) skips the numbered slots only: wait record, probe and slot-fast as usual.
// `whole` (wt whole, wt check --whole; meta adds `repo`): take slot-whole first, then wait until no live slot-<n> or slot-fast record is
// left, then run. Every other caller takes nothing and awaits no probe while a live slot-whole exists (the quiet box).
// A finish (meta.via 'finish') or whole run ('whole') that ends here with no result posts `<sha7> stopped: replaced|taken over|killed`
// (lib/board.mjs parseCheck) over its queued or running line; a wt check ('check') posts none: it would mask the head's passed line.
// shortcut: a hard kill (Windows) runs no handler and leaves the bare running line; add a sweeper if status must tell that from a live run.
export async function inCheckSlot(c, slug, wt, limit, job, { fast, whole, ...meta } = {}) {
  const dir = slotsDir(), wait = join(dir, `wait-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  let waiting = false; // not existsSync: a killed waiter's stale file with a reused pid must be overwritten
  let waitText = '', since, held = [], asked = false, small = false, ctl, rank = meta.rank ?? 1;
  // A ranked waiter (wt finish, wt rebase) re-reads its verdict each poll; loaded only here, so the test runners that import this file load nothing more.
  const ranker = meta.rank !== undefined && await import('./checklock.mjs');
  const record = (r) => JSON.stringify({ pid: process.pid, slug, wt, since, limit, ...meta, rank: r });
  // The slug's newest check line holds the repo for a finish: it posted `queued` with it first.
  const stopped = (why) => {
    if (meta.via === 'finish' || meta.via === 'whole') post('check', slug, checkText({ sha: meta.sha, state: 'stopped', why }), meta.repo ?? read().findLast((l) => l.kind === 'check' && l.slug === slug)?.repo);
  };
  // Registered only while waiting or holding a slot; it replaces Node's default exit, so it exits itself (after killing the check tree).
  const killed = (sig) => { stopped('killed'); ctl?.abort(); process.exit(128 + constants.signals[sig]); };
  let armed = false; // listeners count: a second `on` would outlive free() and post `killed` over a passed line
  const onKill = (on) => { if (on === armed) return; armed = on; for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process[on ? 'on' : 'off'](sig, killed); };
  const unwait = () => { waiting = false; rmSync(wait, { force: true }); process.off('exit', unwait); onKill(false); };
  const stopIfReplaced = () => { // stopOlder removed our wait file: stop before taking a slot
    if (!waiting) return;
    let still = false;
    try { still = readFileSync(wait, 'utf8') === waitText; } catch { /* ENOENT: not ours */ }
    if (still) return;
    process.off('exit', unwait);
    console.error("stopped: this worktree's finish was replaced, merged or discarded");
    stopped(whole ? 'taken over' : 'replaced');
    process.exit(1);
  };
  let mine, mineFile, beat = 0; // the record this process holds, its file, and when a whole run last reset its since
  const free = () => { if (mine) rmIf(mineFile, mine); mine = undefined; process.off('exit', free); onKill(false); };
  // Takes `file` when free: true once it is ours (freed on exit); false when a live holder has it (pushed to `held`) or a taker won.
  const claim = (file, extra) => {
    let text, s;
    try { text = readFileSync(file, 'utf8'); s = JSON.parse(text); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'EPERM') throw e; } // EPERM: as in take
    if (s && gone(s)) { rmIf(file, text); s = undefined; }
    const rec = JSON.stringify({ pid: process.pid, slug, wt, since: Date.now(), limit, ...meta, ...extra });
    if (s || !take(file, rec)) { if (s) held.push(s); return false; }
    // A whole run can claim slot-whole between this poll's wholeHolder() read and our take; each side writes before it reads, so one sees the other.
    if (!whole && wholeHolder()) { rmIf(file, rec); return false; }
    unwait();
    [mine, mineFile] = [rec, file];
    process.on('exit', free);
    onKill(true);
    return true;
  };
  const lost = () => { try { return readFileSync(mineFile, 'utf8') !== mine; } catch { return true; } };
  const stop = () => {
    process.off('exit', free);
    console.error(whole ? 'stopped: the whole-run record was taken over or removed' : "stopped: this worktree's finish was replaced, merged or discarded");
    stopped(whole ? 'taken over' : 'replaced');
    process.exit(1);
  };
  // The job's promise in the held slot. Our file was removed (stopOlder, or a whole record taken over): kill the check tree and exit with only the stopped line posted.
  const start = () => {
    ctl = new AbortController();
    const watch = setInterval(() => { if (lost()) { ctl.abort(); stop(); } }, 1000);
    return (async () => { try { return await job(ctl.signal); } finally { clearInterval(watch); free(); } })();
  };
  const tryTake = (file, extra) => (claim(file, extra) ? start() : null);
  // A whole run's record with a fresh since, swapped over slot-whole, so a long wait cannot expire it; false when the swap failed.
  const reset = () => {
    if (lost()) stop();
    const text = JSON.stringify({ ...JSON.parse(mine), since: Date.now() });
    if (!swap(mineFile, text)) return false;
    [mine, beat] = [text, Date.now()];
    return true;
  };
  // Live records in slot-<n> (every one in the folder: another desk may set more checkSlots) and slot-fast; dead ones are removed.
  const busy = () => readdirSync(dir).filter((n) => /^slot-(\d+|fast)$/.test(n)).flatMap((n) => {
    const file = join(dir, n);
    let text, s;
    try { text = readFileSync(file, 'utf8'); s = JSON.parse(text); } catch { return []; } // freed meanwhile
    if (gone(s)) { rmIf(file, text); return []; }
    return [s];
  });
  const fastFile = join(dir, 'slot-fast');
  try {
    for (let said = 0; ; await sleep(1000)) {
      stopIfReplaced();
      if (waiting) try { utimesSync(wait, new Date(), new Date()); } catch { /* removed since: the next poll stops */ }
      held = [];
      if (whole && (mine || claim(join(dir, 'slot-whole'), { taken: Date.now() }))) {
        held = busy();
        // shortcut: the heartbeat (this reset) has no test, a stalled loop past the record's expiry is unproven; add one if whole runs ever lose slot-whole mid-wait.
        // A since reset about once a minute while the held checks run, and once more right before the job: no job on a failed reset.
        if ((!held.length || Date.now() - beat >= 60000) && !reset()) continue;
        // Scan again after that last write: a check that took a slot during the rename may have misread slot-whole as free.
        if (!held.length && !(held = busy()).length) return await start();
      }
      if (ranker) {
        let next = rank;
        try { next = ranker.rankNow(read(), slug, meta.sha, meta.rank); } catch { /* the board unreadable this poll: keep the last rank */ }
        if (next !== rank && waiting) {
          stopIfReplaced(); // shortcut: a stopOlder between this read and the rename is undone by it, as in rmIf; a tiny window, upgrade to a lock if it bites
          if (swap(wait, record(next))) [rank, waitText] = [next, record(next)];
        } else rank = next;
      }
      const box = !whole && wholeHolder(), ahead = !whole && !box && fullAhead(dir, meta.kind ?? 'full', rank, waiting ? since : Date.now());
      for (let i = 0; !whole && !box && !ahead && i < c.checkSlots; i++) {
        const ran = tryTake(join(dir, `slot-${i}`));
        if (ran) return await ran;
      }
      if (small && !box) {
        const ran = tryTake(fastFile, { lane: 'fast' });
        if (ran) return await ran;
      }
      if (!waiting && !mine) {
        waiting = true;
        since = Date.now();
        waitText = record(rank);
        writeFileSync(wait, waitText);
        process.on('exit', unwait);
        onKill(true);
      }
      if (fast && !asked && !box) { // after the wait file, so a newer finish can still stop us; no sleep first: a small check starts at once
        asked = true;
        small = await fast;
        stopIfReplaced(); // the probe can still run for up to a minute, and a whole run can take the box meanwhile
        const ran = small && !wholeHolder() && tryTake(fastFile, { lane: 'fast' });
        if (ran) return await ran;
      }
      const first = held.sort((a, b) => a.since - b.since)[0];
      if ((box || ahead || first) && Date.now() - said >= 60000) {
        console.log(box ? `waiting for a check slot (whole run of ${boxText(box)})` : ahead ? `waiting for a check slot (full check of ${ahead.slug} first${ahead.rank !== undefined && ahead.rank < rank && (meta.kind ?? 'full') === 'full' ? ', nearer merge' : ''})` : `waiting for a check slot (held by ${first.slug}, ${Math.round((Date.now() - (first.taken ?? first.since)) / 60000)} min)`);
        said = Date.now();
      }
    }
  } finally { unwait(); free(); }
}

// Who holds a slot and who waits for one, for desk status. Reads only; dead and unparsable records are left out.
export function readChecks() {
  const dir = slotsDir(), slots = [], waiting = [];
  let names = [];
  try { names = readdirSync(dir); } catch { /* no slots yet */ }
  for (const n of names) {
    const m = /^(slot|wait)-(\d+|fast|whole)$/.exec(n);
    if (!m) continue;
    let s;
    try { s = JSON.parse(readFileSync(join(dir, n), 'utf8')); } catch { continue; }
    if (gone(s)) continue;
    if (m[1] === 'slot') slots.push({ slot: /^\d+$/.test(m[2]) ? Number(m[2]) : m[2], slug: s.slug, sha: s.sha || '?', kind: s.kind ?? '?', since: s.taken ?? s.since });
    else waiting.push({ slug: s.slug, since: s.since });
  }
  const rank = (x) => (typeof x.slot === 'number' ? x.slot : x.slot === 'fast' ? 1e9 : 1e9 + 1); // numbers, then fast, then whole
  return { slots: slots.sort((a, b) => rank(a) - rank(b)), waiting: waiting.sort((a, b) => a.since - b.since) };
}

// True when a live slot-<n> / slot-fast / slot-whole record's wt is `cwd` or a parent of it (wait-* never counts). Paths compare resolved, lower-cased on win32.
export function slotCovers(cwd = process.cwd()) {
  const norm = (p) => { const r = resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
  const here = norm(cwd), dir = slotsDir();
  let names = [];
  try { names = readdirSync(dir).filter((n) => /^slot-(\d+|fast|whole)$/.test(n)); } catch { /* no slots yet */ }
  return names.some((n) => {
    let s;
    try { s = JSON.parse(readFileSync(join(dir, n), 'utf8')); } catch { return false; }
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
