// desk wt prove <slug> [--repo <id>] [--fresh] [--max <minutes>]: run the `accept: <claim> | <command> | <expected>` notes of the slug's open todos on
// detached copies of the worktree's head and of a base, print one verdict block per claim, post one `validation <n>/<m>/<k> @<sha7>` board line (n VERIFIED,
// m NOT VERIFIED, k INCONCLUSIVE), exit 1 unless every claim is VERIFIED; exit 3, no line, when the slot wait passed --max or a wait or run was cancelled.
// Without --fresh, a proof the gate counts for the head (proofFor) with the same claims is reused from its report file: nothing runs or posts.
// --measured "<claim>: <base> -> <head>" runs no claim: it posts the validation line `measured @<sha7> <text>` for the head and prints
// `board: posted <id>`, so the plugin stamps it; the gate counts it only from a validator (measuredFor).
// The commands are todo note text run through a shell: the same trust the validator gave them by hand (desk-owned todo.jsonl).
import { existsSync, rmSync, mkdirSync, cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { wtDir, baseRef, hasOrigin, locate } from './config.mjs';
import { todos, OPEN, KINDED, kindedOpen, claimsOf, separatorProblem, headOnly, measured, failsOnBase, perfUnmeasured } from './todo.mjs';
import { post, read, proofFor, measuredFor, validationBlock, unprovenText, counts, MEASURED, cycle, gateCloses, ISO, CARRY_PREFIX } from './board.mjs';
import { runStep, stepTail, checkLimit } from './check.mjs';
import { inCheckSlot, proveRunIn, readChecks } from './slots.mjs';
import { checkRank } from './checklock.mjs';
import { isTest, TEST_FILE } from './patch.mjs';
import { copyIn, git } from './wt.mjs';
import { wtEnv } from './wt-env.mjs';
import { writeText, clean } from './common.mjs';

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

// The perf half of the merge gate, for validationGate and the stack's pick: validationBlock opens at n > 0, so a verified test or
// head-only claim must not stand in for the number. Throws the refusal.
export function perfGate(lines, slug, head) {
  const mine = open(slug), unmeasured = mine.find(perfUnmeasured), p = proofFor(lines, slug, head);
  if (unmeasured) throw new Error(`no measured claim on ${unmeasured.id}: a perf todo is judged by a number; add a measured claim (a figure, not a test that fails on the base or a head only: claim) and run desk wt prove ${slug}`);
  if (mine.some((t) => t.kind === 'perf') && p.counts && p.k > 0 && !measuredFor(lines, slug, head)) throw new Error(unprovenText(slug, p.k));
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
  perfGate(lines, slug, head);
  const mine = open(slug);
  // A retired claim is judged by the reviewer, from the RETIRED blocks of a proof made after it was retired: the cycle's newest review (a counted
  // MERGE that does not start as a carry) and the newest proof before that review must each be newer than every retirement, by the full ts of
  // each line. A ts not in toISOString's fixed-width form fails closed, and a proof wt rebase carried (its `validation carried from @` note
  // follows it, lib/wt.mjs) counts as older: its ts is the carry's. Every todo's retired copy of the name is judged: claims() keeps one copy, maybe not the newest.
  // shortcut: a review begun before the proof and posted after it still counts (the board has no review-started row), upgrade when it has one
  const retired = claims(mine).filter((cl) => cl.retired);
  if (!retired.length) return;
  const review = cycle(lines, slug, gateCloses).findLast((l) => l.kind === 'verdict' && counts(l) && /^MERGE @/.test(l.text) && !CARRY_PREFIX.test(l.text) && ISO.test(l.ts ?? ''));
  const after = (c, l) => !ISO.test(c.ts ?? '') || !(c.ts < l.ts);
  const retiredAfter = (cl, l) => mine.some((t) => claimsOf(t).some((c) => c.retired && c.name === cl.name && after(c, l)));
  const late = retired.filter((cl) => !review || retiredAfter(cl, review));
  if (late.length) throw new Error(`claims of ${slug} retired with no review after: ${late.map((cl) => `"${cl.name}"`).join(', ')}: review the head again, the reviewer judges each RETIRED block`);
  const proof = proofFor(lines.slice(0, lines.indexOf(review)), slug, head).line;
  if (!proof) throw new Error(`a claim of ${slug} is retired and its review had no proof before it: review the head again, the reviewer judges each RETIRED block`);
  const next = lines.slice(lines.indexOf(proof) + 1).find((l) => l.slug === slug && ((l.kind === 'validation' && /^validation \d+\/\d+\/\d+ @/.test(l.text ?? ''))
    || (l.kind === 'note' && /^validation carried from @/.test(l.text ?? ''))));
  if (!ISO.test(proof.ts ?? '') || next?.kind === 'note' || retired.some((cl) => retiredAfter(cl, proof))) {
    throw new Error(`claims of ${slug} retired after its proof: run desk wt prove ${slug}, then review the head again`);
  }
}

const rmCopy = (wt, dir) => {
  spawnSync('git', ['-C', wt, 'worktree', 'remove', '--force', dir], { stdio: 'ignore' });
  rmSync(dir, { recursive: true, force: true });
};

const flat = (s) => s.trim().replace(/\s+/g, ' ');
// A claim that expects the base to pass: its base runs the base's own tests, and only its exit 0 is VERIFIED.
const passOnBoth = (kind, expected) => (kind === 'refactor' && !failsOnBase(expected)) || /\bon the (head and on the base|base and on the head)\b/i.test(expected ?? '');

// The ref a claim's base copy checks out, the test files to carry over from the head, and the receipt text (or a reason there is none).
// Only the expected text can say `head only: <why>` (a fix whose diff is its test, a stability claim): never the name or the command.
// A feature claim runs at its red: receipt, except a pass-on-both one: it says the base already worked, so it takes the merge base.
export function baseFor(kind, wt, base, expected, cmd) {
  if (!KINDED.has(kind)) return { na: `${kind ?? 'no'} kind: nothing to compare with the base` }; // docs claims are invariants: often already true on the base
  if (kind === 'feature' && !passOnBoth(kind, expected)) {
    // Receipts oldest first: a red: line counts on a commit that touches a test file, or a red: n/a one.
    // shortcut: re-read per claim, cache it per prove call if a branch ever carries many receipts.
    const reds = git(wt, 'log', '--reverse', '--format=%H', '--grep', '^red:', `${base}..HEAD`).split('\n').filter(Boolean)
      .map((sha) => ({ sha, body: git(wt, 'log', '-1', '--format=%B', sha), files: git(wt, 'diff-tree', '--no-commit-id', '--name-only', '-r', sha).split('\n') }))
      .filter(({ body, files }) => /^red: n\/a\b/m.test(body) || files.some(isTest));
    const named = reds.findLast(({ body }) => [...body.matchAll(/^red: (.+?) (?:\||->) exit -?\d+\s*$/gm)].some((m) => flat(m[1]) === flat(cmd)));
    // No red: line names the command: the oldest receipt that touched a test file the command names (as a whole path), else the oldest.
    const cmdNames = (f) => isTest(f) && new RegExp(`(?<![\\w./-])${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w./-])`).test(cmd);
    const touched = named ? undefined : reds.find((r) => r.files.some(cmdNames));
    const red = named ?? touched ?? reds[0];
    if (!red) return { none: 'no red: receipt in the branch: the test commit must say `red: <cmd> | exit <n>`' };
    const na = /^red: n\/a\b.*/m.exec(red.body);
    return na ? { na: na[0] } : { ref: red.sha, receipt: `${red.sha.slice(0, 7)}${named ? '' : `, the oldest${touched ? ` that touches ${touched.files.find(cmdNames)}` : ''}: no red: line names this command`}` };
  }
  const why = headOnly(expected);
  if (why) return { na: why };
  const ref = git(wt, 'merge-base', base, 'HEAD');
  if (passOnBoth(kind, expected)) return { ref };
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
  if (f.max !== undefined && !(f.max > 0 && f.max * 60000 <= 2 ** 31 - 1)) throw new Error(`--max takes the minutes a slot wait may last, above 0 and at most 35791 (got "${f.max}")`); // setTimeout fires at once past 2^31-1 ms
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
  const ignored = [], mine = open(slug), all = claims(mine, ignored);
  for (const s of ignored) console.log(`ignored: ${s}`);
  if (!all.length) { console.log(`nothing to prove: no open todo of ${slug} has an accept: note`); process.exitCode = 1; return; }
  const retired = all.filter((cl) => cl.retired).map((cl) => `RETIRED: ${cl.name}\n  why: ${cl.expected}\n  retired by ${cl.from} on ${cl.date}; the reviewer and the validator judge it`);
  if (retired.length === all.length) { console.log(`${retired.join('\n')}\nnothing to prove: every claim of ${slug} is retired`); process.exitCode = 1; return; }
  const sha = git(wt, 'rev-parse', 'HEAD'), base = baseRef(repo, hasOrigin(repo)), limit = checkLimit(process.env.DESK_CHECK_TIMEOUT, c.checkTimeout ?? 3600);
  const root = join(c.scratchDir, `${slug}-prove`), dirs = { head: join(root, `${slug}-head`), base: join(root, `${slug}-base`) }; // git names a registration by its leaf: one per slug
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
  const other = proveRunIn(root); // a second add would remove the first run's live copies
  if (other) { console.log(`unproven: a prove of ${slug} (pid ${other.pid}) is already running or queued: wait for it to end`); process.exitCode = 3; return; }
  const sh = posixSh(wt), out = [], say = (s) => { out.push(s); console.log(s); };
  let baseRefNow, carried = []; // the test files the base copy holds from the head
  const add = (which, ref) => {
    rmCopy(wt, dirs[which]);
    git(wt, 'worktree', 'add', '--force', '--detach', dirs[which], ref); // --force: a stale registration of this copy is replaced, none else is pruned
    copyIn(repo, dirs[which]);
    for (const cmd of [repo.install, repo.proveInstall]) {
      if (!cmd) continue;
      console.log(`> ${cmd}`);
      if (spawnSync(cmd, { cwd: dirs[which], stdio: 'inherit', shell: true, env: wtEnv(repo, repo.branchPrefix + slug) }).status !== 0) throw new Error(`install failed in ${dirs[which]}`);
    }
  };
  let i = 0;
  const exec = (which, cmd, signal) => {
    const log = join(c.scratchDir, `${slug}-prove-${which}-${i}.log`);
    const { NODE_TEST_CONTEXT, ...env } = wtEnv(repo, repo.branchPrefix + slug) ?? process.env; // a claim's `node --test` must run its files, not skip as a nested run
    return runStep(sh, ['-c', cmd], { cwd: dirs[which], env, signal }, limit * 1000, log);
  };
  const bad = [];
  let n = 0, k = 0;
  mkdirSync(root, { recursive: true }); // the disk gate reads its free space: a missing path is never refused
  for (const s of retired) console.log(s);
  for (const w of ['head', 'base']) for (const old of [join(c.scratchDir, `${slug}-prove-${w}`), join(root, w)]) if (existsSync(old)) rmCopy(wt, old); // an older kit's copies
  // One slot for the whole run, installs and both copies (the record's wt is their parent, so it covers both), queued as a full check at
  // the rank wt finish would give the slug. A claim command that itself runs desk wt check would wait for this slot: not supported.
  const meta = { sha, kind: 'full', via: 'prove', headDir: wt, rank: checkRank({ slug, dir: wt, head: sha, base }) };
  const run = async (signal) => {
    add('head', 'HEAD');
    for (const cl of all.filter((x) => !x.retired)) {
      i++;
      // A malformed note or a `;` command is never run: INCONCLUSIVE, the claim was not tested.
      const untested = cl.cmd === undefined ? 'malformed accept note: needs `<claim> | <command> | <expected>`' : separatorProblem(cl.cmd);
      const b = untested ? { none: untested } : baseFor(cl.kind, wt, base, cl.expected, cl.cmd);
      let verdict, note, h, r;
      if (b.none) [verdict, note] = [untested ? 'INCONCLUSIVE' : 'NOT VERIFIED', b.none];
      else {
        h = await exec('head', cl.cmd, signal);
        const headNone = matchedNone(cl.cmd, h), headNotRun = didNotRun(h); // no test ran: no evidence, so the base run is skipped too
        if (!b.na && !h.error && !headNone && !headNotRun && (h.status === 0 || cl.kind === 'perf')) { // a failing head is NOT VERIFIED whatever the base says
          if (baseRefNow !== b.ref) { add('base', b.ref); baseRefNow = b.ref; carried = []; }
          if (!b.files && carried.length) { // an earlier claim's carry: put the base's own files back
            const held = git(dirs.base, 'ls-tree', '-r', '--name-only', b.ref, '--', ...carried).split('\n').filter(Boolean);
            if (held.length) git(dirs.base, 'checkout', b.ref, '--', ...held);
            for (const t of carried.filter((x) => !held.includes(x))) rmSync(join(dirs.base, t), { force: true });
            carried = [];
          }
          for (const t of b.files ?? []) cpSync(join(dirs.head, t), join(dirs.base, t));
          if (b.files?.length) carried = b.files;
          r = await exec('base', cl.cmd, signal);
        }
        note = b.na ? `head only (${b.na}); the validator judges the why` : '';
        const both = passOnBoth(cl.kind, cl.expected);
        const baseNotRun = !both && r && didNotRun(r); // a base expected to pass that did not run stays NOT VERIFIED, which blocks
        if (h.error || r?.error) verdict = 'INCONCLUSIVE';
        else if (headNotRun) [verdict, note] = ['NOT VERIFIED', `the command did not run: ${headNotRun}`];
        else if (h.status !== 0) verdict = 'NOT VERIFIED';
        else if (headNone) [verdict, note] = ['NOT VERIFIED', 'matched no tests on the head: fix the pattern or the red: receipt'];
        else if (cl.kind === 'perf' && measured(cl.expected)) verdict = 'INCONCLUSIVE'; // prove does not time it
        else if (b.na) verdict = 'VERIFIED';
        else if (baseNotRun) [verdict, note] = ['INCONCLUSIVE', `the command did not run: ${baseNotRun}`]; // a base that never ran fails for no fix
        else if (matchedNone(cl.cmd, r)) [verdict, note] = ['NOT VERIFIED', 'matched no tests on the base: fix the pattern or the red: receipt'];
        else verdict = (both ? r.status === 0 : r.status !== 0) ? 'VERIFIED' : 'NOT VERIFIED';
      }
      if (verdict === 'VERIFIED') n++; else if (verdict === 'INCONCLUSIVE') k++; else bad.push(cl.name);
      say(`${verdict}: ${cl.name}\n  command:  ${cl.cmd ?? '-'}\n  expected: ${cl.expected ?? '-'}\n  base: ${r ? `exit ${r.status}` : 'not run'}   head: ${h ? `exit ${h.status}` : 'not run'}${b.receipt ? `\n  receipt: ${b.receipt}` : ''}${note ? `\n  ${note}` : ''}`);
      for (const [w, x] of [['base', r], ['head', h]]) if (x) say(`  ${w} output:\n${stepTail(w, x, limit).replace(/^/gm, '    ')}`);
    }
  };
  const left = (code) => { if (code !== 1) return; drop(); console.log('unproven: prove cancelled: its wait ended (record removed, head moved, claim released or held)'); process.exitCode = 3; };
  const bound = f.max && setTimeout(() => { const { slots, waiting } = readChecks(); drop(); console.log(`unproven: prove queued ${f.max} min behind ${(slots[0] ?? waiting[0])?.slug ?? 'another check'}`); process.exit(3); }, f.max * 60000);
  const unqueue = () => { clearTimeout(bound); process.off('exit', left); }, drop = () => { unqueue(); for (const d of Object.values(dirs)) rmCopy(wt, d); rmSync(root, { recursive: true, force: true }); };
  process.on('exit', left); try { // until run starts: slots exits 1 for a queued prove whose record went or head moved, which proved nothing (exit 3); its exit handlers drop the wait record
    await inCheckSlot(c, slug, root, limit, (signal) => (unqueue(), run(signal)), meta);
  } catch (e) { // a cancelled wait or run (wt check --cancel, a moved head, the disk gate) proved nothing: bin/desk exits 3 at once, before the aborted run posts
    if (e.cancelled) console.log(`unproven: prove cancelled: ${e.message.replace(/^stopped: /, '')}`), e.exitCode = 3; throw e;
  } finally { drop(); }
  for (const t of mine.filter(perfUnmeasured)) k++, say(`INCONCLUSIVE: no measured claim on ${t.id}\n  a perf todo needs one claim with a number, timed by the validator: a figure, not a test that fails on the base or a head only: claim`);
  for (const t of mine.filter((t) => t.kind === 'feature')) { const live = claimsOf(t).filter((c) => !c.retired); if (live.length && live.every((c) => passOnBoth('feature', c.expected))) k++, say(`INCONCLUSIVE: no claim on ${t.id} fails before the change\n  a feature todo needs one claim that fails on the base (its red: receipt); pass-on-both claims only show nothing broke`); }
  const line = validationLine({ n, m: bad.length, k, names: bad.join(', ') }, sha);
  const id = post('validation', slug, line, repo.id);
  console.log(line);
  if (id) writeText(report(sha), [`${hash} ${id}`, ...out].join('\n') + '\n'); // no line, no report: reuse pairs a file with its own line only
  process.exitCode = bad.length || k ? 1 : 0;
}
