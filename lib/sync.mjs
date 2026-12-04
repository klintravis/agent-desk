// `desk sync`: one source (the kit's skills/ and agents/, the desk's agent-rules.md and AGENTS.md) written in each harness's form. `desk workspace`: the VS Code .code-workspace (desk, repos, worktrees).
// The kit is the desk's pinned one (<desk>/node_modules/agent-desk), else the running one.
//   claude  -> <checkout>/.claude/settings.local.json for the desk folder, every repo checkout and open
//              worktree: DESK_HOME (worktrees cannot walk up to the desk), the permissions, the
//              SessionStart/SubagentStart context hooks, the deniedMcpServers entries blocking the GitHub MCP server and, in checkouts, the desk's own settings.json. GitHub Copilot reads the same files' hooks, so
//              these are the one hook source for both. Skills, agents and the mod reach Claude through
//              the agent-desk plugin, so none are copied.
//   copilot -> the desk folder only (VS Code finds customizations in open workspace folders; the desk is
//              one, and users' repos stay untouched): .github/skills/<name>/, .github/agents/<name>.agent.md,
//              and the desk's .claude/settings.local.json (for its hooks) even without the claude harness.
//              .github/agent-desk-manifest.json records those copies; a copy the kit stops shipping is pruned from it.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, readdirSync, cpSync, rmSync, rmdirSync, realpathSync, statSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, dirname, basename, resolve, sep } from 'node:path';
import { ROLES, WRITE_TOOLS } from './adapter.mjs';
import { PATTERNS } from './filterpatterns.mjs';
import { HARNESS, parseJson, isObject as plain, config, worktreeList, gitRepos, prOf, deskKit, kitVersion, baseRef, repoCommsFault, repoChecksFault, CHECK_KEYS, repoFor } from './config.mjs';
import { userSettingsPath, readUserSettings } from './settings.mjs';
import { parseFrontmatter, writeText, readJson, clean, trimUrl } from './common.mjs';

const slash = (p) => p.replace(/\\/g, '/');
export const writeJson = (file, obj) => writeText(file, JSON.stringify(obj, null, 2) + '\n');
const union = (...lists) => [...new Set(lists.flatMap((l) => l ?? []))];

// ---- Claude ----
const CONTEXT = 'subagent-context.mjs';
// Shell-neutral on purpose: Copilot runs `command` under bash and PowerShell alike. The desk and the checkout ride along: Copilot may not apply `env`, and only the checkout holding the session answers.
const contextHook = (c, dir, event) => [{ hooks: [{ type: 'command', command: `node "${slash(join(deskKit(c.home), 'scripts', CONTEXT))}" ${event} "${slash(c.home)}" "${slash(dir)}"`, timeout: 15 }] }];
const FILTER = 'token-filter.mjs';
// One handler per pattern: its `if` rule keeps every other Bash call from starting Node; the script's own classifier is the backstop where `if` is ignored. No PostToolUseFailure handler: failing runs stay raw.
const filterHooks = (c) => [{ matcher: 'Bash', hooks: PATTERNS.map(({ rule }, i) => ({ type: 'command', if: rule, command: `node "${slash(join(deskKit(c.home), 'scripts', FILTER))}" "${slash(c.home)}" ${i}`, timeout: 15 })) }];
const STAMP = 'waiting-stamp.mjs';
const waitingHook = (c) => [{ matcher: 'permission_prompt|idle_prompt', hooks: [{ type: 'command', command: `node "${slash(join(deskKit(c.home), 'scripts', STAMP))}" "${slash(c.scratchDir)}"`, timeout: 15 }] }];
const kitHook = (cmd) => cmd.includes(CONTEXT) || cmd.includes(FILTER) || cmd.includes(STAMP);
// The GitHub MCP server is denied everywhere: CI and PR reads go through the budget-guarded `desk status --json`.
const DENIED_MCP = [{ serverName: 'github' }, { serverUrl: 'https://api.githubcopilot.com/mcp*' }];
const unionJson = (...lists) => [...new Map(lists.flatMap((l) => l ?? []).map((e) => [JSON.stringify(e), e])).values()];
const PERMS = ['allow', 'deny', 'ask', 'additionalDirectories'];

// A session opened in a checkout never reads the desk's own .claude/settings.json, so `carry` copies it there: its permissions, env, hooks and every other key (autoMode, enabledPlugins, cache TTLs, ...).
// Its hook commands run in the checkout: give them absolute paths, not $CLAUDE_PROJECT_DIR. null when it is not plain JSON: the caller must then write nothing (carrying {} would strip the guards).
export const deskShared = (c) => readJson(join(c.home, '.claude', 'settings.json'));
const commands = (groups) => (groups ?? []).flatMap((g) => (g.hooks ?? []).map((h) => String(h.command ?? '')));
// The record keeps key names one level deep, not values (env values may be secrets).
const shape = (o) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, plain(v) ? Object.fromEntries(Object.keys(v).map((s) => [s, true])) : true]));
// Removes from `obj` what `was` (a shape) lists and `now` no longer has, one level deep; an emptied object key goes.
function dropStale(obj, was, now = {}) {
  const out = { ...obj };
  for (const [k, v] of Object.entries(plain(was) ? was : {})) {
    if (plain(v) && plain(out[k])) {
      const sub = { ...out[k] };
      for (const s of Object.keys(v)) if (!(plain(now[k]) && s in now[k])) delete sub[s];
      if (Object.keys(sub).length) out[k] = sub; else delete out[k];
    } else if (!(k in now)) delete out[k];
  }
  return out;
}

