// @ts-check
// The decide prompt (T-580, design: openspec change decide-prompt): with the user setting `decidePrompt` on, an agent's call that records a
// ruling or changes the setting goes to a person as an ask, and is refused where nobody can be asked. Off, the verdict beneath stands as it came.
// Node-free, like editguard.mjs. Like the verdict stamp, it stops an agent following the wrong rule, not a hostile one.
import { command, scan, unquote } from './shellwords.mjs';
import { base, deskArgs } from './verdictstamp.mjs';

export const DECIDE_DENY = "Desk rule: a ruling needs the owner's approval; ask the owner";
const SWITCH = "Desk: an agent asks to change decidePrompt, the owner's ruling guard";
const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit']);
const SHELLS = /^(sh|bash|zsh|pwsh|powershell|cmd)(\.exe)?$/i;
const RUNS_TEXT = /^(eval|iex|invoke-expression|source|\.)$/i;
const NODE_EVAL = /^(-e|-p|-pe|--eval|--print)(=|$)/;
const FIND_EXEC = /^-(exec|execdir|ok|okdir)$/;
/** @typedef {import('claude-code').EngineInterface} Engine */
/** @typedef {Parameters<import('claude-code').Hook<'tool.check'>>[1]} CheckEvent */
/** @typedef {Awaited<ReturnType<import('claude-code').Hook<'tool.check'>>>} Verdict */
/** @typedef {{ unreadable?: boolean, setting?: boolean, file?: string, todo?: string, ruling?: string, pick?: string, rows?: string }} Hit */
const READS = new Set(['--list', '--json']);
// Names desk and decide (decidePrompt too), with or without the quotes a shell removes.
const said = (/** @type {string} */ s) => [s, unquote(s)].some((x) => /desk/i.test(x) && /decide/i.test(x));

/**
 * Whether a segment hands text to another reader that may call desk decide: null when it hands nothing on, else whether the text it
 * hands on names desk and decide. That text is the words after xargs, a shell's, `node -e`'s or `find -exec`'s arguments, or the
 * whole line for eval, iex, source and a shell with no operand, which may read a pipe or a `<(...)` the segment does not hold.
 * @param {string[]} t @param {number} k the command word @param {string} line
 */
function handOff(t, k, line) {
  const name = base(/** @type {string} */ (t[k])), args = t.slice(k + 1);
  if (t.slice(0, k).some((w) => base(w).toLowerCase() === 'xargs')) return said(t.slice(k).join(' '));
  if (SHELLS.test(name)) return said(args.join(' ')) || (args.every((w) => w.startsWith('-')) && said(line));
  if (RUNS_TEXT.test(name)) return said(line);
  if (/^node(\.exe)?$/i.test(name) && args.some((w) => NODE_EVAL.test(w))) return said(args.join(' '));
  if (/^find(\.exe)?$/i.test(name) && args.some((w) => FIND_EXEC.test(w))) return said(args.join(' '));
  return null;
}

/**
 * What one desk call in a segment asks about, by lib/decide.mjs's argv positions: decide's first argument other than --list or --json,
 * with a word after it, records; every argument word counts (cmd.exe may read a quoted one again).
 * @param {{ t: string, dyn: boolean }[]} seg @param {number} a where the desk CLI's args start
 */
function deskHit(seg, a) {
  const sub = seg[a];
  if (!sub) return null;
  if (sub.dyn) return { unreadable: true };
  if (sub.t !== 'decide' && sub.t !== 'settings') return null;
  if (seg.slice(a + 1).some((w) => w.dyn)) return { unreadable: true };
  const args = seg.slice(a + 1).map((w) => w.t);
  if (sub.t === 'settings') return args.includes('decidePrompt') && (args.includes('set') || args.includes('reset')) ? { setting: true } : null;
  const [todo, ...rest] = args;
  if (!rest.length || READS.has(/** @type {string} */ (todo))) return null;
  const withRows = rest[0] === '--rows', words = withRows ? rest.slice(2) : rest;
  return words[0] === '--pick' ? { todo, pick: words.slice(1).join(' '), rows: withRows ? rest[1] ?? '' : undefined } : { todo, ruling: words.join(' ') };
}

/**
 * What a shell line asks about: null, { todo, ruling }, { todo, pick, rows }, { setting: true } or { unreadable: true }.
 * Unreadable: the reader fails, a command word or a desk call's argument is built by expansion, or a hand-off (handOff) names desk
 * and decide. More than one hit reads as unreadable too, so the prompt shows the whole line.
 * @param {string} text @param {string} tool
 */
