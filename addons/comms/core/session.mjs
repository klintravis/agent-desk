// The signed-in session: the access token in memory, the refresh token in the host's store, and a fetch that signs service requests.
// Never imports `vscode`. Ports: secret { get, store, delete } holds the one stored value, settings() -> { url, clientId, callbackPort },
// portSetting, urlSetting and clientIdSetting name the settings behind callbackPort, url and clientId, for error texts; open(url) sends the user to the browser (false: it did not),
// changed() tells the host the session came or went.
// No id token is read: who is signed in comes from the service (`GET /channels` `you`, design D11).
import { ChannelError, redact } from '../mcp/client.mjs';
import { authorizeUrl, discover, exchangeCode, pkce, refresh, waitForCode } from './signin.mjs';

const SKEW_MS = 30_000;
const TIMEOUT_MS = 10_000;
const SCOPES = ['openid', 'profile', 'email', 'offline_access'];
const signedOut = () => new ChannelError('channel: signed out; sign in again', { status: 401 });
// A missing `forUrl` passes; an unparsable one never matches.
const sameOrigin = (forUrl, s) => forUrl === undefined || (URL.canParse(forUrl) && URL.canParse(s.url) && new URL(forUrl).origin === new URL(s.url).origin);
const cancelled = () => new ChannelError('channel: sign-in cancelled');