// The chosen profile's plugin on, the other off: mergeSettings keeps a plugin the user enabled locally.
const PROFILES = ['developer', 'research'];
const profilePlugins = (profile, carried) => ({ ...carried, ...Object.fromEntries(PROFILES.map((p) => [`${p}@agent-desk`, p === profile])) });

// [entry, isWrite, role] for each contract tool of a configured service; none without the claude harness (no record is written then, so nothing added would ever leave).
const serviceTools = (c) => ((c.harnesses ?? ['claude']).includes('claude') && c.services ? Object.keys(c.services) : [])
  .flatMap((r) => [...ROLES[r], ...WRITE_TOOLS.filter((t) => t.startsWith(`${r}_`) && !ROLES[r].includes(t))].map((t) => [`mcp__${r}__${t}`, WRITE_TOOLS.includes(t), r]));
// Every service write entry, whatever `writes` holds: `desk stream` denies them all.
export const serviceWrites = (c) => serviceTools(c).filter(([, w]) => w).map(([n]) => n);

// The comms write needs a service that scans posts itself: on the http backend `writes: "allow"` holds only with a verdict from its /health (design T-1477).
export const needsScan = (c) => (c.harnesses ?? ['claude']).includes('claude') && c.services?.comms?.backend === 'http' && c.services.comms.writes === 'allow';
// The last full sync got the scan reported by this services.comms.url (`.claude/synced-permissions.json` `commsScan`).
export const scanRecorded = (c, rec = synced(c)) => needsScan(c) && rec.commsScan === trimUrl(c.services.comms.url);
// The config the settings are built from: without the comms `writes` key unless the scan verdict is true, so that write keeps asking.
export const scanned = (c, verified) => {
  if (!needsScan(c) || verified === true) return c;
  const { writes, ...comms } = c.services.comms;
  return { ...c, services: { ...c.services, comms } };
};

