// `npm test`: first `openspec validate --specs --strict` (when openspec/specs exists), then every test/*.test.mjs (or only the files given as arguments); exit 1 if either fails. Node 20 has no glob in `node --test` and a bare `node --test`
// would run the helpers too, and cmd.exe does not expand globs, so list the files here.
import { readdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// Spec check first (--strict makes an over-long requirement fail). scripts/ ships without openspec/, so skip when it is absent.
// One command string with a shell: Windows cannot spawn npx.cmd directly. The pin follows owner ruling T-367.
const specs = existsSync('openspec/specs') ? spawnSync('npx --yes @fission-ai/openspec@1.16.1 validate --specs --strict', { shell: true, stdio: 'inherit', env: { ...process.env, OPENSPEC_TELEMETRY: '0' } }) : { status: 0 };

// Relative paths: glob characters in an absolute checkout path would match nothing on Node 22. npm runs this from the package root.
// Files named as arguments run alone; none runs every test.
const given = process.argv.slice(2);
const files = given.length ? given : readdirSync('test').filter((f) => f.endsWith('.test.mjs')).sort().map((f) => `test/${f}`);
// One temp parent for the run (test/helpers.mjs tmp() makes its folders under it), removed after. Under os.tmpdir(), never the checkout: findDesk walks up.
const parent = mkdtempSync(join(tmpdir(), 'agent-desk-run-'));
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env: { ...process.env, TMP: parent, TEMP: parent, TMPDIR: parent } });
try { rmSync(parent, { recursive: true, force: true }); } catch (e) { console.error(`warning: could not remove ${parent}: ${e.message}`); } // a failed cleanup must not change the exit code
process.exit(specs.status === 0 && r.status === 0 ? 0 : 1);
