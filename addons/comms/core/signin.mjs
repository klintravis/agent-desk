// Sign-in at the service's identity provider: authorization code with PKCE S256 through a loopback redirect (design D11).
// Imports only node: modules, url.mjs and mcp/client.mjs, never `vscode`. Every error is a fixed string: no code, token,
// verifier or IdP body in it.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { ChannelError } from '../mcp/client.mjs';
import { secureUrl } from './url.mjs';

const TIMEOUT_MS = 10_000;
const MIN_LIFETIME_S = 60; // a shorter expires_in would make every request refresh first
const b64u = (buf) => buf.toString('base64url');
const sha256 = (text) => createHash('sha256').update(text).digest();

// One fixed text per stage, shown as written (`shown`): the stage and a setting name are its only variable parts.
const named = (text, setting) => (setting ? `${text}; check ${setting}` : text);
const NO_PRM = 'channel: no sign-in found at that URL';
const IDP_UNREADABLE = "channel: cannot read the identity provider's sign-in setup; try again later";
const IDP_REFUSED = "channel: the identity provider's sign-in setup was refused; ask its admin";
const BROWSER_ERROR = 'channel: the browser returned a sign-in error';
const TOKEN_REFUSED = 'channel: the identity provider refused the sign-in; try again';
const TOKEN_UNREACHABLE = 'channel: cannot reach the identity provider; try again later';
const failed = (text, status, code) => new ChannelError(text, { status, code, shown: true });
// The endpoint is kept as the IdP wrote it (a trailing slash can matter); only its scheme and host are checked.
const secure = (value) => { if (!secureUrl(value)) throw failed(IDP_REFUSED); return value; };

async function getJson(fetch, url, text) {
  let res;
  try {
    res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw failed(text);
  }
  const data = res.ok ? await res.json().catch(() => null) : null;
  if (!data || typeof data !== 'object') throw failed(text, res.status);
  return data;
}

// The service's protected resource metadata names the issuer (the first one); the issuer's own metadata names the endpoints.
// `urlSetting` names the setting that holds the service URL, for the text of a URL that gives no metadata.
export async function discover(serviceUrl, fetch = globalThis.fetch, urlSetting) {
  const noPrm = named(NO_PRM, urlSetting);
  const prm = await getJson(fetch, `${serviceUrl}/.well-known/oauth-protected-resource`, noPrm);
  if (typeof prm.authorization_servers?.[0] !== 'string') throw failed(noPrm);
  const issuer = secure(prm.authorization_servers[0]);
  const meta = await getJson(fetch, `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`, IDP_UNREADABLE);
  if (meta.issuer !== issuer) throw failed(IDP_REFUSED);
  const scopes = Array.isArray(prm.scopes_supported) ? prm.scopes_supported.filter((s) => typeof s === 'string') : [];
  return { issuer, authorizationEndpoint: secure(meta.authorization_endpoint), tokenEndpoint: secure(meta.token_endpoint), scopes };
}

// 32 random bytes give a 43-character verifier (RFC 7636's minimum length, 256 bits).
export function pkce() {
  const verifier = b64u(randomBytes(32));
  return { verifier, challenge: b64u(sha256(verifier)), state: b64u(randomBytes(32)) };
}

// Hashing first makes both sides 32 bytes, so the compare neither throws on a length difference nor leaks it.
export const sameState = (got, sent) => typeof got === 'string' && timingSafeEqual(sha256(got), sha256(sent));

export function authorizeUrl({ authorizationEndpoint, clientId, redirectUri, scopes, challenge, state }) {
  const url = new URL(authorizationEndpoint);
  const params = { response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: scopes.join(' '), code_challenge: challenge, code_challenge_method: 'S256', state };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

// Listens on 127.0.0.1 only (port 0 picks a free one in tests) and resolves { redirectUri, code, cancel } once it listens.
// `setting` names the setting that changes the port, for the port-in-use message; `clientIdSetting` the client id, for a
// browser that came back with an error.
// `code` settles with the first GET of /callback under the expected Host and with the expected state, then the listener
// closes; it also closes on the timeout and on cancel(). Any other request gets a 404 and changes nothing.
export function waitForCode({ port, state, setting, clientIdSetting, timeoutMs = 120_000 }) {
  return new Promise((listening, refused) => {
    let settle;
    const code = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    code.catch(() => {}); // the caller awaits it later; a failure before that is not unhandled
    let open = true;
    // server.close() also drops idle keep-alive sockets; on timeout or cancel nothing is in flight that must finish.
    const close = () => { open = false; clearTimeout(timer); server.close(); };
    const end = (err) => { if (open) { close(); server.closeAllConnections(); settle.reject(err); } };
    const server = createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      // Any web page can GET this port: only the state we sent ends the wait.
      if (!open || req.method !== 'GET' || url.pathname !== '/callback' || req.headers.host !== `127.0.0.1:${server.address().port}`
        || !sameState(url.searchParams.get('state'), state)) return void res.writeHead(404).end();
      open = false;
      clearTimeout(timer);
      const found = url.searchParams.get('code');
      const ok = Boolean(found) && !url.searchParams.has('error');
      if (ok) settle.resolve(found); else settle.reject(failed(named(BROWSER_ERROR, clientIdSetting)));
      res.writeHead(ok ? 200 : 400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
      // Closed once the page is sent (`connection: close` ends this socket), so the browser gets it whole.
      res.end(ok ? 'Signed in. You can close this tab.' : 'Sign-in failed. You can close this tab.', close);
    });
    const timer = setTimeout(() => end(new ChannelError('channel: sign-in timed out')), timeoutMs);
    server.once('error', (err) => {
      clearTimeout(timer);
      refused(new ChannelError(err.code === 'EADDRINUSE' ? `channel: port ${port} is in use; change ${setting}` : 'channel: could not listen for the sign-in callback'));
    });
    const cancel = () => end(new ChannelError('channel: sign-in cancelled'));
    server.listen(port, '127.0.0.1', () => listening({ redirectUri: `http://127.0.0.1:${server.address().port}/callback`, code, cancel }));
  });
}

// On failure only the status and an `error` of exactly `invalid_grant` are kept; the rest of the body may hold the code
// or a token and is never shown.
async function tokenRequest(tokenEndpoint, form, fetch) {
  let res;
  try {
    res = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(form),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw failed(TOKEN_UNREACHABLE);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw failed(TOKEN_REFUSED, res.status, data?.error === 'invalid_grant' ? 'invalid_grant' : undefined);
  if (typeof data?.access_token !== 'string') throw failed(TOKEN_REFUSED, res.status);
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
    expiresIn: Number.isFinite(data.expires_in) ? Math.max(data.expires_in, MIN_LIFETIME_S) : 300,
  };
}

export const exchangeCode = ({ tokenEndpoint, clientId, redirectUri, code, verifier }, fetch = globalThis.fetch) =>
  tokenRequest(tokenEndpoint, { grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri, code, code_verifier: verifier }, fetch);

export const refresh = ({ tokenEndpoint, clientId, refreshToken }, fetch = globalThis.fetch) =>
  tokenRequest(tokenEndpoint, { grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken }, fetch);
