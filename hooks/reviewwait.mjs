// Review wait guard (T-981): a loop's `desk wt merge` waits while a review-type descendant of that loop that belongs to the merge is pending,
// running or waiting (T-1139): one under the lead of a slug it names, one under no lead, or one under a lead whose description names no slug.
// A `--ready` merge names no slug: there one under the lead of a slug it does not `--skip` holds, and the denial names the --skip to run (T-1171).
// A plugin guard on the loop's own shell calls, not a merge gate: the agent list carries no sha or slug. Node-free, like verdictstamp.mjs.
import { REVIEW_TYPES } from './agenttypes.mjs';
import { firstBraceReading, scan, unquote } from './shellwords.mjs';

// `waiting` is live: held on background work it owns, such as a reviewer's backgrounded `desk wt check`.
const HOLDING = new Set(['pending', 'running', 'waiting']);
const DESK_WORD = /desk(?:\.mjs)?$/i;
const SLUG = /^[a-z0-9][a-z0-9-]*$/; // lib/config.mjs SLUG, copied: this module stays Node-free

/** @param {string} cmd @param {boolean} ps @param {boolean} firstBrace */
const segWords = (cmd, ps, firstBrace) => scan(cmd, ps, false, firstBrace).filter(Array.isArray).map((seg) => seg.map((w) => w.t)); // '(' and ')' around a subshell dropped
/** The index of the desk word that starts `<desk> wt merge` in one segment's words, or -1. @param {string[]} t */
const mergeAt = (t) => t.findIndex((x, i) => DESK_WORD.test(x.split(/[\\/]/).at(-1) ?? '') && t[i + 1] === 'wt' && t[i + 2] === 'merge');

/**
 * Whether the command runs `desk wt merge`, read by its words as `names()` in verdictstamp.mjs reads `board post`:
 * a word ending in `desk` or `desk.mjs` (path stripped), then `wt merge`. When the words cannot be read, the same test runs over the text with its
 * quotes taken out, cut at blanks and separators: it fails closed, so a quoted mention beside an open quote is held too. Beside an unreadable ${...}
 * the words are also read as before T-1055 (it ends at its first }), and either reading holds (ruling 3).
 * @param {string} cmd @param {string} [tool] PowerShell reads its own quotes and escapes
 */
export function runsMerge(cmd, tool) {
  const ps = /powershell/i.test(tool ?? '');
  let segs;
  try { segs = segWords(cmd, ps, false); } catch (e) {
    segs = [unquote(cmd).split(/[\s;&|()]+/), ...firstBraceReading(() => segWords(cmd, ps, true), e)];
  }
  return segs.some((t) => mergeAt(t) >= 0);
}

// An allowlist over the whole command, not a reading of its words: each word reader let through a form whose slug differs from what desk merges.
// Bash reads a double-quoted PATH as written (no $, backtick, backslash or quote in it); in PowerShell a quoted first word is a string, not a command.
// --repo only after the slugs: before them wt() reads no slug, so the command merges nothing (lib/wt.mjs wt()).
const PATH = String.raw`[\w.:/-]*/`;
const LAUNCHER = String.raw`(?:${PATH})?desk|node[ \t]+${PATH}desk\.mjs`;
const QUOTED = String.raw`"(?:${PATH})?desk"|node[ \t]+"${PATH}desk\.mjs"`;
const PS_LAUNCHER = String.raw`\$env:DESK_HOME = '[\w.:\\/-]+'; node '[\w.:\\/-]+[\\/]desk\.mjs'`;
const SLUGS = String.raw`([a-z0-9][a-z0-9-]*(?:[ \t]+[a-z0-9][a-z0-9-]*)*)`;
const READY = String.raw`--ready(?:[ \t]+--skip[ \t]+([a-z0-9][a-z0-9-]*(?:,[a-z0-9][a-z0-9-]*)*))?`;
const REPO = String.raw`(?:[ \t]+--repo[ \t]+([a-z0-9][a-z0-9-]*))?`;
const literalMerge = (/** @type {string} */ launcher, /** @type {string} */ args) => new RegExp(String.raw`^[ \t]*(?:${launcher})[ \t]+wt[ \t]+merge[ \t]+${args}${REPO}[ \t]*$`);
const BASH_MERGE = literalMerge(`${LAUNCHER}|${QUOTED}`, SLUGS);
const PS_MERGE = literalMerge(`${LAUNCHER}|${PS_LAUNCHER}`, SLUGS);
const BASH_READY = literalMerge(`${LAUNCHER}|${QUOTED}`, READY);
const PS_READY = literalMerge(`${LAUNCHER}|${PS_LAUNCHER}`, READY);