export function claudeSettings(c, dir = c.home, carry = dir !== c.home) {
  const p = c.permissions ?? {};
  const { permissions: dp = {}, hooks: dh = {}, env: de = {}, ...keys } = carry ? deskShared(c) ?? {} : {};
  const permissions = { ...dp, ...p }; // desk.config.json wins over the desk's settings.json
  for (const k of PERMS) { const l = union(dp[k], p[k]); if (l.length) permissions[k] = l; else delete permissions[k]; }
  // the desk's files (decisions, todos), the sibling worktrees and the plain folders are readable from any checkout
  permissions.additionalDirectories = union([c.home, c.worktreesDir, ...(c.repos ?? []).filter((r) => r.kind === 'folder').map((r) => r.path)],
    permissions.additionalDirectories).map(slash);
  // Edit rules cover every edit tool; on Windows an absolute path matches as //c/... with the drive in lower case.
  if ((c.repos ?? []).some((r) => r.merge === 'review')) permissions.deny = union(permissions.deny, [`Edit(/${slash(join(c.home, 'desk.config.json')).replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`)})`]);
  // A role's reads are allowed, its writes only ask unless its `writes` is "allow"; an asked write the config or the desk's settings allowed leaves `allow`.
  const claude = (c.harnesses ?? ['claude']).includes('claude');
  const tools = serviceTools(c).map(([n, w, r]) => [n, w && c.services[r].writes !== 'allow']);
  if (tools.length) {
    const writes = tools.filter(([, w]) => w).map(([n]) => n);
    permissions.allow = union(permissions.allow, tools.filter(([, w]) => !w).map(([n]) => n)).filter((x) => !writes.includes(x));
    if (writes.length) permissions.ask = union(permissions.ask, writes);
  }
  const enabledPlugins = claude && c.profile ? profilePlugins(c.profile, keys.enabledPlugins) : keys.enabledPlugins;
  const hooks = { ...dh };
  for (const e of ['SessionStart', 'SubagentStart']) hooks[e] = [...(dh[e] ?? []), ...contextHook(c, dir, e)];
  hooks.PostToolUse = [...(dh.PostToolUse ?? []), ...filterHooks(c)];
  hooks.Notification = [...(dh.Notification ?? []), ...waitingHook(c)];
  const deniedMcpServers = unionJson(keys.deniedMcpServers, DENIED_MCP);
  return { ...keys, ...(enabledPlugins ? { enabledPlugins } : {}), deniedMcpServers, ...(c.outputStyle ? { outputStyle: c.outputStyle } : {}), env: { ...de, DESK_HOME: c.home }, permissions, hooks };
}

// Keeps what the user added locally: other keys, other env vars, their permission entries (allow, deny, ask and directories are unions) and their own hooks; our hooks replace older copies of themselves.
// `prev` is what the desk wrote last time (permission entries, hook commands, the shape of the carried keys, env vars and other permission keys): what it wrote then and no longer writes goes.
export function mergeSettings(existing, ours, prev = {}) {
  const was = plain(prev?.carried) ? prev.carried : {};
  const gone = new Set(Array.isArray(prev?.hooks) ? prev.hooks : []), hooks = {};
  for (const event of new Set([...Object.keys(existing.hooks ?? {}), ...Object.keys(ours.hooks)])) {
    const mine = new Set(commands(ours.hooks[event]));
    // Only our hooks leave a group: a user hook sharing it (a formatter) stays.
    const theirs = (existing.hooks?.[event] ?? []).map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => {
      const cmd = String(h.command ?? '');
      return !kitHook(cmd) && !mine.has(cmd) && !gone.has(cmd);
    }) })).filter((g) => g.hooks.length);
    const all = [...theirs, ...(ours.hooks[event] ?? [])];
    if (all.length) hooks[event] = all;
  }
  const e = dropStale(existing.permissions ?? {}, was.permissions, ours.permissions), o = ours.permissions;
  const permissions = { ...e, ...o };
  for (const k of PERMS) if (e[k] || o[k]) permissions[k] = union(o[k], (e[k] ?? []).filter((x) => !(Array.isArray(prev?.[k]) && prev[k].includes(x))));
  const { env, permissions: _p, hooks: _h, ...keys } = ours;
  const out = dropStale(existing, was.keys, keys);
  // Object keys merge one level (a plugin enabled locally stays enabled); ours win on the rest.
  for (const [k, v] of Object.entries(keys)) out[k] = plain(v) && plain(out[k]) ? { ...out[k], ...v } : v;
  // A list of denied servers is a union with the user's own, like the permission lists.
  // Entries the desk recorded and no longer writes go first.
  if (Array.isArray(keys.deniedMcpServers)) {
    const ours = new Set(keys.deniedMcpServers.map((e) => JSON.stringify(e))), gone = new Set((prev?.deniedMcpServers ?? []).map((e) => JSON.stringify(e)).filter((j) => !ours.has(j)));
    out.deniedMcpServers = unionJson(keys.deniedMcpServers, (existing.deniedMcpServers ?? []).filter((e) => !gone.has(JSON.stringify(e))));
  }
  return { ...out, env: { ...dropStale(existing.env ?? {}, was.env, env), ...env }, permissions, hooks };
}

// What the desk last wrote into the checkouts' permissions (gitignored: absolute paths).
const syncedFile = (c) => join(c.home, '.claude', 'synced-permissions.json');
const synced = (c) => { try { return JSON.parse(readFileSync(syncedFile(c), 'utf8')); } catch { return {}; } };

// The settings file of one checkout (or the desk); null when the claude harness is off or the file is not plain JSON.
// `desk wt new` and a partial sync follow the recorded scan verdict.
export const syncCheckout = (c, dir, userKeys = readUserSettings(userSettingsPath()).cache) => writeCheckout(scanned(c, scanRecorded(c)), dir, userKeys);

// `c` is already scanned: a full sync passes its own verdict.
function writeCheckout(c, dir, userKeys) {
  if (!c.harnesses.includes('claude') && dir !== c.home) return null;
  const file = join(dir, '.claude', 'settings.local.json');
  const existing = readJson(file);
  if (!existing) return null;
  const desk = dir === c.home;
  if (!desk && deskShared(c) === null) return null; // its warning is printed; the checkout keeps its guards
  if (existsSync(join(dir, '.git'))) excludeLocal(dir); // a desk nested in someone's repo must not edit that repo's exclude
  // The desk carries nothing into itself; its own record lists only what sync wrote there (outputStyle).
  const rec = synced(c);
  // With no user keys and none recorded, userCache's `{}` and `null` merge identically (dropStale reads a missing list as `{}`): skip its git spawn.
  const cache = Object.keys(userKeys).length || Object.keys(rec.user ?? {}).length ? userCache(c, dir, file, userKeys) : null;
  const prev = desk ? { ...rec, hooks: [], carried: rec.desk ?? {}, deniedMcpServers: rec.desk?.deniedMcpServers } : rec;
  // A skipped file never got the user's keys: a name the record lists there is git's (committed), not ours to drop.
  const was = cache ? { ...prev, carried: { ...prev.carried, keys: { ...rec.user, ...prev.carried?.keys } } } : prev;
  writeJson(file, mergeSettings(existing, { ...claudeSettings(c, dir), ...cache }, was));
  return file;
}

// The user's cache keys, only where git can never pick the file up, else null: check-ignore also says no for a tracked file; 128 is a folder outside git. They are Claude Code's keys, so a Copilot-only desk gets none (T-87).
export function userCache(c, dir, file, cache, warn = (m) => console.error(`warn ${m}`)) {
  const claude = c.harnesses.includes('claude');
  const { status } = spawnSync('git', ['-C', dir, 'check-ignore', '-q', '.claude/settings.local.json'], { stdio: 'ignore' });
  if (status === 0 || status === 128) return claude ? cache : {};
  if (claude && Object.keys(cache).length) warn(`${file}: not ignored by git, your cache settings were not written to it`);
  return null;
}

// An untracked settings file makes the checkout dirty, and `wt finish`/`merge` refuse a dirty one: ignore it in the clone's own info/exclude (shared by its worktrees), never in the repo's .gitignore.
function excludeLocal(dir) {
  const lines = ['.claude/settings.local.json', '.claude/settings.local.json.*.tmp']; // the file, and writeJson's temp file
  try {
    // A `.git` folder is its own common dir; only a worktree's `.git` file needs git to name it.
    const common = statSync(join(dir, '.git')).isDirectory() ? '.git'
      : execFileSync('git', ['-C', dir, 'rev-parse', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const f = join(resolve(dir, common), 'info', 'exclude');
    const cur = existsSync(f) ? readFileSync(f, 'utf8') : '';
    const missing = lines.filter((l) => !cur.split(/\r?\n/).includes(l));
    if (!missing.length) return;
    mkdirSync(dirname(f), { recursive: true });
    appendFileSync(f, `${cur && !cur.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
  } catch {} // git missing or broken: the settings file just shows as untracked
}

