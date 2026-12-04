// The user settings file and the layered values: kit, desk.config.json, the user file. `desk settings` itself is lib/settingscmd.mjs.
// Imports only config.mjs, so the token filter hook can load it without the command or sync.mjs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { parseJson, isObject, checkValue, DESK_RULES, KIT, SLUG, MODELS, EFFORTS, ORDER } from './config.mjs';

// The user file: a trust boundary, read everywhere and written only by `desk settings set|reset`. Only allow-listed names get through, one bad
// value does not lose the others, and warnings name keys, never values (a pasted secret stays out of logs).
export const userSettingsPath = (env = process.env) => env.AGENT_DESK_SETTINGS ?? join(homedir(), '.agent-desk', 'settings.json');
export const CACHE_KEYS = { promptCacheTtl: ['5m', '1h'], subagentPromptCacheTtl: ['5m', '1h'], idleCompaction: [true, false], autoCompactWindow: { min: 100000, max: 1000000 } };
// One plain sentence per cache key, for the Settings page.
export const CACHE_HELP = {
  promptCacheTtl: 'How long Claude Code keeps the prompt cache of the main session, 5 minutes or 1 hour.',
  subagentPromptCacheTtl: 'How long Claude Code keeps the prompt cache of subagents, 5 minutes or 1 hour.',
  idleCompaction: 'Whether Claude Code may compact a session while it sits idle.',
  autoCompactWindow: 'The context size, in tokens, at which Claude Code compacts a session on its own.',
};
// The Settings page's sections, in order: [id, title]. Each key's `section` is one of these ids.
export const SECTIONS = [['tasks', 'Models'], ['leads', 'Pipeline'], ['desk', 'Desk'], ['cache', 'Cache'], ['notify', 'Notifications'], ['advanced', 'Advanced']];
// The pipeline stages the tasks group under on the Settings page, in order: [id, title]. Each TASK_INFO `stage` is one of these ids.
export const STAGES = [['plan', 'Plan'], ['build', 'Build'], ['review', 'Review'], ['small', 'Small jobs']];
// Per kit task id: its stage and one plain sentence of help. The ids are checked against orchestrateTable() by a test; the table itself stays agent prose.
export const TASK_INFO = {
  lead: { stage: 'plan', help: 'Runs one started todo through the whole pipeline to its MERGE verdict.' },
  propose: { stage: 'plan', help: 'Writes the proposal or design for a change before any code is written.' },
  memo: { stage: 'plan', help: 'Weighs an architecture choice, or writes a memo for a decision that has real trade-offs.' },
  implement: { stage: 'build', help: 'Builds a task that already has concrete acceptance checks.' },
  'implement-hard': { stage: 'build', help: 'Builds the hard code, such as parsers, security-sensitive code, protocols and concurrency.' },
  'implement-perf': { stage: 'build', help: 'Makes something faster or smaller, measured against a baseline.' },
  'implement-ui': { stage: 'build', help: 'Builds web interface files, including the VS Code webview.' },
  'fix-known': { stage: 'build', help: 'Fixes a failing check whose cause is already known.' },
  debug: { stage: 'build', help: 'Finds the cause of a failure nobody has explained yet, then reports it.' },
  'review-light': { stage: 'review', help: 'Reviews a small or docs-only change before it merges.' },
  review: { stage: 'review', help: 'Reviews a change before it merges.' },
  'review-sensitive': { stage: 'review', help: 'Reviews risky changes before they merge, such as hard code, credentials, access checks and critical paths.' },
  'review-structure': { stage: 'review', help: 'Reviews how a change is built, its shape, size and layering, beside the main review.' },
  validate: { stage: 'review', help: 'Proves the change\'s acceptance claims with fresh runs, beside the main review.' },
  'fix-verify': { stage: 'review', help: 'Checks that a review\'s findings were fixed, and nothing else.' },
  find: { stage: 'small', help: 'Finds where something lives by listing files and searching for a pattern.' },
  'ci-summary': { stage: 'small', help: 'Summarizes the log of a failed CI run.' },
  'check-summary': { stage: 'small', help: 'Summarizes a long check output when there is no CI run to read.' },
  'close-out': { stage: 'small', help: 'Closes out a finished spec change inside its branch, before merge.' },
  scribe: { stage: 'small', help: 'Writes a branch\'s changelog line and its inventory and command-table rows from the diff.' },
  docs: { stage: 'small', help: 'Writes prose docs, comments, renames and other mechanical edits inside a change.' },
};
// The scalar settings layered kit < desk < user, in the order their warnings and `desk settings` keys appear; a `userOnly` one skips the desk.
// A rule is a list of accepted values, an inclusive integer range (`max` optional), `{ url: [protocols] }` or `{ text: maxLength }`. `help` is one plain sentence for the Settings page.
export const SETTINGS = {
  leads: { rule: { min: 1 }, kit: 2, section: 'leads', help: 'How many task leads the desk runs at the same time.' },
  mergeWip: { rule: { min: 1 }, kit: 3, section: 'leads', help: 'How many reviewed branches may wait to merge before a new worktree is refused.' },
  tokenCapDay: { rule: { min: 0 }, kit: 0, section: 'leads', help: 'The most fresh tokens the desk may use in a day before new leads and streams are refused, counting input, cache writes and output, not cache reads; 0 is no cap.' },
  tokenCapTodo: { rule: { min: 0 }, kit: 0, section: 'leads', help: 'The most fresh tokens one todo\'s worktree may use in 7 days before new leads and streams for it are refused, counting input, cache writes and output, not cache reads; 0 is no cap.' },
  tokenFilter: { rule: ['on', 'off'], kit: 'on', section: 'leads', help: 'Whether the token filter shortens noisy command output to save tokens, on or off.' },
  homeIds: { rule: [true, false], kit: false, section: 'leads', help: 'Whether this desk works on another desk\'s todos, so a repo todo needs its id on that desk (desk todo set T-n --home T-n) before it starts.' },
  // The ruling guard: a committed desk.config.json an agent can edit must neither turn it on nor off.
  decidePrompt: { rule: [true, false], kit: false, userOnly: true, section: 'leads', help: 'Whether the Claude plugin asks you before an agent records a ruling or changes this setting.' },
};
// The desk's own keys, shown in the Settings page's Desk section. Not layered: they live only in desk.config.json (`teamOnly`, written with
// --team), or are only shown (`readOnly`, no rule). Kept out of USER_KEYS, so a user file that names one still warns it as unknown.
export const DESK_KEYS = {
  checkTimeout: { ...DESK_RULES.checkTimeout, teamOnly: true, section: 'desk', help: 'Seconds the desk lets a repo check run before it kills it, whole seconds; the DESK_CHECK_TIMEOUT variable wins.' },
  checkSlots: { ...DESK_RULES.checkSlots, teamOnly: true, section: 'desk', help: 'How many repo checks may run at once on this machine; more wait for a slot.' },
  outputStyle: { ...DESK_RULES.outputStyle, teamOnly: true, section: 'desk', help: 'The Claude Code output style desk sync writes for the desk and its checkouts; empty leaves the style alone.' },
  harnesses: { readOnly: true, section: 'desk', help: 'The agent harnesses this desk writes files for. Change it in desk.config.json, then run desk sync.' },
  worktreesDir: { readOnly: true, section: 'desk', help: 'The folder holding the desk\'s worktrees. Changing it strands the worktrees already in it, so it is not changed here.' },
  scratchDir: { readOnly: true, section: 'desk', help: 'The desk\'s scratch folder. Changing it strands the files already in it, so it is not changed here.' },
  profile: { readOnly: true, section: 'desk', help: 'The plugin profile of this desk, chosen when the desk was set up.' },
  kitVersion: { readOnly: true, section: 'desk', help: 'The kit version this desk last synced. desk sync owns it, so it is not changed here.' },
};
// The owner ping's two keys, user-only: the URL is a credential, so no layer but the user file reads it.
export const NOTIFY = {
  notifyUrl: { rule: { url: ['http:', 'https:'] }, secret: true, userOnly: true },
  notifyFormat: { rule: ['ntfy', 'slack', 'teams'], kit: 'ntfy', userOnly: true, section: 'notify', help: 'The message format of the owner ping, to match the service the notify URL points at: ntfy, slack or teams.' },
};
// Every key a user file may hold, in the order its warnings and rows appear.
const USER_KEYS = { ...SETTINGS, ...NOTIFY };
export { checkValue };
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
  for (const name of Object.keys(raw)) if (!['tasks', 'cache', ...Object.keys(USER_KEYS), '$schema'].includes(name)) warn(`unknown key ${key(name)}, ignored`);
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
  const values = Object.fromEntries(Object.entries(USER_KEYS).map(([name, { rule }]) => [name, validSetting(raw[name], name, warn, rule)]));
  return { tasks, cache, ...values, warnings };
}

