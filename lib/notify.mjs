// The owner ping: one POST per new owner decision. The URL is a credential: nothing here prints more than its host.
import { hasSecret } from '../hooks/secretpatterns.mjs';

export const notifyOf = (resolved) => (resolved.notify.url ? { url: resolved.notify.url, format: resolved.notify.format.value } : null);

// The id and the title cut at 120; a secret-shaped line sends the id only.
export function pingBody(format, line) {
  const [id, ...rest] = line.split(' ');
  const text = hasSecret(line) || !rest.length ? id : `${id} ${rest.join(' ').slice(0, 120)}`;
  if (format === 'ntfy') return { body: text, headers: {} };
  const out = format === 'slack' ? text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : text;
  return { body: JSON.stringify({ text: out }), headers: { 'content-type': 'application/json' } };
}

export const ping = (url, format, line, send = fetch) => send(url, { method: 'POST', ...pingBody(format, line), redirect: 'error', signal: AbortSignal.timeout(5000) });

export const pingHost = (url) => { try { return new URL(url).host; } catch { return 'the notify host'; } };
