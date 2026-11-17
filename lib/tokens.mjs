// desk tokens: token and context use per session and subagent, from the transcripts of sessions run in
// the desk, its repos or its worktrees (Claude Code: ~/.claude/projects; Copilot: ~/.copilot/session-state), and the rows status reads.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, renameSync, rmSync, openSync, readSync, closeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { config, gitRepos, projectPrefixes, isDeskProject, projectDirName } from './config.mjs';
import { clean, tryOr } from './common.mjs';
import { read, BLOCKING, BY, counts, parseVerdict, closes } from './board.mjs';
import { todos } from './todo.mjs';
import { savings, savedText } from './tokenfilter.mjs';

// peak ctx = the largest prompt one call sent (input + cache read + cache write): how full the context got.
// fresh = input + cache write (tokens not served from cache); cache% = cache read / all input.
// --session self: this session and its agents only (CLAUDE_CODE_SESSION_ID), for a run's final report.
// A transcript is folded line by line into a state (the carried part of a tally), and finish turns a state into the tally.
// Folding the appended lines onto the state of the lines before is the same as folding the whole text, so a grown
// transcript is read from where the last run stopped. The kept token cache keys on String(fold) + String(skillUse) + String(finish) + String(call):
// editing any of them drops it.
// skills: tool_use id -> "call <name>" or "read <name>" (a skill's name and nothing else of the block; the id keeps a compaction copy from counting twice).
export const emptyState = () => ({ calls: new Map(), skills: new Map(), first: '', last: '', cwd: '', brief: null, aiTitle: '', customTitle: '' });
// A copy to fold a trailing line onto without committing it (fold replaces call entries, never edits them).
const forkState = (st) => ({ ...st, calls: new Map(st.calls), skills: new Map(st.skills) });

// The skill a tool_use block uses: a Skill call's name without its plugin prefix, or the folder above a read SKILL.md (either separator).
function skillUse(b) {
  const name = b.name === 'Skill' ? ['call', typeof b.input?.skill === 'string' ? b.input.skill.replace(/^.*:/, '') : undefined] : b.name === 'Read' ? ['read', /(?:^|[\\/])([^\\/]+)[\\/]SKILL\.md$/.exec(b.input?.file_path)?.[1]] : [];
  return /^[\w.-]+$/.test(name[1] ?? '') ? `${name[0]} ${name[1]}` : '';
}

// What finish needs of one call's usage: tokens in, read, written, out, written to the 1h cache, the largest single prompt, model, time.
// an advisor turn sums several steps into usage; the context is the largest single step's prompt
function call(u, model, at) {
  const step = (i) => (i.input_tokens || 0) + (i.cache_read_input_tokens || 0) + (i.cache_creation_input_tokens || 0);
  return { i: u.input_tokens || 0, r: u.cache_read_input_tokens || 0, w: u.cache_creation_input_tokens || 0, o: u.output_tokens || 0, h: u.cache_creation?.ephemeral_1h_input_tokens || 0, p: u.iterations?.length ? Math.max(...u.iterations.map(step)) : step(u), m: model || '', at };
}

export function fold(st, text) {
  const { calls } = st; // one API call is split over several lines with the same requestId
  for (const l of text.split('\n')) {
    let j; try { j = JSON.parse(l); } catch { continue; }
    if (!j) continue; // a `null` line
    if (j.timestamp) { st.first ||= j.timestamp; st.last = j.timestamp; }
    if (j.type === 'ai-title') st.aiTitle = j.aiTitle;
    if (j.type === 'custom-title') st.customTitle = j.customTitle;
    st.cwd ||= typeof j.cwd === 'string' ? j.cwd : '';
    if (st.brief === null && j.type === 'user') { // tokenRows turns both into the worktree key and drops them; the kept cache stores only brief's path-like tokens
      const c = j.message?.content;
      st.brief = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => b?.text || '').join('\n') : '';
    }
    if (j.type === 'assistant' && Array.isArray(j.message?.content)) for (const b of j.message.content) if (b?.type === 'tool_use' && b.id) { const s = skillUse(b); if (s) st.skills.set(b.id, s); }
    const u = j.message?.usage;
    // lines without requestId are client-made '<synthetic>' ones (zero usage), not API calls; any other keeps its uuid
    if (u && j.type === 'assistant' && !j.message.model?.startsWith('<')) {
      const key = j.requestId || j.uuid;
      // compaction copies earlier lines under the same requestId with zero usage: they must not wipe the real count
      if (!calls.has(key) || u.input_tokens || u.cache_read_input_tokens || u.cache_creation_input_tokens || u.output_tokens) calls.set(key, call(u, j.message.model, calls.get(key)?.at ?? Date.parse(j.timestamp))); // the first line's time: a copy must not move it
    }
  }
  return st;
}

