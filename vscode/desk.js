// Everything of the extension that is not VS Code glue: `npm test` loads this without VS Code.
// The desk's own CLI decides; this runs it and reads what it prints.
const { execFile } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

const STATUS_VERSION = 2;
// The desk's own pin wins, so the CLI matches what the desk runs; else the kit bundled in the extension. `bundled` is a parameter so tests ignore a local vscode/kit.
const BUNDLED = join(__dirname, 'kit');
// The probe is lib/config.mjs deskKit's: package.json.
const kitDir = (desk, bundled = BUNDLED) => {
  const pinned = join(desk, 'node_modules', 'agent-desk');
  return existsSync(join(pinned, 'package.json')) ? pinned : bundled;
};

// The first root: the generated .code-workspace lists the desk first, and VS Code needs it as a root anyway.
const findDesk = (folders) => folders.find((f) => existsSync(join(f, 'desk.config.json'))) ?? null;

// No shell: a ruling is the owner's text and must stay one argv element.
function run(desk, args, bundled, timeout = 45e3) {
  const bin = join(kitDir(desk, bundled), 'bin', 'desk.mjs');
  if (!existsSync(bin)) return Promise.reject(new Error(`${bin} is missing: run npm install in the desk folder or reinstall the extension.`));
  // `desk` reads this id as the author: a press here is the owner's, even in a VS Code started from a Claude session.
  const { CLAUDE_CODE_SESSION_ID, ...env } = process.env;
  const options = { cwd: desk, env: { ...env, DESK_HOME: desk }, timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: 'utf8' };
  return new Promise((resolve, reject) => execFile('node', [bin, ...args], options, (err, stdout, stderr) => {
    if (!err) return resolve(stdout);
    reject(new Error(err.code === 'ENOENT' ? 'node is not on PATH: the desk CLI needs Node 20 or newer.' : (stderr || err.message).trim()));
  }));
}

function parseStatus(stdout) {
  const s = JSON.parse(stdout);
  if (s.v !== STATUS_VERSION) throw new Error(`The desk's agent-desk prints status v${s.v}, this extension reads v${STATUS_VERSION}: update whichever is older.`);
  if (s.branches?.some((b) => !b.state)) throw new Error('The desk\'s agent-desk prints branches without a state, this extension needs it: update whichever is older.');
  if (!s.todos) throw new Error('The desk\'s agent-desk prints status without todos, this extension needs it: update whichever is older.');
  return s;
}

const githubUrl = (u) => typeof u === 'string' && u.startsWith('https://github.com/'); // the trust boundary: the only check that gates opening a URL (hooks/viewmodel.mjs has its own, for showing the button); do not dedupe

// ---- The webview: its page and the one place its messages are trusted ----
const nonce = () => randomBytes(16).toString('base64');

