// The token filter's parts the hook (scripts/token-filter.mjs) loads after a command matched: the test, grep,
// read and git status/log/diff filters, the step-aside checks, the secret scrub and the savings log. A filter drops only lines it
// recognizes and returns its input unchanged when it would drop nothing, so an unknown format reaches the model whole.
import { readFileSync, appendFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { maskPii, maskSecrets } from '../hooks/secretpatterns.mjs';
import { tokenFilterSetting } from './settings.mjs';

const lines = (text) => { const l = text.split(/\r?\n/); if (l.at(-1) === '') l.pop(); return l; };
const footer = (what, cmd) => `[desk filter: ${what}; DESK_FILTER=0 ${cmd} for the full output]`;
const indentOf = (line) => line.length - line.trimStart().length;

// node --test, TAP or spec reporter. Dropped: `ok` lines with the YAML block indented under them, `✔` lines,
// `# Subtest:`, `TAP version` and plan lines. Kept: everything else, so failure blocks and unknown lines stay whole.
const PASSING = /^(?:✔ |# Subtest: |TAP version \d+$|\d+\.\.\d+$)/;
export function filterTest(text, cmd) {
  const out = [];
  let under = -1, keep = -1, dropped = 0, pass;
  for (const line of lines(text)) {
    const body = line.trimStart();
    if (keep >= 0 && (!body || indentOf(line) > keep)) { out.push(line); continue; } // a failure's block, whatever it quotes
    keep = -1;
    if (under >= 0 && (!body || indentOf(line) > under)) { dropped++; continue; }
    under = -1;
    if (/^(?:not ok \d+ - |✖ )/.test(body)) keep = indentOf(line);
    if (/^ok \d+ - /.test(body)) { under = indentOf(line); dropped++; continue; }
    if (PASSING.test(body)) { dropped++; continue; }
    pass = /^(?:#|ℹ) pass (\d+)$/.exec(line)?.[1] ?? pass;
    out.push(line);
  }
  if (!dropped) return text;
  return [...out, footer(pass === undefined ? `${dropped} lines of passing tests hidden` : `${pass} passing tests hidden`, cmd)].join('\n');
}

// A grep, rg or git grep line names its file up to the first colon (after a drive letter); the name must hold
// a `.`, `/` or `\`, so a time (`10:00:01`) or plain text is never taken for a file. The mark is checked
// apart from the regex: inside it, a long line with no colon backtracks in quadratic time.
const FILE = /^((?:[A-Za-z]:[\\/])?[^\s:]*):/;
const fileOf = (line) => { const name = FILE.exec(line)?.[1]; return name && name.length <= MAX_NAME && /[./\\]/.test(name) ? name : undefined; };
const MAX_NAME = 1024; // a longer "name" is not a path; it also bounds the dash scan in filterGrep
const PER_FILE = 10, WIDTH = 200;
export function filterGrep(text, cmd) {
  const all = lines(text), groups = new Map();
  let longest = 0;
  for (const line of all) {
    const key = fileOf(line) ?? Symbol('no file'); // a line without a file stays alone, uncapped
    if (typeof key === 'string') longest = Math.max(longest, key.length);
    if (groups.has(key)) groups.get(key).push(line); else groups.set(key, [line]);
  }
  // Context output (-A, -B, -C) writes `file-12-text` lines (`file-text` without -n) and `--` between groups:
  // grouping would scramble it. Only dashes within the longest file name can end one.
  const context = (line) => {
    if (line === '--') return true;
    for (let i = line.indexOf('-'); i >= 0 && i <= longest; i = line.indexOf('-', i + 1)) if (groups.has(line.slice(0, i))) return true;
    return false;
  };
  if (all.some(context)) return text;
  const out = [];
  let hidden = 0, cut = 0;
  for (const [key, list] of groups) {
    for (const line of list.slice(0, PER_FILE)) {
      if (line.length > WIDTH) cut++;
      out.push(line.length > WIDTH ? `${line.slice(0, WIDTH - 1)}…` : line);
    }
    if (list.length > PER_FILE) { hidden += list.length - PER_FILE; out.push(`+${list.length - PER_FILE} more in ${key}`); }
  }
  const what = [hidden && `${hidden} matches hidden`, cut && `${cut} long lines cut to ${WIDTH} characters`].filter(Boolean);
  return what.length ? [...out, footer(what.join(', '), cmd)].join('\n') : text;
}

// A line the new filters never drop, whatever a cap or a condensing step would do with it.
export const ERROR_LINE = /error|fatal|fail|exception|warning|err!/i;
const cutLong = (line) => (line.length > WIDTH ? `${line.slice(0, WIDTH)} [+${line.length - WIDTH} chars]` : line);
// head and sed -n print a range the agent picked: nothing in it may be hidden, so only overlong lines are cut.
const RANGE = /^(?:head|sed -n)(?: |$)/;
const CAT_MAX = 300, CAT_HEAD = 100, CAT_TAIL = 50;
export function filterRead(text, cmd) {
  const range = cmd.split('&&').some((s) => RANGE.test(s.trim()));
  let body = lines(text), blanks = 0, hidden = 0;
  if (!range) {
    const all = body;
    body = all.filter((line, i) => { const again = i > 0 && !line.trim() && !all[i - 1]?.trim(); if (again) blanks++; return !again; });
    if (body.length > CAT_MAX) {
      const out = body.slice(0, CAT_HEAD);
      let run = 0;
      const flush = () => { if (run) out.push(`... ${run} lines hidden ...`); hidden += run; run = 0; };
      for (const line of body.slice(CAT_HEAD, -CAT_TAIL)) {
        if (!ERROR_LINE.test(line)) { run++; continue; }
        flush();
        out.push(line);
      }
      flush();
      body = [...out, ...body.slice(-CAT_TAIL)];
    }
  }
  const cut = body.filter((line) => line.length > WIDTH).length;
  const what = [hidden && `${hidden} lines hidden`, blanks && `${blanks} blank lines collapsed`, cut && `${cut} long lines cut to ${WIDTH} characters`].filter(Boolean);
  return what.length ? [...body.map(cutLong), footer(what.join(', '), cmd)].join('\n') : text;
}

// git status: hint lines go; each long-format section keeps 20 entries and a short-format run 50. An error line in
// the capped part stays and splits the hidden run. Recognized by line shape, so another command's output passes.
const HINT = /^\s+\(use "git /;
const SECTION = /^(?:Changes to be committed|Changes not staged for commit|Untracked files|Unmerged paths):$/;
const SHORT_ENTRY = /^(?! {2})[ MADRCU?!]{2} \S/; // git never prints two spaces; indented diff context does
const SECTION_ENTRIES = 20, SHORT_ENTRIES = 50;
export function filterGitStatus(text, cmd) {
  const out = [];
  let mode, n = 0, pad = '', run = 0, entries = 0, hints = 0;
  const flush = () => { if (run) out.push(`${pad}+${run} more`); entries += run; run = 0; };
  const entry = (line, limit) => {
    if (++n > limit && !ERROR_LINE.test(line)) { run++; return; }
    flush();
    out.push(line);
  };
  for (const line of lines(text)) {
    if (HINT.test(line)) { hints++; continue; }
    if (SECTION.test(line)) { flush(); mode = 'long'; n = 0; out.push(line); continue; }
    if (mode === 'long' && line.startsWith('\t')) { pad = '\t'; entry(line, SECTION_ENTRIES); continue; }
    if (SHORT_ENTRY.test(line)) {
      if (mode !== 'short') { flush(); mode = 'short'; n = 0; }
      pad = '';
      entry(line, SHORT_ENTRIES);
      continue;
    }
    flush();
    mode = undefined;
    out.push(line);
  }
  flush();
  const what = [hints && `${hints} hint lines hidden`, entries && `${entries} entries hidden`].filter(Boolean);
  return what.length ? [...out, footer(what.join(', '), cmd)].join('\n') : text;
}

// git log in the default format: one line per commit. Anything that is not a default-shape block passes whole.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LOG_COMMIT = /^commit ([0-9a-f]{40})(?: \(.*\))?$/;
const LOG_AUTHOR = /^Author: ([^<]*?)(?: <[^>]*>)?$/; // not `.+?`: that runs in quadratic time on a long crafted line
const LOG_DATE = /^Date: {3}\w{3} (\w{3}) +(\d{1,2}) \d\d:\d\d:\d\d (\d{4}) [+-]\d{4}$/;
export function filterGitLog(text, cmd) {
  const all = lines(text), out = [];
  const at = (k) => all[k] ?? '';
  let commits = 0, hidden = 0;
  for (let i = 0; i < all.length; i++) {
    const sha = LOG_COMMIT.exec(all[i])?.[1];
    let j = i + 1;
    if (sha && at(j).startsWith('Merge: ')) j++;
    const author = sha && LOG_AUTHOR.exec(at(j)), date = author && LOG_DATE.exec(at(j + 1)), month = date ? MONTHS.indexOf(date[1]) : -1;
    if (month < 0) { out.push(all[i]); continue; }
    // shortcut: indented output of another command right after the last message counts as message lines; upgrade if seen.
    const message = [];
    for (j += 2; j < all.length && (!at(j).trim() || at(j).startsWith('    ')); j++) if (at(j).trim()) message.push(at(j));
    const subject = (message[0] ?? '').trim();
    out.push(`${sha.slice(0, 7)} ${date[3]}-${String(month + 1).padStart(2, '0')}-${date[2].padStart(2, '0')} ${author[1]} ${subject}`.trimEnd());
    for (const l of message.slice(1)) if (ERROR_LINE.test(l)) out.push(l); else hidden++;
    commits++;
    i = j - 1;
  }
  if (!commits) return text;
  return [...out, footer([`${commits} commits condensed`, hidden && `${hidden} message lines hidden`].filter(Boolean).join(', '), cmd)].join('\n');
}

// git diff: the per-file `index` line goes and a file keeps its first 100 changed lines; an error line past the
// cap stays and splits the hidden run. Output with no file-start line (`diff --git`, `diff --cc`, `diff --combined`; e.g. --stat, --name-only) passes whole.
// A file starts on `diff --git` (any prefix style), `diff --cc` or `diff --combined`; its name is the path after ` b/`,
// else the last word. A line that cannot belong to a diff body closes the file, so another command's output passes.
// shortcut: foreign lines after a diff that start with space, `+`, `-`, `@` or `\` still count as that file's body;
// upgrade if a user reports such output being hidden.
const DIFF_FILE = /^diff --(?:git|cc|combined) /;
const DIFF_BODY = /^[ +\-@\\]/;
const DIFF_CHANGED = 100;
const diffName = (line) => { const b = line.indexOf(' b/'); return b < 0 ? line.slice(line.lastIndexOf(' ') + 1) : line.slice(b + 3); };
export function filterGitDiff(text, cmd) {
  const out = [];
  let file, header = false, changed = 0, run = 0, hidden = 0, indexes = 0;
  const flush = () => { if (run) out.push(`+${run} lines hidden in ${file}`); hidden += run; run = 0; };
  for (const line of lines(text)) {
    if (DIFF_FILE.test(line)) { flush(); file = diffName(line); header = true; changed = 0; out.push(line); continue; }
    if (!header && (!file || (line && !DIFF_BODY.test(line)))) { flush(); file = undefined; out.push(line); continue; }
    if (header && !line.startsWith('@@')) {
      if (/^index [0-9a-f]+\.\.[0-9a-f]+/.test(line)) indexes++; else out.push(line);
      continue;
    }
    header = false;
    if (changed >= DIFF_CHANGED && !ERROR_LINE.test(line)) { run++; continue; }
    flush();
    out.push(line);
    if (/^[+-]/.test(line)) changed++;
  }
  flush();
  const what = [indexes && `${indexes} index lines dropped`, hidden && `${hidden} lines hidden`].filter(Boolean);
  return what.length ? [...out, footer(what.join(', '), cmd)].join('\n') : text;
}

// Hooks that make the filter step aside, from the settings files Claude Code reads and the enabled plugins'
// hooks/hooks.json. `rtk`: RTK's hook, which already shortens output. `other`: a PostToolUse hook that may run on
// Bash. Claude Code hands every PostToolUse hook the original output and the last rewrite to finish wins, so the
// filter's rewrite could undo that hook's redaction. A file that does not parse, or a shape it does not know, counts
// as no hook.
// shortcut: managed policy settings, --settings and --plugin-dir flags, and hooks a plugin declares in its
// plugin.json are not read; read them if a user reports the filter undoing such a hook.
const RTK = /\brtk(?:\.exe)?["']?\s+hook\b/;
// trimStart drops a BOM from a Windows editor too.
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8').trimStart()); } catch { return undefined; } };
const entriesOf = (json, event) => (Array.isArray(json?.hooks?.[event]) ? json.hooks[event] : []);
const handlers = (entry) => (Array.isArray(entry?.hooks) ? entry.hooks : []);
// No matcher or `*` runs on every tool; a matcher that is not a valid regex counts as Bash, to be safe.
const onBash = ({ matcher }) => { if (!matcher || matcher === '*') return true; try { return new RegExp(matcher).test('Bash'); } catch { return true; } };
// An async hook answers after the model got the output, so it cannot rewrite it.
const rewrites = (h) => h?.async !== true && !/token-filter\.mjs/.test(String(h?.command ?? ''));
export function hooksFound(home, cwd, env = process.env) {
  const user = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const projects = [...new Set([cwd, env.CLAUDE_PROJECT_DIR].filter(Boolean))];
  const settings = [join(user, 'settings.json'), ...projects.flatMap((p) => [join(p, '.claude', 'settings.json'), join(p, '.claude', 'settings.local.json')])].map(readJson);
  const enabled = Object.assign({}, ...settings.map((s) => (s?.enabledPlugins && typeof s.enabledPlugins === 'object' ? s.enabledPlugins : {})));
  const installed = readJson(join(user, 'plugins', 'installed_plugins.json'))?.plugins ?? {};
  const plugins = Object.keys(enabled).filter((k) => enabled[k] === true && Array.isArray(installed[k]))
    .flatMap((k) => installed[k].map((i) => typeof i?.installPath === 'string' && readJson(join(i.installPath, 'hooks', 'hooks.json'))));
  const rtk = settings.some((s) => s?.hooks && typeof s.hooks === 'object' && Object.values(s.hooks).flat().some((e) => handlers(e).some((h) => RTK.test(h?.command))));
  const other = [...settings, ...plugins].some((s) => entriesOf(s, 'PostToolUse').some((e) => onBash(e ?? {}) && handlers(e).some(rewrites)));
  return { rtk, other };
}

// What the filter does in this session, for the hook and `desk settings` alike: 'on', 'off (<layer>)' or why it
// stepped aside. `cwd` is the session's folder; `desk settings` passes the desk folder.
export function filterState(c, home, cwd, env = process.env) {
  if (env.DESK_FILTER === '0') return 'off (DESK_FILTER=0)';
  const { value, source } = tokenFilterSetting(c, { env });
  if (value === 'off') return `off (${source})`;
  const found = hooksFound(home, cwd, env);
  return found.rtk ? 'stepped aside: rtk hook found' : found.other ? 'stepped aside: other PostToolUse hook found' : 'on';
}

// The kept output with every secret, personal email and public IP address masked the way hooks/redact.ts masks a
// tool result, so the mod's redaction holds whichever rewrite lands last. A fixed placeholder: this process has no
// vault to restore a tagged value from.
export const scrub = (text) => maskPii(maskSecrets(text, () => '[REDACTED-SECRET]'), (kind) => `[REDACTED-${kind}]`);

// One row per printed replacement; a failed write must never change what the hook printed.
const LOG = 'filter-savings.jsonl';
export function appendSaving(desk, { kind, rawChars, keptChars }) {
  try { appendFileSync(join(desk, LOG), `${JSON.stringify({ ts: new Date().toISOString(), kind, rawChars, keptChars })}\n`); } catch { /* the output already went out */ }
}

// `desk tidy`: rows older than `beforeMs`, and the log's text without them. A line that does not parse is kept.
function splitSavings(desk, beforeMs) {
  let text;
  try { text = readFileSync(join(desk, LOG), 'utf8'); } catch { return { old: 0, kept: '' }; }
  const lines = text.split('\n'), kept = lines.filter((line) => { try { return !(Date.parse(JSON.parse(line)?.ts) < beforeMs); } catch { return true; } });
  return { old: lines.length - kept.length, kept: kept.join('\n') };
}
export const oldSavings = (desk, beforeMs) => ({ file: join(desk, LOG), old: splitSavings(desk, beforeMs).old });
// Written beside the log and renamed over it: a failed write leaves the log whole.
// shortcut: a row the hook appends between the read and the rename is lost; lock the log if the figure must be exact.
export function dropOldSavings(desk, beforeMs, rename = renameSync) {
  const { old, kept } = splitSavings(desk, beforeMs), file = join(desk, LOG), next = `${file}.${process.pid}.tmp`;
  if (!old) return [];
  try {
    writeFileSync(next, kept);
    rename(next, file);
    return [{ action: 'pruned', file, rows: old }];
  } catch (e) {
    rmSync(next, { force: true });
    return [{ action: 'failed', file, error: e.code ?? e.message }];
  }
}

export function savings(desk, sinceMs) {
  const sum = { calls: 0, rawChars: 0, keptChars: 0 };
  let text = '';
  try { text = readFileSync(join(desk, LOG), 'utf8'); } catch { return sum; }
  for (const line of text.split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!(Number.isFinite(row?.rawChars) && Number.isFinite(row.keptChars) && Date.parse(row.ts) >= sinceMs)) continue;
    sum.calls++; sum.rawChars += row.rawChars; sum.keptChars += row.keptChars;
  }
  return sum;
}

// `desk settings` and `desk tokens` print the same figure: dropped characters / 4 as tokens, and their share.
export function savedText({ rawChars, keptChars }) {
  const dropped = rawChars - keptChars;
  return `saved ~${Math.round(dropped / 4)} tokens (${rawChars ? Math.round((100 * dropped) / rawChars) : 0}%)`;
}