export function finish({ calls, skills, first, last, cwd, brief, aiTitle, customTitle }) {
  const [head] = calls.values(); // a Map keeps the first insertion's place, so this is the run's first call
  const used = {}; for (const s of skills.values()) used[s] = (used[s] || 0) + 1;
  const t = { calls: calls.size, ...(skills.size && { skills: used }), peak: 0, input: 0, read: 0, write: 0, out: 0, firstFresh: (head?.i || 0) + (head?.w || 0), firstRead: head?.r || 0, model: '', first, last, cwd, brief: brief || '', title: clean(customTitle || aiTitle) }; // the name the owner gave wins
  Object.assign(t, { w5: 0, w1h: 0, held: 0, cold: 0, heldRead: 0 });
  // shortcut: pings are model forks and never reach the transcript, so pings that did not pay off are not counted and any
  // other fork of the main context that read most of it counts as held; upgrade when the mod records pings.
  const COLD_AFTER = 60 * 60e3, MAX_HOLD = 4 * 3600e3; // mirror hooks/warmhold.ts; inside finish so the kept-cache hash covers them
  let prev = null;
  for (const { i, r: read, w: write, o, h: w1h, p, m: model, at } of calls.values()) {
    const ctx = i + read + write;
    t.peak = Math.max(t.peak, p);
    t.input += i; t.read += read;
    t.write += write; t.out += o;
    t.w1h += w1h; t.w5 += Math.max(write - w1h, 0); // a missing or short 1h split: the rest is 5m, the API default
    if (model && !model.startsWith('<')) t.model = model.replace('claude-', '');
    const gap = prev ? at - prev.at : 0;
    if (gap > COLD_AFTER && gap <= MAX_HOLD + COLD_AFTER && prev.ctx > 20_000) { // longer is a resume, not a hold
      if (write >= 0.5 * prev.ctx && read < 0.5 * prev.ctx) t.cold++; // the rule of hooks/warmhold.ts mainTurn
      else if (read >= 0.5 * prev.ctx) { t.held++; t.heldRead += read; } // a partial read is neither
    }
    prev = { at, ctx };
  }
  return t;
}

export const tally = (text) => finish(fold(emptyState(), text));

// Input cost against plain input = 1: reads 0.1, 5m writes 1.25, 1h writes 2 (ratios only, the kit keeps no price table).
export const costX = (r) => { const all = r.input + r.read + r.w5 + r.w1h; return all ? (r.input + 0.1 * r.read + 1.25 * r.w5 + 2 * r.w1h) / all : null; };

