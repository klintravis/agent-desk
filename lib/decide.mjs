// desk decide: owner decisions one at a time; a ruling closes the todo and adds one record to decisions.jsonl.
// Also the waiting set (ownerWaiting) that status and the session context read.
import { secretShaped } from '../hooks/secretpatterns.mjs';
import { at, me, clean, readJsonl, appendJsonl } from './common.mjs';
import { OPEN, order, todos, writeTodo, withTodoLock } from './todo.mjs';

export const DECISIONS = at('decisions.jsonl');

// Open owner decisions by priority; as "T-n title" for the watch's OWNER+ lines.
// A ruling closes the todo with a `ruled:` note; if it is started later for the work, it is no longer a question.
// shortcut: "ruled" is read from that note, not decisions.jsonl; a human note shaped `…: ruled: …` would hide a question, move to a stored field if that bites.
const ruled = (x) => x.notes.some((n) => /^\S+ [^:]*: ruled: /.test(n));
// Only an active ruled one stops waiting; reopened or blocked it waits again, and a new ruling replaces the old one.
export const waiting = (x) => x.area === 'owner' && OPEN.has(x.status) && (x.status !== 'active' || !ruled(x));
export const ownerWaiting = (t) => [...t.values()].filter(waiting).sort(order); // same set the status screen, band, Decide press and `decide T-n` use
export const ownerOpen = (t) => ownerWaiting(t).map((x) => `${x.id} ${x.title}`);

// DECIDE: decide                   the first waiting owner decision: recommendation first, then the other options
//         decide --json            the same as {id, title, context, options: [{label, why}]}, or null with none waiting
//         decide --json T-n        the same for that decision, or null when it is not a waiting owner decision (flag first: `decide T-1 --json` rules --json)
//         decide T-n <ruling...>   close it (ruling as a note) and append {date, todo, title, text} to decisions.jsonl
//         decide T-n --pick <n>    the same, the ruling being the nth option's label (from 1, as --json lists them), so a label crosses no shell
//         decide T-n --rows <id,id,...> --pick 1   option 1 of a todo with a --preview, with the rows kept: adds rows to the record and a `rows:` note
//                                  (ruling text stays the label; --rows with any other ruling, or option 1 without --rows on a preview todo, is refused)
//         decide --list [n]      the last n rulings (20), oldest first
// Ask with todo add --option "<recommended label>: <why>" --option "<other label>: <why>"; --why is then the question's context.

const MARK = /\s*\(recommended\)$/i;

// A todo from before --option holds its options in why, split on ";". `Label: rationale` splits only when every part reads
// that way with a short, distinct label that is not a marker word; anything else stays whole, as it was written.
function oldOptions(why) {
  const parts = String(why ?? '').replace(/^options:\s*/i, '').split(';').map((s) => s.trim()).filter(Boolean);
  const colon = parts.map((p) => /^(.+?): (.*)$/s.exec(p));
  const labels = colon.map((m) => m?.[1].replace(MARK, ''));
  const labelled = parts.length > 1 && labels.every((l) => l && l.length <= 60 && !/^(recommended|other|or)$/i.test(l)) && new Set(labels).size === labels.length;
  const opts = parts.map((p, i) => (labelled ? { label: labels[i], why: colon[i][2].replace(MARK, '') } : { label: p.replace(MARK, '') }));
  // Recommendation first: the marker that said otherwise is stripped, so a later option that carried it moves up.
  const marked = parts.findIndex((p, i) => MARK.test(p) || (labelled && MARK.test(colon[i][1])));
  if (marked > 0) opts.unshift(...opts.splice(marked, 1));
  return opts;
}

// The one reading of a decision: the printed text, `decide --json` and `status --json` all come from here.
export function decisionOf(x) {
  const stored = Array.isArray(x.options);
  // Empty labels go here, once, so a --pick number and the --json list count the same options.
  return { id: x.id, title: x.title, context: (stored && x.why) || null, options: (stored ? x.options : oldOptions(x.why)).filter((o) => o?.label), ...(x.preview?.length && { preview: x.preview }) };
}

// Rows belong to option 1 alone, and option 1 on a preview todo needs them: a reader cannot tell "all rows" from "rows unknown".
// rowIds is undefined without --rows. Returns { rows } (undefined when none apply) or { refuse }.
export function rowsFor(x, raw, rowIds) {
  const preview = x.preview ?? [], isOne = clean(raw, 1000) === decisionOf(x).options[0]?.label;
  if (rowIds === undefined) return preview.length && isOne ? { refuse: `option 1 of ${x.id} needs the rows you keep: desk decide ${x.id} --rows <id,id,...> --pick 1. Nothing was recorded` } : {};
  const want = rowIds.split(',').filter(Boolean);
  if (!preview.length) return { refuse: `${x.id} has no preview to select rows from. Nothing was recorded` };
  if (!want.length) return { refuse: '--rows needs at least one row id. Nothing was recorded' };
  if (!isOne) return { refuse: '--rows goes with option 1 (--pick 1 or its label); to decline, give another option or your own words without --rows. Nothing was recorded' };
  const bad = want.filter((r) => !preview.some((p) => p.id === r));
  if (bad.length) return { refuse: `${bad.length} of the --rows ids are not rows of ${x.id}'s preview. Nothing was recorded` };
  return { rows: preview.map((p) => p.id).filter((r) => want.includes(r)) };
}

