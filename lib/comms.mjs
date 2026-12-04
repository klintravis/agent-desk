// `desk comms adopt`: copies a repo's .agent-desk/comms.json into desk.config.json (see adopt below). `desk comms signin|signout|whoami|create`: loads the comms add-on's sign-in core from the desk's kit on demand (lib imports nothing
// from addons statically: the add-on is optional, though the npm package ships it). `desk comms doctor`: names the first broken link
// of the comms chain and its fix; it runs without the add-on, the http backend or a loadable config.
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { config, deskKit, gitRepos, repoFor, baseRef, checkDeskServices, parseJson } from './config.mjs';
import { userSettingsPath } from './settings.mjs';
import { clean, trimUrl } from './common.mjs';
import { roleServer, vscodeServer, commsSdkInstalled, repoComms, writeJson, needsScan, scanRecorded } from './sync.mjs';

const ACTIONS = ['signin', 'signout', 'whoami', 'create'];
// One pipe list, so docs-check sees every action; --no-browser is for signin, --json for doctor, the rest for adopt.
const USAGE = 'usage: desk comms signin|signout|whoami|create|adopt|doctor [--no-browser] [--json] [--repo <id>] [--channel <name>] [--force]';

// The refresh token's file, beside the user settings (AGENT_DESK_SETTINGS moves both; empty would put it in the cwd).
export function sessionFile() {
  const settings = userSettingsPath();
  if (!settings) throw new Error('AGENT_DESK_SETTINGS is empty: there is no place for the comms session');
  return join(dirname(settings), 'comms-session.json');
}

export async function comms([action, ...rest]) {
  if (action === 'doctor') return doctor(rest);
  if (action === 'adopt') return adopt(rest);
  if (!ACTIONS.includes(action)) throw new Error(USAGE);
  const c = config();
  const role = c.services?.comms;
  if (role?.backend !== 'http') throw new Error('sign-in needs services.comms with backend "http" in desk.config.json');
  const file = sessionFile();
  const cli = join(deskKit(c.home), 'addons', 'comms', 'core', 'cli.mjs');
  if (!existsSync(cli)) throw new Error('the comms add-on is not installed');
  const mod = await import(pathToFileURL(cli).href);
  try {
    await mod[action](role, { file, noBrowser: rest.includes('--no-browser') });
  } catch (e) {
    // Only the core's own messages are shown: any other error may carry server text.
    throw e instanceof mod.ChannelError ? e : new Error('failed');
  }
}

// ---- adopt ----
// Copies the URL, one channel and the client id of a repo's .agent-desk/comms.json (read from the base ref, no network) into desk.config.json.
// Only this command reads the file: a person runs it, so a branch or a pull request cannot point a token somewhere else.
const show = (e) => (e.backend === 'http' ? `${clean(e.url)}, channel ${clean(e.channel)}, client ${clean(e.clientId ?? 'agent-desk')}` : `backend ${clean(e.backend)}`);
function adopt(rest) {
  const opt = { force: false };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--force') opt.force = true;
    else if ((rest[i] === '--repo' || rest[i] === '--channel') && rest[i + 1] !== undefined) opt[rest[i].slice(2)] = rest[++i];
    else throw new Error(USAGE);
  }
  const c = config();
  let repo;
  if (opt.repo) repo = repoFor(c, opt.repo);
  else {
    const ships = gitRepos(c).filter((r) => repoComms(r));
    if (ships.length > 1) throw new Error(`${ships.map((r) => r.id).join(' and ')} each ship .agent-desk/comms.json: name one with --repo <id>`);
    if (!ships.length) return console.log('comms: no repo ships .agent-desk/comms.json');
    repo = ships[0];
  }
  const file = repoComms(repo);
  if (!file) return console.log(`comms: ${clean(repo.id)} ships no .agent-desk/comms.json on ${clean(baseRef(repo))}`);
  if (file.fault) throw new Error(`${clean(repo.id)}'s .agent-desk/comms.json: ${file.fault}`);
  const channel = opt.channel ?? file.channels[0];
  if (!file.channels.includes(channel)) throw new Error(`channel ${clean(channel)} is not one of the file's channels: ${file.channels.join(', ')}`);
  const next = { backend: 'http', url: file.url, channel, ...(file.clientId !== undefined && { clientId: file.clientId }) };
  console.log(`comms: ${clean(file.url)}, channel ${channel} (from ${clean(repo.id)} ${clean(file.ref)})`);
  const path = join(c.home, 'desk.config.json'), raw = parseJson(readFileSync(path, 'utf8')), cur = raw.services?.comms;
  const same = cur?.backend === 'http' && trimUrl(cur.url) === trimUrl(next.url) && cur.channel === channel && (cur.clientId ?? 'agent-desk') === (next.clientId ?? 'agent-desk');
  if (same) return console.log('desk.config.json already holds these values; nothing written');
  if (cur && !opt.force) throw new Error(`desk.config.json holds ${show(cur)}, the file gives ${show(next)}; --force replaces it`);
  const keep = ['callbackPort', 'events'].filter((k) => cur?.[k] !== undefined);
  const out = { ...raw, addons: [...new Set([...(raw.addons ?? []), 'comms'])], services: { ...raw.services, comms: { ...next, ...Object.fromEntries(keep.map((k) => [k, cur[k]])) } } };
  checkDeskServices(out, c.home);
  writeJson(path, out);
  if (cur?.writes === 'allow') console.log('comms: writes: "allow" was not carried over; set it again in desk.config.json if this service should have it');
  console.log('next: desk sync, then desk comms signin');
}

