// `desk settings`: show what the layers resolve to, and `set`/`reset` one value in the user file or the desk's files.
// The reader and resolver are lib/settings.mjs; this file is loaded only by the command (bin/desk.mjs).
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { config, isObject, ORDER, kitVersion, deskKit } from './config.mjs';
import { ENV } from './envkeys.mjs';
import { SETTINGS, DESK_KEYS, SECTIONS, STAGES, TASK_INFO, NOTIFY, CACHE_KEYS, CACHE_HELP, checkValue, orchestrateTable, readUserSettings, resolveSettings, userSettingsPath } from './settings.mjs';
import { deskShared, userCache, readManifest, fileHash, managed } from './sync.mjs';
import { filterState, savings, savedText } from './tokenfilter.mjs';
import { readJson, writeText, parseFrontmatter, clean } from './common.mjs';
import { doctorRows, ok, warn, fail, skip, rowLine } from './comms.mjs';
import { notifyOf, ping, pingHost } from './notify.mjs';
import { kitVersionWarning } from './check.mjs';

// Every key `desk settings set` accepts: where it lives in a settings file, the rule its value must pass (the reader's own),
// its page section, and the team file a --team write changes (null for a userOnly key). `secret` keys never print or list their value.
const TEAM_FILE = '.claude/settings.json';
const kitRows = (table) => Object.fromEntries(Object.entries(table).map(([name, { rule, kit, secret, section, help, userOnly, teamOnly, readOnly }]) => [name, { path: [name], rule, kit, userOnly, teamOnly, readOnly, secret, section, file: userOnly || readOnly ? null : 'desk.config.json', help }]));
const ENV_ROWS = Object.entries(ENV).filter(([, { internal }]) => !internal);
const settingKeys = (ids) => ({
  ...Object.fromEntries(ids.flatMap((id) => Object.keys(ORDER).map((dim) => [`${id}.${dim}`, { path: ['tasks', id, dim], rule: ORDER[dim], section: 'tasks', file: 'desk.config.json', ...TASK_INFO[id] }]))),
  ...kitRows(SETTINGS),
  ...kitRows(DESK_KEYS),
  ...Object.fromEntries(Object.entries(CACHE_KEYS).map(([k, rule]) => [k, { path: ['cache', k], rule, cache: true, section: 'cache', file: TEAM_FILE, help: CACHE_HELP[k] }])),
  ...kitRows(NOTIFY),
  ...kitRows(Object.fromEntries(ENV_ROWS.map(([name, { help }]) => [name, { readOnly: true, section: 'advanced', help }]))),
});
const at = (o, path) => path.reduce((v, k) => v?.[k], o);

// Change `file` as a JSON object, keeping its indent, line ends, BOM and final newline. A missing file is created;
// one that does not parse, or is not an object, is refused untouched. `edit` returns false when nothing changes.
// Messages name the file, never its text (the parser's message quotes it).
// shortcut: formatting is kept for pretty-printed JSON only; an inline nested object is re-expanded on write, upgrade to text splicing if a page or user needs compact files kept
function editJsonFile(file, edit) {
  let text, exists = true, obj = {};
  try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw new Error(`${file} cannot be read (${e.code}); not changed`); exists = false; text = ''; }
  const bom = text.startsWith('﻿'), body = bom ? text.slice(1) : text;
  if (exists) {
    try { obj = JSON.parse(body); } catch { throw new Error(`${file} is not valid JSON; not changed`); }
    if (!isObject(obj)) throw new Error(`${file}: top level must be an object; not changed`);
  }
  if (!edit(obj)) return false;
  const eol = body.includes('\r\n') ? '\r\n' : '\n', indent = body.match(/^([ \t]+)\S/m)?.[1] ?? 2;
  writeText(file, (bom ? '﻿' : '') + JSON.stringify(obj, null, indent).replace(/\n/g, eol) + (!exists || body.endsWith('\n') ? eol : ''));
  return true;
}

// `set <secret key> -`: the value from stdin, so it is never in an argv. One line only: the URL parser drops line breaks, so a second line would be written too.
// The error never holds the text.
function stdinValue(name, readStdin) {
  let text = '';
  try { text = readStdin().trim(); } catch { /* a console with no pipe: refused below */ }
  if (!text || /[\r\n]/.test(text)) throw new Error(`${name}: stdin must hold the value on one line`);
  return text;
}

