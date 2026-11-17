// desk check, and the step runner `wt finish` shares with it: runStep kills the whole tree at the limit.
import { readFileSync, existsSync, openSync, closeSync, writeSync } from 'node:fs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseJson, KIT, loadConfig, kitVersion, deskKit, deskHome, config, hasOrigin } from './config.mjs';
import { resolveSettings } from './settings.mjs';
import { deskFileWarnings } from './schema.mjs';
import { tryOr } from './common.mjs';
import { requireSuiteSlot } from './slots.mjs';

// A command the OS could not find: a spawn error, or (under cmd, `shell`) its code 9009 or a plain 1 that `where` (1 = not found) confirms. Never the message: it is localized.
export const claudeMissing = (r, shell, where = () => spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'where.exe'), ['claude']).status) =>
  r.error?.code === 'ENOENT' || (!!shell && (r.status === 9009 || (r.status === 1 && where() === 1)));

// Seconds a check step may run: DESK_CHECK_TIMEOUT when a positive number, else `dflt` (900; wt finish passes its config value).
export const checkLimit = (v = process.env.DESK_CHECK_TIMEOUT, dflt = 900) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : dflt);

// spawnSync's result shape, but at `ms` the whole process tree dies (spawnSync kills only the child, leaving e.g. `node --test` running).
// taskkill /T walks the parent links, so it must run while the child is still alive; POSIX kills the child's process group.
// `log`, when set, is a file both streams are also written to as they arrive (opened 'w' once).
// opts.signal (an AbortSignal) kills the tree the same way, synchronously, when it aborts.
const RELAY = fileURLToPath(new URL('./relay.cjs', import.meta.url));
export const runStep = (cmd, args, { signal, ...opts }, ms, log) => new Promise((resolve) => {
  const win = process.platform === 'win32';
  const fd = log && openSync(log, 'w'); // before the spawn: a log that will not open must not leave a running step behind
  // win32: lib/relay.cjs runs the step, so a desk process killed from outside still ends the step's tree
  const c = win
    ? spawn(process.execPath, [RELAY, JSON.stringify([cmd, args, opts.shell])], { cwd: opts.cwd, env: opts.env, windowsHide: true, detached: true, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] })
    : spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let stdout = '', stderr = '', error, spawnErr = '';
  if (win) {
    c.stdin.on('error', () => {}); // never written: its end is the relay's sign that this process died
    c.stdio[3].setEncoding('utf8').on('data', (d) => { spawnErr += d; });
  }
  c.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; if (fd) writeSync(fd, d); });
  c.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; if (fd) writeSync(fd, d); });
  const kill = () => {
    if (win) spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F']);
    else tryOr(() => process.kill(-c.pid, 'SIGKILL'));
  };
  signal?.addEventListener('abort', kill, { once: true });
  const timer = setTimeout(() => {
    error = { code: 'ETIMEDOUT' };
    kill();
  }, Math.min(ms, 2 ** 31 - 1)); // a larger delay overflows setTimeout to 1 ms
  // detached (setsid) cuts the step off from the terminal's signals: forward them to its group
  const sigs = win ? [] : ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const fwd = (sig) => { tryOr(() => process.kill(-c.pid, 'SIGKILL')); process.exit(128 + constants.signals[sig]); };
  for (const sig of sigs) process.on(sig, fwd);
  c.on('error', (e) => { error ??= e; });
  c.on('close', (status) => {
    clearTimeout(timer); if (fd) closeSync(fd); for (const sig of sigs) process.off(sig, fwd);
    if (spawnErr) { error ??= Object.assign(new Error(), JSON.parse(spawnErr)); status = error.errno; } // as spawn reports it: the errno is the status
    resolve({ status, stdout, stderr, error });
  });
});

export const stepOut = (name, r, limit) => `${r.stdout ?? ''}${r.stderr ?? ''}${r.error?.code === 'ETIMEDOUT'
  ? `\n${name} timed out after ${limit} s; raise the limit with DESK_CHECK_TIMEOUT=<seconds>`
  : r.error ? r.error.message : ''}`;
export const stepTail = (name, r, limit) => stepOut(name, r, limit).trim().split('\n').slice(-15).join('\n');

