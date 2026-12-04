// `npm test`: first `openspec validate --specs --strict` (when openspec/specs exists), then every test/*.test.mjs (or only the files given as arguments); a failed spec check exits 1 before any test runs; a whole run then runs three static test files (`staticTests`) in one call first, no retry, and a failure there prints `static tests failed: fix them, then run the tests` and exits 1 before the main run (named files: no pre-step; a whole run prints two summary blocks, the pre-step's then the main run's); one or two failed files get one retry, alone (`retried: <file>`); DESK_TEST_CONCURRENCY=<1..64> sets how many files run at once. A whole run's main run starts the longest files first, by the seconds in test/timings.json (files missing from it first of all; an unreadable file means name order and one warning); `--write-timings` (a whole run only) rewrites that file after a passing run, from the main run's files, a normal run never does. Node 20 has no glob in `node --test` and a bare `node --test`
// would run the helpers too, and cmd.exe does not expand globs, so list the files here. The main pass runs them through scripts/run-files.mjs (node:test run()), because `node --test` sorts its file arguments by name and so would lose the order; the static pre-step and the flake retry are plain `node --test`.
import { readdirSync, readFileSync, mkdtempSync, rmSync, existsSync, appendFileSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { requireSuiteSlot } from '../lib/slots.mjs';
import { sweep, sweepRoot } from './tmp-sweep.mjs';
import { orderFiles, readTimings, renderTimings } from './test-order.mjs';
import { useRealGit } from '../lib/common.mjs';

useRealGit(); // first: the slot lookup, the spec check, the static pre-step and the main run all inherit it
// Files named as arguments run alone; none runs every test, and only in a check slot, CI or with the owner's escape (before anything spawns).
const writeTimings = process.argv.includes('--write-timings');
const given = process.argv.slice(2).filter((a) => a !== '--write-timings');
if (writeTimings && given.length) { console.error('--write-timings needs a whole run: give no files'); process.exit(1); }
if (!given.length) requireSuiteSlot();

// Spec check first (--strict makes an over-long requirement fail). scripts/ ships without openspec/, so skip when it is absent.
// One command string with a shell: Windows cannot spawn npx.cmd directly. The pin follows owner ruling T-367.
const specs = existsSync('openspec/specs') ? spawnSync('npx --yes @fission-ai/openspec@1.16.1 validate --specs --strict', { shell: true, stdio: 'inherit', env: { ...process.env, OPENSPEC_TELEMETRY: '0' } }) : { status: 0 };
if (specs.status !== 0) { console.error('spec check failed: fix it, then run the tests'); process.exit(1); }

// Cheap tests that need no process (each under 2 s alone); a whole run runs them first, those present in this run's file list.
const staticTests = ['test/budget.test.mjs', 'test/spawn-budget.test.mjs', 'test/docs-check.test.mjs'];
// Relative paths: glob characters in an absolute checkout path would match nothing on Node 22. npm runs this from the package root.
const files = given.length ? given : whole();
// Every test file, longest first by test/timings.json; the list order is what scripts/run-files.mjs starts them in.
function whole() {
  const { timings, warning } = readTimings('test/timings.json');
  if (warning) console.error(warning);
  return orderFiles(readdirSync('test').filter((f) => f.endsWith('.test.mjs')).map((f) => `test/${f}`), timings);
}
// Leftovers of hard-killed runs go first (before this run's own parent exists).
const { swept, left } = sweep(sweepRoot(tmpdir()));
console.log(`swept ${swept} stale temp folders${left ? ` (stopped at the 20 s budget, ${left} candidates left)` : ''}`);
// One temp parent for the run (test/helpers.mjs tmp() makes its folders under it), removed after. Under os.tmpdir(), never the checkout: findDesk walks up.
const parent = mkdtempSync(join(tmpdir(), 'agent-desk-run-'));
const removeParent = () => { try { rmSync(parent, { recursive: true, force: true }); } catch (e) { console.error(`warning: could not remove ${parent}: ${e.message}`); } }; // a failed cleanup must not change the exit code
// spawnSync would block the event loop and with it the signal handlers: run asynchronously, and on SIGINT/SIGTERM stop the child, remove the parent, exit with the signal's code.
let current;
const run = (args) => new Promise((done) => {
  current = spawn(process.execPath, args, { stdio: 'inherit', env });
  current.on('error', (error) => done({ status: null, error }));
  current.on('close', (status, signal) => done({ status, signal }));
});
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    const bye = () => { removeParent(); process.exit(128 + constants.signals[sig]); };
    if (!current || current.exitCode !== null || current.signalCode !== null) return bye();
    current.once('close', bye);
    current.kill(sig);
    setTimeout(bye, 5000);
  });
}
// DESK_CHECK_SCOPE is check.mjs's scope file: a test that inherits it would write into the wrapping check's record. DESK_WHOLE_CHECK (the desk's mode) and DESK_CHECK_WHOLE (a whole run) must not reach the tests; one that needs them sets them itself.
const { DESK_CHECK_SCOPE, DESK_WHOLE_CHECK, DESK_CHECK_WHOLE, DESK_TEST_CONCURRENCY, ...inherited } = process.env;
const env = { ...inherited, DESK_HOME: '', TMP: parent, TEMP: parent, TMPDIR: parent };
// Files at once: DESK_TEST_CONCURRENCY (digits, 1..64; else ignored), else Node's own count. Only the main spawn gets it.
const knob = /^\d+$/.test(DESK_TEST_CONCURRENCY ?? '') ? Number(DESK_TEST_CONCURRENCY) : 0;
const concurrency = knob >= 1 && knob <= 64 ? knob : undefined;
// The first reporter is spec on a terminal and TAP otherwise (the monitor reads TAP's `# tests`/`# fail` lines). A second reporter lists the failed files. Named by file URL from this script: tests run it from folders without scripts/.
const failedList = join(parent, 'failed.txt');
const firstReporter = ['--test', `--test-reporter=${process.stdout.isTTY ? 'spec' : 'tap'}`, '--test-reporter-destination=stdout'];
// A whole run first runs the static files in one `node --test` call (order does not matter there), with no retry: a failure there exits 1 before the main run.
const early = given.length ? [] : files.filter((f) => staticTests.includes(f));
if (early.length && (await run([...firstReporter, ...early])).status !== 0) { console.error('static tests failed: fix them, then run the tests'); removeParent(); process.exit(1); }
const mainFiles = files.filter((f) => !early.includes(f));
const secondsList = join(parent, 'seconds.txt');
// The main pass runs through scripts/run-files.mjs (node:test run()), not `node --test`: the CLI sorts its file arguments by name, run() keeps the order given.
const r = await run([fileURLToPath(new URL('./run-files.mjs', import.meta.url)), `--failed=${failedList}`, ...(writeTimings ? [`--seconds=${secondsList}`] : []), ...(concurrency ? [`--concurrency=${concurrency}`] : []), ...mainFiles]);
if (r.status === null) console.error(`run-files.mjs did not exit: ${r.signal ? `signal ${r.signal}` : r.error?.message}`);

