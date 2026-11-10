// The desk folder and its desk.config.json. Everything resolves lazily, so importing the CLI never
// needs a desk (tests, `desk init`).
// Desk folder: DESK_HOME, else the nearest folder at or above cwd holding desk.config.json.
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { schema, validate } from './schema.mjs';
import { WRITE_TOOLS } from './adapter.mjs';
import { hasSecret } from '../hooks/secretpatterns.mjs';

// JSON.parse that tolerates a leading byte order mark (Windows editors add one).
export const parseJson = (text) => JSON.parse(text.replace(/^\uFEFF/, ''));
// Is this module the script node started? Also through a symlink or junction (npx, npm link, node_modules/agent-desk).
export function isMain(importMetaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  let real = '';
  try { real = realpathSync(argv1); } catch { /* a missing path is just not us */ }
  return [resolve(argv1), real].includes(fileURLToPath(importMetaUrl));
}
export const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const kitVersion = (dir = KIT) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version;
// The kit a desk pins (`desk init` installs it as a devDependency), else the running one.
export const deskKit = (home) => { const d = join(home, 'node_modules', 'agent-desk'); return existsSync(join(d, 'package.json')) ? d : KIT; };
// PowerShell single-quoted string: nothing expands, an apostrophe is doubled.
export const psq = (s) => `'${s.replace(/'/g, "''")}'`;
export const SLUG = /^[a-z0-9][a-z0-9-]*$/;
// A repo entry is a git checkout (worktrees, branches, merges) or a plain folder (listed in the
// workspace, readable from every checkout, a todo area; no worktrees).
const KINDS = ['git', 'folder'];
export const HARNESSES = ['claude', 'copilot'];
// Lowest first. Other names (full ids, `best`, `inherit`, `[1m]` forms) are refused, so a floor can compare.
export const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const ORDER = { model: MODELS, effort: EFFORTS };

export function findDesk(start = process.cwd(), env = process.env) {
  if (env.DESK_HOME) return resolve(env.DESK_HOME);
  for (let d = resolve(start); ; d = dirname(d)) {
    if (existsSync(join(d, 'desk.config.json'))) return d;
    if (dirname(d) === d) return null;
  }
}

let home, cfg;
export function deskHome() {
  if (home) return home;
  home = findDesk();
  if (!home) throw new Error('no desk here: set DESK_HOME or run inside a folder with desk.config.json (`desk init` makes one)');
  return home;
}