// ---- doctor ----
// Rows are { id, state: ok|warn|fail|skipped, text, fix }; fix is '' unless the row warns or fails (the doctor never warns). Text holds
// local values (through clean), status codes and fixed phrases, never a response body. `desk settings` builds its Setup rows with these too.
const LABEL = { config: 'config', 'server-entry': 'server entry', addon: 'add-on', health: 'health', metadata: 'metadata', 'signin-prompt': 'sign-in prompt', 'signed-in': 'signed in', 'kit-version': 'kit version', 'agent-files': 'agent files', 'agent-models': 'agent models' };
const row = (id, state, text, fix = '') => ({ id, state, text: `${LABEL[id]}: ${text}`, fix: state === 'fail' || state === 'warn' ? fix : '' });
export const ok = (id, text) => row(id, 'ok', text);
export const warn = (id, text, fix) => row(id, 'warn', text, fix);
export const fail = (id, text, fix) => row(id, 'fail', text, fix);
export const skip = (id, why) => row(id, 'skipped', why);
export const rowLine = (r) => [r.state.padEnd(7), r.text, r.fix && `fix: ${r.fix}`].filter(Boolean).join('  ');
const SYNC = './desk sync';

// Rows 1-3 and 7: files only, no network (`desk status` uses these). `c` is the loaded config or the Error config() threw.
export function localRows(c) {
  const role = c instanceof Error ? undefined : c.services?.comms;
  if (!role) {
    const why = c instanceof Error ? clean(c.message) : 'desk.config.json has no services.comms';
    return [fail('config', why, 'desk init --with comms, or the services section of docs/config.md'),
      ...['server-entry', 'addon', 'signed-in'].map((id) => skip(id, 'needs the config row'))];
  }
  const http = role.backend === 'http';
  const commsDir = join(deskKit(c.home), 'addons', 'comms'), server = join(commsDir, 'mcp', 'server.mjs');
  return [ok('config', `services.comms, backend ${role.backend}`),
    !http && !existsSync(server) ? skip('server-entry', 'desk sync writes none while the kit has no comms server') : entryRow(c),
    http ? skip('addon', 'folder backend only') : addonRow(role, commsDir, server),
    http ? signedInRow() : skip('signed-in', 'http backend only')];
}

// Compares, never writes: the entry writeMcp (lib/sync.mjs) would write for each harness that is on.
function entryRow(c) {
  const want = roleServer(c, 'comms');
  const targets = [['claude', '.mcp.json', 'mcpServers', want], ['copilot', '.vscode/mcp.json', 'servers', vscodeServer(want)]].filter(([h]) => c.harnesses.includes(h));
  for (const [, rel, key, server] of targets) {
    let cur;
    try { cur = existsSync(join(c.home, rel)) ? JSON.parse(readFileSync(join(c.home, rel), 'utf8')) : {}; } catch {
      return fail('server-entry', `${rel} is not plain JSON`, `fix or delete ${rel}, then ${SYNC}`);
    }
    if (cur?.[key]?.comms === undefined) return fail('server-entry', `${rel} has no comms server`, SYNC);
    if (JSON.stringify(cur[key].comms) !== JSON.stringify(server)) return fail('server-entry', `the comms server in ${rel} differs from what desk sync writes`, SYNC);
  }
  // Read from the sync record, no network: desk status shows it too.
  if (needsScan(c) && !scanRecorded(c)) return fail('server-entry', `services.comms.writes "allow" not applied: no full desk sync got a secret scan reported by ${clean(trimUrl(c.services.comms.url))}, posts keep asking`, `${SYNC}; if it says the service does not report a secret scan, redeploy it`);
  return ok('server-entry', `${targets.map(([, rel]) => rel).join(' and ')} hold the comms server desk sync writes`);
}

