// desk wt prove <slug> [--repo <id>] [--fresh]: run the `accept: <claim> | <command> | <expected>` notes of the slug's open todos on detached
// copies of the worktree's head and of a base, print one verdict block per claim, post one `validation <n>/<m>/<k> @<sha7>` board
// line (n VERIFIED, m NOT VERIFIED, k INCONCLUSIVE) and exit 1 unless every claim is VERIFIED. validationGate is wt merge's side.
// Without --fresh, a proof the gate counts for the head (proofFor) with the same claims is reused from its report file: nothing runs or posts.
// --measured "<claim>: <base> -> <head>" runs no claim: it posts the validation line `measured @<sha7> <text>` for the head and prints
// `board: posted <id>`, so the plugin stamps it; the gate counts it only from a validator (measuredFor).
// The commands are todo note text run through a shell: the same trust the validator gave them by hand (desk-owned todo.jsonl).
import { existsSync, rmSync, mkdirSync, cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { wtDir, baseRef, hasOrigin, locate } from './config.mjs';
import { todos, OPEN, KINDED, kindedOpen, claimsOf, separatorProblem, failsOnBase } from './todo.mjs';
import { post, read, proofFor, validationBlock, unprovenText, counts, parseVerdict, MEASURED } from './board.mjs';
import { runStep, stepTail, checkLimit } from './check.mjs';
import { inCheckSlot } from './slots.mjs';
import { suiteDenial } from '../hooks/suiteguard.mjs';
import { isTest } from './guard.mjs';
import { TEST_FILE } from './lenses.mjs';
import { copyIn } from './wt.mjs';
import { wtEnv } from './wt-env.mjs';
import { writeText, clean } from './common.mjs';

const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const open = (slug) => [...todos().values()].filter((x) => x.slug === slug && OPEN.has(x.status));

// The claims of the slug's todos (claimsOf each): the newest wins. Between todos "newest" is todo order (shortcut: not by note date),
// and a retired or malformed claim never replaces another todo's live one.
export function claims(mine, ignored = []) {
  const out = new Map();
  for (const t of mine) for (const c of claimsOf(t, ignored)) {
    const was = out.get(c.name);
    if (was && ((c.retired && !was.retired) || (c.cmd === undefined && was.cmd !== undefined))) continue;
    out.delete(c.name);
    out.set(c.name, c);
  }
  return [...out.values()];
}

// wt merge's side of validationBlock (lib/board.mjs): throws the refusal.
export function validationGate(lines, slug, head) {
  const b = validationBlock(lines, slug, () => kindedOpen(slug, todos()), head);
  const why = b && {
    unverified: `${slug} has claims not verified (${b.detail}): fix them and run desk wt prove ${slug}`,
    missing: `no validation line for ${slug}: run desk wt prove ${slug} (a fix, feature, refactor or perf todo is proved before it merges)`,
    stale: `the proof of ${slug} is for ${b.detail}, the head is ${head.slice(0, 7)}: run desk wt prove ${slug}`,
    unproven: unprovenText(slug, b.detail),
  }[b.why];
  if (why) throw new Error(why);
  // A retired claim is judged by the reviewer, so a review (a counted MERGE that is not a carry) must come after the newest proof.
  if (!claims(open(slug)).some((cl) => cl.retired)) return;
  const proof = proofFor(lines, slug, head).line;
  const review = lines.findLastIndex((l) => l.kind === 'verdict' && l.slug === slug && counts(l) && /^MERGE @/.test(l.text) && !parseVerdict(l.text).carriedBy);
  if (proof && lines.indexOf(proof) > review) throw new Error(`a claim of ${slug} is retired and no review came after its proof: review the head again, the reviewer judges each RETIRED block`);
}

const rmCopy = (wt, dir) => {
  spawnSync('git', ['-C', wt, 'worktree', 'remove', '--force', dir], { stdio: 'ignore' });
  rmSync(dir, { recursive: true, force: true });
  spawnSync('git', ['-C', wt, 'worktree', 'prune'], { stdio: 'ignore' });
};

const flat = (s) => s.trim().replace(/\s+/g, ' ');

// The ref a claim's base copy checks out, the test files to carry over from the head, and the receipt text (or a reason there is none).
// Only the expected text can say `head only: <why>` (a fix whose diff is its test, a stability claim): never the name or the command.
export function baseFor(kind, wt, base, expected, cmd) {
  if (!KINDED.has(kind)) return { na: `${kind ?? 'no'} kind: nothing to compare with the base` }; // docs claims are invariants: often already true on the base
  if (kind === 'feature') {
    // Receipts oldest first: a red: line counts on a commit that touches a test file, or a red: n/a one.
    // shortcut: re-read per claim, cache it per prove call if a branch ever carries many receipts.
    const reds = git(wt, 'log', '--reverse', '--format=%H', '--grep', '^red:', `${base}..HEAD`).split('\n').filter(Boolean)
      .map((sha) => ({ sha, body: git(wt, 'log', '-1', '--format=%B', sha) }))
      .filter(({ sha, body }) => /^red: n\/a\b/m.test(body) || git(wt, 'diff-tree', '--no-commit-id', '--name-only', '-r', sha).split('\n').some(isTest));
    const named = reds.findLast(({ body }) => [...body.matchAll(/^red: (.+?) (?:\||->) exit -?\d+\s*$/gm)].some((m) => flat(m[1]) === flat(cmd)));
    const red = named ?? reds[0];
    if (!red) return { none: 'no red: receipt in the branch: the test commit must say `red: <cmd> | exit <n>`' };
    const na = /^red: n\/a\b.*/m.exec(red.body);
    return na ? { na: na[0] } : { ref: red.sha, receipt: `${red.sha.slice(0, 7)}${named ? '' : ', the oldest: no red: line names this command'}` };
  }
  const why = kind !== 'perf' && /\bhead only: (\S.*)/i.exec(expected)?.[1].trim();
  if (why) return { na: why };
  const ref = git(wt, 'merge-base', base, 'HEAD');
  // Tests, plus support files the branch adds (absent on base, so they overwrite nothing); a changed helper can hold the fix, so it stays off.
  const files = git(wt, 'diff', '--name-status', '--diff-filter=AM', `${ref}..HEAD`).split('\n').filter(Boolean).map((l) => l.split('\t'))
    .filter(([s, f]) => isTest(f) || (s === 'A' && TEST_FILE.test(f))).map(([, f]) => f);
  return { ref, files };
}

// A passing `node --test --test-name-pattern` run that tested nothing, read from the last summary (TAP `# ` or spec `ℹ `, the default from Node 23).
// Node 22+ counts each file that ran no test as one passing test: TAP prints a top-level `1..0` plan for it, spec a top-level `✔ <file> (<n>ms)` line.
// Node 20 reports filtered tests as skipped (pass 0). Only the text after the previous summary counts, so a chained `&&` claim is judged on its last run.
// shortcut: a top-level test named like a file (`✔ a.mjs (1ms)`) counts as an empty file; match the claim's file list if one ever does.
const EMPTY_FILE = /^(?:1\.\.0|✔ \S+\.[cm]?[jt]sx? \([\d.]+ms\))\s*$/gm;
export const matchedNone = (cmd, { status, stdout }) => {
  if (status !== 0 || !cmd.includes('--test-name-pattern')) return false;
  const all = (what) => [...stdout.matchAll(new RegExp(`^(?:# |ℹ )${what} (\\d+)\\s*$`, 'gm'))];
  const pass = all('pass'), last = pass.at(-1);
  if (!last || all('fail').at(-1)?.[1] !== '0') return false;
  return Number(last[1]) <= (stdout.slice(pass.at(-2)?.index ?? 0, last.index).match(EMPTY_FILE)?.length ?? 0);
};

// The first error line of a run that never started its program (shell not-found, not executable, node's bad option), or ''.
// A program that ran and failed can print one of these messages too: the base then reads INCONCLUSIVE, which fails closed.
const NOT_FOUND = /is not recognized as an internal or external command|command not found|No such file or directory/;
export const didNotRun = ({ status, stdout = '', stderr = '' }) => {
  if (!status) return '';
  const first = (stderr.trim() ? stderr : stdout).split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  if ([126, 127, 9009, 9].includes(status)) return first || `exit ${status}`;
  return NOT_FOUND.test(first) ? first : '';
};

// Claims are written in a POSIX shell, so they run in one on every OS: cmd.exe does not read single quotes. On Windows that is the
// sh of the git that runs here (bin/sh.exe sets up its PATH; usr/bin/sh.exe is the bare one), never one PATH happens to hold.
function posixSh(wt) {
  if (process.platform !== 'win32') return 'sh';
  const exec = git(wt, '--exec-path'), root = join(exec, '..', '..', '..');
  const sh = [join(root, 'bin', 'sh.exe'), join(root, 'usr', 'bin', 'sh.exe')].find((p) => existsSync(p));
  if (!sh) throw new Error(`no POSIX sh next to git (git --exec-path: ${exec}): wt prove runs every claim with sh -c and never with cmd.exe; nothing proved`);
  return sh;
}

// The validation line wt prove posts for `sha`, and wt rebase carries to a rebased head from what proofFor parsed.
export const validationLine = ({ n, m, k, names }, sha) => `validation ${n}/${m}/${k} @${sha.slice(0, 7)}${names ? ` not verified: ${names}` : ''}`;

export async function prove(c, slug, f) {
  const repo = locate(c, slug, f.repo), wt = wtDir(c, repo, slug);
  if (!existsSync(wt)) throw new Error(`no worktree at ${wt}`);
  if (f.measured !== undefined) {
    // Checked as post() will store it (whitespace folded); refused, never cut: a cut line could lose its arrow.
    const line = clean(`measured @${git(wt, 'rev-parse', 'HEAD').slice(0, 7)} ${f.measured}`, Infinity);
    if (!MEASURED.test(line)) throw new Error(`--measured takes "<claim>: <base> -> <head>" (got "${f.measured}"): nothing posted`);
    if (line.length > 120) throw new Error(`the measured line is ${line.length} characters, over the board's 120 characters: shorten the claim name; nothing posted`);
    const id = post('validation', slug, line, repo.id);
    if (!id) { process.exitCode = 1; return; }
    console.log(`board: posted ${id}\n${line}`); // the plugin stamps the line from this marker
    return;
  }
  const ignored = [], all = claims(open(slug), ignored);
  for (const s of ignored) console.log(`ignored: ${s}`);
  if (!all.length) { console.log(`nothing to prove: no open todo of ${slug} has an accept: note`); process.exitCode = 1; return; }
  const retired = all.filter((cl) => cl.retired).map((cl) => `RETIRED: ${cl.name}\n  why: ${cl.expected}\n  retired by ${cl.from} on ${cl.date}; the reviewer and the validator judge it`);
  if (retired.length === all.length) { console.log(`${retired.join('\n')}\nnothing to prove: every claim of ${slug} is retired`); process.exitCode = 1; return; }
  const sha = git(wt, 'rev-parse', 'HEAD'), base = baseRef(repo, hasOrigin(repo)), limit = checkLimit(process.env.DESK_CHECK_TIMEOUT, c.checkTimeout ?? 3600);
  const lines = [repo.check, repo.quickCheck].filter(Boolean), dirs = { head: join(c.scratchDir, `${slug}-prove-head`), base: join(c.scratchDir, `${slug}-prove-base`) };
  // The report file of a proof: line 1 the claim list's hash and the posted board line's id, then the run claims' blocks. The RETIRED
  // blocks and the validation line are printed live on reuse (who retired, the board's counts), never from the file.
  const hash = createHash('sha256').update(JSON.stringify(all.map((cl) => [cl.name, cl.cmd, cl.expected, cl.kind]))).digest('hex');
  const report = (at) => join(c.scratchDir, `${slug}-prove-${at.slice(0, 7)}.txt`), proof = proofFor(read(), slug, sha);
  const stored = !f.fresh && proof.counts && existsSync(report(proof.sha)) && readFileSync(report(proof.sha), 'utf8').split('\n');
  if (stored && stored[0] === `${hash} ${proof.line.id}`) {
    const carried = sha.startsWith(proof.sha) ? '' : ` on ${proof.sha.slice(0, 7)}, carried to ${sha.slice(0, 7)}`;
    console.log([...retired, stored.slice(1).join('\n').trimEnd(), proof.line.text].filter(Boolean).join('\n'));
    console.log(`reused: proved at ${proof.line.ts}${carried}, run with --fresh to prove again`);
    process.exitCode = proof.m || proof.k ? 1 : 0; // the board line decides, never the file
    return;
  }
  const sh = posixSh(wt), out = [], say = (s) => { out.push(s); console.log(s); };
  let baseRefNow;
  const add = (which, ref) => {
    rmCopy(wt, dirs[which]);
    git(wt, 'worktree', 'add', '--detach', dirs[which], ref);
    copyIn(repo, dirs[which]);
    for (const cmd of [repo.install, repo.proveInstall]) {
      if (!cmd) continue;
      console.log(`> ${cmd}`);
      if (spawnSync(cmd, { cwd: dirs[which], stdio: 'inherit', shell: true, env: wtEnv(repo, repo.branchPrefix + slug) }).status !== 0) throw new Error(`install failed in ${dirs[which]}`);
    }
  };
  let i = 0;
  const exec = (which, cmd) => {
    const log = join(c.scratchDir, `${slug}-prove-${which}-${i}.log`);
    const { NODE_TEST_CONTEXT, ...env } = wtEnv(repo, repo.branchPrefix + slug) ?? process.env; // a claim's `node --test` must run its files, not skip as a nested run
    const job = (signal) => runStep(sh, ['-c', cmd], { cwd: dirs[which], env, signal }, limit * 1000, log);
    let suite = true; // fail closed: an unreadable quote takes the slot
    try { suite = !!suiteDenial(cmd, undefined, lines); } catch { /* slot */ }
    return suite ? inCheckSlot(c, slug, dirs[which], limit, job, { sha, kind: 'cmd', via: 'check' }) : job();
  };
  const bad = [];
  let n = 0, k = 0;
  mkdirSync(c.scratchDir, { recursive: true });
  for (const s of retired) console.log(s);
  try {
    add('head', 'HEAD');
    for (const cl of all.filter((x) => !x.retired)) {
      i++;
      // A malformed note or a `;` command is never run: INCONCLUSIVE, the claim was not tested.
      const untested = cl.cmd === undefined ? 'malformed accept note: needs `<claim> | <command> | <expected>`' : separatorProblem(cl.cmd);
      const b = untested ? { none: untested } : baseFor(cl.kind, wt, base, cl.expected, cl.cmd);
      let verdict, note, h, r;
      if (b.none) [verdict, note] = [untested ? 'INCONCLUSIVE' : 'NOT VERIFIED', b.none];
      else {
        h = await exec('head', cl.cmd);
        const headNone = matchedNone(cl.cmd, h), headNotRun = didNotRun(h); // no test ran: no evidence, so the base run is skipped too
        if (!b.na && !h.error && !headNone && !headNotRun && (h.status === 0 || cl.kind === 'perf')) { // a failing head is NOT VERIFIED whatever the base says
          if (baseRefNow !== b.ref) { add('base', b.ref); baseRefNow = b.ref; }
          for (const t of b.files ?? []) cpSync(join(dirs.head, t), join(dirs.base, t));
          r = await exec('base', cl.cmd);
        }
        note = b.na ? `head only (${b.na}); the validator judges the why` : '';
        const both = cl.kind === 'refactor' || /\bon the (head and on the base|base and on the head)\b/i.test(cl.expected ?? '');
        const baseNotRun = !both && r && didNotRun(r); // a base expected to pass that did not run stays NOT VERIFIED, which blocks
        if (h.error || r?.error) verdict = 'INCONCLUSIVE';
        else if (headNotRun) [verdict, note] = ['NOT VERIFIED', `the command did not run: ${headNotRun}`];
        else if (h.status !== 0) verdict = 'NOT VERIFIED';
        else if (headNone) [verdict, note] = ['NOT VERIFIED', 'matched no tests on the head: fix the pattern or the red: receipt'];
        else if (cl.kind === 'perf' && !failsOnBase(cl.expected)) verdict = 'INCONCLUSIVE'; // a measured claim: prove does not time it
        else if (b.na) verdict = 'VERIFIED';
        else if (baseNotRun) [verdict, note] = ['INCONCLUSIVE', `the command did not run: ${baseNotRun}`]; // a base that never ran fails for no fix
        else if (matchedNone(cl.cmd, r)) [verdict, note] = ['NOT VERIFIED', 'matched no tests on the base: fix the pattern or the red: receipt'];
        else verdict = (both ? r.status === 0 : r.status !== 0) ? 'VERIFIED' : 'NOT VERIFIED';
      }
      if (verdict === 'VERIFIED') n++; else if (verdict === 'INCONCLUSIVE') k++; else bad.push(cl.name);
      say(`${verdict}: ${cl.name}\n  command:  ${cl.cmd ?? '-'}\n  expected: ${cl.expected ?? '-'}\n  base: ${r ? `exit ${r.status}` : 'not run'}   head: ${h ? `exit ${h.status}` : 'not run'}${b.receipt ? `\n  receipt: ${b.receipt}` : ''}${note ? `\n  ${note}` : ''}`);
      for (const [w, x] of [['base', r], ['head', h]]) if (x) say(`  ${w} output:\n${stepTail(w, x, limit).replace(/^/gm, '    ')}`);
    }
  } finally {
    for (const d of Object.values(dirs)) rmCopy(wt, d);
  }
  const line = validationLine({ n, m: bad.length, k, names: bad.join(', ') }, sha);
  const id = post('validation', slug, line, repo.id);
  console.log(line);
  if (id) writeText(report(sha), [`${hash} ${id}`, ...out].join('\n') + '\n'); // no line, no report: reuse pairs a file with its own line only
  process.exitCode = bad.length || k ? 1 : 0;
}
