// Notification hook (permission_prompt, idle_prompt): stamps the session as waiting on the owner.
// Usage: node waiting-stamp.mjs <scratchDir>. Writes <scratchDir>/waiting/<session_id>.json = { type, at }, never the message or title.
// The input is untrusted: the id becomes a file name, so it must look like an id. Any failure is silent, exit 0.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

try {
  let raw = '';
  for await (const c of process.stdin) raw += c;
  const { session_id: id, notification_type: type } = JSON.parse(raw);
  if (/^[0-9a-f-]{8,64}$/.test(id) && typeof type === 'string') {
    const dir = join(process.argv[2], 'waiting');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ type, at: new Date().toISOString() }));
  }
} catch { /* a hook must never disturb the session */ }
