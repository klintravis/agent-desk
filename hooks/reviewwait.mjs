// Review wait guard (T-981): a loop's `desk wt merge` waits while a review-type descendant of that loop is pending, running or waiting.
// A plugin guard on the loop's own shell calls, not a merge gate: the agent list carries no sha. Node-free, like verdictstamp.mjs.
import { firstBraceReading, scan, unquote } from './shellwords.mjs';

// `waiting` is live: held on background work it owns, such as a reviewer's backgrounded `desk wt check`.
const HOLDING = new Set(['pending', 'running', 'waiting']);
const REVIEW_TYPES = new Set(['reviewer', 'verifier', 'validator', 'structure-reviewer']);
const DESK_WORD = /desk(?:\.mjs)?$/i;

/**
 * Whether the command runs `desk wt merge`, read by its words as `names()` in verdictstamp.mjs reads `board post`:
 * a word ending in `desk` or `desk.mjs` (path stripped), then `wt merge`. When the words cannot be read, the same test runs over the text with its
 * quotes taken out, cut at blanks and separators: it fails closed, so a quoted mention beside an open quote is held too. Beside an unreadable ${...}
 * the words are also read as before T-1055 (it ends at its first }), and either reading holds (ruling 3).
 * @param {string} cmd @param {string} [tool] PowerShell reads its own quotes and escapes
 */
export function runsMerge(cmd, tool) {
  const ps = /powershell/i.test(tool ?? '');
  const words = (firstBrace) => scan(cmd, ps, false, firstBrace).filter(Array.isArray).map((seg) => seg.map((w) => w.t)); // '(' and ')' around a subshell dropped
  let segs;
  try { segs = words(false); } catch (e) {
    segs = [unquote(cmd).split(/[\s;&|()]+/), ...firstBraceReading(() => words(true), e)];
  }
  return segs.some((t) => t.some((x, i) => DESK_WORD.test(x.split(/[\\/]/).at(-1) ?? '') && t[i + 1] === 'wt' && t[i + 2] === 'merge'));
}

/**
 * The denial when a descendant of the calling loop (the main loop: no id, no parentId) is a review type, read after
 * its last `:`, and pending, running or waiting; else null. A chain that meets a parent missing from the list, or a
 * cycle, does not reach the caller.
 * @param {{ id: string, type: string, status: string, parentId?: string }[]} list @param {string | undefined} agentId
 */
export function reviewWait(list, agentId) {
  const type = (/** @type {{ type: string }} */ a) => a.type.split(':').at(-1) ?? '';
  const byId = new Map(list.map((a) => [a.id, a]));
  const under = (/** @type {{ parentId?: string }} */ a) => {
    const seen = new Set();
    for (let p = a.parentId; ; p = byId.get(p)?.parentId) {
      if (p === agentId) return true;
      if (p === undefined || seen.has(p) || !byId.has(p)) return false;
      seen.add(p);
    }
  };
  const held = list.find((a) => HOLDING.has(a.status) && REVIEW_TYPES.has(type(a)) && under(a));
  return held ? `a reviewer of this loop is still running (${type(held)}): wait for its report, then merge` : null;
}
