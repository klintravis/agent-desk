// desk stream: one unattended headless Claude session for a piece of work, detached.
import { spawnSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { SLUG, KIT, config, wtDir, worktreeList, locate } from './config.mjs';
import { todos, OPEN, needsClaim, perfUnmeasured, PERF_REFUSAL, readyProblem, staleBrief, homeless } from './todo.mjs';
import { openClaims, read } from './board.mjs';
import { me, parseFrontmatter, tryOr } from './common.mjs';
import { resolveSettings } from './settings.mjs';
import { capsNow, capsOff, worktreeKey } from './tokens.mjs';
import { capRefusal } from '../hooks/tokencap.mjs';
import { flags, notPr } from './wt.mjs';
import { claudeSettings, serviceWrites } from './sync.mjs';
import { wildBash } from '../hooks/streamgate.mjs';

const STREAM_FLAGS = ['repo', 'todo', 'maxTurns', 'budget', 'desk', 'dryRun', 'force'];

// desk stream <slug> <task-file> --budget <usd> [--todo T-n [--force]] [--desk] [--repo <id>] [--max-turns 80] [--dry-run]
//   --force: start a todo with no ready brief; the child's `todo start` gets --force too.
//   --budget (or `budgetUsd:` in the task file's front matter): claude's --max-budget-usd; required.
//   --desk: work on the desk itself (no worktree pipeline). Log: <scratchDir>/<slug>-run.jsonl (stream-json).
function brief(c, slug, task, f) {
  const repo = f.desk ? null : locate(c, slug, f.repo);
  return [
    `Unattended run started by the desk manager; no human is watching. A stream loads no instruction file: read`,
    `\`${join(c.home, 'CLAUDE.md')}\` and \`${join(c.home, 'AGENTS.md')}\` first and follow them, then the rulings (\`desk decide --list\`) and the`,
    `\`orchestrate\` skill. Your slug is \`${slug}\`${repo ? ` (repo ${repo.id}, worktree ${wtDir(c, repo, slug)})` : ''}.`,
    '', 'Task:', task.trim(),
    ...(f.todo ? ['', `Todo: ${f.todo}. First run \`desk todo start ${f.todo} --slug ${slug}${f.force ? ' --force' : ''}\`; split it with \`desk todo split\` if it holds several steps; \`desk todo note\` decisions on it.`] : []),
    '',
    ...(f.desk ? [
      `Desk work: you edit the desk folder ${c.home} directly (no worktree, no CI). First post`,
      `\`desk board post claim desk-${slug}\`. Other sessions use the desk while you work: an existing command keeps`,
      'working (same name, same arguments) until every caller is moved. Commit each finished todo on its own, staging',
      'only the files you changed. Review: a fresh `general-purpose` agent following the `ponytail-review` skill reads',
      'your commits before you finish; fix what it finds.',
      'An owner decision is not yours: add it as an `--area owner` todo (`desk todo add "<question>" --why "<context>" --option "<label>: <why>" --option "<label>: <why>"`, recommendation first) and stop there.',
    ] : [
      `Pipeline: if the worktree does not exist, create it with \`desk wt new ${slug} --repo ${repo.id}\` and confirm`,
      '`desk board claims` shows it as yours. Then follow this agent description:',
      '', parseFrontmatter(readFileSync(join(KIT, 'agents', 'lead.md'), 'utf8')).body.trim(), '',
      ...(repo.merge === 'review' ? [] : ['A stream has no main session to merge for it: at a reviewer\'s or verifier\'s `MERGE @<head sha>` with CI green, run `desk wt merge <slug>` yourself, from outside the worktree.', '']),
    ]),
    'End with the `handoff` skill, then the usage table from `desk tokens 24 --session self` (you and each of your agents).',
    ...(repo?.merge === 'review' ? ['This repo merges by review: the desk manager saves the report\'s `PR findings:` block to a file for `desk wt merge <slug> --findings <file>`.'] : []),
  ].join('\n') + '\n';
}

export const SESSION_ENV = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT'];
// What a stream may use when the desk sets no streamTools: the pipeline agents' tools, Bash narrowed by command.
const STREAM_TOOLS = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Agent', 'Skill', 'TodoWrite', 'Bash(git *)', 'Bash(npm *)', 'Bash(node *)'];
// The stream child's env is an allowlist (T-581). DESK_ knobs are named one by one: DESK_TEAM_TOKEN holds the
// comms smoke check's automation token, a secret, so ENV_DENY keeps it out.
const STREAM_ENV = new Set(['PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432', 'PROGRAMDATA', 'ALLUSERSPROFILE',
  'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'OS', 'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS', 'USER', 'LOGNAME', 'SHELL', 'TZ', 'LANG', 'TERM', 'HTTP_PROXY', 'HTTPS_PROXY',
  'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'SSH_AUTH_SOCK',
  'GH_CONFIG_DIR', 'CLOUD_ML_REGION', 'DESK_HOME', 'DESK_FILTER', 'DESK_CHECK_TIMEOUT', 'DESK_CHECK_SLOTS_DIR', 'AGENT_DESK_SETTINGS', 'AGENT_DESK_COLD_GUARD']);
// CLAUDE_ and ANTHROPIC_ carry the model's own credentials: the child cannot run without them.
const STREAM_ENV_PREFIXES = ['LC_', 'XDG_', 'CLAUDE_', 'ANTHROPIC_', 'VERTEX_REGION_'];
// Cloud credentials pass only when the caller runs claude on that cloud.
const CLOUD_PREFIXES = [['AWS_', 'CLAUDE_CODE_USE_BEDROCK'], ['GOOGLE_', 'CLAUDE_CODE_USE_VERTEX']];
// Never passed, whatever matched: this session's identity and messaging pipe, and tokens a headless run must not hold.
const ENV_DENY = new Set([...SESSION_ENV, 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_PID',
  'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_CHILD_SESSION',
  'NODE_OPTIONS', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'DESK_TEAM_TOKEN', 'AGENT_DESK_AGENT']);
// AGENT_DESK_AGENT=stream: the plugin stamps the stream's main loop with it, and the board does not count it as the owner.
export function childEnv(env, extra, home) {
  const listed = new Set(extra.map((k) => k.toUpperCase()));
  const upper = Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]));
  const prefixes = [...STREAM_ENV_PREFIXES, ...CLOUD_PREFIXES.filter(([, flag]) => upper[flag]).map(([p]) => p)];
  const pass = (k) => { const u = k.toUpperCase(); return !ENV_DENY.has(u) && (STREAM_ENV.has(u) || listed.has(u) || prefixes.some((p) => u.startsWith(p))); };
  return { ...Object.fromEntries(Object.entries(env).filter(([k]) => pass(k))), DESK_HOME: home, AGENT_DESK_AGENT: 'stream' };
}
// cmd.exe splits unquoted arguments on spaces and expands %VAR% even inside quotes; a `"` would end the quoting.
export function cmdArgs(args) {
  const bad = args.find((a) => /["%]/.test(a));
  if (bad !== undefined) throw new Error(`cannot pass ${bad} to claude through cmd.exe (it holds " or %); nothing was started`);
  return args.map((a) => `"${a}"`);
}
// A task file may open with a front matter block: `budgetUsd: 5` caps the run's spend (--budget wins).
function taskFile(raw, budgetFlag) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(raw), fm = m?.[1] ?? '';
  const budget = budgetFlag ?? /^budgetUsd:\s*(\S+)\s*$/m.exec(fm)?.[1];
  if (budget !== undefined && !(Number(budget) > 0)) throw new Error(`budget must be a positive dollar amount, got ${budget}`);
  return { task: m ? raw.slice(m[0].length) : raw, budget };
}

// Whether --allowedTools would read `rule` as several rules (`Read,Bash(*)`, `Bash(git *) Bash(*)`): it holds `,`, or a blank outside its
// parentheses; unbalanced parentheses count too, since then nothing says where the rule ends.
function splits(rule) {
  let depth = 0;
  for (const ch of rule) {
    depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    if (ch === ',' || depth < 0 || (depth === 0 && /\s/.test(ch))) return true;
  }
  return depth !== 0;
}

// How to start claude detached. On Windows a real claude.exe starts directly: through `shell: true` a
// detached cmd.exe has no console and exits at once with nothing written (T-71). A .cmd/.bat shim
// (npm install) needs cmd, so it runs undetached there.
// shortcut: that shim case is not tested on CI, move to a node entry point when claude ships one.
function claudeLauncher(platform = process.platform) {
  if (platform !== 'win32') return { cmd: 'claude', shell: false, detached: true };
  const exe = spawnSync('where', ['claude'], { encoding: 'utf8' }).stdout?.split(/\r?\n/).find((l) => /\.exe$/i.test(l.trim()));
  return exe ? { cmd: exe.trim(), shell: false, detached: true } : { cmd: 'claude', shell: true, detached: false };
}

// Why the token caps refuse this stream, or null: the day, else worktree <slug> of its repo, under the todo it runs (`stream`
// with no --todo). No reading (caps 0, unreadable rows, todos or settings) refuses nothing; --force does not pass one.
const capRefusalOf = (c, slug, f) => tryOr(() => {
  const settings = resolveSettings(c);
  if (capsOff(settings)) return null;
  const repo = f.desk ? undefined : tryOr(() => locate(c, slug, f.repo), undefined); // a bad repo is brief()'s refusal
  const list = [...todos().values()].filter((x) => !repo || x.id !== f.todo);
  if (repo) list.push({ id: f.todo ?? 'stream', slug, area: repo.id, status: 'active' });
  return capRefusal(capsNow({ settings, todos: list }), repo && worktreeKey(c, repo.id, slug));
}, null);

export function stream([slug, taskPath, ...argv]) {
  const { f } = flags(argv, STREAM_FLAGS), c = config();
  if (!SLUG.test(slug ?? '')) throw new Error('slug must be lowercase letters, digits and dashes');
  if (!taskPath || !existsSync(taskPath)) throw new Error(`no task file ${taskPath ?? ''}`);
  const { task, budget } = taskFile(readFileSync(taskPath, 'utf8'), f.budget);
  // Refuse here what the child would only find out after a whole headless startup.
  const held = openClaims(read()).find((x) => x.slug === slug && x.from !== me());
  if (held) throw new Error(`${slug} is claimed by session ${held.from}; nothing was started`);
  // Unattended work in a PR worktree would run their code unread and commit on their branch.
  const open = worktreeList(c).find((w) => w.slug === slug);
  if (open) notPr(slug, open.repo);
  if (f.todo) {
    const x = todos().get(f.todo);
    if (!x || !OPEN.has(x.status)) throw new Error(`${f.todo} ${x ? `is ${x.status}` : 'does not exist'}; nothing was started`);
    if (needsClaim(x)) throw new Error(`${f.todo} is a ${x.kind} with no acceptance claim: desk todo note ${f.todo} "accept: <claim> | <command> | <expected>" first; nothing was started`);
    if (perfUnmeasured(x)) throw new Error(`${f.todo}: ${PERF_REFUSAL}; nothing was started`);
    const away = homeless(x);
    if (away) throw new Error(`${away}; nothing was started`);
    const unready = !f.force && readyProblem(x, { status: 'active', owner: me() }, true); // the row the child's todo start leaves
    if (unready) throw new Error(`${unready}; nothing was started`);
    const stale = staleBrief(x);
    if (stale) throw new Error(stale);
  }
  if (budget === undefined) throw new Error('a stream needs a budget: pass --budget <usd> or put budgetUsd: <n> in the task file\'s front matter; nothing was started');
  const capped = capRefusalOf(c, slug, f);
  if (capped) throw new Error(`${capped}; nothing was started`);
  if (c.streamTools?.length === 0) throw new Error('streamTools in desk.config.json is empty: list the permission rules a stream may use, or remove the key for the kit default; nothing was started');
  const split = c.streamTools?.find(splits);
  if (split) throw new Error(`streamTools in desk.config.json holds ${split}: --allowedTools splits an entry at a comma or a blank outside its parentheses, so it would pass as several rules; put each rule in its own entry; nothing was started`);
  const wild = c.streamTools?.find(wildBash);
  if (wild) throw new Error(`streamTools in desk.config.json holds ${wild}: a Bash rule whose first word is empty or holds *, or that holds a comma, takes any command, shells and builtins included; name the command first, one rule per entry, as in Bash(git *); nothing was started`);
  const home = c.home.replaceAll('\\', '/');
  // A blank splits the home rule into words, so `C:/My Desk/desk x` would match it while bash runs `C:/My`: ./desk alone covers that home.
  const rules = [...(c.streamTools ?? STREAM_TOOLS), 'Bash(./desk *)', ...(/\s/.test(home) ? [] : [`Bash(${home}/desk *)`])];
  const mcp = rules.some((r) => r.startsWith('mcp__')) ? join(c.home, '.mcp.json') : null;
  if (mcp && !existsSync(mcp)) throw new Error(`streamTools names an mcp__ tool but ${mcp} does not exist; nothing was started`);
  const text = brief(c, slug, task, f);
  mkdirSync(c.scratchDir, { recursive: true });
  const prompt = join(c.scratchDir, `${slug}-prompt.txt`), log = join(c.scratchDir, `${slug}-run.jsonl`), settings = join(c.scratchDir, `${slug}-settings.json`);
  writeFileSync(prompt, text); // utf8, no BOM
  // No settings file loads (its allow rules would widen the stream), so the deny and ask lists, the extra directories and
  // the hooks (two context hooks, the Bash gate) travel here; the hooks go in a file because their commands hold `"`, which cmdArgs refuses.
  // The Bash gate holds the stream to its Bash rules and its start folder, base64url on its command line: no shell quoting, no env var the session could set.
  const b64 = (/** @type {string} */ x) => Buffer.from(x).toString('base64url');
  const s = claudeSettings(c), bash = b64(JSON.stringify(rules.filter((r) => /^Bash(\(|$)/.test(r))));
  const gate = { matcher: 'Bash', hooks: [{ type: 'command', command: `node "${join(KIT, 'scripts', 'stream-gate.mjs').replaceAll('\\', '/')}" ${bash} ${b64(home)}`, timeout: 15 }] };
  writeFileSync(settings, JSON.stringify({ hooks: { SessionStart: s.hooks.SessionStart, SubagentStart: s.hooks.SubagentStart, PreToolUse: [gate] } }, null, 2) + '\n');
  // Under dontAsk an ask is a refusal, so the ask rules join the deny list, and so does every role write tool, whatever its service's `writes` holds.
  const deny = [...new Set([...(s.permissions.deny ?? []), ...(s.permissions.ask ?? []), ...serviceWrites(c)])];
  // dontAsk on the command line beats any settings defaultMode; --tools takes built-in names only.
  const tools = [...new Set(rules.map((r) => r.split('(')[0]).filter((n) => !n.startsWith('mcp__')))];
  // --add-dir is variadic: one flag per directory, each followed by another flag, so it never takes a value that is not a folder.
  const args = ['-p', '--max-turns', String(f.maxTurns ?? 80), '--output-format', 'stream-json', '--verbose', '--permission-mode', 'dontAsk',
    '--tools', tools.join(','), '--allowedTools', rules.join(','), '--max-budget-usd', String(budget),
    ...s.permissions.additionalDirectories.flatMap((d) => ['--add-dir', d]),
    '--setting-sources', '', '--strict-mcp-config', ...(mcp ? ['--mcp-config', mcp] : []), '--settings', settings, '--plugin-dir', KIT,
    ...(deny.length ? ['--disallowedTools', deny.join(',')] : [])];
  // The child must not inherit this session's identity (the board would credit its claim to the caller) or its tokens.
  const env = childEnv(process.env, c.streamEnv ?? [], c.home);
  if (f.dryRun) { console.log(`claude ${args.map((a) => a || '""').join(' ')} < ${prompt} > ${log}`); console.log(`env: ${Object.keys(env).sort().join(' ')}`); console.log(text); return; }
  const { cmd, shell, detached } = claudeLauncher();
  const p = spawn(cmd, shell ? cmdArgs(args) : args, { cwd: c.home, env, detached, windowsHide: true, shell,
    stdio: [openSync(prompt, 'r'), openSync(log, 'a'), openSync(`${log}.err`, 'a')] }); // append: a second run must not wipe a live run's log
  p.on('error', (e) => { console.error(`desk stream: cannot start claude: ${e.message}`); process.exitCode = 1; });
  p.unref();
  if (p.pid) console.log(`Started ${slug} (pid ${p.pid}). Log: ${log}`);
}
