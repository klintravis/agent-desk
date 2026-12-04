// The stream's Bash gate (T-1070, T-1160): Claude Code runs its read-only Bash set (whoami, docker ps, ls, cat) past --allowedTools, so a stream
// denies a command unless its own tokenizer reads all of it and every segment matches a Bash rule. Node-free; scripts/stream-gate.mjs calls it.
import { tokenize } from './streamwords.mjs';

/** @typedef {import('./streamwords.mjs').Word} Word */

// What Claude Code strips before it matches a rule (https://code.claude.com/docs/en/permissions, "Wrappers"): the wrappers and an assignment of a
// known-safe env name. shortcut: only the names the docs and review cite; any other assignment stays part of the command (denied), upgrade when one costs.
const SAFE_ENV = new Set(['NODE_ENV', 'CI', 'NO_COLOR', 'LANG', 'TZ']);

const GRAMMAR = "stream gate: this command is outside the grammar the gate reads (ASCII plain words, '...', \"...\" with only $NAME or ${NAME}, ; && || | and newlines between commands, 2>&1 after a word and no other redirect, a one-word cd, and Claude Code's commit form), so it is refused; put special characters in single quotes or run one command per call";

// A launcher runs its arguments as a command, so only a rule whose first token names it takes it; Windows also finds NAME.exe in any case.
const LAUNCHERS = new Set(['env', 'command', 'exec', 'builtin', 'eval', 'xargs', 'sudo', 'doas', 'nice', 'timeout', 'stdbuf', 'sh', 'bash', 'cmd', 'pwsh', 'powershell']);

/** The pattern of `Bash` / `Bash(p)` with `:*` read as ` *`, or null for any other rule. @param {string} rule */
const pattern = (rule) => { const m = /^Bash(?:\((.*)\))?$/s.exec(rule); return m ? (m[1] ?? '*').replace(/:\*$/, ' *') : null; };

/** Whether `rule` is a Bash rule whose first token is empty, blanks only, or holds `*` (`Bash`, `Bash(*)`, `Bash(\t)`, `Bash(* x)`, `Bash(:*)`):
 * it would take any command word, builtins and shells included, so a stream refuses it and the gate lets it allow nothing. A rule holding `,`
 * counts too: --allowedTools splits at `,`, so `Bash(git *),Bash(*)` is a wild rule there. @param {string} rule */
export function wildBash(rule) {
  const p = pattern(rule), first = p?.split(' ')[0];
  return p !== null && (first?.trim() === '' || !!first?.includes('*') || p.includes(','));
}

/** A segment's words past leading safe env assignments, then wrappers (`timeout N`, `time`, `nice [-n N]`, `stdbuf -oL`, `nohup`), unquoted
 * literal words only. An assignment after a wrapper stays: bash runs it as the program (`nohup LANG=a/x git` runs `./LANG=a/x`), and gate()
 * denies a command word holding `=`. @param {Word[]} seg @returns {Word[]} */
function bare(seg) {
  let k = 0;
  /** @param {number} at */
  const t = (at) => seg[at]?.text ?? '';
  /** @param {Word | undefined} w @returns {w is Word} */
  const plain = (w) => !!w && !w.dynamic && !w.quoted;
  while (plain(seg[k]) && SAFE_ENV.has(/^([A-Za-z_]\w*)=[\w./:-]*$/.exec(t(k))?.[1] ?? '')) k++;
  for (;;) {
    const w = seg[k];
    if (!plain(w)) return seg.slice(k);
    if (w.text === 'time' || w.text === 'nohup') k++;
    else if (w.text === 'timeout' && /^\d+(\.\d+)?[smhd]?$/.test(t(k + 1))) k += 2;
    else if (w.text === 'nice') k += t(k + 1) === '-n' && /^-?\d+$/.test(t(k + 2)) ? 3 : 1;
    else if (w.text === 'stdbuf' && /^-[ioe]\w+$/.test(t(k + 1))) { k++; while (/^-[ioe]\w+$/.test(t(k))) k++; }
    else return seg.slice(k);
  }
}

/** Whether `t` matches `pat`, `*` matching any text. Linear, not a backtracking regex: the first and last pieces anchor the ends, the middle
 * ones match leftmost in order. @param {string} pat @param {string} t */
function glob(pat, t) {
  const parts = pat.split('*'), first = parts[0] ?? '', last = parts.at(-1) ?? '';
  if (t.length < first.length + last.length || !t.startsWith(first) || !t.endsWith(last)) return false;
  let at = first.length;
  const end = t.length - last.length;
  for (const x of parts.slice(1, -1)) { const k = t.indexOf(x, at); if (k < 0 || k + x.length > end) return false; at = k + x.length; }
  return true;
}

