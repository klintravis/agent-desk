// The Desk pane's status rules: how `desk status --json` becomes tones, order and words. Shared by the pane (hooks/pane.tsx)
// and the VS Code view (vscode/viewmodel.mjs). Node-free and import-free; vscode/statusrules.mjs is a byte-equal copy (the vsix
// packages only vscode/, a test keeps the two equal).

// @ts-check
// The types are comments: the vsix copy has no ../types and never runs them.
/** @typedef {import('../types').DeskStatus} DeskStatus */
/** @typedef {DeskStatus['branches'][number]} Branch */

// A review branch's PR as one phrase, shared by `desk status` and the Desk pane.
// `stale`: the merged PR does not hold the branch's head, so there is nothing to close.
/**
 * @param {string} slug
 * @param {NonNullable<Branch['pr']>} pr
 */
export const prText = (slug, pr) => (pr.state === 'OPEN' ? `PR #${pr.number} open, a person merges`
  : pr.state === 'MERGED' ? `PR #${pr.number} merged${pr.stale ? '' : `: desk wt merge ${slug} to close`}` : `PR #${pr.number} closed unmerged`)

/** @param {number} n */
export const tok = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}k`)
/** @param {number} n */
export const count = (n) => (n < 1e3 ? String(n) : tok(n)) // tok rounds 350 to 0k

/** @typedef {'err' | 'warn' | 'ok' | 'info'} Tone */
/** @param {NonNullable<DeskStatus['teammatePrs']>[number]} t @returns {Tone} */
export const teammateTone = (t) => (t.ci === 'failure' || t.ci === 'error' ? 'err' : t.ci === 'success' ? 'ok' : 'warn')
// A branch's PR review: the tone and the words of its pill. `NONE` (no review yet) has no pill; `action` is what makes the branch need
// action: a person asked for changes, or left threads open.
/** @param {NonNullable<DeskStatus['prs']>[number]} p */
export function reviewOf(p) {
  const asked = p.decision === 'CHANGES_REQUESTED'
  const tone = /** @type {Tone} */ (asked ? 'err' : p.decision === 'APPROVED' && !p.unresolved && !p.sinceHead ? 'ok' : 'warn')
  const words = [asked ? 'changes requested' : p.decision === 'APPROVED' ? 'approved' : p.decision === 'REVIEW_REQUIRED' ? 'review required' : '',
    p.unresolved && `${p.unresolved} unresolved`, p.sinceHead && `${p.sinceHead} new`].filter(Boolean)
  return { tone, text: words.join(' · '), action: asked || p.unresolved > 0 }
}
// Where a branch stands is computed once, by `desk status --json` (branchWord in lib/board.mjs, the rule `wt merge` uses); this only
// gives the word a tone, a group and a phrase (`one` beside it for a count of 1). The table order is the attention-line and the sort
// order; an unknown CI counts as action.
/** @typedef {{ word: string, tone: Tone, group: 'action' | 'ready' | 'progress', phrase: string, one: string }} Look */
/** @type {readonly Look[]} */
export const LOOK = [
  { word: 'CI failed', tone: 'err', group: 'action', phrase: 'CI failed', one: 'CI failed' },
  { word: 'check failed', tone: 'err', group: 'action', phrase: 'check failed', one: 'check failed' },
  { word: 'fixes needed', tone: 'err', group: 'action', phrase: 'fixes needed', one: 'fixes needed' },
  { word: 'CI unknown', tone: 'warn', group: 'action', phrase: 'CI unknown', one: 'CI unknown' },
  { word: 'no CI yet', tone: 'warn', group: 'action', phrase: 'no CI run', one: 'no CI run' },
  { word: 'CI stale', tone: 'warn', group: 'action', phrase: 'CI not on head', one: 'CI not on head' },
  { word: 'rebase', tone: 'warn', group: 'action', phrase: 'to rebase', one: 'to rebase' },
  { word: 'not pushed', tone: 'warn', group: 'action', phrase: 'not pushed', one: 'not pushed' },
  { word: 'needs review', tone: 'warn', group: 'action', phrase: 'need review', one: 'needs review' },
  { word: 'check stopped', tone: 'warn', group: 'action', phrase: 'check stopped', one: 'check stopped' },
  { word: 'not checked', tone: 'warn', group: 'action', phrase: 'not checked', one: 'not checked' },
  { word: 'not proved', tone: 'warn', group: 'action', phrase: 'not proved', one: 'not proved' },
  { word: 'held', tone: 'warn', group: 'action', phrase: 'held', one: 'held' },
  { word: 'ready', tone: 'ok', group: 'ready', phrase: 'ready to merge', one: 'ready to merge' },
  { word: 'CI running', tone: 'info', group: 'progress', phrase: '', one: '' },
]
/** @type {Look} */
const OTHER = { word: '', tone: 'info', group: 'progress', phrase: '', one: '' } // `review <repo>#<n>` and any word a newer CLI adds
/**
 * `order` is the row's place in LOOK, a word outside it last.
 * @param {Pick<Branch, 'state'>} b
 */
export function branchState(b) {
  const word = b.state || 'CI unknown' // an older desk CLI sends no state
  const i = LOOK.findIndex((x) => x.word === word)
  return { ...(LOOK[i] ?? OTHER), word, order: i < 0 ? LOOK.length : i }
}
/**
 * A root's CI as a tone; undefined when the root has no CI (a folder, or no gh). An unknown value is err, as for a branch.
 * @param {Pick<DeskStatus['roots'][number], 'ci'>} r
 * @returns {Tone | undefined}
 */
export const rootCiTone = (r) => (r.ci === undefined ? undefined
  : /** @type {Record<string, Tone>} */ ({ success: 'ok', running: 'info', none: 'warn', unavailable: 'warn' })[r.ci] ?? 'err')
/**
 * A count and its phrase, in the singular form for one ("1 needs review", "1 decision waiting").
 * @param {number} n @param {string} phrase @param {string} [one]
 */
export const say = (n, phrase, one = phrase) => `${n} ${n === 1 ? one : phrase}`
// `a + b: file, file (+1)` lines as files, most-contended first.
// shortcut: files hidden behind `(+n)` are not counted, carry structured overlaps in the status JSON if a count looks wrong.
/** @param {readonly string[]} lines */
export function overlapRows(lines) {
  /** @type {Map<string, Set<string>>} */
  const slugs = new Map()
  for (const l of lines) {
    const m = /^(.+?) \+ (.+?): (.*)$/.exec(l)
    if (!m) continue
    const [, a = '', b = '', files = ''] = m // groups 1-3 always match
    for (const f of files.replace(/\s\(\+\d+\)$/, '').split(', ')) slugs.set(f, (slugs.get(f) ?? new Set()).add(a).add(b))
  }
  return [...slugs].map(([file, s]) => ({ file, n: s.size })).sort((a, b) => b.n - a.n || a.file.localeCompare(b.file))
}