// Paths in the file are relative to the desk folder. Defaults fill what a minimal config leaves out.
// `strict: false` is for hooks: an older plugin copy must not refuse (and so fail open on) a key only a newer kit knows.
export function loadConfig(dir, { strict = true } = {}) {
  const file = join(dir, 'desk.config.json');
  let raw;
  try { raw = parseJson(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`${file}: ${e.message}`); }
  const abs = (p) => resolve(dir, p);
  // The allowed keys are the schema's properties: a typo is refused instead of silently ignored.
  const s = schema('desk-config'), allowed = (spec) => Object.keys(spec.properties);
  const refuse = (value, keys, where) => {
    if (!strict) return;
    const bad = Object.keys(value).find((k) => !keys.includes(k));
    if (bad !== undefined) throw new Error(`${file}: unknown key ${JSON.stringify(bad)} in ${where}; allowed: ${keys.join(', ')}`);
  };
  if (!isObject(raw)) throw new Error(`${file}: top level must be an object`);
  refuse(raw, allowed(s), 'the top level');
  if (raw.tasks !== undefined && !isObject(raw.tasks)) throw new Error(`${file}: tasks must be an object`);
  for (const [id, entry] of Object.entries(raw.tasks ?? {})) {
    if (!isObject(entry)) throw new Error(`${file}: tasks.${id} must be an object with only model and effort`);
    refuse(entry, Object.keys(ORDER), `tasks.${id}`);
  }
  const ids = new Set();
  const repos = (raw.repos ?? []).map((r, i) => {
    if (!isObject(r)) throw new Error(`${file}: repos[${i}] must be an object`);
    refuse(r, allowed(s.properties.repos.items), `repos[${i}]`);
    if (!SLUG.test(r.id ?? '') || ids.has(r.id)) throw new Error(`${file}: repos[${i}].id must be unique lowercase letters, digits and dashes`);
    if (!r.path) throw new Error(`${file}: repos[${i}] (${r.id}) has no path`);
    if (!KINDS.includes(r.kind ?? 'git')) throw new Error(`${file}: repos[${i}] (${r.id}) kind must be ${KINDS.join(' or ')}`);
    ids.add(r.id);
    const repo = { kind: 'git', gh: '', defaultBranch: 'main', branchPrefix: 'agent/', worktreePrefix: `${r.id}-`, install: '', build: '', check: '', prePush: '', quickCheck: '', bookkeepingCheck: '', finishCheck: 'full', merge: 'direct', critical: [], ...r, path: abs(r.path), workflow: r.workflow ?? {} };
    if (!isObject(repo.workflow)) {
      if (strict) throw new Error(`${file}: repos[${i}] (${r.id}) workflow must be an object`);
      repo.workflow = {};
    }
    refuse(repo.workflow, allowed(s.properties.repos.items.properties.workflow), `repos[${i}].workflow`);
    for (const [k, v] of Object.entries(repo.workflow)) if (typeof v !== 'string') {
      if (strict) throw new Error(`${file}: repos[${i}] (${r.id}) workflow.${k} must be a string`);
      repo.workflow = {};
      break;
    }
    // Advisory list: a bad value becomes [] (desk check warns from the schema) rather than stopping every command.
    repo.critical = Array.isArray(repo.critical) && repo.critical.every((g) => typeof g === 'string') ? repo.critical.filter(Boolean) : [];
    if (!['full', 'quick', 'first-full'].includes(repo.finishCheck)) throw new Error(`${file}: repos[${i}] (${r.id}) finishCheck must be full, quick or first-full`);
    if (repo.merge !== 'direct' && repo.merge !== 'review') throw new Error(`${file}: repos[${i}] (${r.id}) merge must be direct or review`);
    if (repo.merge === 'review' && repo.kind === 'folder') throw new Error(`${file}: repos[${i}] (${r.id}) merge "review" needs a git repo, not a plain folder`);
    // An empty prefix makes the branch the bare slug, which the merge guard could not tell from a protected branch.
    if (repo.merge === 'review' && !repo.branchPrefix) throw new Error(`${file}: repos[${i}] (${r.id}) merge "review" needs a non-empty branchPrefix`);
    // The guard protects what is outside the prefix, so the default branch must be outside it.
    if (repo.merge === 'review' && repo.defaultBranch.startsWith(repo.branchPrefix)) throw new Error(`${file}: repos[${i}] (${r.id}) merge "review" needs a defaultBranch outside branchPrefix: "${repo.defaultBranch}" starts with "${repo.branchPrefix}"`);
    return repo;
  });
  // A worktree folder name must say which repo it belongs to: no prefix may start another.
  const git = repos.filter((r) => r.kind === 'git');
  for (const a of git) for (const b of git) if (a !== b && b.worktreePrefix.startsWith(a.worktreePrefix))
    throw new Error(`${file}: worktreePrefix "${a.worktreePrefix}" (${a.id}) is a prefix of "${b.worktreePrefix}" (${b.id}); make them distinct`);
  if (raw.outputStyle !== undefined && typeof raw.outputStyle !== 'string') throw new Error(`${file}: outputStyle must be a string ("" leaves the output style alone)`);
  if (raw.checkTimeout !== undefined && !(typeof raw.checkTimeout === 'number' && raw.checkTimeout >= 1)) throw new Error(`${file}: checkTimeout must be a number of seconds, at least 1`);
  if (raw.checkSlots !== undefined && !(Number.isInteger(raw.checkSlots) && raw.checkSlots >= 1)) throw new Error(`${file}: checkSlots must be an integer of at least 1`);
  if (raw.harnesses !== undefined && !(Array.isArray(raw.harnesses) && raw.harnesses.length && raw.harnesses.every((h) => HARNESSES.includes(h)))) throw new Error(`${file}: harnesses must be a non-empty array of ${HARNESSES.join(' and ')}`);
  // `[]` loads: only `desk stream` refuses an empty streamTools, so a bad list never breaks other commands.
  for (const key of ['streamTools', 'streamEnv']) if (raw[key] !== undefined && !(Array.isArray(raw[key]) && raw[key].every((v) => typeof v === 'string' && v))) throw new Error(`${file}: ${key} must be an array of non-empty strings`);
  if (raw.floor !== undefined && !isObject(raw.floor)) throw new Error(`${file}: floor must be an object`);
  for (const [id, entry] of Object.entries(raw.floor ?? {})) {
    if (!isObject(entry) || Object.keys(entry).some((k) => !Object.hasOwn(ORDER, k))) throw new Error(`${file}: floor.${id} must be an object with only model and effort`);
  }
  for (const key of ['tasks', 'floor']) for (const [id, entry] of Object.entries(raw[key] ?? {})) for (const dim of ['model', 'effort']) {
    const accepted = ORDER[dim].filter((v) => key !== 'floor' || v !== 'fable');
    if (entry?.[dim] !== undefined && !accepted.includes(entry[dim])) throw new Error(`${file}: ${key}.${id}.${dim} must be one of ${accepted.join(', ')}`);
  }
  const roles = checkRoles(raw, { file, s, refuse, abs });
  return { harnesses: ['claude'], permissions: {}, outputStyle: 'Concise', checkTimeout: 3600, checkSlots: 2, ...raw, ...(roles && { roles }), home: dir, repos,
    worktreesDir: abs(raw.worktreesDir ?? '../worktrees'), scratchDir: abs(raw.scratchDir ?? 'scratch') };
}
// profile, addons and roles. Value errors throw in both modes (unknown keys only in strict, through `refuse`); no defaults.
// Returns roles with comms.root resolved, or undefined when roles is absent.
export const checkDeskRoles = (raw, dir) => checkRoles(raw, { file: join(dir, 'desk.config.json'), s: schema('desk-config'), refuse: () => {}, abs: (p) => resolve(dir, p) });
function checkRoles(raw, { file, s, refuse, abs }) {
  const fail = (m) => { throw new Error(`${file}: ${m}`); };
  for (const key of ['profile', 'addons', 'roles']) {
    if (raw[key] === undefined) continue;
    if (key === 'roles' && isObject(raw[key])) {
      refuse(raw[key], Object.keys(s.properties[key].properties), key);
      for (const [r, entry] of Object.entries(raw[key])) if (isObject(entry) && s.properties.roles.properties[r]) refuse(entry, Object.keys(s.properties.roles.properties[r].properties), `roles.${r}`);
    }
    const errors = validate(s.properties[key], raw[key], `/${key}`).filter((e) => !e.includes(': unknown field '));
    if (errors.length) {
      const [path, ...msg] = errors[0].replace(/^(\S+): missing (\S+)$/, '$1/$2: is required').split(': ');
      fail(`${path.slice(1).replaceAll('/', '.')}: ${msg.join(': ')}`);
    }
  }
  if (raw.addons && new Set(raw.addons).size !== raw.addons.length) fail('addons must not repeat an entry');
  if (!raw.roles) return undefined;
  const { comms } = raw.roles;
  if (comms) {
    if (!raw.addons?.includes('comms')) fail('roles.comms needs addons to hold "comms"');
    const [use, other] = comms.backend === 'folder' ? ['root', 'url'] : ['url', 'root'];
    if (comms[use] === undefined) fail(`roles.comms.${use} is required with backend "${comms.backend}"`);
    if (comms[other] !== undefined) fail(`roles.comms.${other} does not go with backend "${comms.backend}"`);
  }
  // Refuse the entry by name, never echo the value. Env pairs are tested as NAME=value so a named key counts.
  for (const [role, entry] of Object.entries(raw.roles)) {
    const strings = Object.values(entry).flatMap((v) => (isObject(v) ? Object.entries(v).map(([k, x]) => `${k}=${x}`) : Array.isArray(v) ? [...v, v.join(' ')] : v));
    if (strings.some((t) => typeof t === 'string' && hasSecret(t))) fail(`roles.${role} holds what looks like a secret; use a "\${VAR}" reference instead`);
  }
  // Write tools are asked for, never allowed: `desk sync` puts them in permissions.ask.
  for (const role of Object.keys(raw.roles)) for (const tool of WRITE_TOOLS.filter((t) => t.startsWith(`${role}_`))) {
    const entry = `mcp__${role}__${tool}`;
    if (raw.permissions?.allow?.includes(entry)) fail(`permissions.allow holds ${entry}; write tools go in permissions.ask`);
  }
  for (const role of Object.keys(raw.roles)) for (const entry of [`mcp__${role}`, `mcp__${role}__*`]) {
    if (raw.permissions?.allow?.includes(entry)) fail(`permissions.allow holds ${entry}, which allows the write tools; write tools go in permissions.ask`);
  }
  return comms?.root === undefined ? raw.roles : { ...raw.roles, comms: { ...comms, root: abs(comms.root) } };
}

