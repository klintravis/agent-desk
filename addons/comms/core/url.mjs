// The service URL rules, shared by the extension and `desk comms`. Imports only mcp/client.mjs.
import { ChannelError } from '../mcp/client.mjs';

const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];

// https, or http on the loopback only, and no user or password. Also the sign-in's check of the IdP endpoints.
export function secureUrl(value) {
  const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : null;
  return Boolean(url && !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.includes(url.hostname))));
}

// The URL is never echoed: it may carry credentials. No query or fragment: the routes are appended to it, which either would swallow.
const URL_MESSAGE = 'channel: invalid service URL (needs an https URL without user, password, query or fragment, or http only for 127.0.0.1, localhost or [::1])';
// Same path shapes as idpShaped in lib/config.mjs; here only, since secureUrl also checks the IdP's own token endpoint.
const IDP_MESSAGE = "channel: this looks like the identity provider's URL; the service URL is the comms service's base URL, the one whose /health answers {\"ok\":true}";
export function checkUrl(value) {
  if (!secureUrl(value) || /[?#]/.test(value)) throw new ChannelError(URL_MESSAGE);
  const { pathname } = new URL(value);
  if (/\/(\.well-known|application\/o)\//.test(pathname) || /\/(openid-configuration|authorize|token)$/.test(pathname.replace(/\/+$/, ''))) throw new ChannelError(IDP_MESSAGE);
  return value.replace(/\/+$/, '');
}
