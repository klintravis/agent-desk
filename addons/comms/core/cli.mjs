// `desk comms` over the sign-in core: the refresh token in one owner-only JSON file (the path comes from lib/comms.mjs),
// the access token in memory only. Imports nothing from lib/: the add-on is optional.
import { spawn as nodeSpawn } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ChannelError } from '../mcp/client.mjs';
import { fileLock } from './lock.mjs';
import { createSession, signedFetch } from './session.mjs';
import { checkUrl, secureUrl } from './url.mjs';

// lib/comms.mjs shows only this class's messages; anything else becomes `failed`.
export { ChannelError };

// The session's keyless secret port over `file`. `giveUpMs`: how long lock() waits for another desk process.
export const fileSecret = (file, giveUpMs = 40_000) => ({
  lock: fileLock(`${file}.lock`, giveUpMs, 'channel: another desk process holds the comms session lock; try again'),
  get() {
    try { return readFileSync(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return undefined; throw err; }
  },
  store(value) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    rmSync(tmp, { force: true });
    writeFileSync(tmp, value, { flag: 'wx', mode: 0o600 }); // wx: never through a file or link someone planted meanwhile
    renameSync(tmp, file);
  },
  delete: () => rmSync(file, { force: true }),
});

// Runs before a read: the session swallows read errors, so a check inside get() would read as signed out, not name the fix.
export function checkMode(file) {
  // shortcut: on win32 the profile ACL protects the file only under %USERPROFILE%; with AGENT_DESK_SETTINGS elsewhere it
  // inherits that folder's ACL. Upgrade to the OS keychain if the file must resist other users or admins.
  if (process.platform === 'win32') return;
  let st;
  try { st = lstatSync(file); } catch (err) { if (err.code === 'ENOENT') return; throw err; }
  if (!st.isFile() || st.uid !== process.getuid()) throw new ChannelError(`${file} is not a regular file owned by you`);
  if (st.mode & 0o077) throw new ChannelError(`${file} is readable by others; run chmod 600 ${file}`);
}

const PORT_SETTING = 'services.comms.callbackPort';
const settingsOf = (role) => ({ url: checkUrl(role.url), clientId: role.clientId ?? 'agent-desk', callbackPort: role.callbackPort ?? 8765 });

const sessionOf = (s, { file, fetch, open, giveUpMs }) => createSession({ secret: fileSecret(file, giveUpMs), fetch, settings: () => s, portSetting: PORT_SETTING, urlSetting: 'services.comms.url', clientIdSetting: 'services.comms.clientId', open });

// A fresh access token for `role` (services.comms), or undefined when not signed in or the refresh fails: callers never fail on it.
export async function accessToken(role, { file, fetch, giveUpMs } = {}) {
  try {
    checkMode(file);
    const s = settingsOf(role);
    return await sessionOf(s, { file, fetch, giveUpMs }).token(s.url);
  } catch {
    return undefined;
  }
}

// lib/common.mjs `clean`, copied: the add-on imports nothing from lib/.
const clean = (s, n = 300) => String(s ?? '').replace(/[\s\p{Cc}\u{202a}-\u{202e}\u{2066}-\u{2069}]+/gu, ' ').trim().slice(0, n);
const NOT_SIGNED_IN = 'not signed in; run desk comms signin';
// Discovery asks the comms service before the IdP, so a failed refresh may be either one.
const UNREACHABLE = 'the comms or sign-in service is unreachable; check services.comms.url or try again later';
const OPENERS = { win32: ['rundll32', ['url.dll,FileProtocolHandler']], darwin: ['open', []] };

// The platform opener, never through a shell (cmd's `start` splits the URL at `&`). Only https or loopback http reaches the OS.
export function openUrl(url, { spawn = nodeSpawn, platform = process.platform } = {}) {
  if (!secureUrl(url)) return;
  const [cmd, args] = OPENERS[platform] ?? ['xdg-open', []];
  const child = spawn(cmd, [...args, url], { detached: true, stdio: 'ignore', shell: false });
  child.on('error', () => {}); // no opener: the printed URL is the way in
  child.unref();
}