// DESK_LENIENT=1 (set by the subagent-context hook before it imports the CLI) makes every config() read ignore unknown keys.
export const config = () => (cfg ??= loadConfig(deskHome(), { strict: !process.env.DESK_LENIENT }));

// The user file: a trust boundary, read everywhere and written only by `desk settings set|reset`. Only allow-listed names get through, one bad
// value does not lose the others, and warnings name keys, never values (a pasted secret stays out of logs).
export const userSettingsPath = (env = process.env) => env.AGENT_DESK_SETTINGS ?? join(homedir(), '.agent-desk', 'settings.json');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const CACHE_KEYS = { promptCacheTtl: ['5m', '1h'], subagentPromptCacheTtl: ['5m', '1h'], idleCompaction: [true, false], autoCompactWindow: { min: 100000, max: 1000000 } };
// A rule is a list of accepted values, or an inclusive integer range (`max` optional).
export const LEADS_RULE = { min: 1 };
// The one check the reader and `desk settings set` share: undefined when the value fits, else the reason text.
// The value is never in it: a pasted secret stays out of logs.
export const checkValue = (rule, v) => {
  if (Array.isArray(rule)) return rule.includes(v) ? undefined : `is not one of ${rule.join(', ')}`;
  if (Number.isInteger(v) && v >= rule.min && (rule.max === undefined || v <= rule.max)) return undefined;
  return rule.max === undefined ? `must be an integer of at least ${rule.min}` : `is not an integer from ${rule.min} to ${rule.max}`;
};
export const KIT_LEADS = 2;
export const KIT_MERGE_WIP = 3;
const validLeads = (v, name, warn) => {
  if (v === undefined) return undefined;
  const why = checkValue(LEADS_RULE, v);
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
  for (const name of Object.keys(raw)) if (!['tasks', 'cache', 'leads', 'mergeWip', '$schema'].includes(name)) warn(`unknown key ${key(name)}, ignored`);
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
  const leads = validLeads(raw.leads, 'leads', warn);
  const mergeWip = validLeads(raw.mergeWip, 'mergeWip', warn);
  return { tasks, cache, leads, mergeWip, warnings };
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
  const deskLeads = validLeads(c.leads, 'desk.config.json: leads', (m) => warnings.push(m));
  const leads = user.leads !== undefined ? { value: user.leads, source: 'user' } : deskLeads !== undefined ? { value: deskLeads, source: 'desk' } : { value: KIT_LEADS, source: 'kit' };
  const deskWip = validLeads(c.mergeWip, 'desk.config.json: mergeWip', (m) => warnings.push(m));
  const mergeWip = user.mergeWip !== undefined ? { value: user.mergeWip, source: 'user' } : deskWip !== undefined ? { value: deskWip, source: 'desk' } : { value: KIT_MERGE_WIP, source: 'kit' };
  const active = user.leads !== undefined || user.mergeWip !== undefined || Object.keys(user.cache).length > 0 || table.some((r) => Object.keys(user.tasks[r.task] ?? {}).length > 0);
  return { userFile: file, active, tasks, cache: user.cache, leads, mergeWip, warnings };
}

