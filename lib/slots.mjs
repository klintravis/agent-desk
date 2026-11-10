// Machine-wide check slots, shared by every desk here: files slot-<i> of {pid, slug, wt, since, limit, sha, kind, via} in one
// temp folder (DESK_CHECK_SLOTS_DIR moves it, for tests). kind: full|quick|cmd; via: finish (wt finish, wt rebase) or check (wt check);
// a record from an older kit has neither and counts as a finish. A waiter keeps wait-<pid> (same shape, since = start of the wait).
// A holder is gone when its pid is dead or it is past its own limit plus a minute (its check was killed by then), so a pid
// Windows reused cannot hold a slot for ever.
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, linkSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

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
// A newer finish/rebase of the same worktree makes an older one's head stale: stop it (and its check) and free its slot.
// A wt check record is not a finish: it keeps its slot.
export function stopOlder(wt, slug) {
  let names = [];
  try { names = readdirSync(slotsDir()).filter((n) => /^slot-\d+$/.test(n)); } catch { /* no slots yet */ }
  for (const n of names) {
    const file = join(slotsDir(), n);
    let text, s;
    try { text = readFileSync(file, 'utf8'); s = JSON.parse(text); } catch { continue; }
    if (s.wt !== wt || s.pid === process.pid || (s.via ?? 'finish') !== 'finish') continue;
    // No pid is killed (pids get reused): the older finish sees its file go and stops itself.
    rmIf(file, text);
    if (!gone(s)) console.log(`replaced the older wt finish for ${slug} (pid ${s.pid})`);
  }
}
// Runs `job` once a slot is held; the wait polls without blocking (the CI wait runs meanwhile) and is outside the check limit.
// `meta` ({sha, kind, via}) goes into the slot and wait records.
export async function inCheckSlot(c, slug, wt, limit, job, meta = {}) {
  const dir = slotsDir(), wait = join(dir, `wait-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  let waiting = false; // not existsSync: a killed waiter's stale file with a reused pid must be overwritten
  const unwait = () => { rmSync(wait, { force: true }); process.off('exit', unwait); };
  try {
    for (let said = 0; ; await sleep(1000)) {
      const held = [];
      for (let i = 0; i < c.checkSlots; i++) {
        const file = join(dir, `slot-${i}`);
        let text, s;
        try { text = readFileSync(file, 'utf8'); s = JSON.parse(text); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'EPERM') throw e; } // EPERM: as in take
        if (s && gone(s)) { rmIf(file, text); s = undefined; }
        const mine = JSON.stringify({ pid: process.pid, slug, wt, since: Date.now(), limit, ...meta });
        if (!s && take(file, mine)) {
          unwait();
          const free = () => { rmIf(file, mine); process.off('exit', free); };
          process.on('exit', free);
          // A newer finish of this worktree removed our file: kill the check tree and exit before anything is posted.
          const ctl = new AbortController();
          const watch = setInterval(() => {
            let still = false;
            try { still = readFileSync(file, 'utf8') === mine; } catch { /* ENOENT: not ours */ }
            if (still) return;
            ctl.abort();
            process.off('exit', free);
            console.error('stopped: a newer wt finish of this worktree took over');
            process.exit(1);
          }, 1000);
          try { return await job(ctl.signal); } finally { clearInterval(watch); free(); }
        }
        if (s) held.push(s);
      }
      if (!waiting) {
        waiting = true;
        writeFileSync(wait, JSON.stringify({ pid: process.pid, slug, wt, since: Date.now(), limit, ...meta }));
        process.on('exit', unwait);
      }
      const first = held.sort((a, b) => a.since - b.since)[0];
      if (first && Date.now() - said >= 60000) {
        console.log(`waiting for a check slot (held by ${first.slug}, ${Math.round((Date.now() - first.since) / 60000)} min)`);
        said = Date.now();
      }
    }
  } finally { unwait(); }
}

// Who holds a slot and who waits for one, for desk status. Reads only; dead and unparsable records are left out.
export function readChecks() {
  const dir = slotsDir(), slots = [], waiting = [];
  let names = [];
  try { names = readdirSync(dir); } catch { /* no slots yet */ }
  for (const n of names) {
    const m = /^(slot|wait)-(\d+)$/.exec(n);
    if (!m) continue;
    let s;
    try { s = JSON.parse(readFileSync(join(dir, n), 'utf8')); } catch { continue; }
    if (gone(s)) continue;
    if (m[1] === 'slot') slots.push({ slot: Number(m[2]), slug: s.slug, sha: s.sha || '?', kind: s.kind ?? '?', since: s.since });
    else waiting.push({ slug: s.slug, since: s.since });
  }
  return { slots: slots.sort((a, b) => a.slot - b.slot), waiting: waiting.sort((a, b) => a.since - b.since) };
}