// Holds no desk text: the model reaches the page by postMessage and the client sets it with textContent.
const page = ({ nonce: n, cspSource, scriptUri, styleUri }) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${n}'; style-src ${cspSource} 'nonce-${n}'">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${styleUri}" nonce="${n}">
</head>
<body>
<script nonce="${n}" src="${scriptUri}"></script>
</body>
</html>`;

const MAX = { id: 32, slug: 256, ruling: 2000, row: 40, rows: 500 };
const str = (v, max) => typeof v === 'string' && v.length <= max;
let recording = false;

// The webview is untrusted: only these five shapes act, and every id, slug and URL comes from the host's own status.
// Returns null (not one of the five messages), { did: 'refresh' | 'agentsOpen' | 'recorded' | 'opened' | 'copied' } or { error } for the view to show: a decide, openPr or copySlug always answers, so the view unlocks.
async function onMessage(msg, { status, desk, openExternal, clipboard }) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null;
  switch (msg.type) {
    case 'refresh':
      return { did: 'refresh' };
    case 'agentsOpen':
      return typeof msg.open === 'boolean' ? { did: 'agentsOpen', open: msg.open } : null;
    case 'decide': {
      const { id, ruling, rows } = msg;
      // Rows, when sent, win over the ruling: the CLI re-checks every row against the preview; these caps keep one argv element sane.
      let argv = null, text = null;
      if (rows !== undefined) {
        if (Array.isArray(rows) && rows.length > 0 && rows.length <= MAX.rows && rows.every((r) => str(r, MAX.row) && /^[^,\s]+$/.test(r))) argv = ['decide', id, '--rows', rows.join(','), '--pick', '1'];
      } else if (str(ruling, MAX.ruling) && ruling.trim()) text = ruling;
      if (!str(id, MAX.id) || (!argv && text === null)) return { error: 'Nothing recorded.' };
      if (!status?.decisions?.some((d) => d.id === id)) return { error: 'That decision no longer waits: nothing recorded.' };
      if (text?.startsWith('-')) return { error: 'A ruling cannot start with -: nothing recorded.' };
      if (recording) return { error: 'A ruling is still recording: nothing recorded.' };
      recording = true;
      try {
        await (argv ? run(desk, argv) : record(desk, id, text));
        return { did: 'recorded', id };
      } catch (e) {
        return { error: e.message };
      } finally { recording = false; }
    }
    case 'openPr': {
      const url = str(msg.slug, MAX.slug) && status?.branches?.find((b) => b.slug === msg.slug)?.pr?.url;
      if (!githubUrl(url)) return { error: 'Nothing opened.' };
      await openExternal(url);
      return { did: 'opened', url };
    }
    case 'copySlug': {
      const known = str(msg.slug, MAX.slug) && (status?.branches?.some((b) => b.slug === msg.slug) || status?.claims?.some((c) => c.slug === msg.slug));
      if (!known) return { error: 'Nothing copied.' };
      await clipboard(msg.slug);
      return { did: 'copied', slug: msg.slug };
    }
    default:
      return null;
  }
}

function parseSettings(stdout) {
  const s = JSON.parse(stdout);
  if (!s?.keys || typeof s.keys !== 'object') throw new Error('The desk\'s agent-desk prints settings without keys, this extension needs it: update whichever is older.');
  return s;
}

// Same rule as checkValue in lib/settings.mjs (not imported: it holds when the desk's kit cannot load); the CLI checks again.
const allowedValue = (allowed, v) => Array.isArray(allowed)
  ? allowed.includes(v)
  : !!allowed && Number.isInteger(v) && v >= allowed.min && (allowed.max === undefined || v <= allowed.max);

// The Settings page is untrusted too. `state` is the panel's own { writing, pendingSync, teamConfirmed }; `confirm(file)` asks the owner before the first team write.
// Writes only through the CLI. Returns null (unknown type), { did: 'ready' }, { did, key?, team?, sync? } or { error }.
async function onSettingsMessage(msg, { keys, cache, desk, run, state, confirm }) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null;
  const write = async (argv, done, ask) => {
    if (state.writing) return { error: 'A settings change is still running: nothing changed.' };
    state.writing = true;
    try {
      if (ask && !state.teamConfirmed) {
        if (!(await confirm(ask))) return { error: 'Nothing changed.' };
        state.teamConfirmed = true;
      }
      await run(desk, argv, undefined, argv[0] === 'sync' ? 300e3 : undefined);
      return done;
    } catch (e) {
      return { error: e.message };
    } finally { state.writing = false; }
  };
  switch (msg.type) {
    case 'ready':
      return { did: 'ready' };
    case 'sync': {
      if (!state.pendingSync) return { error: 'Nothing waits for a sync.' };
      const r = await write(['sync'], { did: 'synced' });
      if (!r.error) state.pendingSync = false;
      return r;
    }
    case 'set':
    case 'reset': {
      const { key, value, team } = msg, set = msg.type === 'set';
      if (!keys || typeof keys !== 'object') return { error: 'The settings are not loaded: nothing changed.' };
      if (typeof key !== 'string' || !Object.hasOwn(keys, key) || typeof team !== 'boolean') return { error: 'Nothing changed.' };
      if (set && !allowedValue(keys[key].allowed, value)) return { error: `${key} does not take that value: nothing changed.` };
      const argv = ['settings', msg.type, key, ...(set ? [String(value)] : []), ...(team ? ['--team'] : [])];
      const cached = Boolean(cache && Object.hasOwn(cache, key));
      const r = await write(argv, { did: msg.type, key, team }, team && (cached ? '.claude/settings.json' : 'desk.config.json'));
      if (r.error || !(team || cached)) return r;
      state.pendingSync = true; // a committed write, or a cache key, takes effect only after desk sync
      return { ...r, sync: true };
    }
    default:
      return null;
  }
}

// decisions.jsonl is committed. The check comes from the desk's kit; if it cannot load, the import throws and nothing is recorded.
async function record(desk, id, ruling, bundled) {
  const { hasSecret } = await import(pathToFileURL(join(kitDir(desk, bundled), 'hooks', 'secretpatterns.mjs')).href);
  if (hasSecret(ruling)) throw new Error('That ruling looks like it holds a secret, and decisions.jsonl is committed: nothing recorded.');
  return run(desk, ['decide', id, ruling], bundled);
}

// One run of fn at a time; a call during a run queues one more, its argument merge(queued, arg).
function singleFlight(fn, merge = (_, arg) => arg) {
  let busy = false, queued = null; // null: nothing queued
  const go = async (arg) => {
    if (busy) { queued = { arg: queued ? merge(queued.arg, arg) : arg }; return; }
    busy = true;
    try { await fn(arg); } finally { busy = false; if (queued) { const next = queued.arg; queued = null; void go(next); } }
  };
  return go;
}

module.exports = { singleFlight, BUNDLED, findDesk, kitDir, run, parseStatus, githubUrl, page, nonce, onMessage, record, parseSettings, onSettingsMessage };
