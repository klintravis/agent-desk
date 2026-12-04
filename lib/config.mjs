// The desk folder and its desk.config.json. Everything resolves lazily, so importing the CLI never
// needs a desk (tests, `desk init`).
// Desk folder: DESK_HOME, else the nearest folder at or above cwd holding desk.config.json.
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schema, validate } from './schema.mjs';
import { WRITE_TOOLS } from './adapter.mjs';
import { globMatch } from './glob.mjs';
import { secretShaped } from '../hooks/secretpatterns.mjs';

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
// Per harness: does sync write a per-tool approval `writes` can change? A new harness adds a row.
export const HARNESS = { claude: { name: 'Claude', toolApproval: true }, copilot: { name: 'Copilot', toolApproval: false } };
export const HARNESSES = Object.keys(HARNESS);
// Lowest first. Other names (full ids, `best`, `inherit`, `[1m]` forms) are refused, so a floor can compare.
export const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const ORDER = { model: MODELS, effort: EFFORTS };
// The one check the settings readers, `desk settings set` and the desk-config load share: undefined when the value fits, else the reason text.
// The value is never in it: a pasted secret stays out of logs. A text value may be empty but never starts with "-", which a command line would read as a flag.
export const checkValue = (rule, v) => {
  if (Array.isArray(rule)) return rule.includes(v) ? undefined : `is not one of ${rule.join(', ')}`;
  if (rule.url) {
    let protocol;
    try { ({ protocol } = new URL(v)); } catch { /* not a URL */ }
    return rule.url.includes(protocol) ? undefined : `must be an absolute ${rule.url.map((p) => p.slice(0, -1)).join(' or ')} URL`;
  }
  if (rule.text) return typeof v === 'string' && v.length <= rule.text && !/[\u0000-\u001f\u007f-\u009f]/.test(v) && !v.startsWith('-') ? undefined : `must be text of at most ${rule.text} characters with no control characters and no leading "-"`;
  if (Number.isInteger(v) && v >= rule.min && (rule.max === undefined || v <= rule.max)) return undefined;
  return rule.max === undefined ? `must be an integer of at least ${rule.min}` : `is not an integer from ${rule.min} to ${rule.max}`;
};
// The desk-wide keys that only desk.config.json holds: their rule and kit default, for the load check below and the Settings rows (settings.mjs DESK_KEYS).
export const DESK_RULES = { checkTimeout: { rule: { min: 1 }, kit: 3600 }, checkSlots: { rule: { min: 1 }, kit: 2 }, outputStyle: { rule: { text: 40 }, kit: 'Concise' } };

export function findDesk(start = process.cwd(), env = process.env) {
  if (env.DESK_HOME) return resolve(env.DESK_HOME);
  for (let d = resolve(start); ; d = dirname(d)) {
    if (existsSync(join(d, 'desk.config.json'))) return d;
    if (dirname(d) === d) return null;
  }
}

