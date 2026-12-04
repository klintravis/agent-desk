// The stream gate's tokenizer (T-1160): an allowlist, not a model of bash. One loop reads the command a character at a time; each state
// names what it accepts and throws on everything else, so a form it does not know is refused, never guessed at. Node-free; hooks/streamgate.mjs calls it.

/** @typedef {{ text: string, quoted: boolean, dynamic: boolean }} Word */
/** @typedef {{ words: Word[], redirects: string[] }} Segment */

const WORD_CHAR = /^[A-Za-z0-9_./:=@%+,~^*?-]$/;
const NAME_CHAR = /^[A-Za-z0-9_]$/;
const WORD_END = ' \t\n;|&';
const COMMIT = "$(cat <<'";

/** The segments of `cmd`: words (`text` without quotes, `quoted`, `dynamic` for an unquoted * ? ~, a "$NAME" or the commit form) and its `2>&1`s.
 * Throws on anything outside the grammar. @param {string} cmd @returns {Segment[]} */
export function tokenize(cmd) {
  for (let k = 0; k < cmd.length; k++) {
    const c = cmd.charCodeAt(k);
    if (c === 0 || c === 13 || c > 127) throw new Error(`character U+${c.toString(16).toUpperCase().padStart(4, '0')} at ${k}: only ASCII without CR or NUL is read`);
  }
  /** @type {Segment[]} */
  const out = [];
  /** @type {Segment} */
  let seg = { words: [], redirects: [] };
  let i = 0, op = false; // op: an `&&`, `||` or `|` waits for its command
  /** @param {string} what @returns {never} */
  const fail = (what) => { throw new Error(`${what} at ${i}`); };
  const filled = () => seg.words.length > 0 || seg.redirects.length > 0;
  const cut = () => { if (filled()) out.push(seg); seg = { words: [], redirects: [] }; };

  // Claude Code's commit form inside "...": $(cat <<'WORD', a newline, body lines, a line exactly WORD, then `)` and the closing `"` at once.
  const commitForm = () => {
    const from = i;
    let k = i + COMMIT.length;
    while (/^[A-Za-z]$/.test(cmd[k] ?? '')) k++;
    const delim = cmd.slice(from + COMMIT.length, k);
    if (!delim || cmd[k] !== "'" || cmd[k + 1] !== '\n') fail("a $( other than $(cat <<'WORD' and a newline");
    for (i = k + 2; ;) {
      const e = cmd.indexOf('\n', i);
      if (e < 0) fail(`a commit message with no line ${delim}`);
      const line = cmd.slice(i, e);
      i = e + 1;
      if (line === delim) break;
      // bash inside $( can end the body at `EOF)`: refuse every line that starts like the delimiter.
      if (line.trimStart().startsWith(delim)) fail(`a commit message line that starts with ${delim}`);
    }
    if (cmd[i] !== ')' || cmd[i + 1] !== '"') fail(`a commit form whose ${delim} line is not followed by a line starting )"`);
    i += 2;
    return cmd.slice(from, i - 1);
  };

  // "..." from its opening quote: plain characters, $NAME and ${NAME}, the commit form. Returns past the closing quote.
  const dquote = () => {
    let text = '', dynamic = false;
    for (i++; ;) {
      const c = cmd[i];
      if (c === undefined) fail('an open "');
      if (c === '"') { i++; return { text, dynamic }; }
      if (c === '`' || c === '\\') fail(`\`${c}\` inside "..."`);
      if (c !== '$') { text += c; i++; continue; }
      dynamic = true;
      if (cmd.startsWith(COMMIT, i)) return { text: text + commitForm(), dynamic };
      const braced = cmd[i + 1] === '{', from = i + (braced ? 2 : 1);
      let k = from;
      while (k < cmd.length && NAME_CHAR.test(cmd[k] ?? '')) k++;
      const after = cmd[k];
      // $_ is bash's last-word parameter, the one the round-3 bypasses fed back as code.
      const name = cmd.slice(from, k);
      if (!name || name === '_' || /^\d/.test(name) || (braced ? after !== '}' : after === '[' || after === ':')) fail('a $ other than $NAME or ${NAME}');
      k += braced ? 1 : 0;
      text += cmd.slice(i, k);
      i = k;
    }
  };

  // One word from i. The one redirect read is `2>&1` after a word: a file target writes past Write's denies, /dev/tcp opens a socket.
  /** @returns {Word | null} */
  const word = () => {
    const from = i;
    let text = '', quoted = false, dynamic = false;
    while (i < cmd.length) {
      const c = cmd[i] ?? '';
      if (WORD_CHAR.test(c)) { dynamic ||= c === '*' || c === '?' || c === '~'; text += c; i++; }
      else if (c === "'") { const e = cmd.indexOf("'", i + 1); if (e < 0) fail("an open '"); text += cmd.slice(i + 1, e); quoted = true; i = e + 1; }
      else if (c === '"') { const d = dquote(); text += d.text; dynamic ||= d.dynamic; quoted = true; }
      else if (c === '>' && cmd.slice(from, i) === '2' && cmd.startsWith('>&1', i) && WORD_END.includes(cmd[i + 3] ?? ' ') && seg.words.length) {
        seg.redirects.push('2>&1');
        i += 3;
        return null;
      }
      else if (WORD_END.includes(c)) break;
      else fail(`\`${c}\``);
    }
    return { text, quoted, dynamic };
  };

  while (i < cmd.length) {
    const c = cmd[i];
    if (c === ' ' || c === '\t') i++;
    else if (c === '\n') { if (!op) cut(); i++; }
    else if (c === ';') { if (op || !filled()) fail('`;` with no command before it'); cut(); i++; }
    else if (c === '&' || c === '|') {
      const n = cmd[i + 1];
      if ((c === '&' && n !== '&') || (c === '|' && n === '&')) fail(`\`${c}${n ?? ''}\``);
      if (op || !filled()) fail(`\`${c}\` with no command before it`);
      cut();
      op = true;
      i += n === c ? 2 : 1;
    }
    else {
      op = false;
      const w = word();
      if (w) seg.words.push(w);
    }
  }
  if (op) fail('an operator with no command after it');
  cut();
  return out;
}
