// The user settings file and the layered values: kit, desk.config.json, the user file. `desk settings` itself is lib/settingscmd.mjs.
// Imports only config.mjs, so the token filter hook can load it without the command or sync.mjs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { parseJson, isObject, KIT, SLUG, MODELS, EFFORTS, ORDER } from './config.mjs';

// The user file: a trust boundary, read everywhere and written only by `desk settings set|reset`. Only allow-listed names get through, one bad
// value does not lose the others, and warnings name keys, never values (a pasted secret stays out of logs).
export const userSettingsPath = (env = process.env) => env.AGENT_DESK_SETTINGS ?? join(homedir(), '.agent-desk', 'settings.json');
export const CACHE_KEYS = { promptCacheTtl: ['5m', '1h'], subagentPromptCacheTtl: ['5m', '1h'], idleCompaction: [true, false], autoCompactWindow: { min: 100000, max: 1000000 } };
// The scalar settings layered kit < desk < user, in the order their warnings and `desk settings` keys appear; a `userOnly` one skips the desk.
// A rule is a list of accepted values, an inclusive integer range (`max` optional), or `{ url: [protocols] }`.
export const SETTINGS = {
  leads: { rule: { min: 1 }, kit: 2 },
  mergeWip: { rule: { min: 1 }, kit: 3 },
  tokenFilter: { rule: ['on', 'off'], kit: 'on' },
  // The ruling guard: a committed desk.config.json an agent can edit must neither turn it on nor off.
  decidePrompt: { rule: [true, false], kit: false, userOnly: true },
};
// The owner ping's two keys, user-only: the URL is a credential, so no layer but the user file reads it.
export const NOTIFY = {
  notifyUrl: { rule: { url: ['http:', 'https:'] } },
  notifyFormat: { rule: ['ntfy', 'slack', 'teams'], kit: 'ntfy' },
};
// The one check the reader and `desk settings set` share: undefined when the value fits, else the reason text.
// The value is never in it: a pasted secret stays out of logs.
export const checkValue = (rule, v) => {
  if (Array.isArray(rule)) return rule.includes(v) ? undefined : `is not one of ${rule.join(', ')}`;
  if (rule.url) {
    let protocol;
    try { ({ protocol } = new URL(v)); } catch { /* not a URL */ }
    return rule.url.includes(protocol) ? undefined : `must be an absolute ${rule.url.map((p) => p.slice(0, -1)).join(' or ')} URL`;
  }
  if (Number.isInteger(v) && v >= rule.min && (rule.max === undefined || v <= rule.max)) return undefined;
  return rule.max === undefined ? `must be an integer of at least ${rule.min}` : `is not an integer from ${rule.min} to ${rule.max}`;
};
const validSetting = (v, name, warn, rule) => {
  if (v === undefined) return undefined;
  const why = checkValue(rule, v);
  if (!why) return v;
  warn(`${name} ${why}, ignored`);
};
export function readUserSettings(file) {
  const tasks = Object.create(null), cache = Object.create(null), warnings = [];
  const warn = (text) => warnings.push(`${file}: ${text}`), key = JSON.stringify;
  let raw;
  try {
    if (!file) return { tasks, cache, warnings };
    // The parser's message quotes the file's text, so it stays out of the warning.
    raw = parseJson(readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') warn(e instanceof SyntaxError ? 'not valid JSON, ignored' : `cannot be read (${e.code}), ignored`);
    return { tasks, cache, warnings };
  }
  if (!isObject(raw)) { warn('top level must be an object, ignored'); return { tasks, cache, warnings }; }
  for (const name of Object.keys(raw)) if (!['tasks', 'cache', ...Object.keys(SETTINGS), ...Object.keys(NOTIFY), '$schema'].includes(name)) warn(`unknown key ${key(name)}, ignored`);
  if (raw.tasks !== undefined && !isObject(raw.tasks)) warn('"tasks" must be an object, ignored');
  if (raw.cache !== undefined && !isObject(raw.cache)) warn('"cache" must be an object, ignored');
  for (const id of isObject(raw.tasks) ? Object.keys(raw.tasks) : []) {
    const entry = raw.tasks[id];
    if (!isObject(entry)) { warn(`tasks.${key(id)} must be an object, ignored`); continue; }
    const kept = {};
    for (const name of Object.keys(entry)) {
      if (!Object.hasOwn(ORDER, name)) warn(`tasks.${key(id)}: unknown key ${key(name)}, ignored`);
      else {
        const why = checkValue(ORDER[name], entry[name]);
        if (why) warn(`tasks.${key(id)}.${name} ${why}, ignored`); else kept[name] = entry[name];
      }
    }
    tasks[id] = kept;
  }
  for (const name of isObject(raw.cache) ? Object.keys(raw.cache) : []) {
    if (!Object.hasOwn(CACHE_KEYS, name)) warn(`cache: unknown key ${key(name)}, ignored`);
    else {
      const why = checkValue(CACHE_KEYS[name], raw.cache[name]);
      if (why) warn(`cache.${name} ${why}, ignored`); else cache[name] = raw.cache[name];
    }
  }
  const values = Object.fromEntries(Object.entries(SETTINGS).map(([name, { rule }]) => [name, validSetting(raw[name], name, warn, rule)]));
  const notify = Object.fromEntries(Object.entries(NOTIFY).map(([name, { rule }]) => [name, validSetting(raw[name], name, warn, rule)]));
  return { tasks, cache, ...values, ...notify, warnings };
}

// Last wins: kit, desk, user. A bad desk value warns even when the user value wins; the user file's warnings stay in readUserSettings.
const layered = (name, c, user, warn) => {
  const { rule, userOnly } = SETTINGS[name];
  if (userOnly && c[name] !== undefined) warn(`desk.config.json: ${name} is a user setting, ignored`);
  const desk = userOnly ? undefined : validSetting(c[name], `desk.config.json: ${name}`, warn, rule);
  if (user[name] !== undefined) return { value: user[name], source: 'user' };
  return desk !== undefined ? { value: desk, source: 'desk' } : { value: SETTINGS[name].kit, source: 'kit' };
};

// Its own resolver because the token filter hook cannot call resolveSettings, which reads the orchestrate skill and may throw.
export function tokenFilterSetting(c, { env = process.env, file = userSettingsPath(env) } = {}) {
  const warnings = [];
  return { ...layered('tokenFilter', c, readUserSettings(file), (m) => warnings.push(m)), warnings };
}

// The orchestrate skill's table is the one list of task ids and the kit layer: parsed, never copied, so
// the skill's fallback and the resolver cannot disagree. A row that does not parse is a kit bug: throw.
export function orchestrateTable(text = readFileSync(join(KIT, 'skills', 'orchestrate', 'SKILL.md'), 'utf8')) {
  const rows = (text.split('## Pick by task')[1] ?? '').split('\n## ')[0].split(/\r?\n/).filter((l) => l.startsWith('|')).slice(2);
  if (!rows.length) throw new Error('skills/orchestrate/SKILL.md: no task table');
  return rows.map((row) => {
    const [, task, , agent, model, effort] = row.split('|').map((s) => s.trim());
    if (!SLUG.test(task ?? '') || !/^`.+`$/.test(agent ?? '') || !MODELS.includes(model) || !EFFORTS.includes(effort)) throw new Error(`skills/orchestrate/SKILL.md: task row does not parse: ${row}`);
    return { task, agent: agent.slice(1, -1), model, effort };
  });
}

// Per value, last wins: kit, desk, user; then the floor raises what is below it and records what it replaced.
function resolveTask(row, c, user) {
  const out = { agent: row.agent, task: row.task, model: row.model, effort: row.effort, source: { model: 'kit', effort: 'kit' } };
  for (const dim of ['model', 'effort']) {
    for (const [source, layer] of [['desk', c.tasks?.[row.task]], ['user', user]]) if (layer?.[dim]) { out[dim] = layer[dim]; out.source[dim] = source; }
    const min = c.floor?.[row.task]?.[dim];
    if (min && ORDER[dim].indexOf(out[dim]) < ORDER[dim].indexOf(min)) { if (out.source[dim] === 'user') (out.replaced ??= {})[dim] = out[dim]; /* only what the user set */ out[dim] = min; out.source[dim] = 'floor'; }
  }
  return out;
}

// Never throws over the user file. `shared` is the resolution without the user layer: what todos may record.
export function resolveSettings(c, { env = process.env, file = userSettingsPath(env) } = {}) {
  const user = readUserSettings(file), warnings = [...user.warnings], table = orchestrateTable(), ids = new Set(table.map((r) => r.task));
  for (const [where, map] of [[`${file}: tasks`, user.tasks], ['desk.config.json: tasks', c.tasks], ['desk.config.json: floor', c.floor]])
    for (const id of Object.keys(map ?? {})) if (!ids.has(id)) warnings.push(`${where}: unknown task id ${JSON.stringify(id)}, ignored`);
  if (env.CLAUDE_CODE_EFFORT_LEVEL) warnings.push('CLAUDE_CODE_EFFORT_LEVEL is set: it overrides the resolved effort, floor included');
  if (env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE) warnings.push('CLAUDE_CODE_SUBAGENT_MODEL_FORCE is set: it overrides the resolved model, floor included');
  const tasks = {};
  for (const row of table) {
    const { model, effort } = resolveTask(row, c);
    tasks[row.task] = { ...resolveTask(row, c, user.tasks[row.task]), shared: { model, effort } };
  }
  const values = Object.fromEntries(Object.keys(SETTINGS).map((name) => [name, layered(name, c, user, (m) => warnings.push(m))]));
  for (const name of Object.keys(NOTIFY)) if (c[name] !== undefined) warnings.push(`desk.config.json: ${name} is a user setting, ignored`);
  const notify = { url: user.notifyUrl ?? null, format: user.notifyFormat !== undefined ? { value: user.notifyFormat, source: 'user' } : { value: NOTIFY.notifyFormat.kit, source: 'kit' } };
  const active = [...Object.keys(SETTINGS), ...Object.keys(NOTIFY)].some((name) => user[name] !== undefined) || Object.keys(user.cache).length > 0 || table.some((r) => Object.keys(user.tasks[r.task] ?? {}).length > 0);
  return { userFile: file, active, tasks, cache: user.cache, ...values, notify, warnings };
}

// What `desk status` shows of the user layer: null when none is active.
export function userLayer(s) {
  if (!s.active) return null;
  const all = Object.values(s.tasks), low = (t, dim) => ORDER[dim].indexOf(t[dim]) < ORDER[dim].indexOf(t.shared[dim]);
  return { file: s.userFile,
    below: all.filter((t) => low(t, 'model') || low(t, 'effort')).map(({ task, model, effort, shared }) => ({ task, model, effort, shared })),
    raised: all.filter((t) => t.replaced).map(({ task, model, effort, replaced }) => ({ task, model, effort, replaced })) };
}