// The refresh runs before the first request, so a failed sign-in is not reported as the comms service's 503.
const refresh = (session, url) => session.token(url).catch((err) => {
  throw err instanceof ChannelError ? new ChannelError(err.status === 401 ? NOT_SIGNED_IN : UNREACHABLE) : err;
});

// GET /channels: { you, channels }. Its text is data: callers clean it, and no error quotes it.
async function channelsOf(session, s, fetch) {
  const res = await signedFetch(session, fetch)(`${s.url}/channels`, { method: 'GET', headers: {} });
  if (res.status === 401) throw new ChannelError(NOT_SIGNED_IN);
  if (!res.ok) throw new ChannelError(`the comms service answered HTTP ${res.status}`);
  const body = await res.json().catch(() => null);
  if (!body?.you || !Array.isArray(body.channels)) throw new ChannelError('the comms service sent an unexpected answer');
  return body;
}

const ASK_ADMIN = (you) => `ask one of its admins to add ${clean(you.identity)}`;

// Who the service says is signed in, the channels, and the desk's own channel `name` among them.
async function show(session, s, { fetch, out, name }) {
  await refresh(session, s.url);
  const { you, channels } = await channelsOf(session, s, fetch);
  out(`signed in as ${clean(you.display)} (${clean(you.identity)})`);
  out(`issuer: ${clean(URL.canParse(you.issuer) ? new URL(you.issuer).host : you.issuer)}`);
  out(`service: ${clean(s.url)}`);
  for (const c of channels) out(`channel: ${clean(c?.name)} (${clean(c?.role)})`);
  const mine = channels.find((c) => c?.name === name);
  out(mine ? `desk channel: ${clean(name)} (${clean(mine.role)})` : `desk channel: ${clean(name)}: no access. Create it with: desk comms create, or ${ASK_ADMIN(you)}`);
}

// Signs in again even over a stored session: the new refresh token replaces the file. The authorize URL holds the state and
// the PKCE challenge, never the verifier; it is printed unclipped, since clean() would cut a long one.
export async function signin(role, { file, fetch, spawn, out = console.log, noBrowser = false } = {}) {
  const s = settingsOf(role);
  const session = sessionOf(s, { file, fetch, open: (url) => {
    out(`open this URL to sign in: ${url}`);
    if (!noBrowser) openUrl(url, { spawn });
    return true;
  } });
  await session.signIn();
  await show(session, s, { fetch, out, name: role.channel });
}

export async function whoami(role, { file, fetch, out = console.log } = {}) {
  checkMode(file);
  const s = settingsOf(role);
  const session = sessionOf(s, { file, fetch });
  if (!(await session.signedIn())) throw new ChannelError(NOT_SIGNED_IN);
  await show(session, s, { fetch, out, name: role.channel });
}

// What each failing POST /channels status says; the body is never read for text.
const CREATE_FAILS = {
  401: NOT_SIGNED_IN,
  403: 'your account may not create channels: ask the comms operator',
  429: 'too many channels created: try later',
};

// Creates the desk's channel (services.comms.channel; never a name from the arguments) with the signed-in user as its admin.
export async function create(role, { file, fetch, out = console.log } = {}) {
  checkMode(file);
  const s = settingsOf(role), name = clean(role.channel);
  const session = sessionOf(s, { file, fetch });
  if (!(await session.signedIn())) throw new ChannelError(NOT_SIGNED_IN);
  await refresh(session, s.url);
  const res = await signedFetch(session, fetch)(`${s.url}/channels`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: role.channel }) });
  if (res.status === 201) return out(`created channel ${name}, you are its admin`);
  if (res.status === 409) {
    // The identity is for the line only: if the lookup fails, the error below is all there is.
    const body = await channelsOf(session, s, fetch).catch(() => undefined);
    const mine = body?.channels.find((c) => c?.name === role.channel);
    if (mine) return out(`desk channel: ${name} (${clean(mine.role)})`);
    if (body) out(ASK_ADMIN(body.you));
    throw new ChannelError(`channel ${name} exists`);
  }
  throw new ChannelError(CREATE_FAILS[res.status] ?? `the comms service answered HTTP ${res.status}`);
}

// Under the lock, so a refresh in another process cannot write its token back afterwards.
export async function signout(role, { file, out = console.log } = {}) {
  const secret = fileSecret(file);
  await secret.lock(secret.delete);
  out('signed out');
}
