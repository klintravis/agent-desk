// Start-of-run sweep for scripts/test.mjs: removes the temp folders of runs that were hard-killed (no handler could clean them).
// Only direct children of `root` named like the test run's own folders, only real directories (a link is never followed or removed), only when the folder itself is older than 24 h.
import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const NAME = /^agent-desk-(?:run-|step-)?[A-Za-z0-9]{6}$/;
// Under a desk check step (lib/check.mjs runStep) the temp dir is the step's own folder, nested once per step level: sweep the folder above them all.
export const sweepRoot = (t) => (/^agent-desk-step-[A-Za-z0-9]{6}$/.test(basename(t)) ? sweepRoot(dirname(t)) : t);
const MAX_AGE_MS = 24 * 3600e3, BUDGET_MS = 20e3;

export function sweep(root, now = Date.now()) {
  // readdirSync, not an opendir walk: 1 M entries list in 0.6 s with 53 MB heap, opendir takes 2.7 s (Windows, Node 22)
  const names = readdirSync(root).filter((n) => NAME.test(n));
  const t0 = Date.now();
  let swept = 0, i = 0;
  // shortcut: the sweep stops after 20 s, the next run goes on; raise if the backlog does not shrink
  for (; i < names.length && Date.now() - t0 < BUDGET_MS; i++) {
    const p = join(root, names[i]);
    try {
      const st = lstatSync(p);
      // shared POSIX tmp: another user could plant a folder and swap a subfolder for a link while rmSync runs
      if (!st.isDirectory() || now - st.mtimeMs <= MAX_AGE_MS || (process.getuid && st.uid !== process.getuid())) continue;
      rmSync(p, { recursive: true, force: true, maxRetries: 3 });
      swept++;
    } catch { /* busy or gone: the next run tries again */ }
  }
  return { swept, left: names.length - i };
}