const CHANGE_USAGE = 'usage: desk settings set <key> <value|-> [--team] | reset <key|task> [--team]';
// `desk settings set <key> <value|-> [--team]` and `reset <key|task> [--team]`: the personal file, or the desk's desk.config.json.
function changeSetting(c, argv, readStdin) {
  const [verb, name, arg, ...extra] = argv.filter((a) => a !== '--team'), team = argv.includes('--team');
  if (name === undefined || extra.length || (verb === 'set') === (arg === undefined)) throw new Error(CHANGE_USAGE);
  const ids = orchestrateTable().map((r) => r.task), keys = settingKeys(ids);
  // A task id is never a key name (a test pins it), so looking up the key first never hides a task. It resets both of the task's keys.
  const task = verb === 'reset' && !Object.hasOwn(keys, name) && ids.includes(name);
  if (!task && !Object.hasOwn(keys, name)) throw new Error(`unknown key ${JSON.stringify(name)}; valid keys: ${Object.keys(keys).filter((k) => !keys[k].readOnly).join(', ')}`);
  const info = keys[task ? `${name}.model` : name], { rule, cache, userOnly, teamOnly, readOnly, secret } = info;
  if (readOnly) throw new Error(`${name} is read-only here`);
  if (userOnly && team) throw new Error(`${name} is a user setting: it is never written to the desk`);
  if (teamOnly && !team) throw new Error(`${name} is a desk setting: add --team`);
  // The team cache value is a top-level key of the desk's .claude/settings.json, where the reader finds it (owner, T-558).
  const path = team && cache ? [name] : info.path;
  const file = team ? join(c.home, info.file) : userSettingsPath();
  if (!file) throw new Error('AGENT_DESK_SETTINGS is empty: there is no user file to write');
  const leaf = path.at(-1), parents = path.slice(0, -1), leaves = task ? Object.keys(ORDER) : [leaf];
  if (verb === 'set') {
    if (arg === '-' && !secret && !rule.text) throw new Error(CHANGE_USAGE);
    const raw = arg === '-' && secret ? stdinValue(name, readStdin) : arg;
    let value = raw;
    if (!rule.text) try { value = JSON.parse(raw); } catch { /* a bare word is the string itself */ }
    const why = checkValue(rule, value);
    if (why) throw new Error(`${name} ${why}`);
    editJsonFile(file, (obj) => {
      let o = obj;
      for (const p of parents) {
        if (o[p] === undefined) o[p] = {};
        else if (!isObject(o[p])) throw new Error(`${file}: "${p}" must be an object; not changed`);
        o = o[p];
      }
      o[leaf] = value;
      return true;
    });
    console.log(secret ? `set ${name} in ${file}` : `set ${name} = ${JSON.stringify(value)} in ${file}`);
  } else {
    const removed = editJsonFile(file, (obj) => {
      const chain = [obj];
      for (const p of parents) { const n = chain.at(-1)[p]; if (!isObject(n)) return false; chain.push(n); }
      const held = leaves.filter((l) => Object.hasOwn(chain.at(-1), l));
      if (!held.length) return false;
      for (const l of held) delete chain.at(-1)[l];
      for (let i = chain.length - 1; i > 0 && !Object.keys(chain[i]).length; i--) delete chain[i - 1][parents[i - 1]];
      return true;
    });
    console.log(removed ? `reset ${name} in ${file}` : `${name} is not set in ${file}`);
  }
  if (team || cache) console.log('run desk sync to apply');
}

// The Advanced rows: whether each variable is present in `env`, never its content. Reads nothing else, so no config or user value can reach them.
const envRows = (env) => Object.fromEntries(ENV_ROWS.map(([name, { help }]) => {
  const set = env[name] !== undefined;
  return [name, { value: set ? 'set' : null, source: set ? 'env' : 'unset', allowed: null, kit: null, team: null, personal: null, readOnly: true, section: 'advanced', file: null, help }];
}));