// ---- Copilot ----
// Claude agent frontmatter -> VS Code .agent.md (fields per code.visualstudio.com/docs/agents/reference/
// custom-agent-file-reference). `model` comes from the desk's `copilotModels` map by alias (Claude aliases are not
// Copilot ids); with no entry it is left out and the picker's model applies. Tools map to Copilot's built-in aliases; unknown names are dropped.
const TOOLS = { Read: 'read', Grep: 'search', Glob: 'search', Bash: 'execute', Edit: 'edit', Write: 'edit', WebFetch: 'web', WebSearch: 'web', Agent: 'agent', Skill: 'read' };
const q = (s) => JSON.stringify(s); // a JSON string is a valid YAML scalar
export function copilotAgent(text, models = {}) {
  const { meta, body } = parseFrontmatter(text);
  const tools = meta.tools ? [...new Set(meta.tools.split(',').map((t) => TOOLS[t.trim()]).filter(Boolean))] : null;
  return ['---', `name: ${q(meta.name)}`, `description: ${q(meta.description ?? '')}`,
    ...(Object.hasOwn(models, meta.model) ? [`model: ${Array.isArray(models[meta.model]) ? `[${models[meta.model].map(q).join(', ')}]` : q(models[meta.model])}`] : []),
    ...(tools ? [`tools: [${tools.map(q).join(', ')}]`] : []),
    ...(meta.effort ? [`reasoning-effort: ${q(meta.effort)}`] : []),
    '---', '', body.trimStart()].join('\n');
}

// .github/agent-desk-manifest.json: { files: { <desk-relative path>: <sha256> } } of every copy sync wrote.
// Pruning removes only what the previous manifest lists, unchanged since (CRLF -> LF done on the bytes, so git's autocrlf is no edit). It is committed, so it is untrusted: managed() limits what it can name.
const MANIFEST = 'agent-desk-manifest.json';
export const fileHash = (p) => createHash('sha256').update(Buffer.from(readFileSync(p).toString('latin1').replace(/\r\n/g, '\n'), 'latin1')).digest('hex');
export const managed = (rel) => /^\.github\/(skills\/[^/\\]+\/[^\\]+|agents\/[^/\\]+\.agent\.md)$/.test(rel) && !rel.split('/').some((s) => s === '..' || s === '.');
export function readManifest(gh, warnings) {
  const file = join(gh, MANIFEST);
  if (!existsSync(file)) return null;
  try {
    const { files } = JSON.parse(readFileSync(file, 'utf8'));
    if (files && typeof files === 'object' && !Array.isArray(files)) return files;
  } catch { /* reported below */ }
  warnings.push(`.github/${MANIFEST} is not a valid manifest; nothing pruned, a new one is written`);
  return null;
}

// True when `to` is a real folder with the kit folder's entries and the same bytes in each file. Raw bytes, not fileHash: a copy that differs only in line endings is still replaced, as before.
const sameTree = (from, to) => {
  const same = (f) => (statSync(join(from, f)).isDirectory() ? lstatSync(join(to, f)).isDirectory()
    : lstatSync(join(to, f)).isFile() && readFileSync(join(from, f)).equals(readFileSync(join(to, f))));
  try {
    const a = readdirSync(from, { recursive: true }).sort(), b = readdirSync(to, { recursive: true }).sort();
    return lstatSync(to).isDirectory() && a.length === b.length && a.every((f, i) => f === b[i] && same(f));
  } catch { return false; } // no copy yet, or an entry that vanished
};

