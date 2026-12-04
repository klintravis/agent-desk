// desk check, and the step runner `wt finish` shares with it: runStep kills the whole tree at the limit.
import { readFileSync, existsSync, openSync, closeSync, writeSync, mkdtempSync, rmSync } from 'node:fs';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { constants, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseJson, KIT, loadConfig, kitVersion, deskKit, deskHome, config, hasOrigin } from './config.mjs';
import { resolveSettings } from './settings.mjs';
import { deskFileWarnings } from './schema.mjs';
import { tryOr } from './common.mjs';
import { requireSuiteSlot, slotsDir } from './slots.mjs';

// A command the OS could not find: a spawn error, or (under cmd, `shell`) its code 9009 or a plain 1 that `where` (1 = not found) confirms. Never the message: it is localized.
export const claudeMissing = (r, shell, where = () => spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'where.exe'), ['claude']).status) =>
  r.error?.code === 'ENOENT' || (!!shell && (r.status === 9009 || (r.status === 1 && where() === 1)));

// Seconds a check step may run: DESK_CHECK_TIMEOUT when a positive number, else `dflt` (900; wt finish passes its config value).
export const checkLimit = (v = process.env.DESK_CHECK_TIMEOUT, dflt = 900) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : dflt);

// spawnSync's result shape, but at `ms` (or when opts.signal aborts) the whole process tree dies: Windows taskkill /T (at `ms` killWalk), POSIX the process group.
// `log`, when set, is a file both streams are also written to as they arrive (opened 'w' once); opts.echo (off by default) also writes each chunk to this process's stdout and stderr.
// A process the kill missed holds the pipes, so `close` never comes: KILL_GRACE_MS after the limit's kill the step ends anyway (ETIMEDOUT, status null), its stderr naming the step's pid (on Windows the relay's). opts.kill replaces killStep (tests only).
// Each step gets its own temp folder (TMP, TEMP, TMPDIR), removed once the step ends however it ends: a hard kill runs none of the step's own cleanup.
const RELAY = fileURLToPath(new URL('./relay.cjs', import.meta.url));
export const KILL_GRACE_MS = 5000; // not longer: a missed process holds the output for good, so more grace only delays the same report
const run = (cmd, args, timeout) => new Promise((res) => execFile(cmd, args, { encoding: 'utf8', windowsHide: true, timeout }, (e, out) => res(e ? '' : out))); // a failed or timed-out run's stdout may be partial: never parse it
const LIST = "Get-CimInstance -Query 'select ProcessId,ParentProcessId,CreationDate from Win32_Process' | % { if ($_.CreationDate) { '{0} {1} {2}' -f $_.ProcessId,$_.ParentProcessId,$_.CreationDate.ToFileTimeUtc() } }";
const listProcs = async () => (await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', LIST], 15000))
  .split('\n').map((l) => l.trim().split(' ')).filter((r) => r.length === 3 && r.every((v) => /^\d+$/.test(v))).map(([p, pp, at]) => [+p, +pp, BigInt(at)]); // [] when it fails (or times out under load); a real listing is never empty, it holds the PowerShell that lists
// Adds to `tree` (pid -> creation time) each [pid, parent pid, creation time] row that descends from it. Pid reuse: a row counts only when created after its recorded parent and before any other process that holds that pid now (which may be its parent instead); so never before the root either. A row whose tree parent is gone from `rows` counts only when created by `stamp` (FILETIME, when the last kill round returned): a later row's parent is a process that reused the pid.
// shortcut: a pid the tree reuses for its own new child, a child of a process started and killed between two listings, or a reuser and its child both started before `stamp`, is missed or taken (the grace line still reports a miss); upgrade to a job object if that shows up
export const grow = (rows, tree, stamp = Infinity) => {
  const now = new Map(rows.map(([p, , at]) => [p, at]));
  for (let n = -1; n !== tree.size;) {
    n = tree.size;
    for (const [p, pp, at] of rows) { const up = tree.get(pp), holder = now.get(pp); if (!tree.has(p) && at >= up && (holder === undefined ? at <= stamp : holder === up || holder > at)) tree.set(p, at); } // at >= undefined is false
  }
  return tree;
};
const fileTime = () => (BigInt(Date.now()) + 11644473600000n) * 10000n + 1000000n; // now as a FILETIME (100 ns since 1601), plus 100 ms slack
// Windows, the limit's kill: taskkill /T kills from a snapshot, so a child the tree starts mid-kill (cmd.exe starting a node) outlives it and holds the output. So the tree is listed before the kill (a dead parent leaves no link), then while the output stays held what still descends from it is killed, 3 passes at most.
// An empty listing failed, never "no processes": in the walk it uses up a pass.
// shortcut: a failed listing before the kill leaves the one taskkill and no walk (a retry under load mostly fails too and stretches the 15 s listing); upgrade to a job object if a missed child shows up
export const killWalk = async (c, { list = listProcs, taskkill = (p) => run('taskkill', ['/pid', String(p), '/T', '/F'], 15000) } = {}) => {
  const shut = new Promise((res) => c.once('close', () => res(false))), held = () => Promise.race([shut, new Promise((res) => setTimeout(res, 1000, true).unref())]);
  const rows = await list(), at = rows.find(([p]) => p === c.pid)?.[2];
  if (c.exitCode !== null || c.signalCode !== null) return; // a reaped relay's pid can be reused: no kill and no walk from it
  const tree = (await taskkill(c.pid), at === undefined ? new Map() : grow(rows, new Map([[c.pid, at]])));
  for (let pass = 0, stamp = fileTime(); pass < 3 && tree.size && (await held()); pass++) {
    const now = await list(), left = (grow(now, tree, stamp), now.filter(([p, , a]) => tree.get(p) === a));
    if (now.length && !left.length) return;
    for (const [p] of left) await taskkill(p);
    if (left.length) stamp = fileTime(); // when the last kill round returned: a failed listing's pass killed nothing, so it keeps the stamp
  }
};
// `walk` (the limit's timer only): killWalk, which the grace waits for; abort and the grace kill stay one taskkill, whose status says nothing (healthy kills exit 255 or 128 under load)
export const killStep = (c, walk) => (process.platform !== 'win32' ? tryOr(() => process.kill(-c.pid, 'SIGKILL')) : walk ? killWalk(c) : void spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F']));
export const runStep = (cmd, args, { signal, kill = killStep, echo, ...opts }, ms, log) => new Promise((resolve) => {
  const win = process.platform === 'win32';
  const fd = log && openSync(log, 'w'); // before the spawn: a log that will not open must not leave a running step behind
  const tmp = mkdtempSync(join(tmpdir(), 'agent-desk-step-'));
  // a folder still held (Windows: a just-killed tree's handles) is left to the 24 h sweep of scripts/tmp-sweep.mjs, never a step failure
  const drop = () => tryOr(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
  const base = opts.env ?? process.env;
  const env = { ...base, DESK_CHECK_SLOTS_DIR: base.DESK_CHECK_SLOTS_DIR || slotsDir(), TMP: tmp, TEMP: tmp, TMPDIR: tmp }; // the step's own os.tmpdir(); the slots stay where this desk keeps them
  const c = win // win32: lib/relay.cjs runs the step, so a desk process killed from outside still ends the step's tree
    ? spawn(process.execPath, [RELAY, JSON.stringify([cmd, args, opts.shell])], { cwd: opts.cwd, env, windowsHide: true, detached: true, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] })
    : spawn(cmd, args, { ...opts, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let stdout = '', stderr = '', error, spawnErr = '', done = false, grace;
  if (win) { c.stdin.on('error', () => {}); c.stdio[3].setEncoding('utf8').on('data', (d) => { spawnErr += d; }); } // stdin: never written, its end is the relay's sign that this process died
  // `done`: after finish the fd is closed, so a late chunk must not reach writeSync
  c.stdout.setEncoding('utf8').on('data', (d) => { if (done) return; stdout += d; if (fd) writeSync(fd, d); if (echo) process.stdout.write(d); });
  c.stderr.setEncoding('utf8').on('data', (d) => { if (done) return; stderr += d; if (fd) writeSync(fd, d); if (echo) process.stderr.write(d); });
  const stop = () => kill(c); signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => {
    error = { code: 'ETIMEDOUT' };
    const w = kill(c, true), arm = () => { if (!done) grace = setTimeout(() => {
      if (!win || (c.exitCode === null && c.signalCode === null)) kill(c); // win32: a reaped relay's pid can be reused, so only while it runs (as lib/relay.cjs does)
      for (const s of c.stdio) s?.destroy(); c.unref();
      stderr += `\nstep pid ${c.pid} did not close its output ${KILL_GRACE_MS / 1000} s after the kill; a process it started may still run`;
      finish(null);
    }, KILL_GRACE_MS); };
    if (w?.then) w.then(arm, arm); else arm(); // a sync kill (POSIX, a test's stub) arms the grace at once
  }, Math.min(ms, 2 ** 31 - 1)); // a larger delay overflows setTimeout to 1 ms
  const sigs = win ? [] : ['SIGINT', 'SIGTERM', 'SIGHUP']; // detached (setsid) cuts the step off from the terminal's signals: forward them to its group
  const fwd = (sig) => { tryOr(() => process.kill(-c.pid, 'SIGKILL')); drop(); process.exit(128 + constants.signals[sig]); };
  for (const sig of sigs) process.on(sig, fwd);
  const finish = (status) => {
    done = true;
    clearTimeout(timer); clearTimeout(grace); if (fd) closeSync(fd); for (const sig of sigs) process.off(sig, fwd);
    signal?.removeEventListener('abort', stop); drop();
    resolve({ status, stdout, stderr, error });
  };
  c.on('error', (e) => { error ??= e; });
  c.on('close', (status) => {
    if (done) return;
    if (spawnErr) { error ??= Object.assign(new Error(), JSON.parse(spawnErr)); status = error.errno; } // as spawn reports it: the errno is the status
    finish(status);
  });
});

export const stepOut = (name, r, limit) => `${r.stdout ?? ''}${r.stderr ?? ''}${r.error?.code === 'ETIMEDOUT'
  ? `\n${name} timed out after ${limit} s; raise the limit with DESK_CHECK_TIMEOUT=<seconds>`
  : r.error ? r.error.message : ''}`;
export const stepTail = (name, r, limit) => stepOut(name, r, limit).trim().split('\n').slice(-15).join('\n');

// ---- check: every kit test, the mod's tests and validation, the JSON configs and the kit version; one exit code ----
export async function check() {
  const limit = checkLimit();
  const hasTests = existsSync(join(KIT, 'test')); // the npm-installed kit ships no test/ (package.json "files")
  if (!hasTests) console.log('skip kit tests: not shipped');
  else requireSuiteSlot();
  const runs = [
    ...(hasTests ? [['kit tests', [process.execPath, join(KIT, 'scripts', 'test.mjs')]]] : []), // lists test/ relative to the cwd (KIT, set below), removes its temp folder
    ['subagent-context', [process.execPath, join(KIT, 'scripts', 'subagent-context.mjs')]],
    ['mod tests', ['claude', 'plugin', 'test', KIT]],
    ['mod validate', ['claude', 'plugin', 'validate', KIT]],
  ];
  const home = tryOr(deskHome, null);
  let bad = 0;
  for (const [name, [cmd, ...args]] of runs) {
    // a nested `claude plugin test` inside a node --test run starts another full test run; claude is a .cmd shim on Windows, so a shell there (which reports a missing command as 1 or 9009, not ENOENT)
    if (cmd === 'claude' && process.env.NODE_TEST_CONTEXT) { console.log(`skip ${name}: inside a test run`); continue; }
    const shell = cmd === 'claude' && process.platform === 'win32';
    const r = await runStep(cmd, shell ? args.map((a) => `"${a}"`) : args, { cwd: KIT, shell, env: { ...process.env, ...(home && { DESK_HOME: home }), ...(name === 'kit tests' && { DESK_ALLOW_SUITE: '1' }) } }, Math.ceil(limit * 1000));
    if (cmd === 'claude' && claudeMissing(r, shell)) { console.log(`skip ${name}: ${cmd} not on PATH`); continue; }
    const ctxOk = () => tryOr(() => { const o = JSON.parse(r.stdout); return home ? !!o.hookSpecificOutput.additionalContext : true; }, false); // outside a desk the hook prints {} on purpose
    const ok = r.status === 0 && (name !== 'subagent-context' || ctxOk());
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '\n' + stepTail(name, r, limit)}`);
  }
  const json = [...['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', 'hooks/hooks.json'].map((f) => join(KIT, f)), ...(home ? [join(home, 'desk.config.json')] : [])];
  for (const f of json) {
    let err = ''; // the desk's own file goes through loadConfig, so check fails on what the desk refuses
    try { parseJson(readFileSync(f, 'utf8')); if (f === join(home ?? '', 'desk.config.json')) loadConfig(home); } catch (e) { err = e instanceof SyntaxError ? 'does not parse' : e.message; } // a parser message can quote the file's text
    if (err) bad++;
    console.log(`${err ? 'FAIL' : 'ok  '} ${f}${err ? ': ' + err : ''}`);
  }
  if (home) for (const w of deskFileWarnings(home)) console.log(w); // warnings only: readers skip a bad line, so the desk still works
  const layer = home && tryOr(() => resolveSettings(config()), null);
  if (layer?.active) console.log(`warn user settings active: ${layer.userFile}`);
  for (const w of layer?.warnings ?? []) console.log(`warn ${w}`);
  const recorded = home && tryOr(() => config().kitVersion, undefined), installed = home && kitVersion(deskKit(home)); // a warning: files `desk init`/`sync` wrote may predate this kit
  const drift = kitVersionWarning(recorded, installed);
  if (drift) console.log(drift);
  if (home) for (const l of tryOr(() => mergeChecks(config()), [])) console.log(l);
  console.log(bad ? `desk check: ${bad} failed` : 'desk check: all ok');
  process.exit(bad ? 1 : 0);
}

// The kitVersion drift line, or '': only a release moves the major, so a desk run from a checkout does not warn after each merge's minor bump.
export const kitVersionWarning = (recorded, installed) => (recorded && recorded.split('.')[0] !== installed.split('.')[0]
  ? `warn desk.config.json kitVersion ${recorded}, installed kit ${installed}: read the release notes at https://github.com/klintravis/agent-desk/releases, then run \`desk sync\`` : '');

// What the server says about each `review` repo's branches, and whether the committed setting moved. Lines only, never a failure; exec is injected so a test needs no `gh`.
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
  const merges = (text) => new Map((parseJson(text).repos ?? []).map((r) => [r.id, r.merge ?? 'direct'])); // also when all `direct` now: a flip back is what this catches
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
