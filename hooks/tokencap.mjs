// @ts-check
// Token caps (T-1110): the reading of fresh-token use against tokenCapDay and tokenCapTodo, its status lines and the refusal text.
// Node-free so the plugin's lead guard can share the text; the CLI (lib/tokens.mjs capsNow) does the reading. Fails open: no reading, no refusal.
import { deskType } from './agenttypes.mjs';

/** @typedef {{ worktree: string, input: number, write: number, out: number }} Row */
/** @typedef {{ used: number, cap: number, pct: number | null }} Use */
/** @typedef {Use & { id: string, slug: string, key: string }} TodoUse */
/** @typedef {{ day: Use, todos: TodoUse[] }} Reading */

/** @param {number} n */
export const k = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n));

/** @param {Row} r */
const fresh = (r) => r.input + r.write + r.out;
/** @param {number} used @param {number} cap @returns {Use} */
const use = (used, cap) => ({ used, cap, pct: cap > 0 ? Math.floor((100 * used) / cap) : null });

/**
 * The reading: the day over `day` rows, each todo over the `all` rows of its worktree key. A todo cap of 0 reads no todo.
 * @param {{ day: Row[], all: Row[], todos: { id: string, slug: string, key: string }[], caps: { day: number, todo: number } }} a
 * @returns {Reading}
 */
export function tokenCaps({ day, all, todos, caps }) {
  /** @type {Map<string, number>} */
  const byKey = new Map();
  for (const r of all) byKey.set(r.worktree, (byKey.get(r.worktree) ?? 0) + fresh(r));
  return {
    day: use(day.reduce((n, r) => n + fresh(r), 0), caps.day),
    todos: caps.todo > 0 ? todos.map(({ id, slug, key }) => ({ id, slug, key, ...use(byKey.get(key) ?? 0, caps.todo) })) : [],
  };
}

/** 0, 80 or 100: the level a watch reports a crossing of. @param {number | null} pct */
export const capLevel = (pct) => (pct === null ? 0 : pct >= 100 ? 100 : pct >= 80 ? 80 : 0);

/** @param {{ used: number, cap: number }} s */
const atCap = (s) => s.cap > 0 && s.used >= s.cap;
/** The one reached text, for the status line, the CLI refusal and the hook. @param {string} name @param {string} setting @param {{ used: number, cap: number }} s */
const reached = (name, setting, s) => `Token cap reached: ${name} used ${k(s.used)} of ${setting} ${k(s.cap)} fresh tokens; no new lead or stream starts (raise it: desk settings set ${setting} <n>)`;

/** @param {string} name @param {string} setting @param {Use} s @returns {string[]} */
const line = (name, setting, s) => {
  const level = capLevel(s.pct);
  if (level === 100) return [reached(name, setting, s)];
  return level ? [`Token cap: ${name} at ${s.pct}% of ${setting} (${k(s.used)} of ${k(s.cap)} fresh tokens)`] : [];
};

/** The status lines: one per subject at 80% or more, the reached text from 100%. @param {Reading} r */
export const capLines = (r) => [...line('today', 'tokenCapDay', r.day), ...r.todos.flatMap((t) => line(`${t.id} ${t.slug}`, 'tokenCapTodo', t))];

/** Why a new lead or stream is refused: the day at its cap, else the todo of `key` at its cap, else null. @param {Reading | null} r @param {string | undefined} key */
export function capRefusal(r, key) {
  if (!r) return null;
  if (atCap(r.day)) return reached('today', 'tokenCapDay', r.day);
  const t = key ? r.todos.find((x) => x.key === key && atCap(x)) : undefined;
  return t ? reached(`${t.id} ${t.slug}`, 'tokenCapTodo', t) : null;
}

/** The lead guard reads the cap file only for a lead spawn: a lead's nested agents are never denied. @param {string | undefined} type */
export const capGuarded = (type) => deskType(type) === 'lead';

/** @param {any} s parsed JSON @returns {s is { used: number, cap: number }} */
const isUse = (s) => typeof s?.used === 'number' && typeof s?.cap === 'number';

/**
 * The lead guard's judge over the cap file's text (`<scratch>/token-caps.json`, written by lib/tokens.mjs saveCaps): the day at its cap, else the
 * todo the description `Lead <slug> T-n` names (read as hooks/reviewwait.mjs reads it) at its cap: the entry of id T-n, or with no T-n any entry
 * of that slug (one slug in two repos is two entries). Else null. Not the cap file's shape, or `now` at or past its `until` (the next local
 * midnight when written): null.
 * @param {unknown} text @param {number} now @param {string | undefined} description
 */
export function capDenial(text, now, description) {
  if (typeof text !== 'string') return null;
  let f;
  try { f = JSON.parse(text); } catch { return null; }
  if (typeof f?.until !== 'number' || now >= f.until || !isUse(f.day) || !Array.isArray(f.todos)) return null;
  /** @type {{ id?: unknown, slug?: unknown, used: number, cap: number }[]} */
  const todos = f.todos;
  if (!todos.every(isUse)) return null;
  if (atCap(f.day)) return reached('today', 'tokenCapDay', f.day);
  const [first, slug, id] = (description ?? '').trim().split(/\s+/);
  const byId = /^T-\d+$/.test(id ?? '');
  const t = first === 'Lead' ? todos.find((x) => (byId ? x.id === id : x.slug === slug) && atCap(x)) : undefined;
  return t ? reached(`${t.id} ${t.slug}`, 'tokenCapTodo', t) : null;
}
