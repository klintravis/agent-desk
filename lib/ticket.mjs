// desk ticket: tickets.jsonl (an index, committed, one folded record per slug) and tickets/<slug>/ticket.md (the research desk's ticket file).
// TICKET: ticket add <slug> <title words> [--source ..]  |  list [--status s]  |  show <slug>  |  set <slug> [--status s] [--title ..] [--source ..] [--note ..]
//         ticket split <slug> <todo title words> [todo add flags except --note]   (adds a todo noting `context: tickets/<slug>/ticket.md`)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { secretShaped } from '../hooks/secretpatterns.mjs';
import { deskHome, config, repoFor, SLUG } from './config.mjs';
import { schema } from './schema.mjs';
import { at, me, clean, readJsonl, appendJsonl, tryOr } from './common.mjs';
import { fold, todos, todo, takeLock, dropLock } from './todo.mjs';

const TICKETS = at('tickets.jsonl');
export const tickets = () => fold(readJsonl(TICKETS()));
const STATES = schema('tickets').properties.set.properties.status.enum;
const DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)$/; // SLUG accepts them; Windows cannot make such a folder
const die = (m) => { console.error(m); process.exit(1); };
// The uncut text, raw and as clean() stores it (bidi controls become spaces) and without its Cf characters (a soft hyphen can split a key): a cut could drop a private key's END marker.
// Never echo it: tickets.jsonl is committed.
const noSecret = (field, raw) => { if (secretShaped(raw, clean(raw, Infinity))) die(`the ${field} holds something shaped like a secret, and tickets.jsonl is committed; remove it. Nothing was recorded`); };
const ctxNote = (slug) => `context: tickets/${slug}/ticket.md`;

// fn must not call process.exit (it would skip the release and leave a stale lock); it returns an error text to print after.
function locked(fn) {
  const lock = `${TICKETS()}.lock`;
  const token = takeLock(lock);
  try { return fn(); } finally { dropLock(lock, token); }
}
const put = (id, set) => appendJsonl(TICKETS(), { ts: new Date().toISOString(), from: me(), id, set });

function parse(argv, allowed) {
  const f = {}, rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { rest.push(argv[i]); continue; }
    const k = argv[i].slice(2);
    if (!allowed.includes(k)) die(`unknown flag --${k}; this command takes ${allowed.map((a) => '--' + a).join(' ') || 'no flags'}`);
    if (argv[++i] === undefined) die(`--${k} needs a value`);
    noSecret(`--${k}`, argv[i]);
    f[k] = clean(argv[i], k === 'note' ? 1000 : 160);
    if (!f[k]) die(`--${k} needs a value`);
  }
  if ('status' in f && !STATES.includes(f.status)) die(`--status must be one of ${STATES.join(', ')}`);
  return { f, rest };
}

// Stored ids plus todos linked only by their context note (a split whose second write failed, or a todo added by hand).
const linked = (x, all) => [...new Set([...(x.todos ?? []), ...[...all.values()].filter((t) => t.notes.some((n) => n.endsWith(`: ${ctxNote(x.id)}`))).map((t) => t.id)])]
  .sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
const line = (x, all = todos()) => `${x.id} [${x.status}] ${x.title}${linked(x, all).map((t) => ` ${t}`).join('')}`;

export function ticketsLine(list) {
  const n = (s) => list.filter((x) => x.status === s);
  const ready = n('ready');
  if (!n('shaping').length && !ready.length) return [];
  return [`- Tickets: ${n('shaping').length} shaping, ${ready.length} ready${ready.length ? ` (${ready.map((x) => x.id).join(', ')})` : ''}`];
}

const template = (title) => `---\ncontainer: ${tryOr(() => repoFor(config()).id, 'desk')}\nkind: feature\npriority: 3\n---\n# ${title}\n\n## Problem\n\n## End user\n\n## Shape\n\n## Open questions\n\n## Acceptance\n`;

export function ticket([cmd, ...argv]) {
  const need = (slug) => tickets().get(slug) ?? die(`no ticket ${slug}`);
  if (cmd === 'add') {
    const { f, rest: [slug = '', ...words] } = parse(argv, ['source']);
    noSecret('title', words.join(' '));
    const title = clean(words.join(' '), 160);
    if (!SLUG.test(slug) || DEVICE.test(slug)) die(`"${clean(slug, 60)}" is not a ticket slug (lowercase letters, digits, hyphens; not a Windows device name)`);
    if (!title) die('ticket add needs a title');
    let kept = false;
    const err = locked(() => {
      if (tickets().has(slug)) return `ticket ${slug} exists`;
      mkdirSync(join(deskHome(), 'tickets', slug), { recursive: true });
      try { writeFileSync(join(deskHome(), 'tickets', slug, 'ticket.md'), template(title), { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; kept = true; }
      put(slug, { title, status: 'idea', ...(f.source && { source: f.source }) });
    });
    if (err) die(err);
    console.log(`${slug} [idea] ${title}` + (kept ? `\nkept tickets/${slug}/ticket.md` : ''));
  } else if (cmd === 'list') {
    const { f } = parse(argv, ['status']);
    const all = todos();
    for (const x of tickets().values()) if (!f.status || x.status === f.status) console.log(line(x, all));
  } else if (cmd === 'show') {
    const x = need(argv[0]);
    console.log([line(x), `file: ${join('tickets', x.id, 'ticket.md')}`, ...(x.source ? [`source: ${x.source}`] : []), ...x.notes.map((n) => `  ${n}`)].join('\n'));
  } else if (cmd === 'set') {
    const { f, rest } = parse(argv, ['status', 'title', 'source', 'note']);
    if (rest.length !== 1 || !Object.keys(f).length) die('usage: ticket set <slug> [--status s] [--title ..] [--source ..] [--note ..]');
    need(rest[0]);
    locked(() => put(rest[0], f));
    console.log(line(need(rest[0])));
  } else if (cmd === 'split') {
    const x = need(argv[0]);
    if (['parked', 'dropped'].includes(x.status)) die(`ticket ${x.id} is ${x.status}; set it to ready first`);
    if (argv.includes('--note')) die('ticket split adds its own context note; add another with `todo note`');
    const before = new Set(todos().keys());
    todo(['add', '--note', ctxNote(x.id), ...argv.slice(1)]);
    const id = [...todos().values()].filter((t) => !before.has(t.id) && t.notes[0]?.endsWith(`: ${ctxNote(x.id)}`))
      .map((t) => t.id).sort((a, b) => Number(b.slice(2)) - Number(a.slice(2)))[0];
    if (!id) die(`the todo was added but its id was not found; \`ticket show ${x.id}\` still lists it by its note`);
    locked(() => put(x.id, { status: 'split', todos: [...(tickets().get(x.id).todos ?? []), id] }));
    console.log(line(need(x.id)));
  } else die('usage: desk ticket add|list|show|set|split ...');
}
