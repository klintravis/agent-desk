// Registers the harnesses ticked in agentDesk.harnesses, each once per version: the Claude plugin from the
// bundled kit (per user) and the Copilot files in the open desk (per workspace). No VS Code here: npm test loads it.
import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MARKET = 'agent-desk', PLUGIN = 'agent-desk@agent-desk';
const NOT_FOUND = 'claude was not found on PATH: install Claude Code (on Windows the native claude.exe; an npm claude.cmd cannot be run from here), then run Agent Desk: Register Harnesses.';

// An argv array, never a command line: on Windows this finds claude.exe only, not an npm claude.cmd.
export const claudeCli = (args) => new Promise((ok, fail) => execFile('claude', args, { windowsHide: true, timeout: 120e3, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  (err, stdout, stderr) => (err ? fail(Object.assign(err, { message: (stderr || err.message).trim() })) : ok(stdout))));

// The CLI prints the path with backslashes whatever it was given, and a drive letter's case varies.
const norm = (p) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
const same = (a, b) => !!a && !!b && norm(a) === norm(b);
// shortcut: major.minor.patch only, a prerelease tag is ignored; upgrade if the extension ships prereleases.
const newer = (a, b) => { const [x, y] = [a, b].map((v) => String(v).split('.').map((n) => parseInt(n, 10) || 0)); const i = [0, 1, 2].find((k) => x[k] !== y[k]); return i !== undefined && (x[i] ?? 0) > (y[i] ?? 0); };
const noUserinfo = (s) => String(s).replace(/(\/\/)[^/@\s]*@/, '$1');

export async function registerClaude({ kitDir, prev, run = claudeCli }) {
  const market = JSON.parse(await run(['plugin', 'marketplace', 'list', '--json'])).find((m) => m.name === MARKET);
  if (market && same(market.path, kitDir)) await run(['plugin', 'marketplace', 'update', MARKET]);
  // `add` of another path repoints the marketplace and keeps the install; `remove` would uninstall it and delete its data.
  else if (!market || same(market.path, prev?.path)) await run(['plugin', 'marketplace', 'add', kitDir]);
  else throw new Error(`an agent-desk marketplace from ${noUserinfo(market.repo ?? market.url ?? market.path ?? market.source)} is already added; not replaced.`);
  const installed = JSON.parse(await run(['plugin', 'list', '--json'])).some((p) => p.id === PLUGIN && p.scope === 'user');
  await run(['plugin', installed ? 'update' : 'install', PLUGIN, '--scope', 'user']);
}

// desk sync's own writer, from the bundled kit; it copies from the desk's pinned kit when it has one.
export async function registerCopilot({ desk, kitDir }) {
  const { syncCopilot } = await import(pathToFileURL(join(kitDir, 'lib', 'sync.mjs')).href);
  let cfg, warning;
  try {
    const { loadConfig } = await import(pathToFileURL(join(kitDir, 'lib', 'config.mjs')).href);
    cfg = { copilotModels: loadConfig(desk, { strict: false }).copilotModels };
  } catch (e) { warning = e.message; }
  const { warnings } = syncCopilot({ home: desk, ...cfg });
  return warning ? [...warnings, warning] : warnings;
}

// global and workspace are VS Code Mementos. A failure records nothing, so the next call tries again.
export async function registerAll({ version, harnesses, kitDir, desk, global, workspace, run = claudeCli, force = false }) {
  const jobs = {
    claude: { store: global, want: { version, path: kitDir }, go: () => registerClaude({ kitDir, prev: global.get('agentDesk.claude'), run }).then(() => []) },
    copilot: { store: workspace, want: desk && { version, desk }, go: () => registerCopilot({ desk, kitDir }) },
  };
  const ran = [], warnings = [];
  for (const [name, { store, want, go }] of Object.entries(jobs)) {
    const key = `agentDesk.${name}`;
    const rec = store.get(key);
    // unticked: uninstall nothing; claude keeps its path, the proof the marketplace is ours when it is ticked again
    if (!harnesses.includes(name)) { await store.update(key, name === 'claude' && rec?.path ? { path: rec.path } : undefined); continue; }
    // a window on an older version must not repoint what a newer one registered
    if (!want || (!force && (JSON.stringify(rec) === JSON.stringify(want) || (rec?.version && newer(rec.version, version))))) continue;
    try {
      warnings.push(...await go());
      await store.update(key, want);
      ran.push(name);
    } catch (e) {
      warnings.push(name === 'claude' && (e.code === 'ENOENT' || e.code === 'EINVAL') ? NOT_FOUND : `${name}: ${e.message}`);
    }
  }
  return { ran, warnings };
}