/**
 * The slugs a `desk wt merge` command names, merged slug first, read only when the whole command is `<launcher> wt merge <slug>... [--repo <id>]`:
 * `desk`, `<path>/desk` or `node <path>/desk.mjs` with a plain path, in Bash and Monitor also with that path in double quotes,
 * or in PowerShell the `$env:DESK_HOME = '<path>'; node '<path>\desk.mjs'` form. One `--repo <id>` after the slugs picks the repo, not the slug.
 * Anything else is null, and every review-type descendant holds the merge: any other flag (`--into`, `--repo` first; `--ready` is readyMerge's),
 * a single quote, a quoted slug, `$`, a pipe, a separator, a prefix (`cd ... &&`, `FOO=1`), a newline.
 * @param {string} cmd @param {string} [tool] @returns {string[] | null}
 */
export function mergeSlugs(cmd, tool) {
  const m = (/powershell/i.test(tool ?? '') ? PS_MERGE : BASH_MERGE).exec(cmd);
  return m ? m[1].split(/[ \t]+/) : null;
}

/**
 * The ready merge `<launcher> wt merge --ready [--skip <slug>[,<slug>...]] [--repo <id>]`, the launchers as in mergeSlugs, in that order only,
 * `--skip` one word of slugs joined by single commas: its skipped slugs and repo id (empty when absent). Anything else is null, as there.
 * @param {string} cmd @param {string} [tool] @returns {{ skip: string[], repo: string } | null}
 */
export function readyMerge(cmd, tool) {
  const m = (/powershell/i.test(tool ?? '') ? PS_READY : BASH_READY).exec(cmd);
  return m ? { skip: m[1]?.split(',') ?? [], repo: m[2] ?? '' } : null;
}

/**
 * The denial when a descendant of the calling loop (the main loop: no id, no parentId) is a review type, read after its last `:`,
 * pending, running or waiting, and holds this merge; else null. The first such agent in the list picks the text. It holds when
 * `target` is null, undefined or empty (the command was not read), when no `lead` lies between it and the caller, when that nearest lead's
 * description is not `Lead <slug> ...`, or when that slug is one of the named slugs. Under a ready merge (readyMerge) that slug is busy, and
 * the merge is held when a busy slug is not skipped, by one text naming every busy slug in a `--skip` to run. A chain that meets a parent
 * missing from the list, or a cycle, does not reach the caller. The caller itself is never read as a lead, so a lead's own reviewers hold its every merge.
 * @param {{ id: string, type: string, description?: string, status: string, parentId?: string }[]} list @param {string | undefined} agentId
 * @param {string[] | { skip: string[], repo: string } | null} [target] from mergeSlugs, or readyMerge
 */
export function reviewWait(list, agentId, target) {
  const ready = Array.isArray(target) ? null : target, slugs = Array.isArray(target) ? target : [], busy = new Set();
  const type = (/** @type {{ type: string }} */ a) => a.type.split(':').at(-1) ?? '';
  const byId = new Map(list.map((a) => [a.id, a]));
  /** false: the chain does not reach the caller; null: no lead between. @param {{ parentId?: string }} a */
  const nearestLead = (a) => {
    const seen = new Set();
    let lead = null;
    for (let p = a.parentId; ; ) {
      if (p === agentId) return lead;
      const q = p === undefined || seen.has(p) ? undefined : byId.get(p);
      if (!q) return false;
      seen.add(p);
      if (!lead && type(q) === 'lead') lead = q;
      p = q.parentId;
    }
  };
  for (const a of list) {
    if (!HOLDING.has(a.status) || !REVIEW_TYPES.has(type(a))) continue;
    const lead = nearestLead(a);
    if (lead === false) continue;
    const t = type(a);
    if (!slugs.length && (!ready || lead === null)) return `a reviewer of this loop is still running (${t}): wait for its report, then merge`;
    if (lead === null) return `a reviewer of this loop is still running (${t}) and holds every merge, ${slugs[0]} included: wait for its report, then merge`;
    const [first, slug = ''] = (lead.description ?? '').trim().split(/\s+/);
    if (first !== 'Lead' || !SLUG.test(slug)) return `a reviewer under a lead whose description names no slug (want "Lead <slug> T-n") is still running (${t}) and holds every merge: wait for its report, then merge`;
    if (ready) busy.add(slug);
    else if (slugs.includes(slug)) return `a reviewer of ${slug} is still running (${t}): wait for its report, then merge`;
  }
  const names = [...busy].sort();
  return ready && names.some((s) => !ready.skip.includes(s)) ? `reviewers of ${names.join(', ')} are still running: run desk wt merge --ready --skip ${names.join(',')}${ready.repo ? ` --repo ${ready.repo}` : ''}` : null;
}