// What the Settings page renders: one entry per settable key with its resolved value, the layer it came from and each layer's own value.
function settingKeysJson(c, s, cache, desk, raw, env) {
  const SOURCE = { desk: 'team', user: 'personal' }, u = readUserSettings(s.userFile), kit = Object.fromEntries(orchestrateTable().map((r) => [r.task, r]));
  return { ...Object.fromEntries(Object.entries(settingKeys(Object.keys(s.tasks))).filter(([, { secret, section }]) => !secret && section !== 'advanced').map(([name, { path, rule, kit: rowKit, cache: isCache, userOnly, teamOnly, readOnly, section, file, stage, help }]) => {
    const id = path[1], t = s.tasks[id];
    // A desk row has no layers: its value is what the desk's config resolved (kit defaults in), its source is whether desk.config.json holds the key.
    const r = teamOnly || readOnly ? { value: c[name] ?? null, source: Object.hasOwn(raw, name) ? 'team' : 'kit' } : isCache ? cache[path[1]] : t ? { value: t[path[2]], source: t.source[path[2]] } : s[name];
    const ok = (v) => (v !== undefined && !checkValue(rule, v) ? v : null);
    const entry = { value: r.value, source: SOURCE[r.source] ?? r.source, allowed: rule ?? null,
      kit: t ? kit[id][path[2]] : rowKit ?? null,
      team: userOnly || readOnly ? null : ok(teamOnly ? raw[name] : isCache ? desk[name] : at(c, path)), personal: readOnly ? null : ok(at(u, path)) };
    if (t) entry.floor = c.floor?.[id]?.[path[2]] ?? null;
    if (userOnly) entry.userOnly = true;
    if (teamOnly) entry.teamOnly = true;
    if (readOnly) entry.readOnly = true;
    return [name, { ...entry, section, file, ...(stage && { stage }), ...(t && { task: id, dim: path[2] }), help }];
  })), ...envRows(env) };
}

// `desk settings test notify`: send one test ping. Prints the status and host only: the URL is a credential.
export async function testNotify(s, send = fetch) {
  const n = notifyOf(s);
  if (!n) throw new Error('notifyUrl is not set: nothing to test');
  const host = pingHost(n.url);
  try {
    const r = await ping(n.url, n.format, 'T-0 agent-desk test ping', send);
    (r.ok ? console.log : console.error)(`${r.status} from ${host}`); // a failure's line on stderr: the extension shows a failed run's stderr
    if (!r.ok) process.exitCode = 1;
  } catch (e) {
    console.error(`ping to ${host} failed (${e?.name ?? 'error'})`);
    process.exitCode = 1;
  }
}

// The Copilot rows. The manifest is committed, so untrusted: an entry desk sync does not manage (managed) is a fail row and is never stat'ed or read.
function copilotRows(c) {
  const files = readManifest(join(c.home, '.github'), []);
  if (!files) return [fail('agent-files', 'no valid .github/agent-desk-manifest.json', './desk sync'), skip('agent-models', 'needs the agent files row')];
  const bad = [], edited = [];
  let noModel = 0;
  for (const [rel, hash] of Object.entries(files)) {
    const p = join(c.home, rel);
    if (!managed(rel) || !existsSync(p)) { bad.push(rel); continue; }
    try {
      if (fileHash(p) !== hash) edited.push(rel);
      if (rel.startsWith('.github/agents/') && !parseFrontmatter(readFileSync(p, 'utf8')).meta.model) noModel++;
    } catch { bad.push(rel); }
  }
  const differ = [...bad, ...edited];
  const names = differ.slice(0, 3).map((r) => clean(r, 80)).join(', ') + (differ.length > 3 ? ` and ${differ.length - 3} more` : '');
  const text = `${differ.length} of ${Object.keys(files).length} files differ from what desk sync wrote: ${names}`;
  return [
    bad.length ? fail('agent-files', text, './desk sync') : edited.length ? warn('agent-files', text, './desk sync') : ok('agent-files', `${Object.keys(files).length} files match the manifest`),
    noModel ? warn('agent-models', `${noModel} agent copies have no model:`, 'set copilotModels in desk.config.json, then ./desk sync') : ok('agent-models', 'every agent copy names a model'),
  ];
}

// The Setup rows of `desk settings --json` (`health`): files only; the comms network rows ask the service only when `online`.
export async function healthRows(c, { online = false, fetch = globalThis.fetch } = {}) {
  const installed = kitVersion(deskKit(c.home));
  const rows = [kitVersionWarning(c.kitVersion, installed)
    ? warn('kit-version', `desk.config.json records ${clean(c.kitVersion, 40)}, the installed kit is ${installed}`, './desk sync')
    : ok('kit-version', `installed kit ${installed}`)];
  if (c.harnesses.includes('copilot')) rows.push(...copilotRows(c));
  if (c.services?.comms) rows.push(...await doctorRows(c, { online, fetch }));
  return rows;
}

