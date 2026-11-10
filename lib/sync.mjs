// `desk sync`: one source (the kit's skills/ and agents/, the desk's agent-rules.md and AGENTS.md)
// written in each harness's form. `desk workspace`: the VS Code .code-workspace (desk, repos, worktrees).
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
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, readdirSync, cpSync, rmSync, rmdirSync, renameSync, realpathSync, statSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, dirname, basename, resolve, sep } from 'node:path';
import { ROLES, WRITE_TOOLS } from './adapter.mjs';
import { parseJson, config, worktreeList, gitRepos, prOf, deskKit, kitVersion, userSettingsPath, readUserSettings, resolveSettings, orchestrateTable, checkValue, CACHE_KEYS, ORDER, LEADS_RULE, KIT_LEADS, KIT_MERGE_WIP } from './config.mjs';

const slash = (p) => p.replace(/\\/g, '/');
// Temp file then rename: a kill mid-write leaves the old file, not a truncated one (settings.local.json is gitignored).
// An existing file is written through its real path (a symlink stays one) and keeps its mode.
// When that fails (Windows refuses a rename onto a file another process holds open) a plain write still saves it.
export const writeJson = (file, obj) => writeText(file, JSON.stringify(obj, null, 2) + '\n');
const writeText = (file, text) => {
  mkdirSync(dirname(file), { recursive: true });
  const target = existsSync(file) ? realpathSync(file) : file, tmp = `${target}.${process.pid}.tmp`;
  // A failed temp write (disk full) throws: a plain write would truncate the real file and could fail too.
  try { writeFileSync(tmp, text, existsSync(target) ? { mode: statSync(target).mode } : undefined); }
  catch (e) { rmSync(tmp, { force: true }); throw e; }
  try { renameSync(tmp, target); }
  catch { rmSync(tmp, { force: true }); writeFileSync(target, text); }
};
// A file we merge into but cannot parse (JSONC comments, a typo) is left alone: rewriting it would lose the user's content.
const readJson = (file) => { try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}; } catch (e) { console.error(`warn ${file} is not plain JSON (${e.message}); not rewritten, fix or delete it and re-run`); return null; } };
const union = (...lists) => [...new Set(lists.flatMap((l) => l ?? []))];

// ---- Claude ----
const CONTEXT = 'subagent-context.mjs';
// Shell-neutral on purpose: Copilot runs `command` under bash and PowerShell alike. The desk and the
// checkout ride along: Copilot may not apply `env`, and only the checkout holding the session answers.
const contextHook = (c, dir, event) => [{ hooks: [{ type: 'command', command: `node "${slash(join(deskKit(c.home), 'scripts', CONTEXT))}" ${event} "${slash(c.home)}" "${slash(dir)}"`, timeout: 15 }] }];
// The GitHub MCP server is denied everywhere: CI and PR reads go through the budget-guarded `desk status --json`.
const DENIED_MCP = [{ serverName: 'github' }, { serverUrl: 'https://api.githubcopilot.com/mcp*' }];
const unionJson = (...lists) => [...new Map(lists.flatMap((l) => l ?? []).map((e) => [JSON.stringify(e), e])).values()];
const PERMS = ['allow', 'deny', 'ask', 'additionalDirectories'];

