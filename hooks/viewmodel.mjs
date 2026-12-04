// @ts-check
// The status as the Desk pane and the VS Code view draw it, as plain data: tones, not colours. The rules (tones, groups, words) are
// in statusrules.mjs. Imports only that file. The extension host is CommonJS: vscode/extension.js loads this file from the
// kit it ships with, with import().
import { LOOK, branchState, count, overlapRows, prText, reviewOf, rootCiTone, say, teammateTone } from './statusrules.mjs';

/** @typedef {import('../types').DeskStatus} DeskStatus */
/** @typedef {import('./statusrules.mjs').Tone} Tone */
/** @typedef {{ tone: Tone, text: string }} Pill */
/** @typedef {{ id: string, about: string, state?: string, next?: string }} TodoRow */
/** @typedef {{ slug: string, todo?: string, word: string, tone: Tone, pills: Pill[], who?: string, head?: string, openPr?: string, todos: TodoRow[] }} BranchRow */
/** @typedef {{ id: 'action' | 'ready' | 'progress', title: string, rows: BranchRow[] }} BranchGroup */

const GROUPS = /** @type {const} */ ([['action', 'Needs action'], ['ready', 'Ready to merge'], ['progress', 'In progress']]);

// shortcut: the host (vscode/desk.js onMessage) checks the URL again, since it is the trust boundary; do not dedupe.
/** @param {unknown} u */
const githubUrl = (u) => typeof u === 'string' && u.startsWith('https://github.com/');

/** @param {NonNullable<DeskStatus['todos']>[number]} x @returns {TodoRow} */
const todoRow = (x) => ({ id: x.id, about: String(x.summary || x.title), state: x.state ? String(x.state) : undefined, next: x.next ? String(x.next) : undefined });

/** @typedef {NonNullable<DeskStatus['checks']>['slots'][number]} CheckSlot */
/** @param {DeskStatus} s @param {CheckSlot} c */
const heldMin = (s, c) => Math.round((Date.parse(s.at) - c.since) / 60000);

// One held slot as the Desk view draws it; bar only when status gave an expected time, its value capped at max.
/** @param {DeskStatus} s @param {CheckSlot} c */
const checkRow = (s, c) => {
  const p = c.progress, m = heldMin(s, c), label = `${c.slug} · ${m} min`;
  return {
    label, step: p?.step ?? null, tests: p ? `${p.done} tests · ${p.failed} failed` : null, firstFail: p?.firstFail ?? null,
    bar: p?.expectedMin ? { value: Math.min(m, p.expectedMin), max: p.expectedMin, text: `${c.slug} check: ${m} of about ${p.expectedMin} min, ETA ${p.etaMin} min` } : null,
  };
};

// ---- Setup rows of the Settings page: the CLI's `health` rows plus the VS Code settings the CLI cannot read ----
/** @typedef {{ id: string, state: string, text: string, fix: string, copy?: boolean }} SetupRow */
/** @typedef {{ workspaceFolderValue?: unknown, workspaceValue?: unknown, globalValue?: unknown, defaultValue?: unknown }} Inspected */
/** @typedef {{ bad: unknown[], state: 'warn' | 'fail', why: string, good: string, services?: true }} EditorRow */

/** @type {Record<string, EditorRow>} */
export const EDITOR_ROWS = {
  'chat.useAgentsMdFile': { bad: [false], state: 'fail', why: 'Copilot does not read AGENTS.md', good: 'true' },
  'chat.mcp.autostart': { bad: ['never'], state: 'warn', why: 'the comms server does not start with the chat', good: 'newAndOutdated', services: true },
};
// First set layer wins, as VS Code resolves them.
const LAYERS = /** @type {const} */ ([['workspaceFolderValue', 'the workspace folder settings'], ['workspaceValue', 'the workspace settings'], ['globalValue', 'the user settings'], ['defaultValue', 'the default']]);
const COPY = /^\.\/desk [\w .<>-]+$/;

/** @param {string} id @param {EditorRow} e @param {Inspected} [seen] @returns {SetupRow} */
function editorRow(id, e, seen) {
  const set = LAYERS.find(([k]) => seen?.[k] !== undefined);
  if (!set) return { id, state: 'ok', text: `${id} is not set`, fix: '' };
  const [key, layer] = set, value = seen?.[key], is = `${id} is ${JSON.stringify(value)} in ${layer}`;
  if (!e.bad.includes(value)) return { id, state: 'ok', text: is, fix: '' };
  return { id, state: e.state, text: `${is}: ${e.why}`, fix: `set ${id} to ${e.good} in ${key === 'defaultValue' ? 'the user settings' : layer}` };
}