// The worktree a text names, from config alone (removed worktrees count): `<worktreesDir folder>/<prefix><slug>`,
// either separator, any case; the first one in the text. Key: slug, or repo:slug with several repos.
function worktreeMatcher(cf) {
  const repos = gitRepos(cf), dir = basename(cf.worktreesDir).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![\\w.-])${dir}[\\\\/]([\\w-]+(?:\\.[\\w-]+)*)`, 'gi');
  return (text) => {
    for (const [, d] of text.matchAll(re)) {
      const repo = repos.find((r) => d.toLowerCase().startsWith(r.worktreePrefix.toLowerCase()) && d.length > r.worktreePrefix.length);
      if (repo) return `${cf.repos.length > 1 ? repo.id + ':' : ''}${d.slice(repo.worktreePrefix.length)}`.toLowerCase();
    }
    return '';
  };
}

const HEAD = 1024; // bytes of a transcript's start kept as a hash: a file whose start changed was rewritten, not appended to

function readBytes(fd, from, len) {
  const buf = Buffer.alloc(len);
  let n = 0;
  for (let r = 1; n < len && r; n += r) r = readSync(fd, buf, n, len - n, from + n);
  return buf.subarray(0, n);
}
const hashOf = (buf) => createHash('sha256').update(buf).digest('base64');

// tally of one transcript. With a cache (the watch loop's, or the one kept between runs), a file whose mtime and size are
// unchanged is not read again, and a grown one is read only from where the last look stopped. An entry keeps the tally `t`,
// the fold state `st` of the bytes before `off` (the last newline it saw), a hash `head` of the first `hl` bytes, and `read`,
// the bytes the last look read. A file that shrank, or whose start no longer matches, is read whole. A last line with no
// newline yet counts in `t` (folded onto a copy), but `off` stays before it. Stat comes before the read, and only `size`
// bytes are read: a write in between leaves an older stat, so the next look reads it.
export function tallyFile(file, cache) {
  if (!cache) return tally(readFileSync(file, 'utf8'));
  const { mtimeMs, size } = statSync(file), hit = cache.get(file);
  if (hit?.mtimeMs === mtimeMs && hit.size === size) { hit.seen = true; hit.read = 0; return hit.t; }
  const fd = openSync(file, 'r');
  try {
    let from = hit?.st && hit.off && size > hit.size && hashOf(readBytes(fd, 0, hit.hl)) === hit.head ? hit.off : 0;
    let buf = readBytes(fd, from, size - from);
    if (from && buf.length < size - from) { from = 0; buf = readBytes(fd, 0, size); } // it shrank while we looked
    const st = from ? hit.st : emptyState(), nl = buf.lastIndexOf(10) + 1, off = from + nl, hl = Math.min(HEAD, off);
    fold(st, buf.toString('utf8', 0, nl));
    const t = finish(nl < buf.length ? fold(forkState(st), buf.toString('utf8', nl)) : st);
    const head = from && hl === hit.hl ? hit.head : hashOf(from ? readBytes(fd, 0, hl) : buf.subarray(0, hl));
    cache.set(file, { mtimeMs, size, t, seen: true, off, hl, head, st, read: buf.length });
    return t;
  } finally { closeSync(fd); }
}

// The tally cache kept between runs (one-shot status, `desk tokens`); the watch loop keeps its own in memory.
// Any miss (no scratch folder, no file, bad JSON, other version) is an empty cache; a failed save is skipped.
// The version covers the code that makes the saved numbers: the fold, the skill reading, the call record, the finish, and the file layout
// (encode, decode, and the call fields' names and order, which the two functions only name).
export const tokenCacheVersion = (fields) => `2.${createHash('sha256').update(String(fold) + String(skillUse) + String(call) + String(finish) + String(encodeTokenCache) + String(decodeTokenCache) + fields.join()).digest('hex').slice(0, 8)}`;
// A call record is saved as an array, in the order of `call`'s fields: the field names would repeat once per call.
const CALL_FIELDS = ['i', 'r', 'w', 'o', 'h', 'p', 'm', 'at'];
const TOKEN_CACHE_VERSION = tokenCacheVersion(CALL_FIELDS);
const tokenCacheFile = () => tryOr(() => join(config().scratchDir, 'tokens-cache.json'), null);
const PATH_WORDS = /\S*[\\/]\S*/g; // the part of a brief tokenRows reads: the worktree path
// The fold state is the bulk of the file (one record per call), and only a transcript still being written grows: the state is
// kept for those written in the last hour (a session idle that long has a cold prompt cache anyway). An older entry keeps its
// tally; if the file grows after all, tallyFile reads it whole once and the state is back.
const STATE_KEPT_MS = 3600e3;
export function decodeTokenCache(text) {
  const cache = new Map();
  try {
    const j = JSON.parse(text);
    if (j.v === TOKEN_CACHE_VERSION) for (const [f, { mtimeMs, size, t, off, hl, head, st }] of j.e) {
      const calls = st && new Map(st.calls.map(([key, ...v]) => { const c = Object.fromEntries(CALL_FIELDS.map((k, n) => [k, v[n]])); return [key, { ...c, at: c.at ?? NaN }]; })); // JSON turns a NaN time into null
      cache.set(f, { mtimeMs, size, t, off, hl, head, read: 0, seen: false, st: st && { ...st, calls, skills: new Map(st.skills) } });
    }
  } catch { /* rebuilt */ }
  return cache;
}
export function encodeTokenCache(cache) {
  const brief = (b) => (b === null ? null : b.match(PATH_WORDS)?.join(' ') ?? '');
  const keep = Date.now() - STATE_KEPT_MS;
  const entry = ({ mtimeMs, size, t, off, hl, head, st }) => {
    const e = { mtimeMs, size, t: { ...t, brief: brief(t.brief) } };
    return st && mtimeMs > keep ? { ...e, off, hl, head, st: { ...st, calls: [...st.calls].map(([key, c]) => [key, ...CALL_FIELDS.map((k) => c[k])]), skills: [...st.skills], brief: brief(st.brief) } } : e;
  };
  return JSON.stringify({ v: TOKEN_CACHE_VERSION, e: [...cache].map(([f, e]) => [f, entry(e)]) });
}
const loadTokenCache = (file = tokenCacheFile()) => decodeTokenCache(tryOr(() => readFileSync(file, 'utf8'), ''));
// Temp file, then rename: readers (pane, extension, leads run status at once) never see half a file.
function saveTokenCache(cache, file = tokenCacheFile()) {
  if (!file) return;
  const tmp = `${file}.${process.pid}`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, encodeTokenCache(cache));
    renameSync(tmp, file);
  } catch { rmSync(tmp, { force: true }); /* the next run rebuilds */ }
}
// tokenRows through the kept cache. A --session run reads it but does not save: it only sees one session, so dropUnseen would empty the rest.
export const cachedTokenRows = (hours, onlySession = '') => {
  const cache = loadTokenCache(), loaded = new Set(cache.keys()), rows = tokenRows(hours, onlySession, undefined, cache, dropStale);
  // A run that read nothing and added or dropped no entry leaves the file as it is: it is big, and every run would rewrite it.
  const changed = cache.size !== loaded.size || [...cache].some(([f, e]) => e.read || !loaded.has(f));
  if (!onlySession && changed) saveTokenCache(cache);
  return rows;
};

// Drops the cache entries tallyFile did not touch since tokenRows cleared `seen`: files out of the window or gone.
export const dropUnseen = (cache) => { for (const [file, e] of cache ?? []) if (!e.seen) cache.delete(file); };

// The kept cache serves status (since midnight) and `desk tokens` (24h): it keeps whatever the longer one may read.
export const dropStale = (cache) => { for (const [file, e] of cache ?? []) if (!e.seen && (e.mtimeMs < Date.now() - 24 * 3600e3 || !existsSync(file))) cache.delete(file); };

export const RUNNING_MIN = 10; // a transcript written in the last 10 minutes is a running session or agent
export const isRunning = (r, now) => Boolean(r.last) && !r.ended && now - Date.parse(r.last) < RUNNING_MIN * 60e3;

// GitHub Copilot agent sessions (VS Code agent host): ~/.copilot/session-state/<uuid>/{workspace.yaml,events.jsonl}.
// One main row each, same shape as a Claude main row. shortcut: workspace.yaml read by line regex, not a YAML parser; a block-scalar name is not handled.
function copilotRows(since, onlySession, prefixes, wt, now) {
  const root = join(homedir(), '.copilot', 'session-state'), rows = [];
  if (!existsSync(root)) return rows;
  const yamlLine = (text, key) => (text.match(new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*$`, 'm'))?.[1] ?? '').replace(/^(["'])(.*)\1$/, '$2');
  for (const uuid of readdirSync(root)) {
    try {
      const file = join(root, uuid, 'events.jsonl'), id = uuid.slice(0, 8);
      if ((onlySession && id !== onlySession) || !existsSync(file) || statSync(file).mtimeMs < since) continue;
      const yaml = tryOr(() => readFileSync(join(root, uuid, 'workspace.yaml'), 'utf8'), '');
      const t = { calls: 0, peak: 0, input: 0, read: 0, write: 0, out: 0, firstFresh: 0, firstRead: 0, model: '', first: '', last: '', title: clean(yamlLine(yaml, 'name')), w5: 0, w1h: 0, held: 0, cold: 0, heldRead: 0 };
      let cwd = '', selected = '', lastType = '';
      for (const l of readFileSync(file, 'utf8').split('\n')) {
        let j; try { j = JSON.parse(l); } catch { continue; }
        if (!j || typeof j !== 'object') continue;
        if (j.timestamp) { t.first ||= j.timestamp; t.last = j.timestamp; }
        lastType = j.type;
        if (j.type === 'session.start') { cwd ||= String(j.data?.context?.cwd || ''); selected = j.data?.selectedModel || selected; }
        const u = j.type === 'session.usage_record' && j.data?.usage;
        if (!u) continue;
        const inp = Number(u.inputTokens) || 0, rd = Number(u.cacheReadTokens) || 0, wr = Number(u.cacheWriteTokens) || 0;
        // shortcut: cacheWriteTokens assumed outside inputTokens (all observed records have 0), recheck when a record with writes shows up
        const fresh = Math.max(0, inp - rd);
        if (!t.calls++) { t.firstFresh = fresh + wr; t.firstRead = rd; }
        t.peak = Math.max(t.peak, inp);
        t.input += fresh; t.read += rd; t.write += wr; t.w5 += wr; t.out += Number(u.outputTokens) || 0;
        if (u.model) t.model = String(u.model);
      }
      cwd ||= yamlLine(yaml, 'cwd');
      if (!cwd || !isDeskProject(prefixes, projectDirName(cwd))) continue;
      t.model ||= String(selected);
      rows.push({ session: id, agent: 'main', file: `${uuid}/events.jsonl`, ...t, ...(lastType === 'session.shutdown' ? { ended: true } : {}), running: false, worktree: wt(cwd) || '(desk)', depth: 0, parent: '' });
      rows.at(-1).running = isRunning(rows.at(-1), now);
    } catch { /* an unreadable session folder is skipped */ }
  }
  return rows;
}

const vscodeUserDir = () => {
  const e = process.env;
  if (process.platform === 'win32') return join(e.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Code', 'User');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Code', 'User');
  return join(e.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Code', 'User');
};

// Rebuilds a chat session snapshot: a .json file is the object; a .jsonl file is {kind, k?, v} ops
// (0 = snapshot v, 1 = set v at key path k, 2 = append v to the array at k).
function chatSnapshot(text, isLog) {
  if (!isLog) return JSON.parse(text);
  let snap = {};
  for (const l of text.split('\n')) {
    let j; try { j = JSON.parse(l); } catch { continue; }
    if (!j || typeof j !== 'object') continue;
    try {
      const at = (keys) => keys.reduce((o, key) => o[key], snap), k = Array.isArray(j.k) ? j.k : [];
      if (j.kind === 0 && j.v && typeof j.v === 'object') snap = j.v;
      else if (j.kind === 1 && k.length) at(k.slice(0, -1))[k.at(-1)] = j.v;
      else if (j.kind === 2) at(k).push(...[].concat(j.v));
    } catch { /* an op on a path the snapshot lacks is skipped */ }
  }
  return snap;
}

// VS Code Copilot Chat sessions of builds without the agent host: <user dir>/workspaceStorage/<hash>/chatSessions/<id>.{jsonl,json},
// the workspace in <hash>/workspace.json. Same filter and row shape as copilotRows.
function copilotChatRows(since, onlySession, prefixes, wt, now) {
  const root = join(vscodeUserDir(), 'workspaceStorage'), rows = [];
  if (!existsSync(root)) return rows;
  for (const hash of readdirSync(root)) {
    try {
      const dir = join(root, hash, 'chatSessions');
      if (!existsSync(dir)) continue;
      const ws = JSON.parse(readFileSync(join(root, hash, 'workspace.json'), 'utf8')), uri = ws.folder || ws.workspace;
      if (typeof uri !== 'string' || !uri.startsWith('file:')) continue;
      const path = ws.folder ? fileURLToPath(uri) : dirname(fileURLToPath(uri));
      if (!isDeskProject(prefixes, projectDirName(path))) continue;
      for (const name of readdirSync(dir).filter((n) => /\.jsonl?$/.test(n))) {
        const file = join(dir, name), mtimeMs = statSync(file).mtimeMs;
        if (mtimeMs < since) continue;
        const s = chatSnapshot(readFileSync(file, 'utf8'), name.endsWith('l')), reqs = Array.isArray(s.requests) ? s.requests : [];
        const id = String(s.sessionId || name).slice(0, 8);
        if (!reqs.length || (onlySession && id !== onlySession)) continue;
        const num = (r, f) => Number(r[f]) || 0, ts = Number(reqs.at(-1).timestamp) || 0;
        const t = { calls: reqs.length, peak: Math.max(...reqs.map((r) => num(r, 'promptTokens'))), input: 0, read: 0, write: 0, out: 0, firstFresh: num(reqs[0], 'promptTokens'), firstRead: 0, model: String(reqs.at(-1).modelId || ''), first: new Date(Number(s.creationDate) || Number(reqs[0].timestamp) || mtimeMs).toISOString(), last: new Date(Math.max(ts, mtimeMs)).toISOString(), title: clean(s.customTitle), w5: 0, w1h: 0, held: 0, cold: 0, heldRead: 0 };
        for (const r of reqs) { t.input += num(r, 'promptTokens'); t.out += num(r, 'completionTokens'); }
        rows.push({ session: id, agent: 'main', file: `${hash}/chatSessions/${name}`, ...t, running: isRunning(t, now), worktree: wt(path) || '(desk)', depth: 0, parent: '' });
      }
    } catch { /* an unreadable workspace folder or session file is skipped */ }
  }
  return rows;
}

export function tokenRows(hours = 24, onlySession = '', prefixes = projectPrefixes(config()), cache, evict = dropUnseen) {
  const now = Date.now(), since = now - hours * 3600e3;
  const root = join(homedir(), '.claude', 'projects');
  const wt = worktreeMatcher(config());
  const rows = [];
  for (const e of cache?.values() ?? []) e.seen = false;
  for (const proj of existsSync(root) ? readdirSync(root).filter((d) => isDeskProject(prefixes, d)) : []) {
    const dir = join(root, proj);
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.jsonl'))) {
      if (statSync(join(dir, f)).mtimeMs < since) continue;
      const id = f.slice(0, 8);
      if (onlySession && id !== onlySession) continue;
      const { cwd, brief, ...main } = tallyFile(join(dir, f), cache);
      const mainKey = wt(cwd) || wt(brief) || '(desk)';
      const sub = join(dir, f.replace('.jsonl', ''), 'subagents');
      rows.push({ session: id, agent: 'main', file: f, ...main, running: isRunning(main, now), worktree: mainKey, depth: 0, parent: '', subagentsDir: sub }); // title: the session's name
      if (!existsSync(sub)) continue;
      for (const s of readdirSync(sub).filter((s) => s.endsWith('.jsonl'))) {
        let meta = {}; try { meta = JSON.parse(readFileSync(join(sub, s.replace('.jsonl', '.meta.json')), 'utf8')); } catch {}
        const agentType = clean(meta.agentType || 'agent', 60), effort = clean(meta.effort, 20);
        const label = `${agentType}${effort ? '/' + effort : ''}: ${clean(meta.description || s, 34)}`;
        const { cwd: _, brief: b, title: __, ...t } = tallyFile(join(sub, s), cache);
        // type and about: what `desk status` names the agent by; the plugin prefix (`agent-desk:`) says nothing.
        const type = `${agentType.replace(/^.*:/, '')}${effort ? '/' + effort : ''}`;
        // shortcut: a transcript with no spawnDepth in its .meta.json counts as depth 1 unless it names a parent; older Claude Code may lack the field
        rows.push({ session: id, agent: label, type, about: clean(meta.description, 120), file: s, id: s.replace(/\.jsonl$/, '').replace(/^agent-/, ''), finished: meta.finished === true, effort, ...t, running: isRunning(t, now), worktree: wt(b) || mainKey, depth: Number(meta.spawnDepth) || (meta.parentAgentId ? 2 : 1), parent: clean(meta.parentAgentId, 40) || 'main' });
      }
    }
  }
  evict(cache);
  rows.push(...copilotRows(since, onlySession, prefixes, wt, now), ...copilotChatRows(since, onlySession, prefixes, wt, now));
  // Seconds since the last spawn of the same agent type and model, in any session of the window: they share a cache prefix
  const lastSpawn = new Map();
  for (const r of rows.filter((r) => r.type && r.calls && r.first).sort((a, b) => a.first.localeCompare(b.first))) {
    const key = `${r.type.split('/')[0]} ${r.model}`, at = Date.parse(r.first);
    r.sinceSpawn = lastSpawn.has(key) ? Math.round((at - lastSpawn.get(key)) / 1000) : null;
    lastSpawn.set(key, at);
  }
  return rows;
}

export const k = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n));

