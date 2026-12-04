// The shell word reader the guards share: `scan` splits a command into words per command (quotes, $'...', heredocs, substitutions), `command` finds where
// the command starts past env assignments and wrappers. Shared, Node-free. It judges nothing: hooks/mergeguard.mjs holds the merge rule.

export const WRAPPERS = new Set(['command', 'env', 'exec', 'builtin', 'coproc', 'nohup', 'time', 'timeout', 'nice', 'sudo', 'xargs', 'rtk', 'if', 'then', 'do', 'else', 'elif', 'while', 'until', '!']);
// Words that run the rest of the line only straight after `rtk`; `proxy` is an alias of `bypass`.
export const RTK_WORDS = new Set(['bypass', 'proxy']);
// The wrapper options that take a value: short letters and long names; `dir` is the letter that, with --chdir, sets the wrapped command's directory.
// shortcut: env -S / --split-string (a whole command in one word) is not read, so its command is not seen; upgrade if agents use it.
const WRAPPER_OPTS = {
  env: { short: 'uC', long: ['--unset', '--chdir'], dir: 'C' },
  exec: { short: 'a', long: [] },
  nice: { short: 'n', long: ['--adjustment'] },
  sudo: { short: 'CDghpRrTtUu', long: ['--close-from', '--chdir', '--group', '--host', '--prompt', '--chroot', '--role', '--command-timeout', '--type', '--other-user', '--user'], dir: 'D' },
  time: { short: 'fo', long: ['--format', '--output'] },
  timeout: { short: 'ks', long: ['--kill-after', '--signal'] },
  xargs: { short: 'nLPIsdaE', long: ['--max-args', '--max-procs', '--max-chars', '--delimiter', '--arg-file', '--process-slot-var'] }, // --max-lines is -l: its value is glued or absent
};
const NO_OPTS = { short: '', long: [], dir: '' };
// git takes a long option by any unambiguous start: `--del`, `--mir`. An ambiguous one is git's error, so it does no harm here.
export const is = (word, ...full) => word.length >= 3 && full.some((f) => f.startsWith(word));

const ANSI_PLAIN = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
const ANSI_ESCAPE = /\\(?:([0-7]{1,3})|x\{([\da-fA-F]*)\}?|x([\da-fA-F]{1,2})|u([\da-fA-F]{1,4})|U([\da-fA-F]{1,8})|c(\\\\|[^])|([^]))/g;

/** The body of a bash `$'...'`, decoded as bash does. Never throws: `parse` refuses a line it cannot read, and these all are readable. */
function ansiC(body) {
  const text = body.replace(ANSI_ESCAPE, (all, oct, brace, hex, u, U, ctl, other) => {
    if (oct) return String.fromCharCode(parseInt(oct, 8) & 0xff); // \563 wraps to s
    if (brace !== undefined || hex) return String.fromCharCode(parseInt((brace ?? hex).slice(-2) || '0', 16)); // \x{173} wraps to s
    if (u || U) { const v = parseInt(u ?? U, 16); return v >= 0x80000000 ? '' : String.fromCodePoint(Math.min(v, 0x10ffff)); } // past 0x10ffff bash writes bytes no name can use; fromCodePoint would throw
    if (ctl) return ctl === '?' ? '\x7f' : String.fromCharCode(ctl.toUpperCase().charCodeAt(0) & 0x1f);
    return ANSI_PLAIN[other] ?? all; // an unknown escape keeps its backslash
  });
  const nul = text.indexOf('\0'); // ends this $'...' piece only: pu$'\0zz'sh is push
  return nul < 0 ? text : text.slice(0, nul);
}

// PowerShell: only assignment targets so far (`$a`, `$a,$b`, `$a ,, $b`), so this `=` assigns, and `+=` and the like with it.
function assigning(seg, w) {
  const run = w ? [...seg, { ...w, t: w.t.replace(/(?:[-–—―+*/%]|\?\?)$/, '') }] : seg; // PowerShell reads these dashes as a hyphen
  const words = run.filter((x) => x.t);
  return words.some((x) => x.dyn) && words.every((x) => x.dyn || /^,+$/.test(x.t)) && words.every((x, i) => i === 0 || x.t.startsWith(',') || words[i - 1].t.endsWith(','));
}