// What `desk status` shows of the user layer: null when none is active.
export function userLayer(s) {
  if (!s.active) return null;
  const all = Object.values(s.tasks), low = (t, dim) => ORDER[dim].indexOf(t[dim]) < ORDER[dim].indexOf(t.shared[dim]);
  return { file: s.userFile,
    below: all.filter((t) => low(t, 'model') || low(t, 'effort')).map(({ task, model, effort, shared }) => ({ task, model, effort, shared })),
    raised: all.filter((t) => t.replaced).map(({ task, model, effort, replaced }) => ({ task, model, effort, replaced })) };
}

// --repo <id>, else the only repo.
export function repoFor(c, id) {
  if (id) return c.repos.find((r) => r.id === id) ?? fail(`no repo "${id}" in desk.config.json (repos: ${c.repos.map((r) => r.id).join(', ') || 'none'})`);
  if (c.repos.length === 1) return c.repos[0];
  return fail(c.repos.length ? `several repos: pass --repo <${c.repos.map((r) => r.id).join('|')}>` : 'desk.config.json has no repos');
}
const fail = (msg) => { throw new Error(msg); };

export const wtDir = (c, repo, slug) => join(c.worktreesDir, repo.worktreePrefix + slug);
// The kit's one mapping of spec phases to OpenSpec names; kit text names phases, never these.
export const OPENSPEC = { propose: '`openspec-propose` skill', apply: '`openspec-apply-change` skill', closeOut: '`openspec-archive-change` skill', check: '`openspec validate <change> --strict`' };
// The phases of a repo's spec workflow at `dir`: OpenSpec defaults when it has openspec/, overlaid key by key by repo.workflow; "" drops a phase; null when none is left.
export function workflow(repo, dir) {
  const w = Object.fromEntries(Object.entries({ ...(existsSync(join(dir, 'openspec')) ? OPENSPEC : {}), ...repo?.workflow }).filter(([, v]) => v));
  return Object.keys(w).length ? w : null;
}
export const gitRepos = (c) => c.repos.filter((r) => r.kind === 'git');