// A warm start: the first call reads at least this much from cache (T-122, 48h: first reads cluster at 0, 3-5k, 5-8k and 11-25k).
export const WARM_READ = 5000;
// Subagents only: main sessions are not spawned and keep a different cache lifetime.
export function tokenPatterns(rows) {
  const subs = rows.filter((r) => r.type && r.calls), sum = (f) => subs.reduce((a, r) => a + f(r), 0);
  const warm = { '<5m': [0, 0], '5-60m': [0, 0], '>60m': [0, 0], first: [0, 0] };
  for (const r of subs) {
    const b = warm[r.sinceSpawn == null ? 'first' : r.sinceSpawn < 300 ? '<5m' : r.sinceSpawn < 3600 ? '5-60m' : '>60m'];
    b[0]++; if (r.firstRead >= WARM_READ) b[1]++;
  }
  const fresh = sum((r) => r.input + r.write);
  return { runs: subs.length, nested: subs.filter((r) => r.depth > 1).length, firstShare: fresh ? Math.round((100 * sum((r) => r.firstFresh)) / fresh) : 0, readsPerCall: Math.round(sum((r) => r.read) / (sum((r) => r.calls) || 1)), warm };
}

// Review quality from the board: per slug, a cycle is its verdicts up to its next `merged` line. See the "Tokens verdicts" requirement.
export function verdictStats(boardLines, todosMap) {
  const kindOf = new Map();
  for (const t of todosMap.values()) if (t.slug && (t.kind || !kindOf.has(t.slug))) kindOf.set(t.slug, t.kind || '-');
  const open = new Map(), cycles = [];
  for (const l of boardLines) {
    if (l.kind === 'verdict' && !(l.agent && !counts(l))) open.set(l.slug, [...(open.get(l.slug) || []), l.text || '']);
    else if (l.kind === 'merged') { cycles.push([l.slug, open.get(l.slug) || []]); open.delete(l.slug); }
    else if (closes(l)) open.delete(l.slug);
  }
  const byKind = new Map(), byReviewer = new Map();
  let skipped = 0;
  for (const [slug, vs] of cycles) {
    const first = vs.find((t) => BY.test(t));
    if (!first) { skipped++; continue; }
    const rounds = new Set(vs.filter((t) => BLOCKING.test(t)).map((t) => parseVerdict(t).sha?.slice(0, 7) ?? t)).size;
    const row = { branches: 1, firstPass: BLOCKING.test(first) || !first.startsWith('MERGE') ? 0 : 1, rounds };
    for (const [m, key] of [[byKind, kindOf.get(slug) || '-'], [byReviewer, BY.exec(first)[1]]]) {
      const a = m.get(key) || { key, branches: 0, firstPass: 0, rounds: 0 };
      for (const f of ['branches', 'firstPass', 'rounds']) a[f] += row[f];
      m.set(key, a);
    }
  }
  const rows = (m) => [...m.values()].sort((a, b) => b.branches - a.branches || a.key.localeCompare(b.key));
  return { byKind: rows(byKind), byReviewer: rows(byReviewer), skipped, open: open.size };
}