function addonRow(role, commsDir, server) {
  if (!existsSync(server)) return fail('addon', `${clean(server)} is missing: the desk's kit has no comms add-on`, `install a kit that ships addons/comms (npm install in the desk folder), then ${SYNC}`);
  let deps = [];
  try { deps = Object.keys(JSON.parse(readFileSync(join(commsDir, 'package.json'), 'utf8')).dependencies ?? {}); } catch {}
  // The sdk folder can exist after an interrupted install, so each dependency's package.json is looked for too.
  const missing = commsSdkInstalled(commsDir) ? deps.find((d) => !existsSync(join(commsDir, 'node_modules', d, 'package.json'))) : '@modelcontextprotocol/sdk';
  if (missing) return fail('addon', `${missing} is not installed in ${clean(join(commsDir, 'node_modules'))}`, `npm ci --omit=dev --no-audit --no-fund in ${clean(commsDir)}`);
  const root = clean(role.root);
  if (!existsSync(role.root) || !statSync(role.root).isDirectory()) return fail('addon', `services.comms.root ${root} is not a folder`, `create ${root}, or set services.comms.root in desk.config.json`);
  // shortcut: on Windows W_OK ignores a folder's ACLs, so a root without write rights passes here; the first post then fails loudly.
  try { accessSync(role.root, constants.W_OK); } catch { return fail('addon', `services.comms.root ${root} is not writable`, `make ${root} writable, or set services.comms.root in desk.config.json`); }
  return ok('addon', 'the comms server, its packages and services.comms.root are in place');
}

// Tests that the session file exists, never opens it.
// shortcut: no "token accepted" probe; `desk comms whoami` answers that with the token.
function signedInRow() {
  let file;
  try { file = sessionFile(); } catch (e) { return fail('signed-in', e.message, 'set AGENT_DESK_SETTINGS to a settings file path, or unset it'); }
  return existsSync(file) ? ok('signed-in', 'the comms session file exists (desk comms whoami checks the token)')
    : fail('signed-in', `no comms session at ${clean(file)}`, './desk comms signin');
}

// A failed request's cause class and fix; the error's own text (which names hosts and addresses) is never shown.
function cause(e) {
  const code = String(e?.cause?.code ?? ''), msg = String(e?.cause?.message ?? '');
  if (e?.name === 'TimeoutError') return ['got no answer within 5 s', 'check the network, the proxy and services.comms.url'];
  if (/^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH)$/.test(code)) return ['failed: unknown host or refused connection', 'check services.comms.url and that the comms service runs'];
  if (/CERT|TLS|SSL|SELF_SIGNED|LEAF_SIGNATURE/.test(code)) return ['failed: TLS error (certificate not trusted or invalid)', 'trust the service\'s certificate (NODE_EXTRA_CA_CERTS for a private CA), or check services.comms.url'];
  if (/redirect/i.test(msg)) return ['answered with a redirect, which is not followed', 'set services.comms.url to the address the service answers on itself'];
  return ['failed', 'check services.comms.url and the network'];
}

// One request to the comms service: no Authorization header ever, no redirect followed, 5 s for the answer and its body.
// Returns { status, headers, body } (body: parsed JSON or null; read, never printed) or { error: [phrase, fix] }.
async function probe(fetch, url, init = {}) {
  try {
    const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) });
    let body = null;
    try { body = await res.json(); } catch {}
    return { status: res.status, headers: res.headers, body };
  } catch (e) { return { error: cause(e) }; }
}