// Flake retry: one or two failed files each run once more, alone. Anything unclear (no list, a path matching no file, more than two) is a plain failure.
async function retried() {
  let listed;
  try { listed = [...new Set(readFileSync(failedList, 'utf8').split(/\r?\n/).filter(Boolean))]; } catch { return false; }
  const byPath = new Map(files.map((f) => [resolve(f), f]));
  const again = listed.map((p) => byPath.get(resolve(p)));
  if (!again.length || again.length > 2 || again.includes(undefined)) return false;
  for (const f of again) if ((await run([...firstReporter, f])).status !== 0) return false;
  for (const f of again) console.log(`retried: ${f}`);
  if (DESK_CHECK_SCOPE) { // after check.mjs's word: the kit posts a board note per line
    try { for (const f of again) appendFileSync(DESK_CHECK_SCOPE, `\nretried: ${f}`); } catch (e) { console.error(`warning: could not write ${DESK_CHECK_SCOPE}: ${e.message}`); }
  }
  console.log(`flake retry: ${again.length} file(s) passed alone; file a todo per test`);
  return true;
}

const ok = r.status === 0 || (r.status !== null && await retried());
if (writeTimings && r.status === 0) {
  try { writeFileSync('test/timings.json', renderTimings(readFileSync(secondsList, 'utf8'))); console.log('wrote test/timings.json'); } catch (e) { console.error(`warning: could not write test/timings.json: ${e.message}`); }
} else if (writeTimings) console.log('test/timings.json not written: the run did not pass first time');
removeParent();
process.exit(ok ? 0 : 1);
