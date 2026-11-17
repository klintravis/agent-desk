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
    const repo = { kind: 'git', gh: '', defaultBranch: 'main', branchPrefix: 'agent/', worktreePrefix: `${r.id}-`, install: '', build: '', check: '', prePush: '', quickCheck: '', fastLane: '', bookkeepingCheck: '', rebaseTest: '', finishCheck: 'full', merge: 'direct', wholeCheck: 'branch', wholeAfter: 5, waveWait: 15, critical: [], carryPaths: [], teardown: '', ...r, path: abs(r.path), workflow: r.workflow ?? {} };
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
    if (!Number.isInteger(repo.wholeAfter) || repo.wholeAfter < 1) throw new Error(`${file}: repos[${i}] (${r.id}) wholeAfter must be an integer of at least 1`);
    if (repo.portBase !== undefined && !(Number.isInteger(repo.portBase) && repo.portBase >= 1024 && repo.portBase <= 65000)) throw new Error(`${file}: repos[${i}] (${r.id}) portBase must be an integer from 1024 to 65000`);
    if (typeof repo.teardown !== 'string') throw new Error(`${file}: repos[${i}] (${r.id}) teardown must be a string`);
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
  if (raw.outputStyle !== undefined && typeof raw.outputStyle !== 'string') throw new Error(`${file}: outputStyle must be a string ("" leaves the output style alone)`);
  if (raw.checkTimeout !== undefined && !(typeof raw.checkTimeout === 'number' && raw.checkTimeout >= 1)) throw new Error(`${file}: checkTimeout must be a number of seconds, at least 1`);
  if (raw.checkSlots !== undefined && !(Number.isInteger(raw.checkSlots) && raw.checkSlots >= 1)) throw new Error(`${file}: checkSlots must be an integer of at least 1`);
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
  const roles = checkRoles(raw, { file, s, refuse, abs });
  return { harnesses: ['claude'], permissions: {}, outputStyle: 'Concise', checkTimeout: 3600, checkSlots: 2, ...raw, ...(roles && { roles }), home: dir, repos,
    worktreesDir: abs(raw.worktreesDir ?? '../worktrees'), scratchDir: abs(raw.scratchDir ?? 'scratch') };
}
// profile, addons and roles. Value errors throw in both modes (unknown keys only in strict, through `refuse`); no defaults.
// Returns roles with comms.root resolved, or undefined when roles is absent.
export const checkDeskRoles = (raw, dir) => checkRoles(raw, { file: join(dir, 'desk.config.json'), s: schema('desk-config'), refuse: () => {}, abs: (p) => resolve(dir, p) });
// The remote comms server gets the user's IdP access token. checkUrl in addons/comms/core/url.mjs has the same rules, query and fragment and the identity-provider check included (lib imports nothing from addons).
// A pasted OIDC issuer or discovery URL, by path shape only (Keycloak and Entra issuers have no marker); no network.
const idpShaped = (value) => { const { pathname } = new URL(value); return /\/(\.well-known|application\/o)\//.test(pathname) || /\/(openid-configuration|authorize|token)$/.test(pathname.replace(/\/+$/, '')); };
// No query or fragment here: sync appends `/mcp?channel=`, which either would swallow. A base path is kept (a proxy prefix); sync strips a trailing `/`.
const safeCommsUrl = (value) => {
  const url = URL.canParse(value) && !/[?#]/.test(value) ? new URL(value) : null;
  return url && !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)));
};
function checkRoles(raw, { file, s, refuse, abs }) {
  const fail = (m) => { throw new Error(`${file}: ${m}`); };
  if (isObject(raw.roles) && isObject(raw.roles.comms) && Object.hasOwn(raw.roles.comms, 'board')) fail('roles.comms: key "board" is now roles.comms.channel');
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
    const folder = comms.backend === 'folder';
    const [use, other] = folder ? ['root', 'url'] : ['url', 'root'];
    if (comms[use] === undefined) fail(`roles.comms.${use} is required with backend "${comms.backend}"`);
    if (comms[other] !== undefined) fail(`roles.comms.${other} does not go with backend "${comms.backend}"`);
    if (!folder && comms.channel === undefined) fail('roles.comms.channel is required with backend "http"');
    for (const k of folder ? ['clientId', 'callbackPort'] : []) if (comms[k] !== undefined) fail(`roles.comms.${k} does not go with backend "folder"`);
  }
  // Refuse the entry by name, never echo the value. Env pairs are tested as NAME=value so a named key counts.
  for (const [role, entry] of Object.entries(raw.roles)) {
    const strings = Object.values(entry).flatMap((v) => (isObject(v) ? Object.entries(v).map(([k, x]) => `${k}=${x}`) : Array.isArray(v) ? [...v, v.join(' ')] : v));
    if (strings.some((t) => typeof t === 'string' && hasSecret(t))) fail(`roles.${role} holds what looks like a secret; use a "\${VAR}" reference instead`);
  }
  if (comms?.backend === 'http' && !safeCommsUrl(comms.url)) fail('roles.comms.url must be an https URL without user, password, query or fragment, or http only for 127.0.0.1, localhost or [::1]');
  if (comms?.backend === 'http' && idpShaped(comms.url)) fail("roles.comms.url looks like the identity provider's URL; it takes the comms service's base URL, the one whose /health answers {\"ok\":true}");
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
const originMemo = new Map(), markMemo = new Map();
export const resetGitMemo = () => { originMemo.clear(); markMemo.clear(); };
export const hasOrigin = (repo) => {
  if (!originMemo.has(repo.path)) originMemo.set(repo.path, spawnSync('git', ['-C', repo.path, 'remote', 'get-url', 'origin'], { stdio: 'ignore' }).status === 0);
  return originMemo.get(repo.path);
};
export const baseRef = (repo, remote = hasOrigin(repo)) => (remote ? `origin/${repo.defaultBranch}` : repo.defaultBranch);
// Every `branch.<branch>.<key>` of a repo: branch -> value. One read per repo and key; `key` is lowercase, as git prints it.
function branchMarks(repo, key) {
  const id = `${repo.path}\0${key}`;
  if (!markMemo.has(id)) {
    const r = spawnSync('git', ['-C', repo.path, 'config', '--get-regexp', `^branch\\..*\\.${key}$`], { encoding: 'utf8' });
    markMemo.set(id, new Map((r.stdout ?? '').split('\n').filter(Boolean).map((l) => { const i = l.indexOf(' '); return [l.slice(7, i - key.length - 1), l.slice(i + 1)]; })));
  }
  return markMemo.get(id);
}
// The `<repo>#<n>` a branch was made from by `wt new --pr`, or null.
export const prOf = (repo, branch) => branchMarks(repo, 'deskpr').get(branch) ?? null;
// Every `branch.<branch>.deskPort` of a repo: branch -> port. A writer calls resetGitMemo() first.
export const heldPorts = (repo) => new Map([...branchMarks(repo, 'deskport')].map(([b, p]) => [b, Number(p)]));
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