/**
 * The rows the Settings page draws. The editor rows only make sense with Copilot, so they follow an `agent-files` row; `copy` is the
 * host's own decision (a fix that is one ./desk command), never taken from the row it was given.
 * @param {SetupRow[]} health the `health` rows of `desk settings --json`
 * @param {(key: string) => Inspected | undefined} inspect `getConfiguration().inspect`
 * @returns {SetupRow[]}
 */
export function setupRows(health, inspect) {
  const has = (/** @type {string} */ id) => health.some((r) => r.id === id);
  const editor = has('agent-files') ? Object.entries(EDITOR_ROWS).filter(([, e]) => !e.services || has('server-entry')).map(([id, e]) => editorRow(id, e, inspect(id))) : [];
  return [...health, ...editor].map(({ copy: _given, ...r }) => (COPY.test(r.fix) ? { ...r, copy: true } : r));
}

const SESSIONS = 3;
const TODOS = 8;
const TEAMMATES = 10;

/** @param {DeskStatus} s */
export function viewModel(s) {
  /** @param {string} slug */
  const holder = (slug) => { const c = s.claims.find((x) => x.slug === slug); return c && (s.sessions?.find((x) => x.session === c.from)?.title || c.from); };
  /** @param {string} slug */
  const todosOn = (slug) => s.active.filter((x) => x.slug === slug).map(todoRow);
  const loose = s.claims.filter((c) => !s.branches.some((b) => b.slug === c.slug));
  const files = overlapRows(s.overlaps ?? []);

  const trunk = s.roots.filter((r) => r.kind !== 'folder').map((r) => {
    const tone = rootCiTone(r);
    return { id: r.id, branch: r.defaultBranch, sha: r.sha?.slice(0, 7) || undefined, ci: tone && r.ci ? { tone, word: r.ci } : undefined };
  });
  const kit = s.version ? `v${s.version.kit}${s.version.outdated ? ` · v${s.version.latest} out` : ''}` : undefined;
  const reviews = new Map((s.prs ?? []).map((p) => [p.slug, reviewOf(p)]));
  /** @param {DeskStatus['branches'][number]} b @returns {Pill[]} */
  const pills = (b) => {
    const st = branchState(b);
    const review = reviews.get(b.slug);
    return [{ tone: st.tone, text: st.word },
      ...(b.verdictOld && b.verdict ? [{ tone: /** @type {Tone} */ ('warn'), text: 'old head' }] : []),
      ...(b.behind ? [{ tone: /** @type {Tone} */ ('warn'), text: `behind ${b.behind.n}` }] : []),
      ...(b.pr ? [{ tone: /** @type {Tone} */ (b.pr.state === 'MERGED' ? 'ok' : b.pr.state === 'OPEN' ? 'info' : 'warn'), text: b.pr.state === 'MERGED' ? prText(b.slug, b.pr) : `PR #${b.pr.number} ${b.pr.state.toLowerCase()}` }] : []),
      ...(review?.text ? [{ tone: review.tone, text: review.text }] : [])];
  };
  /** @type {BranchGroup[]} */
  const groups = GROUPS.map(([id, title]) => ({ id, title, rows: [] }));
  /** @param {BranchRow} row @param {string} id */
  const put = (row, id) => groups.find((g) => g.id === id)?.rows.push(row);
  // A review asking for changes, or leaving threads open, puts the branch in Needs action whatever its state word says.
  for (const b of [...s.branches].sort((a, c) => branchState(a).order - branchState(c).order)) {
    const st = branchState(b);
    const todo = todosOn(b.slug);
    put({ slug: b.slug, todo: todo[0]?.id, word: st.word, tone: st.tone, pills: pills(b), who: holder(b.slug), head: `@${b.head.slice(0, 7)}`, openPr: githubUrl(b.pr?.url) ? b.slug : undefined, todos: todo }, reviews.get(b.slug)?.action ? 'action' : st.group);
  }
  for (const c of loose) put({ slug: c.slug, todo: todosOn(c.slug)[0]?.id, word: 'claimed', tone: 'info', pills: [], who: holder(c.slug), head: undefined, openPr: undefined, todos: todosOn(c.slug) }, 'progress');

  // Attention folds over LOOK: one item per word that holds a branch in group action, in the table's order.
  const counted = s.branches.map(branchState);
  const root = (/** @type {Tone} */ t) => s.roots.filter((r) => rootCiTone(r) === t).length;
  const asked = s.branches.flatMap((b) => reviews.get(b.slug) ?? []).filter((r) => r.action);
  /** @param {Tone} tone @param {string} text @param {number} n @param {string} [one] */
  const item = (tone, text, n, one) => ({ tone, text, count: n, label: say(n, text, one) });
  const items = [
    item('warn', 'decisions waiting', s.decisions.length, 'decision waiting'),
    item('err', 'trunk CI red', root('err')),
    item('warn', 'trunk CI unknown', root('warn')),
    ...LOOK.filter((r) => r.group === 'action').map((r) => item(r.tone, r.phrase, counted.filter((x) => x.word === r.word).length, r.one)),
    item('err', 'PRs need changes', asked.filter((r) => r.tone === 'err').length, 'PR needs changes'),
    item('warn', 'PRs have unresolved threads', asked.filter((r) => r.tone !== 'err').length, 'PR has unresolved threads'),
    item('warn', 'overlapping files', files.length, 'overlapping file'),
  ].filter((i) => i.count);
  const mins = (/** @type {string} */ t) => { const m = Math.round((Date.parse(s.at) - Date.parse(t)) / 60000); return m < 120 ? `${m}m` : `${Math.round(m / 60)}h`; };
  const stateOf = (/** @type {NonNullable<DeskStatus['sessions']>[number]} */ x) => (x.waiting ? `waiting ${mins(x.waiting.at)}: ${x.waiting.type === 'idle_prompt' ? 'finished, no input' : 'permission prompt'}` : x.idle !== undefined ? `idle ${x.idle ? mins(x.idle) : 'since before midnight'}` : undefined);
  const sessions = s.sessions && { rows: s.sessions.slice(0, SESSIONS).map((x) => ({ id: x.session, title: x.title || x.session, agents: x.agents.length, ...(stateOf(x) ? { state: stateOf(x), tone: /** @type {Tone} */ ('warn') } : {}) })), more: Math.max(0, s.sessions.length - SESSIONS) };
  /** @type {Map<string, NonNullable<DeskStatus['todos']>>} */
  const byArea = new Map();
  for (const x of s.todos ?? []) { const a = String(x.area ?? 'other'); byArea.set(a, [...(byArea.get(a) ?? []), x]); }
  return {
    trunk,
    kit,
    warnings: (s.warnings ?? []).map((w) => `Warning: ${w}`),
    attention: { clear: !items.length, items },
    decisions: s.decisions.map((d) => ({ id: d.id, title: d.title, context: d.context || undefined, ...(d.preview ? { preview: d.preview.map((p) => ({ id: p.id, line: [p.kind, p.title, ...(p.parent ? [`in ${p.parent}`] : []), ...(p.labels?.length ? [p.labels.join(', ')] : [])].join(' · ') })) } : {}), options: (d.options ?? []).map((o, i) => ({ label: o.label, why: o.why, recommended: !i })) })),
    branches: groups.filter((g) => g.rows.length),
    // A teammate's red CI is not the desk's work: it is drawn, never counted in the attention line.
    teammates: s.teammatePrs && {
      rows: s.teammatePrs.slice(0, TEAMMATES).map((t) => ({ tone: teammateTone(t), text: `${t.repo}#${t.number} · ${t.author} · ${t.title.slice(0, 60)} · CI ${t.ci}${t.draft ? ' · draft' : ''}` })),
      more: Math.max(0, s.teammatePrs.length - TEAMMATES),
    },
    sessions,
    todoCount: s.counts ? `work ${s.counts.work} · your checks ${s.counts.watch}${s.counts.measure === undefined ? '' : ` · measurements ${s.counts.measure}`} · parked ${s.counts.parked}` : '?',
    todoGroups: [...byArea].map(([area, xs]) => ({ area, rows: xs.slice(0, TODOS).map((x) => ({ ...todoRow(x), label: [x.status !== 'open' && x.status, x.slug ? `wt:${x.slug}` : x.owner].filter(Boolean).join(' · ') })), more: Math.max(0, xs.length - TODOS) })),
    meters: {
      tokens: s.tokens ? `fresh ${count(s.tokens.fresh)} · cached ${count(s.tokens.cached)} · out ${count(s.tokens.out)} · ${s.tokens.calls} calls` : 'unavailable',
      counts: s.tokens ? { fresh: s.tokens.fresh, cached: s.tokens.cached, out: s.tokens.out, calls: s.tokens.calls } : null,
      overlaps: s.overlaps === null ? null : files,
      checks: s.checks ? { slots: s.checks.slots.map((c) => `${c.slug} · ${heldMin(s, c)} min`), waiting: s.checks.waiting.length, progress: s.checks.slots.map((c) => checkRow(s, c)) } : null,
      roots: s.roots.map((r) => `${r.id} · ${r.merge ? `${r.merge} · ` : ''}${r.kind === 'folder' ? 'folder' : `${r.defaultBranch} @${r.sha?.slice(0, 7) || '?'} · ${r.ci ? `CI ${r.ci}` : 'no CI'}`} · ${r.path}`),
    },
    asOf: `As of ${s.at.slice(0, 16).replace('T', ' ')}Z`,
  };
}
