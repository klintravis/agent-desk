// The team channel's merge gate (openspec comms-events): another desk's hold or open verdict on the channel refuses a merge.
// lib/comms-events.mjs reads the channel (channelRead); this module decides on the posts with the board's rules (lib/board.mjs).
import { SLUG, config, hasOrigin } from './config.mjs';
import { OVERRIDE, holdNote, overrideAt, parseVerdict, read } from './board.mjs';
import { clean } from './common.mjs';
import { channelRead, isObject, plain } from './comms-events.mjs';

// The merge gate's decider over `posts` (oldest first). ctx: { key: the branch's repo key, repo: its repo id, slug, head: the
// full head sha, own: Set of this desk's board line ids, overridden: this desk's board holds a counted MERGE @<head> overrides: }.
// Returns the refusal text, or undefined. In order: a hold on merge-hold (every slug of the repo), a hold on the slug (the newest
// hold note decides, from any author or desk), then another desk's open verdict: per author and desk, a FIXES NEEDED,
// MERGE AFTER FIXES or DO NOT MERGE stays open until that pair posts MERGE @<head>; one that names the head stays open
// past that, until that pair's MERGE @<head> overrides: <why> (the board's headBlock rule). A post whose id is on
// this desk's board is this desk's own, decided by the board's gate. The posts are untrusted: one that is not an object, or
// whose author, slug, text or desk is not plain text, or whose slug is no desk slug, is dropped. Nothing parses the refusal
// back, so an author may hold ':' or ',' (liveClaims drops those for the pane's lines).
export function channelBlock(posts, { key, repo, slug, head, own, overridden }) {
  const ok = posts.filter((p) => isObject(p) && plain(p.author) && plain(p.slug) && SLUG.test(p.slug)
    && plain(p.text) && (p.desk === undefined || plain(p.desk)) && p.repo === key);
  const who = (p) => `${clean(p.author, 100)} (${p.desk === undefined ? '?' : clean(p.desk, 100)})`;
  const holdOf = (s) => {
    const h = ok.findLast((p) => p.slug === s && holdNote(p));
    return h?.text.startsWith('hold: ') ? `${who(h)}: ${clean(h.text.slice(6))}` : undefined;
  };
  const all = holdOf('merge-hold');
  if (all) return `every merge of ${repo} is held on the team channel by ${all}; lift it with desk wt unhold --all`;
  const mine = holdOf(slug);
  if (mine) return `${slug} is held on the team channel by ${mine}; lift it with desk wt unhold ${slug}`;
  if (overridden) return;
  const open = new Map(); // author+desk -> { head: the open blocking verdict naming the head, any: the newest open one }
  for (const p of ok) {
    if (p.kind !== 'verdict' || p.slug !== slug || own.has(p.id)) continue;
    const { word, sha } = parseVerdict(p.text), onHead = !!sha && head.startsWith(sha);
    if (!word || (word === 'MERGE' && !onHead)) continue;
    const pair = JSON.stringify([p.author, p.desk]), o = open.get(pair) ?? {};
    open.set(pair, o);
    if (word !== 'MERGE') {
      o.any = { p, word, sha, onHead };
      if (onHead) o.head = o.any;
    } else {
      o.any = undefined;
      if (OVERRIDE.test(p.text)) o.head = undefined;
    }
  }
  const v = [...open.values()].map((o) => o.head ?? o.any).find(Boolean);
  if (v) return `${who(v.p)} posted ${v.word} @${v.sha?.slice(0, 7) ?? '?'} on the team channel; it clears when they post MERGE @${head.slice(0, 7)}${v.onHead ? ' overrides: <why>' : ''}, or with desk board post verdict ${slug} "MERGE @${head} overrides: <why>"`;
}

const NOT_READ = 'team channel not read: holds and verdicts of other desks were not checked';
// The team channel's merge gate for `slug` at `head` in `repo` (an entry of config().repos): the refusal text (channelBlock), or
// undefined. Nothing with no http backend or no origin (hasOrigin: the config read every merge path has already made). A read that
// is not complete (channelRead) refuses nothing and prints NOT_READ to stderr once.
export async function channelGate(repo, slug, head) {
  if (config().services?.comms?.backend !== 'http' || !hasOrigin(repo)) return;
  const got = await channelRead(repo);
  if (!got) return void console.error(NOT_READ);
  const lines = read();
  return channelBlock(got.posts, { key: got.key, repo: repo.id, slug, head, own: new Set(lines.flatMap((l) => (l.id ? [l.id] : []))), overridden: overrideAt(lines, slug, head) >= 0 });
}
