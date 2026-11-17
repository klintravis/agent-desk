import { command, firstBraceReading, scan } from './shellwords.mjs';

export const DENY = 'Desk rule: the full suite runs only in a check slot, one at a time on this PC. Run it with `desk wt check <slug>`; for one file run `node --test <file>` or, for a plugin test, `node <kit>/scripts/plugin-test.mjs <file> [dir]` (<kit> is ${CLAUDE_PLUGIN_ROOT} or <desk>/node_modules/agent-desk).';
const DENY_SUITE = DENY.replace('the full suite', 'a suite of scripts/check.mjs');
const DENY_UNREADABLE = DENY.replace('the full suite runs', 'the guard could not read this command (an open quote, or a ${...} that holds \\, $(, a backtick or another ${, holds a quote inside "...", or leaves a quote open), and it names a suite run: write it without the nested quoting. A suite runs');
export const DENY_FILE = 'Desk rule: `claude plugin test --file` exits 0 on a failing test: run it through `node <kit>/scripts/plugin-test.mjs <file> [dir]` (<kit> is ${CLAUDE_PLUGIN_ROOT} or <desk>/node_modules/agent-desk).';
export const denyEscape = (name) => `Desk rule: ${name} is the owner's escape, not an agent's; never set it. Run the suite in a check slot with \`desk wt check <slug>\`. To search for the name, use the Grep tool; a \`desk todo note\` may say \`hosted run\`.`;

