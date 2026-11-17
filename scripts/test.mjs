// `npm test`: first `openspec validate --specs --strict` (when openspec/specs exists), then every test/*.test.mjs (or only the files given as arguments); a failed spec check exits 1 before any test runs; one or two failed files get one retry, alone (`retried: <file>`); DESK_TEST_CONCURRENCY=<1..64> sets how many files run at once. Node 20 has no glob in `node --test` and a bare `node --test`
// would run the helpers too, and cmd.exe does not expand globs, so list the files here.
import { readdirSync, readFileSync, mkdtempSync, rmSync, existsSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { requireSuiteSlot } from '../lib/slots.mjs';

// Files named as arguments run alone; none runs every test, and only in a check slot, CI or with the owner's escape (before anything spawns).
const given = process.argv.slice(2);
if (!given.length) requireSuiteSlot();

// Spec check first (--strict makes an over-long requirement fail). scripts/ ships without openspec/, so skip when it is absent.
// One command string with a shell: Windows cannot spawn npx.cmd directly. The pin follows owner ruling T-367.
const specs = existsSync('openspec/specs') ? spawnSync('npx --yes @fission-ai/openspec@1.16.1 validate --specs --strict', { shell: true, stdio: 'inherit', env: { ...process.env, OPENSPEC_TELEMETRY: '0' } }) : { status: 0 };
if (specs.status !== 0) { console.error('spec check failed: fix it, then run the tests'); process.exit(1); }

// Relative paths: glob characters in an absolute checkout path would match nothing on Node 22. npm runs this from the package root.
const files = given.length ? given : readdirSync('test').filter((f) => f.endsWith('.test.mjs')).sort().map((f) => `test/${f}`);
// One temp parent for the run (test/helpers.mjs tmp() makes its folders under it), removed after. Under os.tmpdir(), never the checkout: findDesk walks up.
const parent = mkdtempSync(join(tmpdir(), 'agent-desk-run-'));
// DESK_CHECK_SCOPE is check.mjs's scope file: a test that inherits it would write into the wrapping check's record. DESK_WHOLE_CHECK (the desk's mode) and DESK_CHECK_WHOLE (a whole run) must not reach the tests; one that needs them sets them itself.
const { DESK_CHECK_SCOPE, DESK_WHOLE_CHECK, DESK_CHECK_WHOLE, DESK_TEST_CONCURRENCY, ...inherited } = process.env;
const env = { ...inherited, DESK_HOME: '', TMP: parent, TEMP: parent, TMPDIR: parent };
// Files at once: DESK_TEST_CONCURRENCY (digits, 1..64; else ignored), else Node's own count. Only the main spawn gets it.
const knob = /^\d+$/.test(DESK_TEST_CONCURRENCY ?? '') ? Number(DESK_TEST_CONCURRENCY) : 0;
const concurrency = knob >= 1 && knob <= 64 ? knob : undefined;
// The first reporter is spec on a terminal and TAP otherwise (the monitor reads TAP's `# tests`/`# fail` lines). A second reporter lists the failed files. Named by file URL from this script: tests run it from folders without scripts/.
const failedList = join(parent, 'failed.txt');
const reporter = pathToFileURL(fileURLToPath(new URL('./failed-files.mjs', import.meta.url))).href;
const r = spawnSync(process.execPath, ['--test', `--test-reporter=${process.stdout.isTTY ? 'spec' : 'tap'}`, '--test-reporter-destination=stdout', `--test-reporter=${reporter}`, `--test-reporter-destination=${failedList}`, ...(concurrency ? [`--test-concurrency=${concurrency}`] : []), ...files], { stdio: 'inherit', env });
if (r.status === null) console.error(`node --test did not exit: ${r.signal ? `signal ${r.signal}` : r.error?.message}`);

// Flake retry: one or two failed files each run once more, alone. Anything unclear (no list, a path matching no file, more than two) is a plain failure.
function retried() {
  let listed;
  try { listed = [...new Set(readFileSync(failedList, 'utf8').split(/\r?\n/).filter(Boolean))]; } catch { return false; }
  const byPath = new Map(files.map((f) => [resolve(f), f]));
  const again = listed.map((p) => byPath.get(resolve(p)));
  if (!again.length || again.length > 2 || again.includes(undefined)) return false;
  for (const f of again) if (spawnSync(process.execPath, ['--test', f], { stdio: 'inherit', env }).status !== 0) return false;
  for (const f of again) console.log(`retried: ${f}`);
  if (DESK_CHECK_SCOPE) { // after check.mjs's word: the kit posts a board note per line
    try { for (const f of again) appendFileSync(DESK_CHECK_SCOPE, `\nretried: ${f}`); } catch (e) { console.error(`warning: could not write ${DESK_CHECK_SCOPE}: ${e.message}`); }
  }
  console.log(`flake retry: ${again.length} file(s) passed alone; file a todo per test`);
  return true;
}

const ok = r.status === 0 || (r.status !== null && retried());
try { rmSync(parent, { recursive: true, force: true }); } catch (e) { console.error(`warning: could not remove ${parent}: ${e.message}`); } // a failed cleanup must not change the exit code
process.exit(ok ? 0 : 1);