let home, cfg;
// For a test that runs commands in-process on more than one desk: the next deskHome() and config() read DESK_HOME again.
export const resetDesk = () => { home = cfg = undefined; };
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
  try { raw = parseJson(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`${file}: ${e.message}`, { cause: e }); }
  const abs = (p) => resolve(dir, p);
  // The allowed keys are the schema's properties: a typo is refused instead of silently ignored.
  const s = schema('desk-config'), allowed = (spec) => Object.keys(spec.properties);
  const refuse = (value, keys, where) => {
    if (!strict) return;
    const bad = Object.keys(value).find((k) => !keys.includes(k));
    if (bad !== undefined) throw new Error(`${file}: unknown key ${JSON.stringify(bad)} in ${where}; allowed: ${keys.join(', ')}`);
  };
  if (!isObject(raw)) throw new Error(`${file}: top level must be an object`);
  // Before `refuse` and in both modes: lenient would drop the key and with it the write-tool allow refusals (fail open).
  if (Object.hasOwn(raw, 'roles')) throw new Error(`${file}: key "roles" is now "services"`);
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
    const repo = { kind: 'git', gh: '', defaultBranch: 'main', branchPrefix: 'agent/', worktreePrefix: `${r.id}-`, install: '', build: '', check: '', prePush: '', quickCheck: '', bookkeepingCheck: '', rebaseTest: '', finishCheck: 'full', merge: 'direct', wholeCheck: 'branch', waveWait: 15, critical: [], carryPaths: [], teardown: '', afterMerge: '', ...r, path: abs(r.path), workflow: r.workflow ?? {} };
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
    // A safety list, unlike critical: wt finish carries a review over what it matches, so a bad value stops the load.
    if (!Array.isArray(repo.carryPaths) || !repo.carryPaths.every((g) => typeof g === 'string' && g)) throw new Error(`${file}: repos[${i}] (${r.id}) carryPaths must be a list of non-empty globs`);
    const all = repo.carryPaths.find((g) => ['a', 'a/b', 'a.b', 'a/b.c'].some((p) => globMatch(g, p)));
    if (all) throw new Error(`${file}: repos[${i}] (${r.id}) carryPaths: "${all}" matches every path`);
    if (!['full', 'quick', 'first-full'].includes(repo.finishCheck)) throw new Error(`${file}: repos[${i}] (${r.id}) finishCheck must be full, quick or first-full`);
    if (repo.wholeCheck !== 'branch' && repo.wholeCheck !== 'batch') throw new Error(`${file}: repos[${i}] (${r.id}) wholeCheck must be branch or batch`);
    if (repo.wholeCheck === 'batch' && !repo.gh) throw new Error(`${file}: repos[${i}] (${r.id}) wholeCheck "batch" needs gh: the whole pass is judged by CI`);
    if (repo.portBase !== undefined && !(Number.isInteger(repo.portBase) && repo.portBase >= 1024 && repo.portBase <= 65000)) throw new Error(`${file}: repos[${i}] (${r.id}) portBase must be an integer from 1024 to 65000`);
    if (typeof repo.teardown !== 'string') throw new Error(`${file}: repos[${i}] (${r.id}) teardown must be a string`);
    if (typeof repo.afterMerge !== 'string') throw new Error(`${file}: repos[${i}] (${r.id}) afterMerge must be a string`);
    if (!Number.isInteger(repo.waveWait) || repo.waveWait < 0) throw new Error(`${file}: repos[${i}] (${r.id}) waveWait must be an integer of at least 0`);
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
  for (const [key, { rule }] of Object.entries(DESK_RULES)) {
    const why = raw[key] === undefined ? undefined : checkValue(rule, raw[key]);
    if (why) throw new Error(`${file}: ${key} ${why}`);
  }
  if (raw.harnesses !== undefined && !(Array.isArray(raw.harnesses) && raw.harnesses.length && raw.harnesses.every((h) => HARNESSES.includes(h)))) throw new Error(`${file}: harnesses must be a non-empty array of ${HARNESSES.join(' and ')}`);
  if (raw.copilotModels !== undefined) {
    if (!isObject(raw.copilotModels)) throw new Error(`${file}: copilotModels must be an object`);
    for (const [alias, id] of Object.entries(raw.copilotModels)) {
      const ok = (s) => typeof s === 'string' && s;
      if (!MODELS.includes(alias) || !(ok(id) || (Array.isArray(id) && id.length && id.every(ok)))) throw new Error(`${file}: copilotModels.${alias} must be a model alias of ${MODELS.join(', ')} with a non-empty id string or a non-empty array of id strings`);
    }
  }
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
  const services = checkServices(raw, { file, s, refuse, abs });
  return { harnesses: ['claude'], permissions: {}, ...Object.fromEntries(Object.entries(DESK_RULES).map(([k, { kit }]) => [k, kit])), ...raw, ...(services && { services }), home: dir, repos,
    worktreesDir: abs(raw.worktreesDir ?? '../worktrees'), scratchDir: abs(raw.scratchDir ?? 'scratch') };
}
// profile, addons and services. Value errors throw in both modes (unknown keys only in strict, through `refuse`); no defaults.
// Returns services with comms.root resolved, or undefined when services is absent.
export const checkDeskServices = (raw, dir) => checkServices(raw, { file: join(dir, 'desk.config.json'), s: schema('desk-config'), refuse: () => {}, abs: (p) => resolve(dir, p) });
// The remote comms server gets the user's IdP access token. checkUrl in addons/comms/core/url.mjs has the same rules, query and fragment and the identity-provider check included (lib imports nothing from addons); only the printable-ASCII rule is desk-side, since the desk prints the URL before sign-in.
// A pasted OIDC issuer or discovery URL, by path shape only (Keycloak and Entra issuers have no marker); no network.
const idpShaped = (value) => { const { pathname } = new URL(value); return /\/(\.well-known|application\/o)\//.test(pathname) || /\/(openid-configuration|authorize|token)$/.test(pathname.replace(/\/+$/, '')); };
// No query or fragment here: sync appends `/mcp?channel=`, which either would swallow. A base path is kept (a proxy prefix); sync strips a trailing `/`.
const safeCommsUrl = (value) => {
  const url = URL.canParse(value) && !/[?#]/.test(value) ? new URL(value) : null;
  return url && !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)));
};
// The fault of a comms URL, as the text after the key name, or undefined. Shared by services.comms.url and the repo comms file.
const commsUrlFault = (url) => /[^\x21-\x7e]/.test(url) ? 'must be printable ASCII (no spaces, control or non-ASCII characters)'
  : !safeCommsUrl(url) ? 'must be an https URL without user, password, query or fragment, or http only for 127.0.0.1, localhost or [::1]'
  : idpShaped(url) ? "looks like the identity provider's URL; it takes the comms service's base URL, the one whose /health answers {\"ok\":true}" : undefined;