// A session opened in a checkout never reads the desk's own .claude/settings.json, so `carry` copies it
// there: its permissions, env, hooks and every other key (autoMode, enabledPlugins, cache TTLs, ...).
// Its hook commands run in the checkout: give them absolute paths, not $CLAUDE_PROJECT_DIR.
// null when it is not plain JSON: the caller must then write nothing (carrying {} would strip the guards).
const deskShared = (c) => readJson(join(c.home, '.claude', 'settings.json'));
const commands = (groups) => (groups ?? []).flatMap((g) => (g.hooks ?? []).map((h) => String(h.command ?? '')));
const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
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
  // A role's reads are allowed, its writes only ask; a write the config or the desk's settings allowed leaves `allow`.
  const claude = (c.harnesses ?? ['claude']).includes('claude'); // no record is written otherwise, so nothing added here would ever leave
  const tools = (claude && c.roles ? Object.keys(c.roles) : []).flatMap((r) => [...ROLES[r], ...WRITE_TOOLS.filter((t) => t.startsWith(`${r}_`) && !ROLES[r].includes(t))].map((t) => [`mcp__${r}__${t}`, WRITE_TOOLS.includes(t)]));
  if (tools.length) {
    const writes = tools.filter(([, w]) => w).map(([n]) => n);
    permissions.allow = union(permissions.allow, tools.filter(([, w]) => !w).map(([n]) => n)).filter((x) => !writes.includes(x));
    permissions.ask = union(permissions.ask, writes);
  }
  const enabledPlugins = claude && c.profile ? profilePlugins(c.profile, keys.enabledPlugins) : keys.enabledPlugins;
  const hooks = { ...dh };
  for (const e of ['SessionStart', 'SubagentStart']) hooks[e] = [...(dh[e] ?? []), ...contextHook(c, dir, e)];
  const deniedMcpServers = unionJson(keys.deniedMcpServers, DENIED_MCP);
  return { ...keys, ...(enabledPlugins ? { enabledPlugins } : {}), deniedMcpServers, ...(c.outputStyle ? { outputStyle: c.outputStyle } : {}), env: { ...de, DESK_HOME: c.home }, permissions, hooks };
}