// A desk skill or agent with a kit name is replaced by the kit's on every sync: name your own differently. A copy the kit stopped shipping goes too, but only if the manifest listed it and it is unedited.
export function syncCopilot(c) {
  const kit = deskKit(c.home), gh = join(c.home, '.github'), wrote = [], removed = [], warnings = [], files = {};
  const old = readManifest(gh, warnings), rel = (p) => slash(p).slice(slash(c.home).length + 1);
  for (const name of readdirSync(join(kit, 'skills'))) {
    const to = join(gh, 'skills', name);
    if (!sameTree(join(kit, 'skills', name), to)) {
      rmSync(to, { recursive: true, force: true }); // a file dropped from the kit goes from the copy too
      cpSync(join(kit, 'skills', name), to, { recursive: true });
    }
    wrote.push(join(to, 'SKILL.md'));
    for (const f of readdirSync(to, { recursive: true })) if (statSync(join(to, f)).isFile()) files[rel(join(to, f))] = fileHash(join(to, f));
  }
  mkdirSync(join(gh, 'agents'), { recursive: true });
  const models = c.copilotModels ?? {}, used = new Set();
  for (const f of readdirSync(join(kit, 'agents')).filter((f) => f.endsWith('.md'))) {
    const to = join(gh, 'agents', f.replace(/\.md$/, '.agent.md'));
    const src = readFileSync(join(kit, 'agents', f), 'utf8');
    used.add(parseFrontmatter(src).meta.model);
    const text = copilotAgent(src, models);
    if (!existsSync(to) || readFileSync(to, 'utf8') !== text) writeFileSync(to, text);
    wrote.push(to);
    files[rel(to)] = fileHash(to);
  }
  const unmapped = [...used].filter((m) => m && !Object.hasOwn(models, m)).sort();
  if (Object.keys(models).length && unmapped.length) warnings.push(`copilotModels has no id for: ${unmapped.join(', ')}`);
  const fresh = new Set(Object.keys(files).map((k) => k.toLowerCase())); // a case-insensitive FS: skills/Foo -> foo is not a stale copy
  const roots = ['skills', 'agents'].map((d) => existsSync(join(gh, d)) ? realpathSync(join(gh, d)) : null);
  const inRoots = (p) => { const d = realpathSync(dirname(p)); return roots.some((r) => r && (d === r || d.startsWith(r + sep))); };
  const folder = (r) => r.split('/').slice(0, 3).join('/');
  // Entries that are pruned candidates: listed, no longer shipped, a plain file under the managed folders.
  const stale = [], keptFolders = new Set();
  for (const [r, hash] of Object.entries(old ?? {})) {
    if (r in files || fresh.has(r.toLowerCase())) continue;
    if (!managed(r)) { warnings.push(`${r}: not a file desk sync manages; ignored`); continue; }
    const p = join(c.home, r);
    if (!existsSync(p)) continue;
    if (!lstatSync(p).isFile() || !inRoots(p)) { warnings.push(`${r}: not a regular file inside .github/skills or .github/agents; ignored`); continue; }
    if (fileHash(p) !== hash) { warnings.push(`${r}: edited since desk sync wrote it; kept, no longer managed`); keptFolders.add(folder(r)); continue; }
    stale.push(r);
  }
  for (const r of stale) {
    const p = join(c.home, r);
    // A kept edited file keeps its folder's other files too, so LICENSE and UPSTREAM stay with it.
    if (r.startsWith('.github/skills/') && keptFolders.has(folder(r))) { warnings.push(`${r}: kept with its edited sibling, no longer managed`); continue; }
    rmSync(p);
    removed.push(r);
    // Empty parents go, up to .github/skills/ itself; rmdirSync fails on a folder that still holds a file.
    for (let d = dirname(p); d !== join(gh, 'skills') && d !== join(gh, 'agents'); d = dirname(d)) {
      try { rmdirSync(d); } catch { break; }
    }
  }
  writeJson(join(gh, MANIFEST), { files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) });
  return { wrote, removed, warnings };
}

// ---- commands ----
// Plain folders get no settings file: they are reached from the checkouts (additionalDirectories).
// A teammate's PR tree (`wt new --pr`) is theirs: no settings written in it, not in the workspace (Copilot would load its agents).
const ownTrees = (c) => worktreeList(c).filter((w) => !prOf(w.repo, w.repo.branchPrefix + w.slug));
const checkouts = (c) => [...gitRepos(c).map((r) => r.path), ...ownTrees(c).map((w) => w.dir)];

// The one network read of a sync, before any settings file is built: only a full sync of a desk that needs the scan verdict asks; a partial sync follows the record, like wt new.
export async function sync(argv = [], c = config(), { fetch } = {}) {
  if (argv.includes('--checks')) return adoptChecks(argv.filter((a) => a !== '--checks'), c);
  const scan = !argv.length && needsScan(c) ? await (await import('./comms.mjs')).serviceScans(c, fetch) : undefined;
  return syncNow(argv, c, scan);
}