// `desk settings [--json] [--online]`: what the layers resolve to and where each value came from. Writes nothing.
// `desk settings set|reset ...` changes one value in one layer (changeSetting).
export async function settings(argv = [], readStdin = () => readFileSync(0, 'utf8')) {
  const [word, arg] = argv.filter((a) => !a.startsWith('--'));
  if (word === 'set' || word === 'reset') return changeSetting(config(), argv, readStdin);
  if (word === 'test' && arg === 'notify') return testNotify(resolveSettings(config()));
  if (word !== undefined) throw new Error('usage: desk settings [--json] | set <key> <value|-> [--team] | reset <key|task> [--team] | test notify');
  const c = config(), s = resolveSettings(c), desk = deskShared(c) ?? {}, local = readJson(join(c.home, '.claude', 'settings.local.json')) ?? {};
  const cache = Object.fromEntries(Object.keys(CACHE_KEYS).map((k) => [k, k in s.cache ? { value: s.cache[k], source: 'user' } : k in desk ? { value: desk[k], source: 'desk' } : { value: null, source: 'unset' }]));
  const warnings = [...s.warnings];
  if (process.env.CLAUDE_CODE_PROMPT_CACHE_TTL) warnings.push('CLAUDE_CODE_PROMPT_CACHE_TTL is set: it takes precedence over promptCacheTtl');
  if (process.env.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL) warnings.push('CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL is set: it takes precedence over subagentPromptCacheTtl');
  const file = join(c.home, '.claude', 'settings.local.json'), want = userCache(c, c.home, file, s.cache, (m) => warnings.push(m)) ?? {}; // only what sync would write there
  for (const k of Object.keys(want)) if (local[k] !== want[k]) warnings.push(`cache.${k} is not applied yet: run desk sync`);
  if (c.harnesses.includes('copilot')) warnings.push('model and effort are advisory on Copilot: it may ignore them');
  // The hook's own check, run from the desk folder: a session in another folder may read other settings.
  const tokenFilter = { ...s.tokenFilter, state: filterState(c, homedir(), c.home), saved: savings(c.home, Date.now() - 7 * 864e5) };
  const values = { ...Object.fromEntries(Object.keys(SETTINGS).map((name) => [name, s[name]])), tokenFilter };
  const health = await healthRows(c, { online: argv.includes('--online') }), deskFile = readJson(join(c.home, 'desk.config.json')) ?? {};
  if (argv.includes('--json')) { console.log(JSON.stringify({ userFile: s.userFile, active: s.active, tasks: s.tasks, cache, keys: settingKeysJson(c, s, cache, desk, deskFile, process.env), sections: SECTIONS, stages: STAGES, ...values, notifyUrl: s.notifyUrl ? 'set' : null, notifyFormat: s.notifyFormat, profile: c.profile ?? null, addons: c.addons ?? [], services: Object.keys(c.services ?? {}), warnings, health })); return; }
  for (const w of warnings) console.error(`warn ${w}`);
  console.log(`user file: ${s.userFile}${s.active ? '' : ' (no values active)'}`);
  for (const t of Object.values(s.tasks)) console.log(`${t.task}: ${t.agent} ${t.model}/${t.effort} (model ${t.source.model}, effort ${t.source.effort}; shared ${t.shared.model}/${t.shared.effort})`);
  for (const [name, v] of Object.entries(values)) console.log(name === 'tokenFilter' ? `tokenFilter: ${v.state}; ${savedText(v.saved)} in 7 days` : `${name}: ${v.value} (${v.source})`);
  for (const [name, { teamOnly }] of Object.entries(DESK_KEYS)) if (teamOnly) console.log(`${name}: ${c[name]} (${Object.hasOwn(deskFile, name) ? 'desk' : 'kit'})`);
  for (const [k, v] of Object.entries(cache)) console.log(`${k}: ${v.value ?? 'unset'} (${v.source})`);
  console.log(`notifyUrl: ${s.notifyUrl ? 'set' : 'unset'}\nnotifyFormat: ${s.notifyFormat.value} (${s.notifyFormat.source})`);
  console.log(`profile: ${c.profile ?? 'unset'}\naddons: ${c.addons?.join(', ') || 'none'}\nservices: ${Object.keys(c.services ?? {}).join(', ') || 'none'}`);
  console.log('These apply through the orchestrate skill; an agent started outside it uses its own frontmatter or its caller\'s values.');
  const count = (st) => health.filter((r) => r.state === st).length;
  console.log(`Setup: ${['ok', 'warn', 'fail', 'skipped'].filter(count).map((st) => `${count(st)} ${st}`).join(', ')}${count('skipped') ? ' (desk settings --online runs the skipped checks)' : ''}`);
  for (const r of health) if (r.state === 'warn' || r.state === 'fail') console.log(rowLine(r));
}
