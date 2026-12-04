// desk tokens, GitHub Copilot side: the session rows tokenRows adds beside the Claude Code ones.
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { isDeskProject, projectDirName } from './config.mjs';
import { clean, jsonObjects, tryOr } from './common.mjs';
import { isRunning, emptyTally } from './tokens.mjs';

// GitHub Copilot agent sessions (VS Code agent host): ~/.copilot/session-state/<uuid>/{workspace.yaml,events.jsonl}.
// One main row each, same shape as a Claude main row. shortcut: workspace.yaml read by line regex, not a YAML parser; a block-scalar name is not handled.
export function copilotRows(since, onlySession, prefixes, wt, now) {
  const root = join(homedir(), '.copilot', 'session-state'), rows = [];
  if (!existsSync(root)) return rows;
  const yamlLine = (text, key) => (text.match(new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*$`, 'm'))?.[1] ?? '').replace(/^(["'])(.*)\1$/, '$2');
  for (const uuid of readdirSync(root)) {
    try {
      const file = join(root, uuid, 'events.jsonl'), id = uuid.slice(0, 8);
      if ((onlySession && id !== onlySession) || !existsSync(file)) continue;
      const mainMtime = statSync(file).mtimeMs;
      if (mainMtime < since) continue;
      const yaml = tryOr(() => readFileSync(join(root, uuid, 'workspace.yaml'), 'utf8'), '');
      const t = { ...emptyTally(), title: clean(yamlLine(yaml, 'name')) };
      let cwd = '', selected = '', lastType = '';
      for (const j of jsonObjects(readFileSync(file, 'utf8'))) {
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
      rows.push({ session: id, agent: 'main', file: `${uuid}/events.jsonl`, ...t, ...(lastType === 'session.shutdown' ? { ended: true } : {}), running: false, worktree: wt(cwd) || '(desk)', depth: 0, parent: '', mainMtime });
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
  for (const j of jsonObjects(text)) {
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
export function copilotChatRows(since, onlySession, prefixes, wt, now) {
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
        const t = { ...emptyTally(), calls: reqs.length, peak: Math.max(...reqs.map((r) => num(r, 'promptTokens'))), firstFresh: num(reqs[0], 'promptTokens'), model: String(reqs.at(-1).modelId || ''), first: new Date(Number(s.creationDate) || Number(reqs[0].timestamp) || mtimeMs).toISOString(), last: new Date(Math.max(ts, mtimeMs)).toISOString(), title: clean(s.customTitle) };
        for (const r of reqs) { t.input += num(r, 'promptTokens'); t.out += num(r, 'completionTokens'); }
        rows.push({ session: id, agent: 'main', file: `${hash}/chatSessions/${name}`, ...t, running: isRunning(t, now), worktree: wt(path) || '(desk)', depth: 0, parent: '', mainMtime: mtimeMs });
      }
    } catch { /* an unreadable workspace folder or session file is skipped */ }
  }
  return rows;
}