// `scan`: this sync's verdict on the comms service (undefined: use the recorded one).
export function syncNow(argv = [], c = config(), scan) {
  const claude = c.harnesses.includes('claude'), copilot = c.harnesses.includes('copilot');
  const user = readUserSettings(userSettingsPath());
  for (const w of user.warnings) console.error(`warn ${w}`);
  // A full sync without the scan reported forgets the recorded verdict first, even if it fails later: wt new must not allow on it.
  const rec = synced(c);
  if (!argv.length && scan !== true && 'commsScan' in rec) { delete rec.commsScan; writeJson(syncedFile(c), rec); }
  const verified = scan ?? scanRecorded(c, rec), s = scanned(c, verified);
  const targets = claude ? [...new Set([c.home, ...(argv.length ? argv.map((a) => resolve(a)) : checkouts(c))])] : copilot ? [c.home] : [];
  for (const t of targets) {
    if (t !== c.home && !existsSync(join(t, '.git'))) { console.error(`skip ${t}: not a git checkout`); process.exitCode = 1; continue; }
    const f = writeCheckout(s, t, user.cache);
    if (f) console.log(`claude  ${f}`); else process.exitCode = 1;
  }
  if (copilot) {
    const { wrote, removed, warnings } = syncCopilot(c);
    for (const f of wrote) console.log(`copilot ${f}`);
    for (const r of removed) console.log(`copilot removed ${r}`);
    for (const w of warnings) console.error(`warn ${w}`);
  }
  writeMcp(c);
  const unscanned = scan === false ? [`writes  comms: "allow" not applied: the service at ${clean(trimUrl(c.services.comms.url))} does not report a secret scan (redeploy it), posts keep asking`] : [];
  if (!argv.length) for (const l of [...commsHints(c), ...checksHints(c), ...writesHints(c), ...unscanned]) console.log(l);
  if (claude) for (const r of c.repos.filter((x) => x.merge === 'review')) console.log(`merge   ${r.id}: review; edits to desk.config.json denied for Claude; protect ${r.defaultBranch} on the server`);
  writeShim(c.home);
  ignoreDeskState(c.home);
  // Only a full sync that reached every checkout may move the records: a skipped one still holds the old entries.
  if (!process.exitCode && !argv.length) recordKitVersion(c);
  if (!process.exitCode && claude && !argv.length) {
    const { env, permissions, hooks, ...keys } = claudeSettings(s, c.home, true);
    const other = Object.fromEntries(Object.entries(permissions).filter(([k]) => !PERMS.includes(k)));
    writeJson(syncedFile(c), { ...Object.fromEntries(PERMS.map((k) => [k, permissions[k] ?? []])),
      hooks: Object.values(hooks).flatMap(commands).filter((x) => !kitHook(x)),
      carried: { keys: shape(keys), env: shape(env), permissions: shape(other) },
      deniedMcpServers: keys.deniedMcpServers,
      desk: { keys: { ...(c.outputStyle ? { outputStyle: true } : {}), ...(c.profile ? { enabledPlugins: shape(profilePlugins(c.profile)) } : {}) }, deniedMcpServers: DENIED_MCP }, // what sync itself writes into the desk
      user: shape(user.cache), // shape: names, never the user's values
      ...(verified && { commsScan: trimUrl(c.services.comms.url) }) }); // the URL the scan verdict holds for: wt new and a partial sync read it
  }
  if (existsSync(workspaceFile(c))) writeWorkspace(c); // hides the plumbing too
  else hidePlumbing(c);
}

// .desk/ holds per-machine state (the comms events record, lib/comms-events.mjs): appended to the desk's .gitignore, in its line ending, unless a line ignores it already.
function ignoreDeskState(home) {
  const file = join(home, '.gitignore'), text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).some((l) => /^\/?\.desk\/?$/.test(l.trim()))) return;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  appendFileSync(file, `${text && !text.endsWith('\n') ? eol : ''}.desk/${eol}`);
}

// The role servers of `services` in the desk's .mcp.json (claude) and .vscode/mcp.json (copilot). The three role names are ours (set, or deleted when unconfigured); every other server and key stays. Values are commands, paths and ${VAR} references.
export const roleServer = (c, role) => {
  const { writes: _w, ...r } = c.services[role]; // `writes` is a Claude permission, not a server key
  if (role !== 'comms') return r;
  if (r.backend === 'http') return { type: 'http', url: `${trimUrl(r.url)}/mcp?channel=${encodeURIComponent(r.channel)}`, oauth: { clientId: r.clientId ?? 'agent-desk', callbackPort: r.callbackPort ?? 8765 } };
  return { command: 'node', args: [slash(join(deskKit(c.home), 'addons', 'comms', 'mcp', 'server.mjs'))], env: {
    DESK_COMMS_ROOT: r.root, ...(r.channel ? { DESK_COMMS_CHANNEL: r.channel } : {}) } };
};
// VS Code reads only oauth.clientId; a remote entry is not stdio, so it skips the stdio default.
export const vscodeServer = (s) => s.type === 'http' ? { ...s, oauth: { clientId: s.oauth.clientId } }
  : JSON.parse(JSON.stringify({ type: 'stdio', ...s }).replace(/\$\{(?!env:)(\w+)\}/g, '${env:$1}'));