// ---- check: every kit test, the mod's tests and validation, the JSON configs and the kit version; one exit code ----
export async function check() {
  const limit = checkLimit();
  // The npm-installed kit ships no test/ (package.json "files").
  const hasTests = existsSync(join(KIT, 'test'));
  if (!hasTests) console.log('skip kit tests: not shipped');
  else requireSuiteSlot();
  const runs = [
    // scripts/test.mjs lists test/ relative to the cwd (KIT, set below) and removes its temp folder.
    ...(hasTests ? [['kit tests', [process.execPath, join(KIT, 'scripts', 'test.mjs')]]] : []),
    ['subagent-context', [process.execPath, join(KIT, 'scripts', 'subagent-context.mjs')]],
    ['mod tests', ['claude', 'plugin', 'test', KIT]],
    ['mod validate', ['claude', 'plugin', 'validate', KIT]],
  ];
  const home = tryOr(deskHome, null);
  let bad = 0;
  for (const [name, [cmd, ...args]] of runs) {
    // A nested `claude plugin test` inside a node --test run starts another full test run; skip it.
    if (cmd === 'claude' && process.env.NODE_TEST_CONTEXT) { console.log(`skip ${name}: inside a test run`); continue; }
    // claude is a .cmd shim on Windows: it needs a shell there (which reports a missing command as 1 or 9009, not ENOENT).
    const shell = cmd === 'claude' && process.platform === 'win32';
    const r = await runStep(cmd, shell ? args.map((a) => `"${a}"`) : args, { cwd: KIT, shell, env: { ...process.env, ...(home && { DESK_HOME: home }), ...(name === 'kit tests' && { DESK_ALLOW_SUITE: '1' }) } }, Math.ceil(limit * 1000));
    if (cmd === 'claude' && claudeMissing(r, shell)) { console.log(`skip ${name}: ${cmd} not on PATH`); continue; }
    // Outside a desk the context hook prints {} on purpose.
    const ctxOk = () => tryOr(() => { const o = JSON.parse(r.stdout); return home ? !!o.hookSpecificOutput.additionalContext : true; }, false);
    const ok = r.status === 0 && (name !== 'subagent-context' || ctxOk());
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '\n' + stepTail(name, r, limit)}`);
  }
  const json = [...['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', 'hooks/hooks.json'].map((f) => join(KIT, f)), ...(home ? [join(home, 'desk.config.json')] : [])];
  for (const f of json) {
    // The desk's own file goes through loadConfig, so check fails on what the desk refuses.
    let err = '';
    try { parseJson(readFileSync(f, 'utf8')); if (f === join(home ?? '', 'desk.config.json')) loadConfig(home); } catch (e) { err = e instanceof SyntaxError ? 'does not parse' : e.message; } // a parser message can quote the file's text
    if (err) bad++;
    console.log(`${err ? 'FAIL' : 'ok  '} ${f}${err ? ': ' + err : ''}`);
  }
  // Warnings only: readers skip a bad line, so the desk still works.
  if (home) for (const w of deskFileWarnings(home)) console.log(w);
  const layer = home && tryOr(() => resolveSettings(config()), null);
  if (layer?.active) console.log(`warn user settings active: ${layer.userFile}`);
  for (const w of layer?.warnings ?? []) console.log(`warn ${w}`);
  // A warning, not a failure: the desk works, but files `desk init`/`sync` wrote may predate this kit.
  const recorded = home && tryOr(() => config().kitVersion, undefined), installed = home && kitVersion(deskKit(home));
  if (recorded && recorded !== installed) console.log(`warn desk.config.json kitVersion ${recorded}, installed kit ${installed}: read the release notes at https://github.com/klintravis/agent-desk/releases, then run \`desk sync\``);
  if (home) for (const l of tryOr(() => mergeChecks(config()), [])) console.log(l);
  console.log(bad ? `desk check: ${bad} failed` : 'desk check: all ok');
  process.exit(bad ? 1 : 0);
}

// What the server says about each `review` repo's branches, and whether the committed setting moved.
// Lines only, never a failure; exec is injected so a test needs no `gh`.
export function mergeChecks(c, exec = execFileSync) {
  const run = (cmd, ...a) => exec(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15e3 });
  const out = [], guarantee = 'only a server rule is a guarantee';
  const why = (e) => (e.code === 'ENOENT' ? 'gh is not installed' : e.code === 'ETIMEDOUT' ? 'no answer in 15 s' : String(e.stderr || e.message).trim().split('\n')[0].slice(0, 120));
  for (const r of c.repos.filter((x) => x.merge === 'review')) {
    if (!r.gh || !hasOrigin(r)) { out.push(`warn ${r.id} has merge "review" and no ${r.gh ? 'origin' : 'gh value'}: wt merge will refuse on this repo; ${guarantee}`); continue; }
    const api = (path, b) => JSON.parse(run('gh', 'api', `repos/${r.gh}/${path}/${encodeURIComponent(b)}`));
    for (const b of new Set([r.defaultBranch, 'main'])) {
      try {
        let branch;
        try { branch = api('branches', b); } catch (e) { if (b !== r.defaultBranch && /\b404\b/.test(String(e.stderr))) continue; throw e; } // no such `main`
        out.push(branch.protected || api('rules/branches', b).length ? `ok   ${r.id} ${b} protected on the server` : `warn ${r.id} ${b} has no branch protection on the server; ${guarantee}`);
      } catch (e) { out.push(`warn ${r.id} cannot read protection of ${b}: ${why(e)}; ${guarantee}`); }
    }
  }
  const merges = (text) => new Map((parseJson(text).repos ?? []).map((r) => [r.id, r.merge ?? 'direct']));
  // Here also when the file is all `direct` now: a flip back to `direct` is exactly what this has to catch.
  const was = tryOr(() => merges(run('git', '-C', c.home, 'show', '@{u}:./desk.config.json')), null) ?? tryOr(() => merges(run('git', '-C', c.home, 'show', 'HEAD:./desk.config.json')), null);
  if (was) {
    const now = merges(readFileSync(join(c.home, 'desk.config.json'), 'utf8'));
    for (const id of new Set([...was.keys(), ...now.keys()])) {
      const a = was.get(id), b = now.get(id);
      if ((a ?? 'direct') !== (b ?? 'direct')) out.push(`warn ${id} merge changed in desk.config.json: ${a ?? 'missing'} -> ${b ?? 'missing'}; ${guarantee}`);
    }
  }
  return out;
}
