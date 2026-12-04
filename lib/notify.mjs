// The owner ping: one POST per new owner decision. The URL is a credential: nothing here prints more than its host.
import { secretShaped } from '../hooks/secretpatterns.mjs';

export const notifyOf = (resolved) => (resolved.notifyUrl ? { url: resolved.notifyUrl, format: resolved.notifyFormat.value } : null);

// The id and the title cut at 120; a secret-shaped line sends the id only.
export function pingBody(format, line) {
  const [id, ...rest] = line.split(' ');
  const text = secretShaped(line, line) || !rest.length ? id : `${id} ${rest.join(' ').slice(0, 120)}`;
  if (format === 'ntfy') return { body: text, headers: {} };
  const json = format === 'teams'
    ? { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: { $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.2', body: [{ type: 'TextBlock', text, wrap: true }] } }] }
    : { text: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') };
  return { body: JSON.stringify(json), headers: { 'content-type': 'application/json' } };
}

export const ping = (url, format, line, send = fetch) => send(url, { method: 'POST', ...pingBody(format, line), redirect: 'error', signal: AbortSignal.timeout(5000) });

export const pingHost = (url) => { try { return new URL(url).host; } catch { return 'the notify host'; } };
