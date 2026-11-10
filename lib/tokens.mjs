// desk tokens: token and context use per session and subagent, from the transcripts of sessions run in
// the desk, its repos or its worktrees (Claude Code: ~/.claude/projects; Copilot: ~/.copilot/session-state), and the rows status reads.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, renameSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { config, gitRepos, projectPrefixes, isDeskProject, projectDirName } from './config.mjs';
import { clean, tryOr } from './common.mjs';
import { read, BLOCKING, BY } from './board.mjs';
import { todos } from './todo.mjs';

// peak ctx = the largest prompt one call sent (input + cache read + cache write): how full the context got.
// fresh = input + cache write (tokens not served from cache); cache% = cache read / all input.
// --session self: this session and its agents only (CLAUDE_CODE_SESSION_ID), for a run's final report.
// The kept token cache keys on String(tally): editing this function drops it.
export function tally(text) {
  const calls = new Map(); // one API call is split over several lines with the same requestId
  let first = '', last = '', cwd = '', brief = null, aiTitle = '', customTitle = '';
  for (const l of text.split('\n')) {
    let j; try { j = JSON.parse(l); } catch { continue; }
    if (!j) continue; // a `null` line
    if (j.timestamp) { first ||= j.timestamp; last = j.timestamp; }
    if (j.type === 'ai-title') aiTitle = j.aiTitle;
    if (j.type === 'custom-title') customTitle = j.customTitle;
    cwd ||= typeof j.cwd === 'string' ? j.cwd : '';
    if (brief === null && j.type === 'user') { // tokenRows turns both into the worktree key and drops them; the kept cache stores only brief's path-like tokens
      const c = j.message?.content;
      brief = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => b?.text || '').join('\n') : '';
    }
    const u = j.message?.usage;
    // lines without requestId are client-made '<synthetic>' ones (zero usage), not API calls; any other keeps its uuid
    if (u && j.type === 'assistant' && !j.message.model?.startsWith('<')) {
      const key = j.requestId || j.uuid;
      // compaction copies earlier lines under the same requestId with zero usage: they must not wipe the real count
      if (!calls.has(key) || u.input_tokens || u.cache_read_input_tokens || u.cache_creation_input_tokens || u.output_tokens) calls.set(key, { u, model: j.message.model, at: calls.get(key)?.at ?? Date.parse(j.timestamp) }); // the first line's time: a copy must not move it
    }
  }
  const [head] = calls.values(); // a Map keeps the first insertion's place, so this is the run's first call
  const t = { calls: calls.size, peak: 0, input: 0, read: 0, write: 0, out: 0, firstFresh: (head?.u.input_tokens || 0) + (head?.u.cache_creation_input_tokens || 0), firstRead: head?.u.cache_read_input_tokens || 0, model: '', first, last, cwd, brief: brief || '', title: clean(customTitle || aiTitle) }; // the name the owner gave wins
  Object.assign(t, { w5: 0, w1h: 0, held: 0, cold: 0, heldRead: 0 });
  // shortcut: pings are model forks and never reach the transcript, so pings that did not pay off are not counted and any
  // other fork of the main context that read most of it counts as held; upgrade when the mod records pings.
  const COLD_AFTER = 60 * 60e3, MAX_HOLD = 4 * 3600e3; // mirror hooks/warmhold.ts; inside tally so the kept-cache hash covers them
  let prev = null;
  for (const { u, model, at } of calls.values()) {
    const read = u.cache_read_input_tokens || 0, write = u.cache_creation_input_tokens || 0;
    const ctx = (u.input_tokens || 0) + read + write;
    // an advisor turn sums several steps into usage; the context is the largest single step's prompt
    const step = (i) => (i.input_tokens || 0) + (i.cache_read_input_tokens || 0) + (i.cache_creation_input_tokens || 0);
    t.peak = Math.max(t.peak, u.iterations?.length ? Math.max(...u.iterations.map(step)) : ctx);
    t.input += u.input_tokens || 0; t.read += read;
    t.write += write; t.out += u.output_tokens || 0;
    const w1h = u.cache_creation?.ephemeral_1h_input_tokens || 0; // a missing or short split: the rest is 5m, the API default
    t.w1h += w1h; t.w5 += Math.max(write - w1h, 0);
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

// tally of one transcript. With a cache (the watch loop's, in memory), a file whose mtime and size are unchanged
// is not read again. Stat comes before the read: a write in between leaves an older stat, so the next look reparses.
export function tallyFile(file, cache, parse = tally) {
  if (!cache) return parse(readFileSync(file, 'utf8'));
  const { mtimeMs, size } = statSync(file), hit = cache.get(file);
  if (hit?.mtimeMs === mtimeMs && hit.size === size) { hit.seen = true; return hit.t; }
  const t = parse(readFileSync(file, 'utf8'));
  cache.set(file, { mtimeMs, size, t, seen: true });
  return t;
}

// The tally cache kept between runs (one-shot status, `desk tokens`); the watch loop keeps its own in memory.
// Any miss (no scratch folder, no file, bad JSON, other version) is an empty cache; a failed save is skipped.
const TOKEN_CACHE_VERSION = `1.${createHash('sha256').update(String(tally)).digest('hex').slice(0, 8)}`;
const tokenCacheFile = () => tryOr(() => join(config().scratchDir, 'tokens-cache.json'), null);
function loadTokenCache(file = tokenCacheFile()) {
  const cache = new Map();
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    if (j.v === TOKEN_CACHE_VERSION) for (const [f, { mtimeMs, size, t }] of j.e) cache.set(f, { mtimeMs, size, t, seen: false });
  } catch { /* rebuilt */ }
  return cache;
}
// Temp file, then rename: readers (pane, extension, leads run status at once) never see half a file.
function saveTokenCache(cache, file = tokenCacheFile()) {
  if (!file) return;
  const tmp = `${file}.${process.pid}`;
  try {
    mkdirSync(config().scratchDir, { recursive: true });
    writeFileSync(tmp, JSON.stringify({ v: TOKEN_CACHE_VERSION, e: [...cache].map(([f, { mtimeMs, size, t }]) => [f, { mtimeMs, size, t: { ...t, brief: t.brief?.match(/\S*[\\/]\S*/g)?.join(' ') ?? '' } }]) }));
    renameSync(tmp, file);
  } catch { rmSync(tmp, { force: true }); /* the next run rebuilds */ }
}
// tokenRows through the kept cache. A --session run reads it but does not save: it only sees one session, so dropUnseen would empty the rest.
export const cachedTokenRows = (hours, onlySession = '') => {
  const cache = loadTokenCache(), rows = tokenRows(hours, onlySession, undefined, cache, dropStale);
  if (!onlySession) saveTokenCache(cache);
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
    if (l.kind === 'verdict') open.set(l.slug, [...(open.get(l.slug) || []), l.text || '']);
    else if (l.kind === 'merged') { cycles.push([l.slug, open.get(l.slug) || []]); open.delete(l.slug); }
    else if (l.kind === 'release' && /^(discarded|removed)/.test(l.text || '')) open.delete(l.slug);
  }
  const byKind = new Map(), byReviewer = new Map();
  let skipped = 0;
  for (const [slug, vs] of cycles) {
    const first = vs.find((t) => BY.test(t));
    if (!first) { skipped++; continue; }
    const rounds = new Set(vs.filter((t) => BLOCKING.test(t)).map((t) => /@([0-9a-f]{7,40})\b/.exec(t)?.[1].slice(0, 7) ?? t)).size;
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
}