export function createSession({ secret, fetch = globalThis.fetch, now = Date.now, settings, portSetting, urlSetting, clientIdSetting, open, changed = () => {} }) {
  let access, refreshing, signing, cancelPending, signOuts = 0;
  const key = (s) => `${s.url}|${s.clientId}`;

  // The one stored secret { url, clientId, issuer, token }: used only for the URL and client it was issued for, and
  // only at the issuer it came from (checked against discovery before each refresh).
  async function stored(s) {
    try {
      const v = JSON.parse(await secret.get());
      return v?.url === s.url && v.clientId === s.clientId && typeof v.issuer === 'string' && typeof v.token === 'string' ? v : undefined;
    } catch { return undefined; }
  }

  // The port's optional lock(fn) runs fn while no other process refreshes, signs in or signs out over the same store.
  // It is not re-entrant: adopt and drop below never take it, their callers do.
  const locked = (fn) => (secret.lock ? secret.lock(fn) : fn());

  // `live` is checked once the store is done, with no await between it and setting `access`, so no caller sees a token it vetoes.
  async function adopt(tokens, issuer, s, refreshToken, live = () => true) {
    await secret.store(JSON.stringify({ url: s.url, clientId: s.clientId, issuer, token: refreshToken }));
    if (live()) access = { token: tokens.accessToken, expiresAt: now() + tokens.expiresIn * 1000, key: key(s) };
  }

  async function drop() {
    await secret.delete();
    changed();
  }

  // After a sign-out vetoed a store: without a lock the sign-out's delete can land before the store; a token stored since is another session's.
  async function forget(s, refreshToken) {
    if ((await stored(s))?.token === refreshToken) await secret.delete();
  }

  // Counted before the wait for the lock, so a refresh in flight in this process stores nothing.
  async function dropSession() {
    signOuts += 1;
    access = undefined;
    await locked(drop);
  }

  async function doRefresh(s) {
    const epoch = signOuts;
    // Read before discovery too, so a run that is not signed in contacts nothing and takes no lock.
    if (!(await stored(s))) { access = undefined; throw signedOut(); }
    const ep = await discover(s.url, fetch, urlSetting);
    return locked(async () => {
      if (epoch !== signOuts) throw signedOut(); // signed out during discovery: a token stored since is a new session's
      // Read again under the lock: another process may have rotated the token or signed out meanwhile.
      const prior = await stored(s);
      if (!prior) { access = undefined; throw signedOut(); }
      if (ep.issuer !== prior.issuer) { access = undefined; throw signedOut(); } // the refresh token never goes to another IdP
      // `invalid_grant` ends the session, unless another window rotated the token meanwhile: the newer one gets one try.
      const spend = async (from, retry) => {
        try {
          return { from, tokens: await refresh({ tokenEndpoint: ep.tokenEndpoint, clientId: s.clientId, refreshToken: from.token }, fetch) };
        } catch (err) {
          if (err.code !== 'invalid_grant') throw err; // the IdP is down or refused the client: keep the refresh token
          const latest = await stored(s);
          if (retry && latest && latest.token !== from.token && latest.issuer === from.issuer) return spend(latest, false);
          signOuts += 1;
          access = undefined;
          await drop();
          throw signedOut();
        }
      };
      const live = () => epoch === signOuts;
      const { from, tokens } = await spend(prior, true);
      if (!live()) throw signedOut(); // signed out while this refresh ran: store nothing
      const refreshToken = tokens.refreshToken ?? from.token;
      await adopt(tokens, ep.issuer, s, refreshToken, live);
      if (!live()) { // signed out while adopt stored: the access token was never kept
        await forget(s, refreshToken);
        throw signedOut();
      }
      return tokens.accessToken; // not `access.token`: another sign-in may have replaced `access` for other settings meanwhile
    });
  }

  // One refresh at a time: concurrent callers share it, so a rotated refresh token is never spent twice. `stale` is the
  // access token a 401 answered; when another caller already replaced it, the new one is used without a refresh.
  // `forUrl` is the URL the token is for: another origin than the settings' is signed out (status 401, so signedFetch
  // answers signed out, not service down). The refresh is shared only among callers with the same key; another key's
  // caller waits for it, then goes back through the check, so a refresh token is never spent twice.
  async function refreshNow(stale, forUrl, s = settings()) {
    for (;; s = settings()) {
      if (!sameOrigin(forUrl, s)) throw signedOut();
      const k = key(s);
      if (stale !== undefined && access?.key === k && access.token !== stale && access.expiresAt - now() > SKEW_MS) return access.token;
      if (!refreshing) {
        const entry = { key: k, promise: doRefresh(s).finally(() => { if (refreshing === entry) refreshing = undefined; }) };
        return (refreshing = entry).promise;
      }
      if (refreshing.key === k) return refreshing.promise;
      await refreshing.promise.catch(() => {});
    }
  }

  async function doSignIn(signal) {
    const s = settings();
    const ep = await discover(s.url, fetch, urlSetting);
    const p = pkce();
    const { redirectUri, code, cancel } = await waitForCode({ port: s.callbackPort, state: p.state, setting: portSetting, clientIdSetting });
    cancelPending = cancel;
    const onAbort = () => cancel();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      if (signal?.aborted) throw cancelled();
      const opened = await open(authorizeUrl({ authorizationEndpoint: ep.authorizationEndpoint, clientId: s.clientId, redirectUri, scopes: ep.scopes.length ? ep.scopes : SCOPES, ...p }));
      if (opened === false) throw cancelled();
      const tokens = await exchangeCode({ tokenEndpoint: ep.tokenEndpoint, clientId: s.clientId, redirectUri, code: await code, verifier: p.verifier }, fetch);
      // Without a refresh token the session would end with the access token and nothing would mark it signed in.
      if (!tokens.refreshToken) throw new ChannelError('channel: sign-in gave no refresh token; the identity provider must allow offline_access');
      // Counted after the exchange: a sign-out before it does not veto a sign-in the user asked for since.
      const epoch = signOuts;
      const live = () => epoch === signOuts;
      await locked(async () => {
        await adopt(tokens, ep.issuer, s, tokens.refreshToken, live);
        if (!live()) { await forget(s, tokens.refreshToken); throw signedOut(); }
      });
      changed();
    } finally {
      cancel(); // a no-op once the callback came; frees the port on any other way out
      signal?.removeEventListener('abort', onAbort);
      cancelPending = undefined;
    }
  }

  return {
    // `signal` aborts a pending sign-in and frees the callback port.
    signIn: (signal) => (signing ??= doSignIn(signal).finally(() => { signing = undefined; })),
    refreshNow,
    // The access token for the next request; a refresh first when none is in memory, it is about to expire, or the
    // settings no longer match the ones it was issued for.
    async token(forUrl) {
      const s = settings();
      if (!sameOrigin(forUrl, s)) throw signedOut();
      if (access?.key === key(s) && access.expiresAt - now() > SKEW_MS) return access.token;
      return refreshNow(undefined, forUrl, s);
    },
    // Signed in means a refresh token for the current URL and client is stored; the host picks the signed-in path on it.
    signedIn: async () => Boolean(await stored(settings())),
    signOut: dropSession,
    // The host heard the store change (another window, or this one late). Emptied for the current settings while this
    // session holds a token for them or refreshes: signed out elsewhere, so memory goes as on a local sign-out, with no
    // delete and no changed(). After a local sign-out neither holds, so this window's own late event never vetoes its next
    // sign-in. Any refresh counts: the store has one slot, so an older settings' refresh may be the one emptied.
    // shortcut: until this runs a request still carries the old access token. Every local window shares the port's lock
    // file, whatever its profile; windows whose extension host runs on another machine (Remote SSH, WSL, a container)
    // do not, so between them a refresh's store can still land after a sign-out's delete; upgrade when a host gives a
    // lock across machines.
    async storeChanged() {
      const s = settings();
      if (access?.key !== key(s) && !refreshing) return;
      const epoch = signOuts;
      if (!(await stored(s)) && epoch === signOuts) {
        signOuts += 1;
        access = undefined;
      }
    },
    dispose: () => cancelPending?.(),
  };
}

const synthetic = (status) => new Response(JSON.stringify({ error: 'sign-in' }), { status });

// The fetch for client.mjs's service requests: it signs each request with the session's token, refreshes once and retries once on a 401,
// and answers a failed session as 401 (signed out) or 503, so the caller's plain-word table applies. Each send gets its own
// timeout, since a refresh before it can take longer than the caller's. An error body is scrubbed of every token this call used.
export function signedFetch(session, api = globalThis.fetch) {
  return async (url, init) => {
    const used = [];
    const send = (token) => {
      used.push(token);
      return api(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    };
    let res;
    try {
      const first = await session.token(url);
      res = await send(first);
      if (res.status === 401) res = await send(await session.refreshNow(first, url));
    } catch (err) {
      if (!(err instanceof ChannelError)) throw err;
      return synthetic(err.status === 401 ? 401 : 503);
    }
    if (res.ok) return res;
    const text = used.reduce((t, token) => redact(t, token), await res.text());
    const wait = res.headers.get('retry-after');
    return new Response(text, { status: res.status, headers: wait ? { 'retry-after': wait } : {} });
  };
}
