// `desk settings`: show what the layers resolve to, and `set`/`reset` one value in the user file or the desk's files.
// The reader and resolver are lib/settings.mjs; this file is loaded only by the command (bin/desk.mjs).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { config, isObject, ORDER } from './config.mjs';
import { SETTINGS, NOTIFY, CACHE_KEYS, checkValue, orchestrateTable, readUserSettings, resolveSettings, userSettingsPath } from './settings.mjs';
import { deskShared, userCache } from './sync.mjs';
import { filterState, savings, savedText } from './tokenfilter.mjs';
import { readJson, writeText } from './common.mjs';
import { notifyOf, ping, pingHost } from './notify.mjs';

// Every key `desk settings set` accepts: where it lives in a settings file and the rule its value must pass (the reader's own).
const settingKeys = (ids) => ({
  ...Object.fromEntries(ids.flatMap((id) => Object.keys(ORDER).map((dim) => [`${id}.${dim}`, { path: ['tasks', id, dim], rule: ORDER[dim] }]))),
  ...Object.fromEntries(Object.entries(SETTINGS).map(([name, { rule, userOnly }]) => [name, { path: [name], rule, userOnly }])),
  ...Object.fromEntries(Object.entries(CACHE_KEYS).map(([k, rule]) => [k, { path: ['cache', k], rule, cache: true }])),
  ...Object.fromEntries(Object.entries(NOTIFY).map(([name, { rule }]) => [name, { path: [name], rule, userOnly: true }])),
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

// `desk settings set <key> <value> [--team]` and `reset <key> [--team]`: the personal file, or the desk's desk.config.json.
function changeSetting(c, argv) {
  const [verb, name, raw, ...extra] = argv.filter((a) => a !== '--team'), team = argv.includes('--team');
  if (name === undefined || extra.length || (verb === 'set') === (raw === undefined)) throw new Error('usage: desk settings set <key> <value> [--team] | reset <key> [--team]');
  const keys = settingKeys(orchestrateTable().map((r) => r.task));
  if (!Object.hasOwn(keys, name)) throw new Error(`unknown key ${JSON.stringify(name)}; valid keys: ${Object.keys(keys).join(', ')}`);
  const { rule, cache, userOnly } = keys[name];
  if (userOnly && team) throw new Error(`${name} is a user setting: it is never written to the desk`);
  // The team cache value is a top-level key of the desk's .claude/settings.json, where the reader finds it (owner, T-558).
  const path = team && cache ? [name] : keys[name].path;
  const file = !team ? userSettingsPath() : cache ? join(c.home, '.claude', 'settings.json') : join(c.home, 'desk.config.json');
  if (!file) throw new Error('AGENT_DESK_SETTINGS is empty: there is no user file to write');
  const leaf = path.at(-1), parents = path.slice(0, -1);
  if (verb === 'set') {
    let value;
    try { value = JSON.parse(raw); } catch { value = raw; }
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
    console.log(userOnly ? `set ${name} in ${file}` : `set ${name} = ${JSON.stringify(value)} in ${file}`);
  } else {
    const removed = editJsonFile(file, (obj) => {
      const chain = [obj];
      for (const p of parents) { const n = chain.at(-1)[p]; if (!isObject(n)) return false; chain.push(n); }
      if (!Object.hasOwn(chain.at(-1), leaf)) return false;
      delete chain.at(-1)[leaf];
      for (let i = chain.length - 1; i > 0 && !Object.keys(chain[i]).length; i--) delete chain[i - 1][parents[i - 1]];
      return true;
    });
    console.log(removed ? `reset ${name} in ${file}` : `${name} is not set in ${file}`);
  }
  if (team || cache) console.log('run desk sync to apply');
}

// What the Settings page renders: one entry per settable key with its resolved value, the layer it came from and each layer's own value.
function settingKeysJson(c, s, cache, desk) {
  const SOURCE = { desk: 'team', user: 'personal' }, u = readUserSettings(s.userFile), kit = Object.fromEntries(orchestrateTable().map((r) => [r.task, r]));
  return Object.fromEntries(Object.entries(settingKeys(Object.keys(s.tasks))).filter(([name]) => !Object.hasOwn(NOTIFY, name)).map(([name, { path, rule, cache: isCache, userOnly }]) => {
    const id = path[1], t = s.tasks[id], r = isCache ? cache[path[1]] : t ? { value: t[path[2]], source: t.source[path[2]] } : s[name];
    const ok = (v) => (v !== undefined && !checkValue(rule, v) ? v : null);
    const entry = { value: r.value, source: SOURCE[r.source] ?? r.source, allowed: rule,
      kit: t ? kit[id][path[2]] : SETTINGS[name]?.kit ?? null,
      team: userOnly ? null : ok(isCache ? desk[name] : at(c, path)), personal: ok(at(u, path)) };
    if (t) entry.floor = c.floor?.[id]?.[path[2]] ?? null;
    if (userOnly) entry.userOnly = true;
    return [name, entry];
  }));
}

// `desk settings test notify`: send one test ping. Prints the status and host only: the URL is a credential.
export async function testNotify(s, send = fetch) {
  const n = notifyOf(s);
  if (!n) throw new Error('notifyUrl is not set: nothing to test');
  const host = pingHost(n.url);
  try {
    const r = await ping(n.url, n.format, 'T-0 agent-desk test ping', send);
    console.log(`${r.status} from ${host}`);
    if (!r.ok) process.exitCode = 1;
  } catch (e) {
    console.error(`ping to ${host} failed (${e?.name ?? 'error'})`);
    process.exitCode = 1;
  }
}

// `desk settings [--json]`: what the layers resolve to and where each value came from. Writes nothing.
// `desk settings set|reset ...` changes one value in one layer (changeSetting).
export function settings(argv = []) {
  const [word, arg] = argv.filter((a) => !a.startsWith('--'));
  if (word === 'set' || word === 'reset') return changeSetting(config(), argv);
  if (word === 'test' && arg === 'notify') return testNotify(resolveSettings(config()));
  if (word !== undefined) throw new Error('usage: desk settings [--json] | set <key> <value> [--team] | reset <key> [--team] | test notify');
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
  if (argv.includes('--json')) { console.log(JSON.stringify({ userFile: s.userFile, active: s.active, tasks: s.tasks, cache, keys: settingKeysJson(c, s, cache, desk), ...values, notifyUrl: s.notify.url ? 'set' : null, notifyFormat: s.notify.format, profile: c.profile ?? null, addons: c.addons ?? [], roles: Object.keys(c.roles ?? {}), warnings })); return; }
  for (const w of warnings) console.error(`warn ${w}`);
  console.log(`user file: ${s.userFile}${s.active ? '' : ' (no values active)'}`);
  for (const t of Object.values(s.tasks)) console.log(`${t.task}: ${t.agent} ${t.model}/${t.effort} (model ${t.source.model}, effort ${t.source.effort}; shared ${t.shared.model}/${t.shared.effort})`);
  for (const [name, v] of Object.entries(values)) console.log(name === 'tokenFilter' ? `tokenFilter: ${v.state}; ${savedText(v.saved)} in 7 days` : `${name}: ${v.value} (${v.source})`);
  for (const [k, v] of Object.entries(cache)) console.log(`${k}: ${v.value ?? 'unset'} (${v.source})`);
  console.log(`notifyUrl: ${s.notify.url ? 'set' : 'unset'}\nnotifyFormat: ${s.notify.format.value} (${s.notify.format.source})`);
  console.log(`profile: ${c.profile ?? 'unset'}\naddons: ${c.addons?.join(', ') || 'none'}\nroles: ${Object.keys(c.roles ?? {}).join(', ') || 'none'}`);
  console.log('These apply through the orchestrate skill; an agent started outside it uses its own frontmatter or its caller\'s values.');
}