// The first fault of a parsed .agent-desk/comms.json ({ url, channels, clientId? }) as text, or undefined. Names a key, never a value:
// the secret test runs first so a secret-shaped key is never named, and a key that is named is cut to word characters.
export function repoCommsFault(raw) {
  if (!isObject(raw)) return 'must be a JSON object';
  const strings = [...Object.keys(raw), ...Object.values(raw).flat().filter((v) => typeof v === 'string')];
  if (strings.some((t) => secretShaped(t, t))) return 'holds what looks like a secret';
  const unknown = Object.keys(raw).find((k) => !['url', 'channels', 'clientId'].includes(k));
  if (unknown !== undefined) return `has a key that is not url, channels or clientId: ${unknown.replace(/[^\w.-]/g, '?').slice(0, 40)}`;
  const comms = schema('desk-config').properties.services.properties.comms.properties;
  if (typeof raw.url !== 'string') return 'url must be a string';
  const urlFault = commsUrlFault(raw.url);
  if (urlFault) return `url ${urlFault}`;
  if (!Array.isArray(raw.channels) || !raw.channels.length || raw.channels.some((n) => validate(comms.channel, n).length)) return 'channels must be a list of at least one channel name (letters, digits, _ . -, up to 64)';
  if (raw.clientId !== undefined && validate(comms.clientId, raw.clientId).length) return 'clientId must be a non-empty string';
  return undefined;
}
// The keys a repo's .agent-desk/checks.json may ship, in the order they are compared and named.
export const CHECK_KEYS = ['check', 'wholeCheck', 'bookkeepingCheck'];
// The first fault of a parsed .agent-desk/checks.json, as repoCommsFault: names a key, never a value.
export function repoChecksFault(raw) {
  if (!isObject(raw)) return 'must be a JSON object';
  if ([...Object.keys(raw), ...Object.values(raw).flat()].some((t) => typeof t === 'string' && secretShaped(t, t))) return 'holds what looks like a secret';
  const unknown = Object.keys(raw).find((k) => !CHECK_KEYS.includes(k));
  if (unknown !== undefined) return `has a key that is not ${CHECK_KEYS.join(', ')}: ${unknown.replace(/[^\w.-]/g, '?').slice(0, 40)}`;
  const bad = CHECK_KEYS.find((k) => k in raw && typeof raw[k] !== 'string');
  if (bad) return `${bad} must be a string`;
  if (raw.wholeCheck !== undefined && raw.wholeCheck !== 'branch' && raw.wholeCheck !== 'batch') return 'wholeCheck must be branch or batch';
  return undefined;
}
function checkServices(raw, { file, s, refuse, abs }) {
  const fail = (m) => { throw new Error(`${file}: ${m}`); };
  for (const key of ['profile', 'addons', 'services']) {
    if (raw[key] === undefined) continue;
    if (key === 'services' && isObject(raw[key])) {
      refuse(raw[key], Object.keys(s.properties[key].properties), key);
      for (const [r, entry] of Object.entries(raw[key])) if (isObject(entry) && s.properties.services.properties[r]) refuse(entry, Object.keys(s.properties.services.properties[r].properties), `services.${r}`);
    }
    const errors = validate(s.properties[key], raw[key], `/${key}`).filter((e) => !e.includes(': unknown field '));
    if (errors.length) {
      const [path, ...msg] = errors[0].replace(/^(\S+): missing (\S+)$/, '$1/$2: is required').split(': ');
      fail(`${path.slice(1).replaceAll('/', '.')}: ${msg.join(': ')}`);
    }
  }
  if (raw.addons && new Set(raw.addons).size !== raw.addons.length) fail('addons must not repeat an entry');
  if (!raw.services) return undefined;
  const { comms } = raw.services;
  if (comms) {
    if (!raw.addons?.includes('comms')) fail('services.comms needs addons to hold "comms"');
    const folder = comms.backend === 'folder';
    const [use, other] = folder ? ['root', 'url'] : ['url', 'root'];
    if (comms[use] === undefined) fail(`services.comms.${use} is required with backend "${comms.backend}"`);
    if (comms[other] !== undefined) fail(`services.comms.${other} does not go with backend "${comms.backend}"`);
    if (!folder && comms.channel === undefined) fail('services.comms.channel is required with backend "http"');
    for (const k of folder ? ['clientId', 'callbackPort'] : []) if (comms[k] !== undefined) fail(`services.comms.${k} does not go with backend "folder"`);
  }
  // Refuse the entry by name, never echo the value. Env pairs are tested as NAME=value so a named key counts.
  for (const [name, entry] of Object.entries(raw.services)) {
    const strings = Object.values(entry).flatMap((v) => (isObject(v) ? Object.entries(v).map(([k, x]) => `${k}=${x}`) : Array.isArray(v) ? [...v, v.join(' ')] : v));
    if (strings.some((t) => typeof t === 'string' && secretShaped(t, t))) fail(`services.${name} holds what looks like a secret; use a "\${VAR}" reference instead`);
  }
  const urlFault = comms?.backend === 'http' && commsUrlFault(comms.url);
  if (urlFault) fail(`services.comms.url ${urlFault}`);
  // Write tools are never allowed here: `desk sync` puts them in permissions.ask, or in allow only for a service whose `writes` is "allow".
  for (const name of Object.keys(raw.services)) for (const tool of WRITE_TOOLS.filter((t) => t.startsWith(`${name}_`))) {
    const entry = `mcp__${name}__${tool}`;
    if (raw.permissions?.allow?.includes(entry)) fail(`permissions.allow holds ${entry}; write tools go in permissions.ask`);
  }
  for (const name of Object.keys(raw.services)) for (const entry of [`mcp__${name}`, `mcp__${name}__*`]) {
    if (raw.permissions?.allow?.includes(entry)) fail(`permissions.allow holds ${entry}, which allows the write tools; write tools go in permissions.ask`);
  }
  return comms?.root === undefined ? raw.services : { ...raw.services, comms: { ...comms, root: abs(comms.root) } };
}