/** Claude Code's match of a segment's words against `Bash` / `Bash(p)`, word by word; false for any other rule. `p` splits on single spaces into
 * tokens: a `*` token matches one or more whole words (zero too when it ends `p` and is its only `*`, as `Bash(ls *)` matches `ls`); any other
 * token matches one non-dynamic word, equal to it or, when it holds a `*`, globbed by it. A wildBash rule matches nothing, and a launcher
 * command word only a rule whose first token is that word. @param {string} rule @returns {(words: Word[]) => boolean} */
export function matcher(rule) {
  const p = pattern(rule);
  if (p === null || wildBash(rule)) return () => false;
  const first = p.split(' ')[0];
  /** @type {((w: Word) => boolean)[][]} the single-word tests between `*` tokens */
  const runs = [[]];
  for (const x of p.split(' ')) {
    if (x === '*') runs.push([]);
    else runs.at(-1)?.push(x.includes('*') ? (w) => !w.dynamic && glob(x, w.text) : (w) => !w.dynamic && w.text === x);
  }
  const head = runs[0] ?? [], tail = runs.at(-1) ?? [], mid = runs.slice(1, -1), tailGap = p.indexOf('*') === p.length - 1 ? 0 : 1;
  /** @param {Word[]} words @param {((w: Word) => boolean)[]} run @param {number} at */
  const fits = (words, run, at) => run.every((f, i) => { const w = words[at + i]; return !!w && f(w); });
  // O(tokens x words): the head and tail runs anchor the ends, each middle run matches leftmost with at least one word before it.
  return (words) => {
    const w = words[0];
    if (w && LAUNCHERS.has(w.text.toLowerCase().replace(/\.exe$/, '')) && w.text !== first) return false;
    if (runs.length === 1) return words.length === head.length && fits(words, head, 0);
    const end = words.length - tail.length;
    if (end < head.length || !fits(words, head, 0) || !fits(words, tail, end)) return false;
    let at = head.length;
    for (const run of mid) {
      let k = at + 1;
      while (k + run.length <= end && !fits(words, run, k)) k++;
      if (k + run.length > end) return false;
      at = k + run.length;
    }
    return end - at >= tailGap;
  };
}

// A path relative to the folder: after a `cd` it names another file than the rule meant (`cd sub && ./desk x`).
/** @param {string} t */
const relative = (t) => /^\.|[/\\]/.test(t) && !/^([/\\]|[A-Za-z]:[/\\])/.test(t);

/** @param {string} p a folder, compared without its trailing slashes, `\` as `/`, a drive path in any case */
const folder = (p) => { const s = p.replaceAll('\\', '/').replace(/\/+$/, ''); return /^[A-Za-z]:/.test(s) ? s.toLowerCase() : s; };

/** Why a stream with these Bash `rules` refuses `cmd`, run in folder `cwd` of a stream started in `start`, or null when every segment matches
 * one. Any throw denies. @param {string} cmd @param {string[]} rules @param {string} [cwd] @param {string} [start] @returns {string | null} */
export function gate(cmd, rules, cwd, start) {
  try {
    const tests = rules.map(matcher);
    // Bash keeps its folder between calls: a call outside the stream's folder, or with no folder to compare, starts as after a cd.
    let cd = !cwd || !start || folder(cwd) !== folder(start);
    for (const seg of tokenize(cmd)) {
      const words = bare(seg.words), head = words[0];
      if (!head) throw new Error('a command with no command word');
      if (head.dynamic || /[ \t\n]/.test(head.text)) throw new Error('a command word that is not one literal word');
      if (cd && relative(head.text)) throw new Error(`a relative command word after a cd or outside the stream's folder: ${head.text}`);
      if (head.text === 'cd') { cd = true; if (!head.quoted && words.length === seg.words.length && words.length <= 2 && !seg.redirects.length) continue; }
      // An assignment bare() left is the command's own (`git=x whoami` runs whoami): no rule takes it.
      if (!head.text.includes('=') && tests.some((f) => f(words))) continue;
      const t = words.map((w) => w.text).join(' ');
      return `stream gate: \`${t.slice(0, 120)}\` matches none of this stream's Bash rules (${rules.join(', ') || 'none'}). A stream runs only what its rules name, and an env assignment or wrapper other than Claude Code's safe ones counts as part of the command; run each command on its own, without pipes to other tools, and use Read, Grep and Glob to look at files`;
    }
    return null;
  } catch (e) { return `${GRAMMAR} (${e instanceof Error ? e.message : String(e)})`; }
}
