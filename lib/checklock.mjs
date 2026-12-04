// The rank of a finish's check in the slot queue (lib/slots.mjs aheadOf): the lower, the sooner it takes a freed slot.
//  -1: the slug's stack record (lib/board.mjs formed) names this head as its own or formed one: wt merge --ready lands it next.
//   0: a MERGE on this head and 0 behind its base: the check is the last thing before the merge.
//   2: behind its base and sharing a changed file (outside the bookkeeping files) with another open worktree: it rebases onto that merge and checks again.
//   3: the newest verdict of the slug's cycle is FIXES NEEDED on this head: a fix commit follows, so this check goes after every other full one.
//   1: everything else (a check given no rank is written as 1).
import { cycle, formed, lastVerdict, mergeOk, parseVerdict, read } from './board.mjs';
import { git, tryOr } from './common.mjs';
import { bookkeeping, changedMap } from './overlap.mjs';

// The git part of the last checkRank: wt finish ranks one head and waits in the same process, so rankNow re-reads only the board on each poll.
// shortcut: the git part (how far behind, the shared files) is read once, when the wait starts; a waiter that falls behind keeps its 0-behind part,
// and a rank 2 waiter can wait as long as nearer branches keep arriving, its own limit starting only once it holds a slot.
let last;

// `base` is a local ref (no fetch); `changed` is called only for a branch that is behind, as it runs git in every worktree.
// `behind`: the HEAD..base count when the caller already read it with nothing moved since.
export function checkRank({ slug, dir, head, base, changed = changedMap, behind = tryOr(() => Number(git(dir, 'rev-list', '--count', `HEAD..${base}`)), NaN) }) {
  let part = 1;
  if (behind === 0) part = 'near';
  else if (behind > 0) {
    const all = changed(), mine = all.get(slug) ?? new Set();
    const shared = (f) => mine.has(f) && !bookkeeping(f);
    if ([...all].some(([s, files]) => s !== slug && [...files].some(shared))) part = 2;
  }
  last = { slug, head, part };
  return rankNow(read(), slug, head, 1);
}

// The rank from board `lines` over the git part checkRank remembered for this slug and head; `start` when it has none, never below 0
// (a waiter that began at -1 drops back once its stack record stops naming it). The record needs no git part, so a `last` of another finish cannot reset it.
export function rankNow(lines, slug, head, start) {
  const { word, sha } = parseVerdict(lastVerdict(cycle(lines, slug), slug)?.text);
  if (word === 'FIXES NEEDED' && sha && head.startsWith(sha)) return 3;
  const rec = formed(lines, slug);
  if (rec && (head.startsWith(rec.own) || head.startsWith(rec.formed))) return -1;
  if (last?.slug !== slug || last.head !== head) return start < 0 ? 1 : start;
  if (last.part === 'near') return mergeOk(lines, slug, head) ? 1 : 0;
  return last.part;
}
