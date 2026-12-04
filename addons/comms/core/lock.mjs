// The session's lock across processes: desk processes (cli.mjs) and VS Code windows (extension/secrets.mjs).
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ChannelError } from '../mcp/client.mjs';

// Under the lock a refresh makes at most two token requests of 10 s each (signin.mjs TIMEOUT_MS), so a lock older than
// 30 s was left by a process that died.
const STALE_MS = 30_000;
const GONE = ['ENOENT', 'EPERM', 'EBUSY']; // EPERM, EBUSY: Windows, a lock pending delete
// EPERM is busy only while the lock is there (pending delete: stat fails too, but not with ENOENT). With no lock it is a
// pending delete that finished before the stat, or a real permission error: lock() tries once more to tell them apart.
function busy(err, lock) {
  if (err.code === 'EEXIST') return true;
  if (err.code !== 'EPERM') return false;
  try { return Boolean(statSync(lock, { throwIfNoEntry: false })); } catch { return true; }
}

// One holder at a time across processes: `lock` holds a random value, never a token. `giveUpMs`: how long lock() waits
// for another holder; then it throws a ChannelError with `busyText`.
// shortcut: two waiters can both break the same stale lock in one instant; it only goes stale after a crash.
export const fileLock = (lock, giveUpMs, busyText) => async (fn) => {
  const mine = randomUUID();
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  for (let start = Date.now(), gone = false; ;) {
    try { writeFileSync(lock, mine, { flag: 'wx', mode: 0o600 }); break; } catch (err) {
      if (busy(err, lock)) gone = false;
      else if (err.code === 'EPERM' && !gone) { gone = true; continue; } // a real permission error fails twice in a row
      else throw err;
    }
    try { if (Date.now() - statSync(lock).mtimeMs > STALE_MS) rmSync(lock, { force: true }); } catch (err) { if (!GONE.includes(err.code)) throw err; } // gone or pending delete: try again
    if (Date.now() - start > giveUpMs) throw new ChannelError(busyText);
    await new Promise((resolve) => setTimeout(resolve, 10 + Math.random() * 40));
  }
  try {
    return await fn();
  } finally {
    // Only while it is still ours: a holder stalled past STALE_MS had its lock broken and must not delete the next one's.
    // shortcut: read-then-delete is not atomic; a lock broken between the two is lost.
    try { if (readFileSync(lock, 'utf8') === mine) rmSync(lock, { force: true }); } catch (err) { if (!GONE.includes(err.code)) throw err; }
  }
};