// Where branches start and merge to: origin/<defaultBranch>, or the local branch in a clone without
// an `origin` remote (a local-only repo: no fetch, no push, no CI).
// Memoized per process and repo path (status asks once per worktree otherwise); a long-lived or writing caller calls resetGitMemo().
const originMemo = new Map(), prMemo = new Map();
export const resetGitMemo = () => { originMemo.clear(); prMemo.clear(); };
export const hasOrigin = (repo) => {
  if (!originMemo.has(repo.path)) originMemo.set(repo.path, spawnSync('git', ['-C', repo.path, 'remote', 'get-url', 'origin'], { stdio: 'ignore' }).status === 0);
  return originMemo.get(repo.path);
};
export const baseRef = (repo, remote = hasOrigin(repo)) => (remote ? `origin/${repo.defaultBranch}` : repo.defaultBranch);
// The `<repo>#<n>` a branch was made from by `wt new --pr`, or null. One read of every mark per repo (git lowercases the key's last part).
export function prOf(repo, branch) {
  if (!prMemo.has(repo.path)) {
    const r = spawnSync('git', ['-C', repo.path, 'config', '--get-regexp', '^branch\\..*\\.deskpr$'], { encoding: 'utf8' });
    prMemo.set(repo.path, new Map((r.stdout ?? '').split('\n').filter(Boolean).map((l) => { const i = l.indexOf(' '); return [l.slice(7, i - 7), l.slice(i + 1)]; })));
  }
  return prMemo.get(repo.path).get(branch) ?? null;
}

// Open worktrees of every git repo, `.git` present (removal often leaves an empty folder on Windows).
// loadConfig refuses overlapping prefixes, so at most one repo matches a folder name.
export function worktreeList(c) {
  if (!existsSync(c.worktreesDir)) return [];
  return readdirSync(c.worktreesDir).flatMap((d) => {
    const repo = gitRepos(c).find((r) => d.startsWith(r.worktreePrefix));
    const dir = join(c.worktreesDir, d);
    return repo && existsSync(join(dir, '.git')) ? [{ slug: d.slice(repo.worktreePrefix.length), repo, dir }] : [];
  });
}

// Claude Code's transcript folder for a working directory: every character outside [a-zA-Z0-9]
// becomes '-' (C:\x\desk -> C--x-desk). Sessions in the desk, its repos and worktrees count.
export const projectDirName = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
export const projectPrefixes = (c) => [c.home, c.worktreesDir, ...c.repos.map((r) => r.path)].map((p) => projectDirName(p).toLowerCase());
// shortcut: prefix match also takes a sibling folder named like `<desk>-old`; use exact cwd from the transcript if that bites.
export const isDeskProject = (prefixes, dir) => prefixes.some((p) => { const d = dir.toLowerCase(); return d === p || d.startsWith(p + '-'); });