// DESK_LENIENT (any non-empty value, set by the subagent-context hook before it imports the CLI) makes every config() read ignore unknown keys.
export const config = () => (cfg ??= loadConfig(deskHome(), { strict: !process.env.DESK_LENIENT }));

export const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// --repo <id>, else the only repo.
export function repoFor(c, id) {
  if (id) return c.repos.find((r) => r.id === id) ?? fail(`no repo "${id}" in desk.config.json (repos: ${c.repos.map((r) => r.id).join(', ') || 'none'})`);
  if (c.repos.length === 1) return c.repos[0];
  return fail(c.repos.length ? `several repos: pass --repo <${c.repos.map((r) => r.id).join('|')}>` : 'desk.config.json has no repos');
}
const fail = (msg) => { throw new Error(msg); };

export const wtDir = (c, repo, slug) => join(c.worktreesDir, repo.worktreePrefix + slug);
// The kit's one mapping of spec phases to OpenSpec names; kit text names phases, never these.
export const OPENSPEC = { propose: '`openspec-propose` skill', apply: 'work the change\'s `tasks.md` top to bottom, tick each task when done, report a task it does not cover, do not build it', closeOut: '`openspec-archive-change` skill', check: '`openspec validate <change> --strict`' };
// The phases of a repo's spec workflow at `dir`: OpenSpec defaults when it has openspec/, overlaid key by key by repo.workflow; "" drops a phase; null when none is left.
export function workflow(repo, dir) {
  const w = Object.fromEntries(Object.entries({ ...(existsSync(join(dir, 'openspec')) ? OPENSPEC : {}), ...repo?.workflow }).filter(([, v]) => v));
  return Object.keys(w).length ? w : null;
}
export const gitRepos = (c) => c.repos.filter((r) => r.kind === 'git');