export function decideText(t) {
  const w = ownerWaiting(t);
  if (!w.length) return 'No owner decisions waiting.\n';
  const d = decisionOf(w[0]);
  const lines = (o, i) => [`  ${i + 1}. ${i ? 'Or' : 'Recommended'}: ${o.label}`, ...(o.why ? [`    ${o.why}`] : [])];
  const answer = d.preview
    ? `Answer: /decide ${d.id} --rows <ids> --pick 1 for option 1 with the rows you keep, or /decide ${d.id} --pick <n> (n from 2) or <ruling> to decline   (shell: desk decide ${d.id} --rows <ids> --pick 1, ids joined by commas)`
    : `Answer: /decide ${d.id} --pick <n> or /decide ${d.id} <ruling>   (shell: desk decide ${d.id} --pick <n>, counted from 1; your own words in single quotes: desk decide ${d.id} '<ruling>')`;
  return [`${d.id} (1 of ${w.length}): ${d.title}`, ...(d.context ? [`  ${d.context}`] : []), ...(d.preview ? [`  Preview: ${d.preview.length} rows`] : []), ...(d.options.length ? d.options.flatMap(lines) : ['  (no options given)']),
    answer].join('\n') + '\n';
}

export function rulingsText(recs, n = 20) {
  if (!recs.length) return 'No rulings recorded.\n';
  return ['# Rulings recorded', ...recs.slice(-n).map((r) => `- ${r.date || 'undated'}${r.todo ? ` (${r.todo})` : ''}: ${r.title ? `${r.title}: ` : ''}${r.text}`)].join('\n') + '\n';
}

export function decide([id, ...args]) {
  // `--rows <ids>` comes first; what follows is the ruling, read exactly as without it.
  const withRows = args[0] === '--rows', rowIds = withRows ? String(args[1] ?? '') : undefined, rest = withRows ? args.slice(2) : args;
  if (id === '--list') {
    const n = Number(rest[0] ?? 20);
    if (!Number.isInteger(n) || n < 1) { console.error('usage: desk decide --list [n]'); process.exit(1); }
    return process.stdout.write(rulingsText(readJsonl(DECISIONS()), n));
  }
  const t = todos();
  if (!id) return process.stdout.write(decideText(t));
  if (id === '--json' && rest.length < 2) { const w = ownerWaiting(t), x = rest.length ? w.find((y) => y.id === rest[0]) : w[0]; return process.stdout.write(`${JSON.stringify(x ? decisionOf(x) : null)}\n`); }
  const no = (why) => { console.error(`decide: ${why}`); process.exit(1); };
  const x = t.get(id);
  let raw = rest.join(' ');
  if (!x || !waiting(x) || !clean(raw)) no(`${id} is not a waiting owner decision, or the ruling is empty`);
  // From argv, never the joined text: the dialog and VS Code send a label as one argument, and a label reading `--pick 3` is a ruling.
  // `--pick=2` as one argument is what a shell and a clicked label both send, so it cannot be told apart: refuse, as it is no good ruling.
  if (clean(rest[0] ?? '').startsWith('--pick=')) no('pick the option in the list, or in a shell or typed /decide write --pick <n> with a space: a ruling reading --pick=... is refused. Nothing was recorded');
  if (rest[0] === '--pick') {
    const opts = decisionOf(x).options, n = rest.slice(1).join(' ');
    if (!opts.length) no(`${id} has no options to pick from; give the ruling as text. Nothing was recorded`);
    if (!/^\d+$/.test(n) || +n < 1 || +n > opts.length) no(`--pick takes a whole number from 1 to ${opts.length}. Nothing was recorded`);
    raw = opts[+n - 1].label;
    if (!clean(raw)) no(`option ${n} of ${id} has an empty label; give the ruling as text. Nothing was recorded`);
  }
  // The uncut text: the cut below could drop a private key's END marker. Never echo it: this message reaches a toast and a transcript.
  if (secretShaped(raw, clean(raw, Infinity))) no('that ruling holds something shaped like a secret, and decisions.jsonl is committed; remove it. Nothing was recorded');
  const { rows, refuse } = rowsFor(x, raw, rowIds);
  if (refuse) no(refuse);
  const ruling = clean(raw, 1000);
  // Still waiting under the lock, so a ruling that landed since the read above is not recorded twice; options or preview edited since
  // would make the picked label or the --rows check stale. No exit while it is held.
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const recorded = withTodoLock(() => {
    const y = todos().get(id);
    if (!y || !waiting(y) || !same(decisionOf(y).options, decisionOf(x).options) || !same(y.preview, x.preview)) return false;
    // The record first: if that write fails the todo stays open and the ruling can be given again.
    const ts = new Date().toISOString();
    appendJsonl(DECISIONS(), { ts, from: me(), date: ts.slice(0, 10), todo: id, title: clean(y.title, 160), text: ruling, ...(rows && { rows }) });
    writeTodo(id, { status: 'done', note: `ruled: ${ruling}` });
    if (rows) writeTodo(id, { note: `rows: ${rows.join(',')}` }); // after ruled:, which marks the todo ruled; uncut, the 1000 cap is for typed notes
    return true;
  });
  if (!recorded) no(`${id} is not a waiting owner decision, or the ruling is empty`);
  process.stdout.write(`Recorded ${id}: ${ruling}\n\n${decideText(todos())}`);
}
