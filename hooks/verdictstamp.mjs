// Who runs a `board post` (T-603), or a `wt prove --measured` (its measured validation line): the command runs as written, and
// after it the plugin stamps each line the call printed (`board: posted <id>`) with the calling loop's agent through `board stamp`.
// The board counts a MERGE only from a reviewer, a verifier or the main session, a measured line only from a validator. Node-free, like editguard.mjs.
import { command, is, scan, unquote } from './shellwords.mjs';

const COUNTS = new Set(['reviewer', 'verifier', 'main']);
const POST_TEXT = /\bboard\s+(?:--repo\s+\S+\s+)?post\b/gi;
const DESK_WORD = /desk(?:\.mjs)?$/i;

/**
 * How many `board post` calls the command runs, read by its words: a word ending in `desk` or `desk.mjs` (path stripped),
 * then `[--repo x] board [--repo x] post`, or `[--repo x] wt [--repo x] prove` with a `--measured` word after it (one post; a plain
 * `wt prove` posts its line unstamped). A todo note or a grep that only quotes the words is not one.
 * When the words cannot be read, the count of `board post` anywhere in the text.
 * @param {string} cmd @param {string} [tool] PowerShell reads its own quotes and escapes
 */
export function names(cmd, tool) {
  let segs;
  try { segs = scan(cmd, /powershell/i.test(tool ?? '')); } catch { return cmd.match(POST_TEXT)?.length ?? 0; }
  let n = 0;
  for (const seg of segs) {
    if (!Array.isArray(seg)) continue; // '(' and ')' around a subshell
    const t = seg.map((w) => w.t);
    for (let i = 0; i < t.length; i++) {
      if (!DESK_WORD.test(t[i].split(/[\\/]/).at(-1))) continue;
      let j = i + 1;
      if (t[j] === '--repo') j += 2;
      const sub = t[j++];
      if (sub !== 'board' && sub !== 'wt') continue;
      if (t[j] === '--repo') j += 2;
      if (sub === 'board' ? t[j] === 'post' : t[j] === 'prove' && t.slice(j + 1).includes('--measured')) n++;
    }
  }
  return n;
}

// The board's rank words, weakest first: one list for the plugin and the CLI.
export const MODELS = ['haiku', 'sonnet', 'opus', 'fable'], EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const RANK = new RegExp(`^(${MODELS.join('|')})(?:/(${EFFORTS.join('|')}))?$`);

/**
 * A model request's rank: the strongest family word the model id contains, then the effort when it is a level; '' outside the order.
 * @param {string} model @param {unknown} effort
 */
export function rankOf(model, effort) {
  const m = model.toLowerCase(), word = MODELS.findLast((w) => m.includes(w));
  return !word ? '' : EFFORTS.includes(/** @type {string} */ (effort)) ? `${word}/${effort}` : word;
}

/**
 * A `model/effort` text as index pairs in the order above, -1 for a part outside it: the board's floor and the spawn tier guard compare these.
 * @param {string | undefined} s @returns {[number, number]}
 */
export const rankParts = (s) => { const [m, e] = (s ?? '').toLowerCase().split('/'); return [MODELS.indexOf(m), EFFORTS.indexOf(e)]; };

// shortcut: a name spelled through an escape ($'\x41...'), a variable or a script file passes; the guard stops a lead following the wrong rule, not a hostile agent (design.md, Forgery).
const STAMP_VARS = /AGENT_DESK_(?:AGENT|RANK)/i;
/** @param {string} cmd */
export const forged = (cmd) => STAMP_VARS.test(cmd) || STAMP_VARS.test(unquote(cmd));

