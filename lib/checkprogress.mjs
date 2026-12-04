// Progress of a held check slot, read from its live log and the board: desk status shows it per slot.
import { openSync, fstatSync, readFileSync, closeSync } from 'node:fs';
import { join, basename } from 'node:path';
import { parseCheck } from './board.mjs';

const RESULT = /^\s*(not )?ok \d+/;
const TITLE = /^\s*not ok \d+ - (.*)$/;
const LOCATION = /^\s*location: (.*)$/;
const unquote = (s) => s.trim().replace(/^(['"])(.*)\1$/, '$2').replaceAll('\\\\', '\\'); // node TAP escapes a Windows path's backslashes

// { step, done, failed, firstFail } from the log text. A half-written last line is fine: it counts as what it reads like.
export function checkProgress(text) {
  let step = null, done = 0, failed = 0, firstFail = null, open = false; // open: scanning for the first failure's location
  for (const l of text.split(/\r?\n/)) {
    if (l.startsWith('> ')) step = l.slice(2);
    const r = RESULT.exec(l);
    if (r) {
      done++;
      open = false;
      if (r[1] && ++failed === 1) { firstFail = TITLE.exec(l)?.[1] ?? ''; open = true; }
      continue;
    }
    const loc = open && LOCATION.exec(l);
    if (loc) { firstFail += ` (${unquote(loc[1])})`; open = false; }
  }
  return { step, done, failed, firstFail };
}

// null on any read error: a log that is missing or locked mid-write is no progress, not a failed status.
// `notBefore` (epoch ms): a log last written before it is an earlier run's, so null (the slot waited before its step truncated the log).
export function readProgress(path, notBefore = 0) {
  let fd;
  try {
    fd = openSync(path, 'r');
    return fstatSync(fd).mtimeMs < notBefore ? null : checkProgress(readFileSync(fd, 'utf8'));
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

// The newest running line of a slug and sha, parsed with its board `ts`, or undefined.
const runningLine = (board, slug, sha) => board.filter((l) => l.kind === 'check' && l.slug === slug).map((l) => ({ ...parseCheck(l.text), ts: l.ts }))
  .findLast((p) => p.state === 'running' && sha.startsWith(p.sha));

// Median minutes of the last five passed checks of `repo` whose running line said `scope`; undefined under two.
export function expectedMin(board, repo, scope) {
  const began = new Map(), mins = [];
  for (const l of board) {
    const p = l.kind === 'check' && parseCheck(l.text);
    if (!p) continue;
    const key = `${l.slug} ${p.sha.slice(0, 7)}`;
    if (p.state === 'running') began.set(key, { at: Date.parse(l.ts), scope: p.scope });
    else if (['failed', 'stopped', 'skipped'].includes(p.state)) began.delete(key);
    else if (p.state === 'passed' && began.has(key)) {
      const b = began.get(key);
      began.delete(key);
      if (l.repo === repo && b.scope === scope) mins.push((Date.parse(l.ts) - b.at) / 60000);
    }
  }
  const last = mins.slice(-5).sort((a, b) => a - b);
  if (last.length < 2) return undefined;
  const m = last.length >> 1;
  return Math.round((last.length % 2 ? last[m] : (last[m - 1] + last[m]) / 2) * 10) / 10;
}

const LOGS = { finish: (slug) => `${slug}-check.log`, check: (slug) => `${slug}-wt-check.log`, whole: () => 'whole-check.log' };

// The held slots of `checks` (readChecks) in their public form: one progress per slot, read once. via, repo and log stay inside.
// repoOf(slug): the slug's repo id when the record has none.
export function withProgress(checks, { board, scratchDir, repoOf, now = Date.now() }) {
  const slots = checks.slots.map(({ via, repo, log, ...s }) => {
    let progress = null;
    try {
      const name = log ? basename(log) : LOGS[via]?.(s.slug); // a record's path is not trusted outside the scratch folder
      progress = name && readProgress(join(scratchDir, name), s.since - 2000);
      if (progress && via === 'finish') { // only wt finish's `running` line is the full run the history times
        const run = runningLine(board, s.slug, s.sha);
        const expected = run && expectedMin(board, repo ?? repoOf(s.slug), run.scope);
        if (expected !== undefined) progress = { ...progress, expectedMin: expected, etaMin: Math.max(0, Math.round(expected - (now - Date.parse(run.ts)) / 60000)) };
      }
    } catch { progress = null; }
    return { ...s, progress: progress ?? null };
  });
  return { ...checks, slots };
}