// The comms add-on's packages are installed (`desk comms doctor` also looks for each dependency: an interrupted install has this folder).
export const commsSdkInstalled = (commsDir) => existsSync(join(commsDir, 'node_modules', '@modelcontextprotocol', 'sdk'));
// The repo's .agent-desk/<name> as the base ref holds it (never the working tree; no fetch): null when it ships none (also no git repo),
// { ref, fault } when it is refused (by `faultOf`, which names a key, never a value), else { ref, raw }.
// shortcut: a file over spawnSync's 1 MB buffer reads as "no file"; upgrade if one ever gets near it.
function repoFile(repo, name, faultOf) {
  const ref = baseRef(repo);
  const r = spawnSync('git', ['-C', repo.path, 'show', `${ref}:.agent-desk/${name}`], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  let raw;
  try { raw = parseJson(r.stdout); } catch { return { ref, fault: 'is not valid JSON' }; }
  const fault = faultOf(raw);
  return fault ? { ref, fault } : { ref, raw };
}
// .agent-desk/comms.json: null, { ref, fault }, or { ref, url, channels, clientId }.
export function repoComms(repo) {
  const f = repoFile(repo, 'comms.json', repoCommsFault);
  return f?.raw ? { ref: f.ref, url: f.raw.url, channels: f.raw.channels, clientId: f.raw.clientId } : f;
}
// .agent-desk/checks.json: null, { ref, fault }, or { ref, keys } (only the keys it ships).
export const repoChecks = (repo) => {
  const f = repoFile(repo, 'checks.json', repoChecksFault);
  return f?.raw ? { ref: f.ref, keys: f.raw } : f;
};
// The shipped keys the loaded repo entry (defaults applied) holds differently, in CHECK_KEYS order; exact string equality.
export const checksDiff = (repo, file) => (file.keys ? CHECK_KEYS.filter((k) => k in file.keys && file.keys[k] !== repo[k]) : []);
// One line per differing key, or one fault line, per repo that ships the file (desk-sync "Repo checks lines"); never copies, never changes the exit code.
export const checksHints = (c) => gitRepos(c).flatMap((r) => {
  const f = repoChecks(r), id = clean(r.id);
  if (!f) return [];
  if (f.fault) return [`checks: ${id}'s .agent-desk/checks.json: ${f.fault}`];
  return checksDiff(r, f).map((k) => `checks: ${id}'s ${k} differs from .agent-desk/checks.json on ${clean(f.ref)}`);
});
const CHECKS_USAGE = 'usage: desk sync --checks [--repo <id>]';
// `desk sync --checks [--repo <id>]` (desk-sync "sync --checks copies the shipped keys"): sets each differing shipped key in desk.config.json, written
// as `desk comms adopt` writes it. A refused repo is skipped with exit 1; the others are still set.
export function adoptChecks(rest, c) {
  let id;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--repo' && rest[i + 1] !== undefined && id === undefined) id = rest[++i];
    else throw new Error(CHECKS_USAGE);
  }
  const repos = id ? [repoFor(c, id)] : gitRepos(c), path = join(c.home, 'desk.config.json'), raw = parseJson(readFileSync(path, 'utf8')), set = [];
  let ships = 0, refused = false;
  for (const repo of repos) {
    const f = repo.kind === 'git' && repoChecks(repo), name = clean(repo.id); // a plain folder ships none, even inside a git repo
    if (!f) continue;
    ships++;
    const keys = f.fault ? [] : checksDiff(repo, f);
    const why = f.fault ? `.agent-desk/checks.json: ${f.fault}` : keys.includes('wholeCheck') && f.keys.wholeCheck === 'batch' && !repo.gh ? `wholeCheck "batch" needs gh in the desk's entry` : '';
    if (why) { console.error(`checks: ${name}'s ${why}; not copied`); refused = true; continue; }
    const entry = raw.repos.find((r) => r.id === repo.id);
    for (const k of keys) { entry[k] = f.keys[k]; set.push(`checks: ${name}'s ${k} set from .agent-desk/checks.json on ${clean(f.ref)}`); }
  }
  if (refused) process.exitCode = 1;
  if (set.length) { writeJson(path, raw); for (const l of set) console.log(l); }
  else if (!ships) console.log(id ? `checks: ${clean(id)} ships no .agent-desk/checks.json` : 'checks: no repo ships .agent-desk/checks.json');
  else if (!refused) console.log('checks: desk.config.json already holds the shipped values; nothing written');
}
// One line per repo that ships the file (desk-sync "Repo comms lines"); never adopts, never changes the exit code.
export function commsHints(c) {
  const cur = c.services?.comms;
  return gitRepos(c).flatMap((r) => {
    const f = repoComms(r), id = clean(r.id);
    if (!f) return [];
    if (f.fault) return [`comms: ${id}'s .agent-desk/comms.json: ${f.fault}`];
    if (!cur) return [`comms: ${id} ships a team channel; run desk comms adopt --repo ${id}`];
    const same = cur.backend === 'http' && trimUrl(cur.url) === trimUrl(f.url) && f.channels.includes(cur.channel) && (cur.clientId ?? 'agent-desk') === (f.clientId ?? 'agent-desk');
    return same ? [] : [`comms: desk.config.json differs from ${id}'s .agent-desk/comms.json`];
  });
}
// One line when a service has `writes: "allow"` and a configured harness gets no per-tool approval from the desk (desk-sync "Writes key and Copilot").
function writesHints(c) {
  const roles = Object.keys(c.services ?? {}).filter((r) => c.services[r].writes === 'allow');
  const without = c.harnesses.filter((h) => !HARNESS[h].toolApproval).map((h) => HARNESS[h].name);
  return roles.length && without.length ? [`writes  ${roles.join(', ')}: "allow" does not reach ${without.join(', ')}, which gets no per-tool approval from the desk`] : [];
}
function writeMcp(c) {
  if (!c.services) return; // no services: hand-written servers named tracker/wiki/comms stay theirs; `services: {}` removes ours
  const targets = [[c.harnesses.includes('claude'), '.mcp.json', 'mcpServers', (s) => s], [c.harnesses.includes('copilot'), join('.vscode', 'mcp.json'), 'servers', vscodeServer]];
  const commsFile = join(deskKit(c.home), 'addons', 'comms', 'mcp', 'server.mjs'), noComms = c.services.comms?.backend === 'folder' && !existsSync(commsFile);
  if (noComms) console.error(`warn ${commsFile} is missing: the comms add-on is not in this kit; no comms server written`);
  const commsDir = dirname(dirname(commsFile));
  if (c.services.comms?.backend === 'folder' && !noComms && !commsSdkInstalled(commsDir)) {
    // shell on Windows: npm is a .cmd shim there.
    const r = spawnSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: commsDir, stdio: ['ignore', 2, 2], shell: process.platform === 'win32' });
    if (r.status !== 0) console.error(`warn npm ci failed in ${commsDir}: the comms server cannot start until it succeeds; run \`npm ci --omit=dev --no-audit --no-fund\` there`);
  }
  for (const [on, rel, key, form] of targets) {
    const file = join(c.home, rel), cur = readJson(file);
    if (!cur) continue; // not plain JSON: warned by readJson, left alone
    const servers = { ...cur[key] };
    // A harness that is off or a role that is gone still loses the role server sync wrote.
    for (const role of Object.keys(ROLES)) { delete servers[role]; if (on && c.services[role] && !(noComms && role === 'comms')) servers[role] = form(roleServer(c, role)); }
    const next = { ...cur, [key]: servers };
    if (!Object.keys(servers).length && !(key in cur)) continue; // no role: create nothing
    if (JSON.stringify(next) !== JSON.stringify(cur)) { writeJson(file, next); console.log(`mcp     ${file}`); }
  }
}

