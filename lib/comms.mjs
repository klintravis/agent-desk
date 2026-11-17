// `desk comms signin|signout|whoami`: loads the comms add-on's sign-in core from the desk's kit on demand (lib imports nothing
// from addons statically: the add-on is optional and not in the npm package). `desk comms doctor`: names the first broken link
// of the comms chain and its fix; it runs without the add-on, the http backend or a loadable config.
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { config, deskKit } from './config.mjs';
import { userSettingsPath } from './settings.mjs';
import { clean } from './common.mjs';
import { roleServer, vscodeServer, commsSdkInstalled } from './sync.mjs';

const ACTIONS = ['signin', 'signout', 'whoami'];
// One pipe list, so docs-check sees every action; --no-browser is for signin, --json for doctor.
const USAGE = 'usage: desk comms signin|signout|whoami|doctor [--no-browser] [--json]';

// The refresh token's file, beside the user settings (AGENT_DESK_SETTINGS moves both; empty would put it in the cwd).
export function sessionFile() {
  const settings = userSettingsPath();
  if (!settings) throw new Error('AGENT_DESK_SETTINGS is empty: there is no place for the comms session');
  return join(dirname(settings), 'comms-session.json');
}

export async function comms([action, ...rest]) {
  if (action === 'doctor') return doctor(rest);
  if (!ACTIONS.includes(action)) throw new Error(USAGE);
  const c = config();
  const role = c.roles?.comms;
  if (role?.backend !== 'http') throw new Error('sign-in needs roles.comms with backend "http" in desk.config.json');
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

// ---- doctor ----
// Rows are { id, state: ok|fail|skipped, text, fix }; fix is '' unless the row fails. Text holds local values (through clean),
// status codes and fixed phrases, never a response body.
const LABEL = { config: 'config', 'server-entry': 'server entry', addon: 'add-on', health: 'health', metadata: 'metadata', 'signin-prompt': 'sign-in prompt', 'signed-in': 'signed in' };
const row = (id, state, text, fix = '') => ({ id, state, text: `${LABEL[id]}: ${text}`, fix: state === 'fail' ? fix : '' });
const ok = (id, text) => row(id, 'ok', text);
const fail = (id, text, fix) => row(id, 'fail', text, fix);
const skip = (id, why) => row(id, 'skipped', why);
const SYNC = './desk sync';

// Rows 1-3 and 7: files only, no network (`desk status` uses these). `c` is the loaded config or the Error config() threw.
export function localRows(c) {
  const role = c instanceof Error ? undefined : c.roles?.comms;
  if (!role) {
    const why = c instanceof Error ? clean(c.message) : 'desk.config.json has no roles.comms';
    return [fail('config', why, 'desk init --with comms, or the roles section of docs/config.md'),
      ...['server-entry', 'addon', 'signed-in'].map((id) => skip(id, 'needs the config row'))];
  }
  const http = role.backend === 'http';
  const commsDir = join(deskKit(c.home), 'addons', 'comms'), server = join(commsDir, 'mcp', 'server.mjs');
  return [ok('config', `roles.comms, backend ${role.backend}`),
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
  if (!existsSync(role.root) || !statSync(role.root).isDirectory()) return fail('addon', `roles.comms.root ${root} is not a folder`, `create ${root}, or set roles.comms.root in desk.config.json`);
  // shortcut: on Windows W_OK ignores a folder's ACLs, so a root without write rights passes here; the first post then fails loudly.
  try { accessSync(role.root, constants.W_OK); } catch { return fail('addon', `roles.comms.root ${root} is not writable`, `make ${root} writable, or set roles.comms.root in desk.config.json`); }
  return ok('addon', 'the comms server, its packages and roles.comms.root are in place');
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
  if (e?.name === 'TimeoutError') return ['got no answer within 5 s', 'check the network, the proxy and roles.comms.url'];
  if (/^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH)$/.test(code)) return ['failed: unknown host or refused connection', 'check roles.comms.url and that the comms service runs'];
  if (/CERT|TLS|SSL|SELF_SIGNED|LEAF_SIGNATURE/.test(code)) return ['failed: TLS error (certificate not trusted or invalid)', 'trust the service\'s certificate (NODE_EXTRA_CA_CERTS for a private CA), or check roles.comms.url'];
  if (/redirect/i.test(msg)) return ['answered with a redirect, which is not followed', 'set roles.comms.url to the address the service answers on itself'];
  return ['failed', 'check roles.comms.url and the network'];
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

// All seven rows; rows 4-6 ask roles.comms.url (http backend, config row ok), at most three requests.
export async function doctorRows(c, { fetch = globalThis.fetch } = {}) {
  const [cfg, entry, addon, signed] = localRows(c);
  const role = cfg.state === 'ok' ? c.roles.comms : undefined;
  if (role?.backend !== 'http') {
    const why = role ? 'http backend only' : 'needs the config row';
    return [cfg, entry, addon, skip('health', why), skip('metadata', why), skip('signin-prompt', why), signed];
  }
  const base = role.url.replace(/\/+$/, ''), mcp = roleServer(c, 'comms').url, shown = clean(base);
  const healthUrl = `${base}/health`;
  const h = await probe(fetch, healthUrl);
  const health = h.error ? fail('health', `GET ${shown}/health ${h.error[0]}`, h.error[1])
    : h.status !== 200 ? fail('health', `GET ${shown}/health answered ${h.status}`, 'check roles.comms.url and the service\'s logs')
    : h.body?.ok !== true ? fail('health', `GET ${shown}/health answered 200 without {"ok":true}`, 'roles.comms.url may point at a proxy or the identity provider instead of the comms service; set it to the base URL whose /health answers {"ok":true}')
    : ok('health', `GET ${shown}/health answered {"ok":true}`);
  if (health.state !== 'ok') return [cfg, entry, addon, health, skip('metadata', 'needs the health row'), skip('signin-prompt', 'needs the health row'), signed];
  const channel = `?channel=${encodeURIComponent(role.channel)}`;
  const m = await probe(fetch, `${base}/.well-known/oauth-protected-resource/mcp${channel}`);
  const what = `GET ${shown}/.well-known/oauth-protected-resource/mcp`, issuers = 'the operator sets COMMS_ISSUERS and the public URL (addons/comms/docs/operations.md)';
  const metadata = m.error ? fail('metadata', `${what} ${m.error[0]}`, m.error[1])
    : m.status === 404 ? fail('metadata', `${what} answered 404: the service runs without issuers or a public URL`, issuers)
    : m.status !== 200 ? fail('metadata', `${what} answered ${m.status}`, 'check roles.comms.url and the service\'s logs')
    : !(Array.isArray(m.body?.authorization_servers) && m.body.authorization_servers.length) ? fail('metadata', `${what} answered without authorization_servers`, issuers)
    : m.body.resource !== mcp ? fail('metadata', `the resource it names is not ${clean(mcp)}`, 'roles.comms.url must equal the service\'s COMMS_PUBLIC_URL')
    : ok('metadata', `${what} names ${clean(mcp)} and its sign-in servers`);
  // shortcut: this unauthenticated POST counts against the service's rate limit; one per doctor run, never from desk status.
  const p = await probe(fetch, mcp, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const post = `POST ${clean(mcp)} without a token`, here = 'roles.comms.url must point at the comms service itself (it answers 401 with WWW-Authenticate)';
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
  console.log(rest.includes('--json') ? JSON.stringify(rows) : rows.map((r) => [r.state.padEnd(7), r.text, r.fix && `fix: ${r.fix}`].filter(Boolean).join('  ')).join('\n'));
  if (rows.some((r) => r.state === 'fail')) process.exitCode = 1;
}