// Only the plugin runs `board stamp`: under `desk stream` every child holds the variable, so a model's own stamp could claim a line first.
const STAMP_TEXT = /\bboard\s+(?:--repo\s+\S+\s+)?stamp\b/i;
const stampText = (/** @type {string} */ s) => STAMP_TEXT.test(s) || STAMP_TEXT.test(unquote(s));
const base = (/** @type {string | undefined} */ t) => (t ?? '').split(/[\\/]/).pop() ?? '';
const norm = (/** @type {string} */ s) => s.replace(/['"\\`\u2018-\u201f]/g, '').toLowerCase();
// cmd.exe reads a batch file's args again (`desk.cmd`, or a bare `desk` PowerShell resolves to it): a quote, or a & | < > ^ in a word with no blank to get it quoted, runs there.
const cmdLive = (/** @type {string} */ t) => t.includes('"') || (!/\s/.test(t) && /[&|<>^]/.test(t));
const ASSIGN = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/;

// shortcut: twin of deskArgs in hooks/suiteguard.mjs (private there); merge into one export once guard-echo-label (T-1016) has merged
/** Where the desk CLI's args start in words `t` whose command word is at k (`desk`, `desk.cmd`, `./desk`, a path ending /desk, `node <path>/bin/desk.mjs`), else null. @param {string[]} t @param {number} k */
export function deskArgs(t, k) {
  const b = base(t[k]);
  if (/^node(\.exe)?$/i.test(b) && /(^|[\\/])bin[\\/]desk\.mjs$/.test(t[k + 1] ?? '')) return k + 2;
  return /^desk(\.cmd)?$/i.test(b) ? k + 1 : null;
}

/**
 * A segment's data words: the message of `git commit|tag -m`, the args of `desk todo`, `desk decide` and `desk board [--repo x] post`;
 * none for `cd` and `pushd`; null for any other segment, or one that sets a variable or opens an editor (`GIT_EDITOR=sh git commit -e` runs the message),
 * or holds an expansion (scan ends `${` at the first `}`, quoted or not) or PowerShell's `--%` (the rest goes to cmd.exe unquoted).
 * @param {{ t: string, dyn: boolean, from: number, to: number }[]} seg
 */
function dataWords(seg) {
  if (seg.some((w) => w.dyn || w.t === '--%')) return null;
  const { k } = command(seg), t = seg.map((w) => w.t);
  if (t.slice(0, k).some((w) => ASSIGN.test(w))) return null;
  const name = base(t[k]).toLowerCase();
  if (name === 'cd' || name === 'pushd') return [];
  if (/^git(\.exe)?$/.test(name) && /^(commit|tag)$/.test(t[k + 1])) {
    const msg = t.flatMap((w, i) => (i <= k + 1 ? [] : /^(-m|--message=)./.test(w) ? [i] : /^(-[a-zA-Z]*m|--message)$/.test(w) ? [i + 1] : []));
    // An option the shell expands ({-e,}) may be -e too, and so may a message word with a brace ({"",-e}).
    if (msg.some((i) => seg[i]?.t.includes('{'))) return null;
    if (seg.some((w, i) => i > k + 1 && !msg.includes(i) && (/[{*?[]/.test(w.t) || is(w.t, '--edit') || /^-[a-zA-Z]*e[a-zA-Z]*$/.test(w.t)))) return null;
    return msg.filter((i) => seg[i]).map((i) => seg[i]).filter((w) => !cmdLive(w.t));
  }
  let a = deskArgs(t, k);
  if (a === null) return null;
  const viaNode = a === k + 2;
  if (t[a] === 'board') {
    if (t[++a] === '--repo') a += 2;
    if (t[a] !== 'post') return null;
  } else if (t[a] !== 'todo' && t[a] !== 'decide') return null;
  return seg.slice(a + 1).filter((w) => viaNode || !cmdLive(w.t));
}

/**
 * Whether a command names the stamp subcommand outside data: a match in the whole text is refused unless the call holds only data-only
 * segments and `cd` (`dataWords`; a pipe into sh or a function named git is a segment of its own) and every match sits in a data word that reads
 * back as written. The caller does not say which shell runs it, so the bash and the PowerShell reading must both agree; a node path written
 * with bare backslashes therefore reads as no desk call in bash and stays refused. An unreadable quote refuses.
 * shortcut: data run by something set up in an earlier call (a script file, a git hook, a gpg program) passes; the guard stops a lead following the wrong rule, not a hostile agent (design.md, Forgery).
 * @param {string} cmd
 */
export function stampsRefused(cmd) {
  if (!stampText(cmd)) return false;
  if (cmd.includes('\r')) return true; // scan reads a CR as a blank, but a lone CR or a backslash before CRLF can end a line
  return [false, true].some((ps) => {
    let segs;
    try { segs = scan(cmd, ps); } catch { return true; }
    if (segs.includes('(')) return true; // a substitution, a subshell or a heredoc may run any of the text again
    const spans = [];
    for (const seg of segs) {
      const words = typeof seg === 'string' ? [] : dataWords(seg);
      if (!words) return true;
      spans.push(...words.filter((w) => norm(cmd.slice(w.from, w.to)) === norm(w.t)));
    }
    let text = cmd;
    for (const w of spans.sort((x, y) => y.from - x.from)) text = `${text.slice(0, w.from)} ${text.slice(w.to)}`;
    return stampText(text);
  });
}

// A MERGE of any form (plain, spot-check, overrides:). DO NOT MERGE and MERGE AFTER FIXES block, so any agent may post them.
/** @param {string} cmd */
export const postsMerge = (cmd) => /\bboard\s+(?:--repo\s+\S+\s+)?post\s+(?:--repo\s+\S+\s+)?verdict\s+(?:--repo\s+\S+\s+)?\S+\s+(?:--repo\s+\S+\s+)?MERGE\s+@/.test(unquote(cmd)); // \s+: the CLI's clean() folds any run of whitespace to one space

/** @param {string} agent */
export const counts = (agent) => COUNTS.has(agent);

/**
 * The subagent's type after its last `:` (`agent-desk:reviewer`), `subagent` when the list does not hold the id;
 * on the main loop the session's own stamp (`desk stream` sets `stream`), else `main`. Anything but `[\w.-]` is `subagent`.
 * @param {string | undefined} agentId @param {{ id: string, type: string }[]} list @param {string | undefined} inherited
 */
export function agentOf(agentId, list, inherited) {
  const type = agentId === undefined ? inherited || 'main' : list.find((a) => a.id === agentId)?.type.split(':').at(-1);
  return type && /^[\w.-]+$/.test(type) ? type : 'subagent';
}

/**
 * The line ids a call printed, first ones first, at most `max` (one per post the command runs, so an echoed old marker adds none).
 * @param {string} text @param {number} max @returns {string[]}
 */
export const markers = (text, max) => [...new Set([...text.matchAll(/^board: posted ([0-9a-f]{16})\r?$/gm)].map((m) => m[1]))].slice(0, max);

export const FORGED = `agent-desk: AGENT_DESK_AGENT and AGENT_DESK_RANK are the plugin's stamp of who runs a board post and at what rank, so a command may not name them. Search for it with the Grep tool; commit text that holds it with git commit -F <file>.`;
export const STAMP_REFUSED = 'agent-desk: only the plugin runs board stamp, after a board post call, so a command may name it only as a plain argument of git commit -m, git tag -m, desk todo, desk decide or desk board post, in a call that runs nothing else but cd. Search for it with the Grep tool; commit text that holds it with git commit -F <file>.';
export const BACKGROUND_MERGE = 'agent-desk: a MERGE verdict sent through Monitor or in the background prints nothing the plugin can stamp, so it would not count: post it in a foreground call.';
export const NOT_STAMPED = 'agent-desk: MERGE not stamped; post it again in its own foreground call';
// Conditional: the call may only quote a MERGE post (a todo note), so it must not tell the model to post one.
export const UNSEEN_MERGE = 'agent-desk: if this call posted a MERGE verdict, it is not stamped: post it with desk as a plain command word in its own foreground call';
/** @param {string} agent */
export const mergeRefused = (agent) => `agent-desk: this call runs as ${agent}, and a MERGE verdict counts only from a reviewer, a verifier or the main session: a reviewer or verifier posts this.`;
