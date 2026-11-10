// What every desk command shares: the desk's jsonl files, read/append, me(), clean, git/gh. Each feature
// keeps its own store (board.mjs, todo.mjs, decide.mjs). Config access stays in config.mjs.
import { appendFileSync, readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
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

export const tryOr = (f, alt) => { try { return f(); } catch { return alt; } };
// Untrimmed: `status --porcelain -z` output starts with a meaningful space. A caller that wants one line trims it.
export const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10e3, maxBuffer: 64 << 20 });
export const gh = (repo, ...a) => execFileSync('gh', ['-R', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15e3 });