// The owner's escapes: DESK_ALLOW_SUITE, and CI / GITHUB_ACTIONS (lib/slots.mjs suiteAllowed lets a whole suite run on any of them).
// shortcut: catches inline assignments of CI, GITHUB_ACTIONS and DESK_ALLOW_SUITE in ordinary commands; a script file, env/cross-env, a child spawn's env, interpreter env writes (process.env incl. ??=, os.environ, perl/ruby ENV), PowerShell aliases (ni/si), reg add, a `$'...'` or `${var}`-spliced allexport spelling or a shell function shadowing `desk` can still set them;
// nor does it see what reroutes an exempt print other than the REROUTE words: a sourced file (`.`, source), PowerShell breakpoints, engine events, $ExecutionContext command lookup actions, module imports, a definition spliced from strings for eval or iex;
// the real boundary is the CI runner identity; upgrade if agents are seen evading it.
// It reads a normalised copy of the raw command (quotes, backslashes and backticks gone, lower case), so a quote the scanner cannot read, a split name or a lower-case name hides nothing.
// Three exemptions read the parser:
// - the args of a `desk todo|board|decide` call are data when every expansion in them is a plain read ($?, and for the node form a name);
// - a segment of only assignments may set ci / github_actions in any spelling but exact upper case (a bash variable; Windows env names ignore case, so a prefix before a command or the upper-case name stays refused);
// - a `ci=...` / `github_actions=...` last argument, in the same spellings, of the shell's own print (bash: echo, printf with no option; PowerShell: echo, Write-Host,
//   Write-Output) is printed, not set, when that print opens the command's last segment, nothing redirects or pipes it, and no REROUTE word is in the command.
// DESK_ALLOW_SUITE: any mention but a read. CI and GITHUB_ACTIONS: the name as a whole word that is the target of a setter: right before an assignment, or after a setter word in the same shell segment (false positives are listed in the test).
const NAME = '(?:ci|github_actions|desk_allow_suite)';
const READS = [
  new RegExp(`\\$\\{${NAME}\\}|\\$(?:env:)?${NAME}(?!\\w|\\s*\\+?=(?!=))`, 'g'), // $CI, ${CI}, $env:CI
  new RegExp(`process\\.env\\s*(?:\\.\\s*${NAME}|\\[\\s*${NAME}\\s*\\])(?!\\w|\\s*\\+?=(?!=))`, 'g'),
  /\b(?:npm|npx|pnpm|yarn|bun)(?:\.cmd|\.exe)?\s+ci\b/g, // npm ci
];
const W = '(?<![\\w$\\-/])(?:ci|github_actions)(?![\\w.\\-/])'; // the name as a whole word
const SEG = '[^;&|\\n]*'; // up to the end of the shell segment
const TARGET = new RegExp([
  `${W}\\s*[+:]?=`, // CI=1, ci+=1, ${CI:=1}
  `env:\\s*${W}`, // $env:CI, Set-Item env:CI
  `setenvironmentvariable\\(\\s*${W}`,
  `env\\s*:\\s*\\{[^}]*${W}\\s*:`, // spawn(..., {env: {CI: '1'}})
  `\\b(?:export|declare|typeset|readonly|local|setx|read|printf\\s+-v|set-item|new-item|rename-item|copy-item)\\b${SEG}${W}`,
  `(?:process\\.env|os\\.environ|putenv|object\\.assign|reflect\\.set)${SEG}${W}`,
].join('|'));
const norm = (s) => s.replace(/['"\\`\u2018-\u201f]/g, '').toLowerCase();
const DESK_DATA = new Set(['todo', 'board', 'decide']);
const ASSIGN = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/;
const ALLEXPORT = /\ballexport\b|\bset\b[^;&|\n]*\s-\w*a/; // read on norm(cmd): `set -ae`, `shopt -so allexport`, `all''export`
// cmd.exe reads a batch file's args again (`desk.cmd`, or a bare `desk` PowerShell resolves to it): a quote, or a & | < > ^ in a word with no blank to get it quoted, runs there.
const cmdLive = (t) => t.includes('"') || (!/\s/.test(t) && /[&|<>^]/.test(t));
const base = (t) => t.split(/[\\/]/).pop();
// Bash runs a literal path ending /desk as that file, the sh shim: it tries no .cmd (checked in Git Bash), so no cmd.exe reads the args.
// Only as the segment's first word: a wrapper before it (sudo) looks the path up its own way. Only with no $ or backtick in the whole command:
// the reader may still part from Bash on an expansion it reads (one it cannot place it calls unreadable, T-1055), and the quote rule is what refuses those.
// Only at the command's start or after a real ; & | or newline: the reader also starts a segment at a } or { word, which Bash passes as an arg to the
// command before it; and only with no heredoc, whose body lines the reader can take for segments.
const shShim = (w, ps, cmd) => !ps && !/[$`]/.test(cmd) && !cmd.includes('<<') && /(?:^|(?:^|[^\\])[;&|\n])[ \t\r]*$/.test(cmd.slice(0, w.from))
  && !w.dyn && /[\\/]/.test(w.t) && base(w.t) === 'desk';
// Only names the shell itself defines: elsewhere a name is a PATH lookup (bash's command_not_found_handle, a PowerShell printf.exe). Bash names are case-sensitive.
const PRINTS = { bash: new Set(['echo', 'printf']), ps: new Set(['echo', 'write-host', 'write-output']) };
// Read on norm(cmd): what could make a print run its args or feed its text to code: a function (`name()`, function, filter), an alias (alias, BASH_ALIASES, sal, nal), a DEBUG trap, enable, exec.
const REROUTE = /\b(?:alias|bash_aliases|sal|nal|function|filter|trap|enable|exec)\b|[\w-]\s*\(\s*\)/;
const LABEL = /^(["']?)(ci|github_actions)=/i;

// Every `$` in a desk arg's raw text starts a plain read: a special parameter, or with `names` also a bare or braced name. A backtick runs code with no `$`.
function plainReads(raw, names) {
  if (raw.includes('`')) return false;
  const re = names ? /\$(?:[?$!#\d]|[A-Za-z_]\w*|\{[A-Za-z_]\w*\})|\$/g : /\$[?$!#\d]|\$/g;
  return [...raw.matchAll(re)].every(([m]) => m !== '$');
}

// The segment only prints and ends the command: its first word is the shell's print command (printf with no option), with nothing but a separator before it,
// blanks between its words and nothing but blanks, `;` or `&` after it. The parser drops redirects, so the raw text around the words is read.
function printsLast(cmd, seg, ps) {
  const first = seg[0], name = ps ? first.t.toLowerCase() : first.t;
  if (!PRINTS[ps ? 'ps' : 'bash'].has(name) || cmd.slice(first.from, first.to) !== first.t || (name === 'printf' && seg.some((w) => w.t.startsWith('-')))) return false;
  return /(?:^|(?:^|[^\\`])[;&|\n({])[ \t\r]*$/.test(cmd.slice(0, first.from))
    && seg.every((w, i) => !i || /^[\s\\`]*$/.test(cmd.slice(seg[i - 1].to, w.from)))
    && /^[\s;&]*$/.test(cmd.slice(seg[seg.length - 1].to));
}

// Where the desk CLI's args start in words `t` whose command word is at k (`desk`, `desk.cmd`, `./desk`, a path ending /desk, `node <path>/bin/desk.mjs`), else null.
function deskArgs(t, k) {
  const b = base(t[k] ?? '');
  if (/^node(\.exe)?$/i.test(b) && /(^|[\\/])bin[\\/]desk\.mjs$/.test(t[k + 1] ?? '')) return k + 2;
  return /^desk(\.cmd)?$/i.test(b) ? k + 1 : null;
}

// The spans of `cmd` that carry no code: the args of a desk todo/board/decide call whose expansions are plain reads, the name of a ci / github_actions spelled
// other than in exact upper case that is assigned in a segment of nothing but assignments (a bash variable, unless `set -a` exports it), and the same name
// as the label of a printed `name=...` argument (see printsLast). Top-level words only, and only where the raw span reads back as the word, so a quote the
// parser took differently exempts nothing. Throws on an unreadable quote.
function inertSpans(cmd, ps) {
  const spans = [];
  const allexport = ALLEXPORT.test(norm(cmd)), reroute = REROUTE.test(norm(cmd));
  let depth = 0;
  for (const seg of scan(cmd, ps)) {
    if (typeof seg === 'string') { depth += seg === '(' ? 1 : -1; continue; }
    if (depth) continue;
    const { k } = command(seg);
    const a = deskArgs(seg.map((w) => w.t), k), viaNode = a === k + 2, noShim = viaNode || (a !== null && k === 0 && shShim(seg[k], ps, cmd));
    const sub = seg[a];
    const readsBack = (w) => norm(cmd.slice(w.from, w.to)) === norm(w.t);
    if (a !== null && !sub?.dyn && DESK_DATA.has(sub?.t)) {
      for (const w of seg.slice(seg.indexOf(sub) + 1)) if ((!w.dyn || plainReads(cmd.slice(w.from, w.to), viaNode)) && (noShim || !cmdLive(w.t)) && readsBack(w)) spans.push([w.from, w.to]);
    } else if (!reroute && printsLast(cmd, seg, ps)) {
      // Only the last argument: a print rerouted by something unseen (a sourced file) then has no command after the label to run.
      const w = seg[seg.length - 1], m = LABEL.exec(cmd.slice(w.from, w.to));
      if (m && m[2] !== m[2].toUpperCase() && readsBack(w)) spans.push([w.from + m[1].length, w.from + m[1].length + m[2].length]);
    } else if (!allexport && k === seg.length && seg.every((w) => ASSIGN.test(w.t))) {
      for (const w of seg) {
        const name = /^(?:ci|github_actions)(?=\+?=)/i.exec(w.t)?.[0];
        if (name && name !== name.toUpperCase() && cmd.slice(w.from, w.from + name.length) === name) spans.push([w.from, w.from + name.length]);
      }
    }
  }
  return spans;
}

// With no shell named (prove runs a claim through cmd.exe, where ' does not quote) no span is inert.
const escaped = (command, ps, named) => {
  let raw = command, spans = [];
  if (named) try { spans = inertSpans(command, ps); } catch { /* unreadable quote: match the whole text */ }
  for (const [a, b] of spans.sort((x, y) => y[0] - x[0])) raw = `${raw.slice(0, a)} ${raw.slice(b)}`;
  const text = READS.reduce((t, re) => t.replace(re, ' '), norm(raw)).replace(/env:\//g, 'env:').replace(/\bprintf\s+-v/g, 'printf -v ');
  if (text.includes('desk_allow_suite')) return 'DESK_ALLOW_SUITE';
  return TARGET.test(text) ? 'CI and GITHUB_ACTIONS' : null;
};
const SHELLS = new Set(['bash', 'sh', 'zsh']);

// A segment's words past env assignments and wrappers, or null when nothing is left.
function strip(seg) {
  const { k } = command(seg);
  return k < seg.length ? seg.slice(k).map((w) => w.t) : null;
}

// Each segment as scanned; '(' and ')' are dropped. A heredoc body is a command only when a shell reads it: the segment it feeds or one piped on from it.
function* segments(command, ps, firstBrace = false) {
  const text = (fed) => !fed.some((seg) => SHELLS.has(strip(seg)?.[0]?.split(/[\\/]/).pop()));
  for (const seg of scan(command, ps, text, firstBrace)) if (typeof seg !== 'string') yield seg;
}

// Each segment as its words past env assignments and wrappers.
const tails = (command, ps, firstBrace = false) => [...segments(command, ps, firstBrace)].map(strip).filter(Boolean);

// `claude plugin test --file` exits 0 on a failing test; scripts/plugin-test.mjs is the run that fails.
const claudeTest = (w) => /^claude(\.exe|\.cmd)?$/i.test(w[0]) && /^plugins?$/.test(w[1]) && w[2] === 'test';
const bareFile = (w) => claudeTest(w) && w.slice(3).some((x) => x === '--file' || x.startsWith('--file='));

function whole(w) {
  if (/^npx(\.cmd|\.exe)?$/i.test(w[0]) && w[1] === 'npm') w = w.slice(1);
  const [cmd, a, b, ...rest] = w;
  if (/^npm(\.cmd|\.exe)?$/i.test(cmd)) {
    const args = a === 'run' ? (b === 'test' ? rest : null) : a === 'test' || a === 't' ? [b, ...rest] : null;
    return args !== null && !args.some((x) => x !== undefined && !x.startsWith('-'));
  }
  if (claudeTest(w)) return !bareFile(w);
  if (/^node(\.exe)?$/i.test(cmd)) {
    const i = w.findIndex((x, n) => n > 0 && !x.startsWith('-'));
    const args = w.slice(i + 1);
    if (i > 0 && /(^|[\\/])scripts[\\/]test\.mjs$/.test(w[i])) return !args.some((x) => !x.startsWith('-'));
    if (i > 0 && /(^|[\\/])scripts[\\/]check\.mjs$/.test(w[i])) return !args.includes('--list');
  }
  return false;
}

// What the reader cannot read, cut at every separator whatever the quoting, quotes and escapes taken out (under PowerShell a backslash is a path
// separator, so it stays), with a comment, redirects and brace words dropped: the words the readable rules then judge. Over-eager on purpose: it fails closed.
const pieces = (command, ps) => (ps ? command : command.replace(/\\\r?\n/g, '')).split(/[;&|()\n`]/).map((piece) => { // sh: a \ newline joins the line
  const words = piece.replace(ps ? /['"‘-‟]/g : /['"\\‘-‟]/g, '').split(/\s+/).filter(Boolean);
  const kept = [];
  for (let i = 0; i < words.length && !words[i].startsWith('#'); i++) {
    if (/^\d*[<>]/.test(words[i])) { if (/^\d*[<>]+$/.test(words[i])) i++; } // `> out.txt` drops its target too
    else if (words[i] !== '{' && words[i] !== '}') kept.push({ t: words[i], dyn: false });
  }
  return kept;
});
const crude = (command, ps) => pieces(command, ps).map(strip).filter(Boolean);

/** A reason when a segment of the command runs a whole suite or sets the escape variable, else null. `lines` are the repos' check / quickCheck lines.
 * On a command the reader cannot read, a run its crude words, or beside an unreadable ${...} its first-brace reading, name is refused as unreadable; with no shell named (prove) that throw goes out, and prove takes the slot. */
export function suiteDenial(command, shell, lines) {
  const ps = /powershell/i.test(shell ?? '');
  const name = escaped(command, ps, shell !== undefined);
  if (name) return denyEscape(name);
  let segs;
  try { segs = tails(command, ps); } catch (e) {
    if (shell === undefined) throw e;
    return (judge(crude(command, ps), lines, ps) || judge(firstBraceReading(() => tails(command, ps, true), e), lines, ps)) && DENY_UNREADABLE;
  }
  return judge(segs, lines, ps);
}

// The readable rules over segments of words: a reason, or null.
function judge(segs, lines, ps) {
  if (segs.some(bareFile)) return DENY_FILE;
  const run = segs.find(whole);
  if (run) return run.includes('--suite') && run.some((x) => /(^|[\\/])scripts[\\/]check\.mjs$/.test(x)) ? DENY_SUITE : DENY;
  // `python -m pytest` is `pytest`; a `node ... --list` run lists, it does not run.
  const given = segs
    .map((g) => (/^(python[\d.]*|py)(\.exe)?$/i.test(g[0]) && g[1] === '-m' && g[2] === 'pytest' ? g.slice(2) : g))
    .filter((g) => !(/^node(\.exe)?$/i.test(g[0]) && g.includes('--list')));
  for (const line of lines) {
    // A configured line is read the T-1055-before way, which differs only where the strict reading throws; one that still cannot be read is skipped.
    let want;
    try { want = tails(line, ps, true); } catch { continue; }
    for (let i = 0; want.length && i + want.length <= given.length; i++) {
      const hit = want.every((w, j) => {
        const g = given[i + j];
        // Only the last configured segment takes more words, and only flags: `npm test <file>` is a targeted run.
        return w.every((x, n) => g[n] === x) && (j === want.length - 1 ? g.slice(w.length).every((x) => x.startsWith('-')) : g.length === w.length);
      });
      if (hit) return DENY;
    }
  }
  return null;
}

const denyTimeout =(sub) => `Desk rule: desk wt ${sub} runs a check that takes minutes; a timeout wrapper kills it partway and it runs again. Run it plain: in the background, or with the tool's own timeout at its maximum.`;
const TIMED = new Set(['finish', 'check', 'rebase', 'whole', 'prove']);

// shortcut: a wrapper inside `bash -c '...'` or a script is not read; upgrade if agents are seen wrapping finish that way.
/** A reason when a segment runs desk `wt finish|check|rebase|whole|prove` under `timeout` or `gtimeout`, else null. None for PowerShell, which has no such wrapper.
 * On a command the reader cannot read, the crude pieces are judged instead, and beside an unreadable ${...} the first-brace reading too: it fails closed. */
export function timeoutDenial(cmd, shell) {
  if (/powershell/i.test(shell ?? '')) return null;
  let segs;
  try { segs = [...segments(cmd, false)]; } catch (e) { segs = [...pieces(cmd, false), ...firstBraceReading(() => [...segments(cmd, false, true)], e)]; }
  for (const seg of segs) {
    // gtimeout takes timeout's flags and duration, so `command` skips it the same way.
    const s = seg.map((w) => (/^gtimeout$/i.test(base(w.t)) ? { ...w, t: 'timeout' } : w));
    const { k } = command(s);
    const t = s.map((w) => w.t), a = deskArgs(t, k);
    if (a !== null && t[a] === 'wt' && TIMED.has(t[a + 1]) && t.slice(0, k).some((x) => base(x).toLowerCase() === 'timeout')) return denyTimeout(t[a + 1]);
  }
  return null;
}