// `desk` (sh) in the desk folder: the desk's kit from any folder, no global install, and not `npx desk` (outside the desk that resolves the registry's `desk` package). Gitignored: absolute paths.
// A `desk` that is not ours (no marker, or a folder) is left alone with a warning.
const SHIM_MARK = 'written by desk sync';
const sq = (s) => s.replace(/'/g, "'\\''"); // inside sh '...'
const isOurs = (f) => { try { return readFileSync(f, 'utf8').includes(SHIM_MARK); } catch { return false; } }; // EISDIR: a folder of that name
export function writeShim(home) {
  const kit = join(deskKit(home), 'bin', 'desk.mjs');
  const f = join(home, 'desk');
  if (existsSync(f) && !isOurs(f)) { console.error(`warn ${f} exists and is not the desk shim; not rewritten, rename it and re-run`); process.exitCode = 1; return []; }
  // DESK_SHELL_PID: the shell that ran the shim (its Windows pid under MSYS, where node's parent is an sh stub that outlives it); a queued check stops once it is gone (lib/slots.mjs).
  writeFileSync(f, `#!/bin/sh\n# ${SHIM_MARK}\nDESK_SHELL_PID=; { read -r DESK_SHELL_PID < "/proc/$PPID/winpid"; } 2>/dev/null\nDESK_SHELL_PID="\${DESK_SHELL_PID:-$PPID}" DESK_HOME='${sq(slash(home))}' exec node '${sq(slash(kit))}' "$@"\n`, { mode: 0o755 });
  return [f];
}

// kitVersion in desk.config.json is the kit the desk's files were last written with.
function recordKitVersion(c) {
  const file = join(c.home, 'desk.config.json'), raw = parseJson(readFileSync(file, 'utf8')), v = kitVersion(deskKit(c.home));
  if (raw.kitVersion === v) return;
  writeJson(file, { ...raw, kitVersion: v });
  console.log(`kitVersion ${raw.kitVersion ?? 'unset'} -> ${v} in ${file}`);
}

export const workspaceFile = (c) => join(c.home, `${basename(c.home)}.code-workspace`);
function workspaceJson(c) {
  return {
    folders: [{ name: 'desk', path: slash(c.home) },
      ...c.repos.map((r) => ({ name: r.id, path: slash(r.path) })),
      ...ownTrees(c).map((w) => ({ name: `wt ${w.slug} (${w.repo.id})`, path: slash(w.dir) }))],
    settings: {},
  };
}
// The kit's plumbing in the desk folder, hidden in VS Code (desk folder only: a workspace-level files.exclude would also hide package.json in the repos).
const HIDDEN = ['desk', 'node_modules', 'package.json', 'package-lock.json', '.github', '.claude', '.gitignore', '*.code-workspace'];
// Adds missing keys only: whatever the user set, `false` included, wins.
function hidePlumbing(c) {
  const file = join(c.home, '.vscode', 'settings.json'), s = readJson(file);
  if (!s) return; // settings.json is JSONC: warned by readJson, left alone, not a failure
  const ex = { ...s['files.exclude'] };
  const add = HIDDEN.filter((k) => !(k in ex));
  if (!add.length) return;
  for (const k of add) ex[k] = true;
  writeJson(file, { ...s, 'files.exclude': ex });
}
// Keeps the user's settings/extensions blocks; the folder list is ours.
export function workspace() { return writeWorkspace(config()); }
function writeWorkspace(c) {
  const file = workspaceFile(c);
  hidePlumbing(c);
  const existing = readJson(file);
  if (!existing) { process.exitCode = 1; return; }
  const ws = workspaceJson(c);
  writeJson(file, { ...ws, ...existing, folders: ws.folders });
  console.log(`wrote ${file}`);
}