// Last wins: kit, desk, user. A bad desk value warns even when the user value wins; the user file's warnings stay in readUserSettings.
const layered = (name, c, user, warn) => {
  const { rule, userOnly } = USER_KEYS[name];
  if (userOnly && c[name] !== undefined) warn(`desk.config.json: ${name} is a user setting, ignored`);
  const desk = userOnly ? undefined : validSetting(c[name], `desk.config.json: ${name}`, warn, rule);
  if (user[name] !== undefined) return { value: user[name], source: 'user' };
  return desk !== undefined ? { value: desk, source: 'desk' } : { value: USER_KEYS[name].kit, source: 'kit' };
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
  const { notifyUrl, ...values } = Object.fromEntries(Object.keys(USER_KEYS).map((name) => [name, layered(name, c, user, (m) => warnings.push(m))]));
  const active = Object.keys(USER_KEYS).some((name) => user[name] !== undefined) || Object.keys(user.cache).length > 0 || table.some((r) => Object.keys(user.tasks[r.task] ?? {}).length > 0);
  return { userFile: file, active, tasks, cache: user.cache, ...values, notifyUrl: notifyUrl.value ?? null, warnings };
}

// What `desk status` shows of the user layer: null when none is active.
export function userLayer(s) {
  if (!s.active) return null;
  const all = Object.values(s.tasks), low = (t, dim) => ORDER[dim].indexOf(t[dim]) < ORDER[dim].indexOf(t.shared[dim]);
  return { file: s.userFile,
    below: all.filter((t) => low(t, 'model') || low(t, 'effort')).map(({ task, model, effort, shared }) => ({ task, model, effort, shared })),
    raised: all.filter((t) => t.replaced).map(({ task, model, effort, replaced }) => ({ task, model, effort, replaced })) };
}
