// What every desk command shares: the desk's jsonl files, read/append, me(), clean, git/gh. Each feature
// keeps its own store (board.mjs, todo.mjs, decide.mjs). Config access stays in config.mjs.
import { appendFileSync, readFileSync, existsSync, writeFileSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, statfsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, basename } from 'node:path';
import { parseJson, deskHome } from './config.mjs';

export const at = (f) => () => join(deskHome(), f);
// Subagents inherit the parent's id, so a session and its agents are one owner.
// shortcut: sessions without CLAUDE_CODE_SESSION_ID (plain CLI, owner's terminal) all share 'owner';
// resume/compact keeping the id is unverified. Upgrade if a session ever sees its own claim as foreign.
export const me = () => (process.env.CLAUDE_CODE_SESSION_ID || 'owner').slice(0, 8);
export const clean = (s, n = 300) => String(s ?? '').replace(/[\s\p{Cc}\u{202a}-\u{202e}\u{2066}-\u{2069}\u{e0000}-\u{e007f}]+/gu, ' ').trim().slice(0, n).trimEnd();
// Skip lines that don't parse: a torn or hand-edited line must not break readers.
export const jsonObjects = (text) => text.split('\n').flatMap((l) => { try { const j = parseJson(l); return j && typeof j === 'object' && !Array.isArray(j) ? [j] : []; } catch { return []; } });
export const readJsonl = (file) => (existsSync(file) ? jsonObjects(readFileSync(file, 'utf8')) : []);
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
export let shellPid; // the shell that ran the desk shim (its DESK_SHELL_PID; lib/sync.mjs writeShim), set by bin/desk.mjs; read by lib/slots.mjs
export const setShellPid = (v) => { shellPid = /^[1-9]\d*$/.test(v ?? '') ? Number(v) : undefined; };
// Bytes free to this user on the drive holding `path`; null when it cannot be read (a missing path): an unknown answer never refuses a check.
export const freeBytes = (path) => tryOr(() => { const s = statfsSync(path); return s.bavail * s.bsize; }, null);
// The free space (MB, 2^20 bytes) a check needs: DESK_MIN_FREE_MB when it is digits, else 2 GB. Read per call so a test can set it.
export const minFreeMb = (env = process.env) => (/^\d+$/.test(env.DESK_MIN_FREE_MB ?? '') ? Number(env.DESK_MIN_FREE_MB) : 2048);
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
export const trimUrl = (url) => url.replace(/\/+$/, '');
// A file we merge into but cannot parse (JSONC comments, a typo) is left alone: rewriting it would lose the user's content.
export const readJson = (file) => { try { return existsSync(file) ? parseJson(readFileSync(file, 'utf8')) : {}; } catch (e) { console.error(`warn ${file} is not plain JSON (${e.message}); not rewritten, fix or delete it and re-run`); return null; } };
export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const l of m[1].split(/\r?\n/)) { const kv = /^([\w-]+):\s*(.*)$/.exec(l); if (kv) meta[kv[1]] = kv[2].trim(); }
  return { meta, body: text.slice(m[0].length) };
}
// Untrimmed: `status --porcelain -z` output starts with a meaningful space. A caller that wants one line trims it.
// gitWithin(ms): the same read, killed after `ms`.
export const gitWithin = (ms) => (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: ms, maxBuffer: 64 << 20 });
export const git = gitWithin(10e3);
// Trimmed, stderr kept in the error, as lib/wt.mjs's and lib/rebase-test.mjs's git.
const gitTrim = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }).trim();
// gitOnce: a read no write can change (merge-base, cat-file, rev-parse of full shas only) runs once per process, dir and argv; a failure is
// not kept (a missing object can arrive with a fetch). Any other verb, an option outside ONCE_OPTS (--all, --branches read refs), or a revision that is not
// 40-hex (a ref, HEAD, a short sha), throws: a read that moves with a commit, rebase or fetch must reach git every time.
const onceMemo = new Map(), ONCE_OPTS = ['-e', '-t', '--verify', '-q'];
export const fullSha = (s) => /^[0-9a-f]{40}$/.test(s);
export const gitOnce = (dir, verb, ...a) => {
  const revs = a.filter((x) => !ONCE_OPTS.includes(x));
  if (!['merge-base', 'cat-file', 'rev-parse'].includes(verb) || !revs.length || !revs.every((x) => fullSha(x.replace(/\^\{tree\}$/, '')))) throw new Error(`gitOnce takes full shas only: ${[verb, ...a].join(' ')}`);
  const key = [dir, verb, ...a].join('\0');
  if (!onceMemo.has(key)) onceMemo.set(key, gitTrim(dir, verb, ...a));
  return onceMemo.get(key);
};
// One `status --porcelain=v2 --branch` for what `branch --show-current`, `status --porcelain` and `rev-parse HEAD` each answered: branch ''
// on a detached HEAD, head '' on an unborn branch (as whole.mjs headSha), dirty when any entry (a line not starting with #) is listed.
export function parseState(out) {
  const lines = out.split('\n').filter(Boolean), val = (k) => lines.find((l) => l.startsWith(`# branch.${k} `))?.slice(k.length + 10) ?? '';
  const branch = val('head'), head = val('oid');
  return { branch: branch === '(detached)' ? '' : branch, head: head === '(initial)' ? '' : head, dirty: lines.some((l) => !l.startsWith('#')) };
}
export const wtState = (dir) => parseState(gitTrim(dir, 'status', '--porcelain=v2', '--branch', '--no-ahead-behind'));
// Windows: Git\cmd\git.exe is a wrapper that starts Git\mingw64\bin\git.exe, two process starts per git call. Swap the first git entry, if it is a cmd folder, for its
// mingw64\bin in place (prepending would put mingw64's curl and openssl ahead of the user's own; Git\bin also holds bash.exe and sh.exe); else PATH unchanged. useRealGit: once per entry point, children inherit it.
// claude.exe looks for Git Bash at <first git>\..\..\bin\bash.exe, gone after the swap: `bash` is Git\bin\bash.exe for CLAUDE_CODE_GIT_BASH_PATH, when that is unset and the file exists.
export const realGitPath = (env = process.env, platform = process.platform) => {
  const path = env[Object.keys(env).find((k) => /^path$/i.test(k))] ?? '';
  const dirs = path.split(';');
  const i = platform === 'win32' ? dirs.findIndex((d) => d && existsSync(join(d, 'git.exe'))) : -1;
  const real = i < 0 || !/^cmd$/i.test(basename(dirs[i])) ? '' : join(dirs[i], '..', 'mingw64', 'bin');
  if (!real || !existsSync(join(real, 'git.exe'))) return { path };
  const bash = join(dirs[i], '..', 'bin', 'bash.exe');
  return { path: dirs.with(i, real).join(';'), bash: env.CLAUDE_CODE_GIT_BASH_PATH || !existsSync(bash) ? undefined : bash };
};
export const useRealGit = () => {
  const { path, bash } = realGitPath();
  if (path && path !== process.env.PATH) process.env.PATH = path;
  if (bash) process.env.CLAUDE_CODE_GIT_BASH_PATH = bash;
};
export const gh = (repo, ...a) => execFileSync('gh', ['-R', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15e3 });