// Where branches start and merge to: origin/<defaultBranch>, or the local branch in a clone without
// an `origin` remote (a local-only repo: no fetch, no push, no CI).
// Memoized per process and repo path (status asks once per worktree otherwise); a long-lived or writing caller calls resetGitMemo().
// One `config --show-scope --get-regexp` (git >= 2.26) answers all three: an origin, as `remote get-url origin` exits 0 (git's remote_is_configured): any remote.origin.* key
// in the repo's local or worktree config, never a global or system one (a global url alone would make a local-only repo fetch and push there); a legacy
// .git/remotes/origin file is not seen. And every `branch.<branch>.deskpr` and `.deskport` in any scope (branch -> value; git prints the key lowercase).
const gitMemo = new Map();
export const resetGitMemo = () => gitMemo.clear();
function repoGit(repo) {
  if (!gitMemo.has(repo.path)) {
    const r = spawnSync('git', ['-C', repo.path, 'config', '--show-scope', '--get-regexp', '^(remote\\.origin\\..*|branch\\..*\\.desk(pr|port))$'], { encoding: 'utf8' });
    const memo = { origin: false, deskpr: new Map(), deskport: new Map() };
    for (const line of (r.stdout ?? '').split('\n').filter(Boolean)) {
      const tab = line.indexOf('\t'), scope = line.slice(0, tab), l = line.slice(tab + 1);
      const [name] = l.split(' ', 1), key = name.slice(name.lastIndexOf('.') + 1);
      if (name.startsWith('remote.origin.')) memo.origin ||= scope === 'local' || scope === 'worktree';
      else memo[key].set(name.slice(7, -key.length - 1), l.slice(name.length + 1));
    }
    gitMemo.set(repo.path, memo);
  }
  return gitMemo.get(repo.path);
}
export const hasOrigin = (repo) => repoGit(repo).origin;
export const baseRef = (repo, remote = hasOrigin(repo)) => (remote ? `origin/${repo.defaultBranch}` : repo.defaultBranch);
// The `<repo>#<n>` a branch was made from by `wt new --pr`, or null.
export const prOf = (repo, branch) => repoGit(repo).deskpr.get(branch) ?? null;
// Every `branch.<branch>.deskPort` of a repo: branch -> port. A writer calls resetGitMemo() first.
export const heldPorts = (repo) => new Map([...repoGit(repo).deskport].map(([b, p]) => [b, Number(p)]));
// The port block a worktree's branch holds, or null: no spawn at all when the repo sets no portBase.
export const portOf = (repo, branch) => (repo.portBase === undefined ? null : heldPorts(repo).get(branch) ?? null);

// Open worktrees of every git repo, `.git` present (removal often leaves an empty folder on Windows).
// loadConfig refuses overlapping prefixes, so at most one repo matches a folder name.
// The slug `whole` is the detached tree of `wt whole`, no branch: never listed.
export function worktreeList(c) {
  if (!existsSync(c.worktreesDir)) return [];
  return readdirSync(c.worktreesDir).flatMap((d) => {
    const repo = gitRepos(c).find((r) => d.startsWith(r.worktreePrefix));
    const dir = join(c.worktreesDir, d);
    return repo && d !== `${repo.worktreePrefix}whole` && existsSync(join(dir, '.git')) ? [{ slug: d.slice(repo.worktreePrefix.length), repo, dir }] : [];
  });
}

// The repo of a slug: --repo, else the repo whose worktree has that slug, else the only git repo.
export function locate(c, slug, repoId) {
  if (!SLUG.test(slug ?? '')) throw new Error('slug must be lowercase letters, digits and dashes');
  const hits = worktreeList(c).filter((w) => w.slug === slug);
  const repo = repoId ? repoFor(c, repoId) : hits.length === 1 ? hits[0].repo : repoFor({ ...c, repos: gitRepos(c) });
  if (repo.kind !== 'git') throw new Error(`${repo.id} is a plain folder (kind "folder" in desk.config.json): no worktrees, work in ${repo.path} directly`);
  return repo;
}

// Claude Code's transcript folder for a working directory: every character outside [a-zA-Z0-9]
// becomes '-' (C:\x\desk -> C--x-desk). Sessions in the desk, its repos and worktrees count.
export const projectDirName = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
export const projectPrefixes = (c) => [c.home, c.worktreesDir, ...c.repos.map((r) => r.path)].map((p) => projectDirName(p).toLowerCase());
// shortcut: prefix match also takes a sibling folder named like `<desk>-old`; use exact cwd from the transcript if that bites.
export const isDeskProject = (prefixes, dir) => prefixes.some((p) => { const d = dir.toLowerCase(); return d === p || d.startsWith(p + '-'); });