export function tokens(argv) {
  if (argv.includes('--verdicts')) {
    const s = verdictStats(read(), todos());
    if (argv.includes('--json')) return console.log(JSON.stringify(s));
    console.log('Review verdicts, whole board history (first-pass = first reviewed verdict is a clean MERGE)');
    for (const [title, rows] of [['kind', s.byKind], ['reviewer', s.byReviewer]]) {
      console.log(['', title.padEnd(24), 'branches', 'first-pass', 'rate%', 'fix rounds', 'avg rounds'].join('  ').trim());
      for (const r of rows) console.log(['', r.key.padEnd(24), String(r.branches).padStart(8), String(r.firstPass).padStart(10), String(Math.round((100 * r.firstPass) / r.branches)).padStart(5), String(r.rounds).padStart(10), (r.rounds / r.branches).toFixed(1).padStart(10)].join('  ').trim());
    }
    return console.log(`skipped (no reviewed verdict): ${s.skipped}, open (not merged yet): ${s.open}`);
  }
  const hours = Number(argv.find((a) => /^\d+(\.\d+)?$/.test(a)) || 24);
  const si = argv.indexOf('--session');
  const onlySession = si >= 0 ? (argv[si + 1] === 'self' ? process.env.CLAUDE_CODE_SESSION_ID || '' : argv[si + 1] || '').slice(0, 8) : '';
  const rows = cachedTokenRows(hours, onlySession);
  if (argv.includes('--json')) return console.log(JSON.stringify(rows.map((r) => ({ ...r, costX: costX(r) }))));
  const pct = (r) => (r.read + r.input + r.write ? Math.round((100 * r.read) / (r.read + r.input + r.write)) + '%' : '-');
  const mins = (r) => (r.first ? Math.round((Date.parse(r.last) - Date.parse(r.first)) / 60000) + 'm' : '-');
  if (argv.includes('--by-worktree')) {
    const g = new Map();
    for (const r of rows.filter((r) => r.calls)) {
      const a = g.get(r.worktree) || { calls: 0, input: 0, read: 0, write: 0, out: 0 };
      for (const f of Object.keys(a)) a[f] += r[f];
      g.set(r.worktree, a);
    }
    console.log(`Last ${hours}h by worktree  (fresh = uncached input; cache% = share served from cache)`);
    console.log(['worktree'.padEnd(24), 'calls', 'fresh', 'out', 'cache%'].join('  '));
    for (const [w, a] of [...g].sort((x, y) => y[1].input + y[1].write - x[1].input - x[1].write))
      console.log([w.padEnd(24), String(a.calls).padStart(5), k(a.input + a.write).padStart(5), k(a.out).padStart(4), pct(a).padStart(6)].join('  '));
  } else {
    console.log(`Last ${hours}h  (peak ctx = fullest prompt; fresh = uncached input; cache% = share served from cache)`);
    console.log(['session ', 'agent'.padEnd(52), 'model'.padEnd(12), 'calls', 'peak', 'fresh', 'out', 'cache%', 'time', 'depth', 'parent'].join('  '));
    for (const r of rows.filter((r) => r.calls)) {
      console.log([r.session, r.agent.slice(0, 52).padEnd(52), r.model.slice(0, 12).padEnd(12), String(r.calls).padStart(5),
        k(r.peak).padStart(4), k(r.input + r.write).padStart(5), k(r.out).padStart(4), pct(r).padStart(6), mins(r).padStart(4), String(r.depth).padStart(5), r.parent.slice(0, 8) || '-'].join('  '));
    }
    const bySession = new Map(), total = { input: 0, read: 0, w5: 0, w1h: 0 };
    for (const r of rows.filter((r) => r.calls)) {
      const a = bySession.get(r.session) || { input: 0, read: 0, w5: 0, w1h: 0 };
      for (const f of Object.keys(a)) { a[f] += r[f]; total[f] += r[f]; }
      bySession.set(r.session, a);
    }
    const x = (r) => (costX(r) == null ? '-' : costX(r).toFixed(2) + 'x');
    if (bySession.size) console.log(`cache-cost: ${x(total)} of list input (${[...bySession].map(([s, a]) => `${s} ${x(a)}`).join(', ')})`);
    const mains = rows.filter((r) => r.agent === 'main'), held = mains.reduce((a, r) => a + r.held, 0), cold = mains.reduce((a, r) => a + r.cold, 0);
    if (held + cold) console.log(`warm-hold: after 1h+ idle, ${held} held warm (saved ~${k(Math.round(1.9 * mains.reduce((a, r) => a + r.heldRead, 0)))} input at 2x-0.1x, ping cost not counted), ${cold} rewrote cold`);
    const p = tokenPatterns(rows);
    if (p.runs) {
      console.log(`subagents: ${p.runs} runs (${p.nested} nested), first call ${p.firstShare}% of fresh, ${k(p.readsPerCall)} cache reads per call`);
      console.log(`warm starts (first call reads ${k(WARM_READ)}+ from cache), by gap since the last spawn of that type and model: ${Object.entries(p.warm).map(([g, [n, w]]) => `${g} ${w}/${n}`).join(', ')}`);
    }
  }
  const sum = (f) => rows.reduce((a, r) => a + f(r), 0);
  console.log(`total: ${sum((r) => r.calls)} calls, fresh ${k(sum((r) => r.input + r.write))}, cached ${k(sum((r) => r.read))}, out ${k(sum((r) => r.out))}`);
  const saved = argv.includes('--by-worktree') ? null : savings(config().home, Date.now() - hours * 3600e3);
  if (saved?.calls) console.log(`filter: ${saved.calls} calls, ${savedText(saved)}`);
}