// Keeps what the user added locally: other keys, other env vars, their permission entries (allow, deny,
// ask and directories are unions) and their own hooks; our hooks replace older copies of themselves.
// `prev` is what the desk wrote last time (permission entries, hook commands, the shape of the carried keys,
// env vars and other permission keys): what it wrote then and no longer writes goes.
export function mergeSettings(existing, ours, prev = {}) {
  const was = plain(prev?.carried) ? prev.carried : {};
  const gone = new Set(Array.isArray(prev?.hooks) ? prev.hooks : []), hooks = {};
  for (const event of new Set([...Object.keys(existing.hooks ?? {}), ...Object.keys(ours.hooks)])) {
    const mine = new Set(commands(ours.hooks[event]));
    // Only our hooks leave a group: a user hook sharing it (a formatter) stays.
    const theirs = (existing.hooks?.[event] ?? []).map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => {
      const cmd = String(h.command ?? '');
      return !cmd.includes(CONTEXT) && !mine.has(cmd) && !gone.has(cmd);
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
export function syncCheckout(c, dir) {
  if (!c.harnesses.includes('claude') && dir !== c.home) return null;
  const file = join(dir, '.claude', 'settings.local.json');
  const existing = readJson(file);
  if (!existing) return null;
  const desk = dir === c.home;
  if (!desk && deskShared(c) === null) return null; // its warning is printed; the checkout keeps its guards
  if (existsSync(join(dir, '.git'))) excludeLocal(dir); // a desk nested in someone's repo must not edit that repo's exclude
  // The desk carries nothing into itself; its own record lists only what sync wrote there (outputStyle).
  const rec = synced(c), cache = userCache(c, dir, file);
  const prev = desk ? { ...rec, hooks: [], carried: rec.desk ?? {}, deniedMcpServers: rec.desk?.deniedMcpServers } : rec;
  // A skipped file never got the user's keys: a name the record lists there is git's (committed), not ours to drop.
  const was = cache ? { ...prev, carried: { ...prev.carried, keys: { ...rec.user, ...prev.carried?.keys } } } : prev;
  writeJson(file, mergeSettings(existing, { ...claudeSettings(c, dir), ...cache }, was));
  return file;
}

// The user's cache keys, only where git can never pick the file up, else null: check-ignore also says no for a
// tracked file; 128 is a folder outside git. They are Claude Code's keys, so a Copilot-only desk gets none (T-87).
function userCache(c, dir, file, warn = (m) => console.error(`warn ${m}`)) {
  const { cache } = readUserSettings(userSettingsPath()), claude = c.harnesses.includes('claude');
  const { status } = spawnSync('git', ['-C', dir, 'check-ignore', '-q', '.claude/settings.local.json'], { stdio: 'ignore' });
  if (status === 0 || status === 128) return claude ? cache : {};
  if (claude && Object.keys(cache).length) warn(`${file}: not ignored by git, your cache settings were not written to it`);
  return null;
}

// An untracked settings file makes the checkout dirty, and `wt finish`/`merge` refuse a dirty one:
// ignore it in the clone's own info/exclude (shared by its worktrees), never in the repo's .gitignore.
function excludeLocal(dir) {
  const lines = ['.claude/settings.local.json', '.claude/settings.local.json.*.tmp']; // the file, and writeJson's temp file
  try {
    const common = execFileSync('git', ['-C', dir, 'rev-parse', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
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
// custom-agent-file-reference). `model` is dropped: Claude aliases (sonnet, opus) are not Copilot model
// ids; the picker's model applies. Tools map to Copilot's built-in aliases; unknown names are dropped.
const TOOLS = { Read: 'read', Grep: 'search', Glob: 'search', Bash: 'execute', Edit: 'edit', Write: 'edit', WebFetch: 'web', WebSearch: 'web', Agent: 'agent', Skill: 'read' };
export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const l of m[1].split(/\r?\n/)) { const kv = /^([\w-]+):\s*(.*)$/.exec(l); if (kv) meta[kv[1]] = kv[2].trim(); }
  return { meta, body: text.slice(m[0].length) };
}
const q = (s) => JSON.stringify(s); // a JSON string is a valid YAML scalar
export function copilotAgent(text) {
  const { meta, body } = parseFrontmatter(text);
  const tools = meta.tools ? [...new Set(meta.tools.split(',').map((t) => TOOLS[t.trim()]).filter(Boolean))] : null;
  return ['---', `name: ${q(meta.name)}`, `description: ${q(meta.description ?? '')}`,
    ...(tools ? [`tools: [${tools.map(q).join(', ')}]`] : []),
    ...(meta.effort ? [`reasoning-effort: ${q(meta.effort)}`] : []),
    '---', '', body.trimStart()].join('\n');
}

// .github/agent-desk-manifest.json: { files: { <desk-relative path>: <sha256> } } of every copy sync wrote.
// Pruning removes only what the previous manifest lists, unchanged since (CRLF -> LF done on the bytes, so
// git's autocrlf is no edit). It is committed, so it is untrusted: managed() limits what it can name.
const MANIFEST = 'agent-desk-manifest.json';
const fileHash = (p) => createHash('sha256').update(Buffer.from(readFileSync(p).toString('latin1').replace(/\r\n/g, '\n'), 'latin1')).digest('hex');
const managed = (rel) => /^\.github\/(skills\/[^/\\]+\/[^\\]+|agents\/[^/\\]+\.agent\.md)$/.test(rel) && !rel.split('/').some((s) => s === '..' || s === '.');
function readManifest(gh, warnings) {
  const file = join(gh, MANIFEST);
  if (!existsSync(file)) return null;
  try {
    const { files } = JSON.parse(readFileSync(file, 'utf8'));
    if (files && typeof files === 'object' && !Array.isArray(files)) return files;
  } catch { /* reported below */ }
  warnings.push(`.github/${MANIFEST} is not a valid manifest; nothing pruned, a new one is written`);
  return null;
}

// A desk skill or agent with a kit name is replaced by the kit's on every sync: name your own differently.
// A copy the kit stopped shipping goes too, but only if the manifest listed it and it is unedited.
export function syncCopilot(c) {
  const kit = deskKit(c.home), gh = join(c.home, '.github'), wrote = [], removed = [], warnings = [], files = {};
  const old = readManifest(gh, warnings), rel = (p) => slash(p).slice(slash(c.home).length + 1);
  for (const name of readdirSync(join(kit, 'skills'))) {
    const to = join(gh, 'skills', name);
    rmSync(to, { recursive: true, force: true }); // a file dropped from the kit goes from the copy too
    cpSync(join(kit, 'skills', name), to, { recursive: true });
    wrote.push(join(to, 'SKILL.md'));
    for (const f of readdirSync(to, { recursive: true })) if (statSync(join(to, f)).isFile()) files[rel(join(to, f))] = fileHash(join(to, f));
  }
  mkdirSync(join(gh, 'agents'), { recursive: true });
  for (const f of readdirSync(join(kit, 'agents')).filter((f) => f.endsWith('.md'))) {
    const to = join(gh, 'agents', f.replace(/\.md$/, '.agent.md'));
    writeFileSync(to, copilotAgent(readFileSync(join(kit, 'agents', f), 'utf8')));
    wrote.push(to);
    files[rel(to)] = fileHash(to);
  }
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

export function sync(argv = []) {
  const c = config();
  const claude = c.harnesses.includes('claude'), copilot = c.harnesses.includes('copilot');
  const user = readUserSettings(userSettingsPath());
  for (const w of user.warnings) console.error(`warn ${w}`);
  const targets = claude ? [...new Set([c.home, ...(argv.length ? argv.map((a) => resolve(a)) : checkouts(c))])] : copilot ? [c.home] : [];
  for (const t of targets) {
    if (t !== c.home && !existsSync(join(t, '.git'))) { console.error(`skip ${t}: not a git checkout`); process.exitCode = 1; continue; }
    const f = syncCheckout(c, t);
    if (f) console.log(`claude  ${f}`); else process.exitCode = 1;
  }
  if (copilot) {
    const { wrote, removed, warnings } = syncCopilot(c);
    for (const f of wrote) console.log(`copilot ${f}`);
    for (const r of removed) console.log(`copilot removed ${r}`);
    for (const w of warnings) console.error(`warn ${w}`);
  }
  writeMcp(c);
  if (claude) for (const r of c.repos.filter((x) => x.merge === 'review')) console.log(`merge   ${r.id}: review; edits to desk.config.json denied for Claude; protect ${r.defaultBranch} on the server`);
  writeShim(c.home);
  // Only a full sync that reached every checkout may move the records: a skipped one still holds the old entries.
  if (!process.exitCode && !argv.length) recordKitVersion(c);
  if (!process.exitCode && claude && !argv.length) {
    const { env, permissions, hooks, ...keys } = claudeSettings(c, c.home, true);
    const other = Object.fromEntries(Object.entries(permissions).filter(([k]) => !PERMS.includes(k)));
    writeJson(syncedFile(c), { ...Object.fromEntries(PERMS.map((k) => [k, permissions[k] ?? []])),
      hooks: Object.values(hooks).flatMap(commands).filter((x) => !x.includes(CONTEXT)),
      carried: { keys: shape(keys), env: shape(env), permissions: shape(other) },
      deniedMcpServers: keys.deniedMcpServers,
      desk: { keys: { ...(c.outputStyle ? { outputStyle: true } : {}), ...(c.profile ? { enabledPlugins: shape(profilePlugins(c.profile)) } : {}) }, deniedMcpServers: DENIED_MCP }, // what sync itself writes into the desk
      user: shape(user.cache) }); // shape: names, never the user's values
  }
  if (existsSync(workspaceFile(c))) workspace(); // hides the plumbing too
  else hidePlumbing(c);
}

// The role servers of `roles` in the desk's .mcp.json (claude) and .vscode/mcp.json (copilot). The three role names
// are ours (set, or deleted when unconfigured); every other server and key stays. Values are commands, paths and ${VAR} references.
const roleServer = (c, role) => {
  const r = c.roles[role];
  if (role !== 'comms') return r;
  const http = r.backend === 'http';
  return { command: 'node', args: [slash(join(deskKit(c.home), 'addons', 'comms', 'mcp', 'server.mjs'))], env: {
    DESK_COMMS_BACKEND: r.backend, ...(http ? { DESK_COMMS_URL: r.url, DESK_TEAM_TOKEN: '${DESK_TEAM_TOKEN}' } : { DESK_COMMS_ROOT: r.root }),
    ...(r.board ? { DESK_COMMS_DESK: r.board } : {}) } };
};
const vscodeServer = (s) => JSON.parse(JSON.stringify({ type: 'stdio', ...s }).replace(/\$\{(?!env:)(\w+)\}/g, '${env:$1}'));
function writeMcp(c) {
  if (!c.roles) return; // no roles: hand-written servers named tracker/wiki/comms stay theirs; `roles: {}` removes ours
  const targets = [[c.harnesses.includes('claude'), '.mcp.json', 'mcpServers', (s) => s], [c.harnesses.includes('copilot'), join('.vscode', 'mcp.json'), 'servers', vscodeServer]];
  const commsFile = join(deskKit(c.home), 'addons', 'comms', 'mcp', 'server.mjs'), noComms = c.roles.comms && !existsSync(commsFile);
  if (noComms) console.error(`warn ${commsFile} is missing: the comms add-on is not in this kit; no comms server written`);
  for (const [on, rel, key, form] of targets) {
    const file = join(c.home, rel), cur = readJson(file);
    if (!cur) continue; // not plain JSON: warned by readJson, left alone
    const servers = { ...cur[key] };
    // A harness that is off or a role that is gone still loses the role server sync wrote.
    for (const role of Object.keys(ROLES)) { delete servers[role]; if (on && c.roles[role] && !(noComms && role === 'comms')) servers[role] = form(roleServer(c, role)); }
    const next = { ...cur, [key]: servers };
    if (!Object.keys(servers).length && !(key in cur)) continue; // no role: create nothing
    if (JSON.stringify(next) !== JSON.stringify(cur)) { writeJson(file, next); console.log(`mcp     ${file}`); }
  }
}

// Every key `desk settings set` accepts: where it lives in a settings file and the rule its value must pass (the reader's own).
const settingKeys = (ids) => ({
  ...Object.fromEntries(ids.flatMap((id) => Object.keys(ORDER).map((dim) => [`${id}.${dim}`, { path: ['tasks', id, dim], rule: ORDER[dim] }]))),
  leads: { path: ['leads'], rule: LEADS_RULE }, mergeWip: { path: ['mergeWip'], rule: LEADS_RULE },
  ...Object.fromEntries(Object.entries(CACHE_KEYS).map(([k, rule]) => [k, { path: ['cache', k], rule, cache: true }])),
});
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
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
    if (!isObj(obj)) throw new Error(`${file}: top level must be an object; not changed`);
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
  const { rule, cache } = keys[name];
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
        else if (!isObj(o[p])) throw new Error(`${file}: "${p}" must be an object; not changed`);
        o = o[p];
      }
      o[leaf] = value;
      return true;
    });
    console.log(`set ${name} = ${JSON.stringify(value)} in ${file}`);
  } else {
    const removed = editJsonFile(file, (obj) => {
      const chain = [obj];
      for (const p of parents) { const n = chain.at(-1)[p]; if (!isObj(n)) return false; chain.push(n); }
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
  return Object.fromEntries(Object.entries(settingKeys(Object.keys(s.tasks))).map(([name, { path, rule, cache: isCache }]) => {
    const id = path[1], t = s.tasks[id], r = isCache ? cache[path[1]] : t ? { value: t[path[2]], source: t.source[path[2]] } : s[name];
    const ok = (v) => (v !== undefined && !checkValue(rule, v) ? v : null);
    const entry = { value: r.value, source: SOURCE[r.source] ?? r.source, allowed: rule,
      kit: t ? kit[id][path[2]] : { leads: KIT_LEADS, mergeWip: KIT_MERGE_WIP }[name] ?? null,
      team: ok(isCache ? desk[name] : at(c, path)), personal: ok(at(u, path)) };
    if (t) entry.floor = c.floor?.[id]?.[path[2]] ?? null;
    return [name, entry];
  }));
}

// `desk settings [--json]`: what the layers resolve to and where each value came from. Writes nothing.
// `desk settings set|reset ...` changes one value in one layer (changeSetting).
export function settings(argv = []) {
  const word = argv.find((a) => !a.startsWith('--'));
  if (word === 'set' || word === 'reset') return changeSetting(config(), argv);
  if (word !== undefined) throw new Error('usage: desk settings [--json] | set <key> <value> [--team] | reset <key> [--team]');
  const c = config(), s = resolveSettings(c), desk = deskShared(c) ?? {}, local = readJson(join(c.home, '.claude', 'settings.local.json')) ?? {};
  const cache = Object.fromEntries(Object.keys(CACHE_KEYS).map((k) => [k, k in s.cache ? { value: s.cache[k], source: 'user' } : k in desk ? { value: desk[k], source: 'desk' } : { value: null, source: 'unset' }]));
  const warnings = [...s.warnings];
  if (process.env.CLAUDE_CODE_PROMPT_CACHE_TTL) warnings.push('CLAUDE_CODE_PROMPT_CACHE_TTL is set: it takes precedence over promptCacheTtl');
  if (process.env.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL) warnings.push('CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL is set: it takes precedence over subagentPromptCacheTtl');
  const file = join(c.home, '.claude', 'settings.local.json'), want = userCache(c, c.home, file, (m) => warnings.push(m)) ?? {}; // only what sync would write there
  for (const k of Object.keys(want)) if (local[k] !== want[k]) warnings.push(`cache.${k} is not applied yet: run desk sync`);
  if (c.harnesses.includes('copilot')) warnings.push('model and effort are advisory on Copilot: it may ignore them');
  if (argv.includes('--json')) { console.log(JSON.stringify({ userFile: s.userFile, active: s.active, tasks: s.tasks, cache, keys: settingKeysJson(c, s, cache, desk), leads: s.leads, mergeWip: s.mergeWip, profile: c.profile ?? null, addons: c.addons ?? [], roles: Object.keys(c.roles ?? {}), warnings })); return; }
  for (const w of warnings) console.error(`warn ${w}`);
  console.log(`user file: ${s.userFile}${s.active ? '' : ' (no values active)'}`);
  for (const t of Object.values(s.tasks)) console.log(`${t.task}: ${t.agent} ${t.model}/${t.effort} (model ${t.source.model}, effort ${t.source.effort}; shared ${t.shared.model}/${t.shared.effort})`);
  console.log(`leads: ${s.leads.value} (${s.leads.source})`);
  console.log(`mergeWip: ${s.mergeWip.value} (${s.mergeWip.source})`);
  for (const [k, v] of Object.entries(cache)) console.log(`${k}: ${v.value ?? 'unset'} (${v.source})`);
  console.log(`profile: ${c.profile ?? 'unset'}\naddons: ${c.addons?.join(', ') || 'none'}\nroles: ${Object.keys(c.roles ?? {}).join(', ') || 'none'}`);
  console.log('These apply through the orchestrate skill; an agent started outside it uses its own frontmatter or its caller\'s values.');
}

// `desk` (sh) in the desk folder: the desk's kit from any folder, no global install, and
// not `npx desk` (outside the desk that resolves the registry's `desk` package). Gitignored: absolute paths.
// A `desk` that is not ours (no marker, or a folder) is left alone with a warning.
const SHIM_MARK = 'written by desk sync';
const sq = (s) => s.replace(/'/g, "'\\''"); // inside sh '...'
const isOurs = (f) => { try { return readFileSync(f, 'utf8').includes(SHIM_MARK); } catch { return false; } }; // EISDIR: a folder of that name
export function writeShim(home) {
  const kit = join(deskKit(home), 'bin', 'desk.mjs');
  const f = join(home, 'desk');
  if (existsSync(f) && !isOurs(f)) { console.error(`warn ${f} exists and is not the desk shim; not rewritten, rename it and re-run`); process.exitCode = 1; return []; }
  writeFileSync(f, `#!/bin/sh\n# ${SHIM_MARK}\nDESK_HOME='${sq(slash(home))}' exec node '${sq(slash(kit))}' "$@"\n`, { mode: 0o755 });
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
// The kit's plumbing in the desk folder, hidden in VS Code (desk folder only: a workspace-level
// files.exclude would also hide package.json in the repos).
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
export function workspace() {
  const c = config(), file = workspaceFile(c);
  hidePlumbing(c);
  const existing = readJson(file);
  if (!existing) { process.exitCode = 1; return; }
  const ws = workspaceJson(c);
  writeJson(file, { ...ws, ...existing, folders: ws.folders });
  console.log(`wrote ${file}`);
}