// sh: Bash reads a ${...} past its first } when a quote sits in it inside "...", a quote in it is still open at that }, or it holds \, $(, a backtick or
// another ${ (T-1055). The reader stops at the first }, so it throws on those instead of guessing.
function placed(body, quoted) {
  if (/\\|\$\(|`|\$\{/.test(body) || /['"]/.test(quoted ? body : body.replace(/'[^']*'|"[^"]*"/g, ''))) throw new Error('unreadable expansion');
}

/** Words per command (`t` the text, `dyn` a $ or substitution in it, `from`/`to` its span in `src`, right only outside '(' ')': inside, they count in the nested text), with '(' and ')' around a subshell; `noBodies` reads heredoc bodies as text, not commands (a function gets the segments feeding the heredoc, the one a `<<` was read in and those piped after it on that line, and returns that). Throws `unterminated quote` on an open quote, and in sh `unreadable expansion` on a ${...} Bash may read past its first }: `${x:-'}'}`, `"${x:-"a"}"`, `${x:-$(date)}`. `firstBrace` reads those as the reader did before T-1055 instead: a ${...} ends at its first }, one in "..." is read as plain characters. */
export function scan(src, ps, noBodies = false, firstBrace = false) {
  const s = ps ? src.replace(/[\u2018\u2019\u201A\u201B]/g, "'").replace(/[\u201C\u201D\u201E\u201F]/g, '"') : src;
  const out = [];
  let i = 0;

  function chain(closer) {
    let seg = [], w = null, skip = false;
    const heredocs = [];
    let owner = null; // the segment a `<<` was read in: it feeds that body
    let piped = false, nextPiped = false; // a `|` led into the segment being read / leads into the next
    const line = []; // the segments flushed on this line, each with whether a pipe led into it
    let at = 0; // where the token being read starts
    const add = (c) => { w ??= { t: '', dyn: false, from: at }; w.t += c; };
    const end = () => {
      if (!w) return;
      w.to = i;
      if (skip === 'heredoc') heredocs.push([w.t, owner, line.length]); else if (!skip) seg.push(w);
      skip = false; w = null;
    };
    const flush = () => {
      end();
      if (seg.length) { out.push(seg); line.push({ seg, piped }); }
      seg = []; piped = nextPiped; nextPiped = false; skip = false; // a redirect with no target word does not reach past `;` or `(`
    };
    const subst = (cl) => { add(''); w.dyn = true; out.push('('); chain(cl); out.push(')'); };
    // A ${...} up to its first }, or the end, as one piece of text.
    const brace = (quoted) => {
      const j = s.indexOf('}', i), stop = j < 0 ? s.length : j + 1;
      if (!ps && !firstBrace) placed(s.slice(i + 2, j < 0 ? stop : j), quoted);
      add(s.slice(i, stop)); w.dyn = true; i = stop;
    };
    // Bash takes one level of backslashes off a backtick body before reading it: \\ \` \$, and \" inside "...".
    const backtick = (quoted) => {
      const from = ++i;
      let body = '', inner;
      for (; i < s.length && s[i] !== '`'; i++) {
        if (s[i] === '\\' && (quoted ? /[\\`$"]/ : /[\\`$]/).test(s[i + 1] ?? '')) i++;
        body += s[i] ?? '';
      }
      // shortcut: a body with an odd quote is read in place, its quote running past the backtick, so what it refuses stays as it was; upgrade with the T-151 ruling.
      // Not an unreadable expansion: read in place, its \${ would be text and a # in it a comment.
      try { inner = scan(body, ps, noBodies, firstBrace); } catch (e) { if (e.message === 'unreadable expansion') throw e; i = from; subst('`'); return; }
      i++; add(''); w.dyn = true;
      out.push('(', ...inner, ')');
    };
    const single = () => {
      i++; add('');
      for (;;) {
        const j = s.indexOf("'", i);
        if (j < 0) throw new Error('unterminated quote');
        add(s.slice(i, j)); i = j + 1;
        if (!ps || s[i] !== "'") return;
        add("'"); i++; // PowerShell: '' is a literal quote; in bash 'a''b' just joins
      }
    };
    const double = () => {
      i++; add('');
      while (i < s.length) {
        const c = s[i], n = s[i + 1];
        if (c === '"') {
          if (!ps || n !== '"') { i++; return; }
          add('"'); i += 2;
        } else if (!ps && c === '\\' && /["$`\\\n]/.test(n ?? '')) { if (n !== '\n') add(n); i += 2; }
        else if (ps && c === '`') { add(n ?? ''); i += 2; }
        else if (c === '$' && n === '(') { i += 2; subst(')'); }
        else if (!ps && !firstBrace && c === '$' && n === '{') brace(true);
        else if (!ps && c === '`') backtick(true);
        else { if (c === '$') w.dyn = true; add(c); i++; }
      }
      throw new Error('unterminated quote');
    };
    // Each heredoc line reads as a command, since `bash <<EOF` runs them (text that looks like one is D4's false positive).
    // In a child shell: its `cd` ends with it. A stray apostrophe ends only its own line.
    // shortcut: a body line with an open quote stays unseen, or prose with an apostrophe would be refused, so a quote spanning two lines hides a push there; upgrade by telling a body fed to a shell from data.
    // An unreadable expansion is not skipped: Bash may run past its first }, where the reader would read on.
    const bodies = () => {
      for (const [delim, owned, at] of heredocs.splice(0)) {
        const fed = [];
        for (let k = at; k < line.length && ((k === at && line[k].seg === owned) || line[k].piped); k++) fed.push(line[k].seg);
        const text = typeof noBodies === 'function' ? noBodies(fed) : noBodies;
        out.push('(');
        for (;;) {
          const e = s.indexOf('\n', i), line = (e < 0 ? s.slice(i) : s.slice(i, e)).replace(/\r$/, '').replace(/^\t+/, '');
          i = e < 0 ? s.length : e + 1;
          if (line === delim) break;
          try { if (!text) out.push(...scan(line, ps, false, firstBrace)); } catch (e) { if (e.message === 'unreadable expansion') throw e; }
          if (e < 0) break;
        }
        out.push(')');
      }
    };

    while (i < s.length) {
      const c = s[i], n = s[i + 1];
      at = i;
      if (closer && c === closer) { i++; flush(); return; }
      if (c === ' ' || c === '\t' || c === '\r') { end(); i++; }
      else if (c === '\n') { flush(); i++; bodies(); line.length = 0; }
      else if (c === '#' && !w) { while (i < s.length && s[i] !== '\n') i++; }
      else if (c === (ps ? '`' : '\\')) {
        const nl = s[i + 1] === '\n' ? 1 : s.startsWith('\r\n', i + 1) ? 2 : 0;
        if (nl) { if (ps) end(); i += 1 + nl; } else { add(n ?? ''); i += 2; }
      }
      else if (c === "'") single();
      else if (c === '"') double();
      else if (ps && c === '@' && !w && (n === "'" || n === '"') && /^\r?\n/.test(s.slice(i + 2, i + 4))) {
        const j = s.indexOf(`\n${n}@`, i); // PowerShell here-string
        if (j < 0) throw new Error('unterminated here-string');
        add(s.slice(i + 2, j)); i = j + 3;
      }
      else if (!ps && c === '$' && n === "'") { // ANSI-C quoting: unlike '', a backslash escapes the quote
        i += 2; add('');
        const from = i;
        while (i < s.length && s[i] !== "'") i += s[i] === '\\' ? 2 : 1;
        if (i >= s.length) throw new Error('unterminated quote');
        add(ansiC(s.slice(from, i))); i++;
      }
      else if (!ps && c === '$' && n === '"') i++; // $"x" is quoting, not a variable
      // What a PowerShell assignment runs starts after it, spaced or glued: `$out=git` is `$out = git`.
      else if (ps && c === '=' && !skip && assigning(seg, w)) { seg = []; w = null; i++; }
      else if (c === '$' && n === '(') { i += 2; subst(')'); }
      else if (c === '$' && n === '{') brace(false);
      else if (c === '$') { const two = n === '$'; add(two ? '$$' : c); w.dyn = true; i += two ? 2 : 1; } // $$ is the PID: a quote after it is a plain one
      else if (!ps && c === '`') backtick(false);
      else if (c === ';' || c === '|') { nextPiped = c === '|'; flush(); i += c === '|' && n === '&' ? 2 : 1; } // `|&` is one pipe
      else if (c === '&') { if (n === '>') end(); else flush(); i++; }
      else if (c === '>' || c === '<') {
        const here = !ps && s.startsWith('<<', i) && s[i + 2] !== '<';
        if (w && /^(\d+|\*)$/.test(w.t)) w = null; else end(); // the 2 of 2>&1 is no word
        if (here) i += s[i + 2] === '-' ? 3 : 2; // `<<` takes at most one `-`: `<<--'EOF'` is `<<-` and the delimiter -EOF.
        else { i++; while (/[<>&|-]/.test(s[i] ?? '')) i++; }
        if (here) owner = seg;
        skip = here ? 'heredoc' : true;
      }
      else if (c === '(') { flush(); i++; out.push('('); chain(')'); out.push(')'); }
      else if (c === ')') { flush(); i++; }
      // HEAD@{1} and {a,b} are words in bash; a PowerShell block closes even when glued: `{ git push origin main}`.
      else if ((c === '{' || c === '}') && (ps || (!w && /^(\s|;|$)/.test(n ?? '')))) { flush(); i++; }
      else { add(c); i++; }
    }
    flush();
  }
  chain('');
  return out;
}

/** After `scan` threw `e`: on an unreadable expansion, `read()` (a `firstBrace` reading) so a guard judges both and ends no weaker than before T-1055; else []. */
export const firstBraceReading = (read, e) => {
  if (e.message !== 'unreadable expansion') return [];
  try { return read(); } catch { return []; }
};

/**
 * Where a segment's command starts, past env assignments and wrappers (`env`, `sudo`, `timeout 60`, `rtk bypass` ...), their options read as getopt reads them:
 * a value letter anywhere in a cluster takes the rest of the word or the next word, a long option matches by its start, `--opt=value` takes no next word.
 * @param {{ t: string, dyn: boolean }[]} seg
 * @returns {{ k: number, ghEnv: string, dirs: ({ t: string, dyn: boolean } | undefined)[] }} k is the command word's index, seg.length when none is left; dirs are the directories `env -C` or `sudo -D` give this command alone
 */
export function command(seg) {
  let k = 0, ghEnv = '', afterRtk = false;
  const dirs = [];
  for (; k < seg.length; k++) {
    const t = seg[k].t, name = t.split(/[\\/]/).pop().toLowerCase();
    if (/^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/.test(t)) { const m = /^GH_REPO\+?=(.*)/.exec(t); if (m) ghEnv = (t[7] === '+' ? ghEnv : '') + m[1]; continue; }
    if (!WRAPPERS.has(name) && !(afterRtk && RTK_WORDS.has(t))) break;
    afterRtk = name === 'rtk';
    const { short, long, dir } = WRAPPER_OPTS[name] ?? NO_OPTS;
    while (seg[k + 1]?.t.startsWith('-')) {
      const w = seg[++k], f = w.t;
      if (f === '--') break;
      let value, isDir;
      if (f.startsWith('--')) {
        const eq = f.indexOf('='), flag = eq < 0 ? f : f.slice(0, eq);
        if (!is(flag, ...long)) continue;
        isDir = dir && is(flag, '--chdir');
        value = eq < 0 ? seg[++k] : { ...w, t: f.slice(eq + 1) };
      } else {
        let i = 1;
        while (i < f.length && !short.includes(f[i])) i++;
        if (i === f.length) continue;
        isDir = f[i] === dir;
        value = i + 1 < f.length ? { ...w, t: f.slice(i + 1) } : seg[++k];
      }
      if (isDir) dirs.push(value);
    }
    if (name === 'timeout') k++; // its duration
  }
  return { k, ghEnv, dirs };
}

// The hook's cheap test before it starts Node, so without the quoting a shell removes: `pu''sh` and `pu$''sh` are push.
// A backslash after `$'` may spell either word; the script decodes it, and refuses the line when the parser then cannot read it.
/** @param {string} cmd */
export const unquote = (cmd) => cmd.replace(/[\\`]\r?\n|\$(?=['"])|['"`\\\u2018-\u201F]/g, '');