// The service's own word that it scans posts for secrets: /health answers 200 {"ok":true,"scan":<number of 1 or more>}.
const reportsScan = (h) => !h.error && h.status === 200 && h.body?.ok === true && typeof h.body.scan === 'number' && h.body.scan >= 1;
// desk sync's verdict for services.comms.writes "allow" on the http backend; never throws (probe catches).
export const serviceScans = async (c, fetch = globalThis.fetch) => reportsScan(await probe(fetch, `${trimUrl(c.services.comms.url)}/health`));

// All seven rows; rows 4-6 ask services.comms.url (http backend, config row ok), at most three requests. `online: false` asks nothing: those rows say to run the check.
export async function doctorRows(c, { fetch = globalThis.fetch, online = true } = {}) {
  const [cfg, entry, addon, signed] = localRows(c);
  const role = cfg.state === 'ok' ? c.services.comms : undefined;
  if (role?.backend !== 'http' || !online) {
    const why = !role ? 'needs the config row' : role.backend !== 'http' ? 'http backend only' : 'run the check';
    return [cfg, entry, addon, skip('health', why), skip('metadata', why), skip('signin-prompt', why), signed];
  }
  const base = trimUrl(role.url), mcp = roleServer(c, 'comms').url, shown = clean(base);
  const healthUrl = `${base}/health`;
  const h = await probe(fetch, healthUrl);
  const health = h.error ? fail('health', `GET ${shown}/health ${h.error[0]}`, h.error[1])
    : h.status !== 200 ? fail('health', `GET ${shown}/health answered ${h.status}`, 'check services.comms.url and the service\'s logs')
    : h.body?.ok !== true ? fail('health', `GET ${shown}/health answered 200 without {"ok":true}`, 'services.comms.url may point at a proxy or the identity provider instead of the comms service; set it to the base URL whose /health answers {"ok":true}')
    : needsScan(c) && !reportsScan(h) ? fail('health', `GET ${shown}/health answered {"ok":true} without a secret scan, which services.comms.writes "allow" needs`, `redeploy the comms service, then ${SYNC}`)
    : ok('health', `GET ${shown}/health answered {"ok":true}`);
  if (health.state !== 'ok') return [cfg, entry, addon, health, skip('metadata', 'needs the health row'), skip('signin-prompt', 'needs the health row'), signed];
  const channel = `?channel=${encodeURIComponent(role.channel)}`;
  const m = await probe(fetch, `${base}/.well-known/oauth-protected-resource/mcp${channel}`);
  const what = `GET ${shown}/.well-known/oauth-protected-resource/mcp`, issuers = 'the operator sets COMMS_ISSUERS and the public URL (addons/comms/docs/operations.md)';
  const metadata = m.error ? fail('metadata', `${what} ${m.error[0]}`, m.error[1])
    : m.status === 404 ? fail('metadata', `${what} answered 404: the service runs without issuers or a public URL`, issuers)
    : m.status !== 200 ? fail('metadata', `${what} answered ${m.status}`, 'check services.comms.url and the service\'s logs')
    : !(Array.isArray(m.body?.authorization_servers) && m.body.authorization_servers.length) ? fail('metadata', `${what} answered without authorization_servers`, issuers)
    : m.body.resource !== mcp ? fail('metadata', `the resource it names is not ${clean(mcp)}`, 'services.comms.url must equal the service\'s COMMS_PUBLIC_URL')
    : ok('metadata', `${what} names ${clean(mcp)} and its sign-in servers`);
  // shortcut: this unauthenticated POST counts against the service's rate limit; one per doctor run, never from desk status.
  const p = await probe(fetch, mcp, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const post = `POST ${clean(mcp)} without a token`, here = 'services.comms.url must point at the comms service itself (it answers 401 with WWW-Authenticate)';
  const prompt = p.error ? fail('signin-prompt', `${post} ${p.error[0]}`, p.error[1])
    : p.status !== 401 ? fail('signin-prompt', `${post} answered ${p.status}`, here)
    : !p.headers.get('www-authenticate') ? fail('signin-prompt', `${post} answered 401 without WWW-Authenticate`, here)
    : ok('signin-prompt', `${post} answered 401 with WWW-Authenticate`);
  return [cfg, entry, addon, health, metadata, prompt, signed];
}

async function doctor(rest) {
  let c;
  try { c = config(); } catch (e) { c = e; }
  const rows = await doctorRows(c);
  console.log(rest.includes('--json') ? JSON.stringify(rows) : rows.map(rowLine).join('\n'));
  if (rows.some((r) => r.state === 'fail')) process.exitCode = 1;
}
