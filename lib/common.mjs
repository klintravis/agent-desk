// What every desk command shares: the desk's jsonl files, read/append, me(), clean, git/gh. Each feature
// keeps its own store (board.mjs, todo.mjs, decide.mjs). Config access stays in config.mjs.
import { appendFileSync, readFileSync, existsSync, writeFileSync, mkdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { parseJson, deskHome } from './config.mjs';

export const at = (f) => () => join(deskHome(), f);
// Subagents inherit the parent's id, so a session and its agents are one owner.
// shortcut: sessions without CLAUDE_CODE_SESSION_ID (plain CLI, owner's terminal) all share 'owner';
// resume/compact keeping the id is unverified. Upgrade if a session ever sees its own claim as foreign.
export const me = () => (process.env.CLAUDE_CODE_SESSION_ID || 'owner').slice(0, 8);
export const clean = (s, n = 300) => String(s ?? '').replace(/[\s\p{Cc}\u{202a}-\u{202e}\u{2066}-\u{2069}]+/gu, ' ').trim().slice(0, n);
// Skip lines that don't parse: a torn or hand-edited line must not break readers.
export const readJsonl = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').flatMap((l) => { try { const j = parseJson(l); return j && typeof j === 'object' && !Array.isArray(j) ? [j] : []; } catch { return []; } }) : []);
// One short write with the append flag (several sessions append at once); retry once for antivirus/indexer locks.
// Every line written carries v: 1 (schemas/); lines from before it have none and read the same.
export function appendJsonl(file, obj) {
  const line = JSON.stringify({ v: 1, ...obj }) + '\n';
  for (let i = 0; i < 2; i++) { try { appendFileSync(file, line); return; } catch (e) { if (i) throw e; } }
}
export const age = (ts) => { const m = Math.round((Date.now() - Date.parse(ts)) / 60000); return Number.isNaN(m) ? '?' : m < 120 ? `${m}m` : `${Math.round(m / 60)}h`; };

// Paths compared resolved, with / and, on Windows, in lower case.
export const samePath = (p) => { try { p = realpathSync.native(p); } catch {} p = p.replace(/\\/g, '/'); return process.platform === 'win32' ? p.toLowerCase() : p; };
export const tryOr = (f, alt) => { try { return f(); } catch { return alt; } };
// Temp file then rename: a kill mid-write leaves the old file, not a truncated one (settings.local.json is gitignored).
// An existing file is written through its real path (a symlink stays one) and keeps its mode.
// When that fails (Windows refuses a rename onto a file another process holds open) a plain write still saves it.
export const writeText = (file, text) => {
  mkdirSync(dirname(file), { recursive: true });
  const target = existsSync(file) ? realpathSync(file) : file, tmp = `${target}.${process.pid}.tmp`;
  // A failed temp write (disk full) throws: a plain write would truncate the real file and could fail too.
  try { writeFileSync(tmp, text, existsSync(target) ? { mode: statSync(target).mode } : undefined); }
  catch (e) { rmSync(tmp, { force: true }); throw e; }
  try { renameSync(tmp, target); }
  catch { rmSync(tmp, { force: true }); writeFileSync(target, text); }
};
// A file we merge into but cannot parse (JSONC comments, a typo) is left alone: rewriting it would lose the user's content.
export const readJson = (file) => { try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}; } catch (e) { console.error(`warn ${file} is not plain JSON (${e.message}); not rewritten, fix or delete it and re-run`); return null; } };
export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const l of m[1].split(/\r?\n/)) { const kv = /^([\w-]+):\s*(.*)$/.exec(l); if (kv) meta[kv[1]] = kv[2].trim(); }
  return { meta, body: text.slice(m[0].length) };
}
// Untrimmed: `status --porcelain -z` output starts with a meaningful space. A caller that wants one line trims it.
export const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10e3, maxBuffer: 64 << 20 });
export const gh = (repo, ...a) => execFileSync('gh', ['-R', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15e3 });