function decideAsk(text, tool) {
  if (!/decide/i.test(text) && !/decide/i.test(unquote(text))) return null;
  let segs;
  try { segs = scan(text, tool === 'PowerShell'); } catch { return { unreadable: true }; }
  const hits = [];
  for (const seg of segs) {
    if (!Array.isArray(seg)) continue; // '(' and ')' around a subshell
    const { k } = command(seg), t = seg.map((w) => w.t);
    if (k >= seg.length) continue;
    if (seg[k].dyn) { hits.push({ unreadable: true }); continue; }
    const handed = handOff(t, k, text);
    if (handed !== null) {
      if (handed) hits.push({ unreadable: true });
      continue;
    }
    const a = deskArgs(t, k), hit = a === null ? null : deskHit(seg, a);
    if (hit) hits.push(hit);
  }
  return hits.length > 1 ? { unreadable: true } : hits[0] ?? null;
}

// shortcut: compares slash- and case-folded text, not resolved paths (`..`, a link); file tools pass absolute paths.
const fold = (/** @type {string} */ p) => p.replace(/\\/g, '/').toLowerCase();

/** One line, newlines folded, cut to 300 characters. @param {string} s */
const oneLine = (s) => { const t = s.replace(/\r?\n/g, ' '); return t.length > 300 ? `${t.slice(0, 299)}…` : t; };

/** @param {Hit} hit @param {unknown} line @param {string | undefined} label */
function reasonOf(hit, line, label) {
  if (hit.setting || hit.file) return SWITCH;
  if (hit.unreadable) return oneLine(`Desk: an agent asks to run a line the guard cannot read, which may record a ruling: ${line}`);
  if (hit.pick === undefined) return oneLine(`Desk: an agent asks to record a ruling on ${hit.todo}. Its words, not the owner's: "${hit.ruling}"`);
  return oneLine(`Desk: an agent asks to record a ruling on ${hit.todo}: option ${hit.pick}${label === undefined ? '' : `: "${label}"`}${hit.rows === undefined ? '' : `, rows ${hit.rows}`}`);
}

/**
 * The desk CLI's stdout, or null when it does not exit 0; as mergeDenial runs its script. Lenient: an unknown desk.config.json key
 * must not fail the read, or the guard would fail open.
 * @param {Engine} $ @param {string[]} args @returns {Promise<string | null>}
 */
async function deskOut($, args) {
  const p = await $.process.run(['node', `${$.plugin.root}/bin/desk.mjs`, ...args], { cwd: await $.session.root(), env: { DESK_LENIENT: '1' }, timeoutMs: 15_000 });
  return p.exitCode === 0 ? p.stdout : null;
}

/**
 * The call's hit before any process starts: a shell line through decideAsk, a file tool's path by base name (settings.json, or the
 * base name of AGENT_DESK_SETTINGS); which file is the user file is known only after the settings read.
 * @param {Engine} $ @param {CheckEvent} e @returns {Promise<Hit | null>}
 */
async function hitOf($, e) {
  const input = /** @type {{ command?: unknown, file_path?: unknown }} */ (e.input ?? {});
  if (!FILE_TOOLS.has(e.tool)) return typeof input.command === 'string' ? decideAsk(input.command, e.tool) : null;
  if (typeof input.file_path !== 'string') return null;
  const name = base(input.file_path).toLowerCase(), env = await $.env.get('AGENT_DESK_SETTINGS');
  return name === 'settings.json' || (typeof env === 'string' && name === base(env).toLowerCase()) ? { file: input.file_path } : null;
}

/**
 * The tool.check hook: the verdict beneath unless the setting is on and the call is a hit; then an ask to a person, or the Desk rule deny
 * for any other approver. Only tightens. Its own failures (the settings read included) leave the verdict beneath: fail open.
 * The setting is read per hit, so a toggle applies mid-session.
 * @param {Engine} $ @param {CheckEvent} e @param {(e: CheckEvent) => Promise<Verdict>} next @returns {Promise<Verdict>}
 */
export async function decideCheck($, e, next) {
  const v = await next(e);
  if (v.decision === 'deny') return v;
  try {
    const hit = await hitOf($, e);
    if (!hit) return v;
    const s = JSON.parse((await deskOut($, ['settings', '--json'])) ?? 'null');
    if (s?.decidePrompt?.value !== true) return v;
    if (hit.file && fold(hit.file) !== fold(String(s.userFile))) return v;
    if (e.approver !== 'person') return { decision: 'deny', reason: DECIDE_DENY };
    let label;
    if (hit.pick !== undefined) {
      try { label = JSON.parse((await deskOut($, ['decide', '--json', /** @type {string} */ (hit.todo)])) ?? 'null')?.options?.[Number(hit.pick) - 1]?.label; } catch {} // no label: still asks
    }
    return { decision: 'ask', reason: reasonOf(hit, /** @type {{ command?: unknown }} */ (e.input).command, typeof label === 'string' ? label : undefined) };
  } catch { return v; }
}
