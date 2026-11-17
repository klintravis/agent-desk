#!/usr/bin/env node
// One-file plugin test run whose exit code is the verdict: `claude plugin test --file` exits 0 on a failing test.
// `node scripts/plugin-test.mjs <file> [dir]`
import { spawnSync } from 'node:child_process';
import { isMain } from '../lib/config.mjs';

// shortcut: reads the report line of Claude Code 2.1.325; a changed format reads as "no report" and fails closed, upgrade when the CLI gives --file a real exit code.
export function verdict(stdout, status) {
  const lines = stdout.split(/\r?\n/).filter((l) => l.startsWith('claude-plugin-test-report '));
  if (!lines.length) return { ok: false, why: 'no report line' };
  let total = 0;
  const failed = [];
  for (const l of lines) {
    let results;
    try { results = JSON.parse(l.slice('claude-plugin-test-report '.length)).results; } catch { return { ok: false, why: 'report line is not JSON' }; }
    if (!Array.isArray(results) || !results.length) return { ok: false, why: 'report has no results' };
    total += results.length;
    failed.push(...results.filter((r) => r?.failure !== null));
  }
  if (failed.length) return { ok: false, why: `${failed.length} of ${total} tests failed: ${failed[0]?.title}` };
  return status === 0 ? { ok: true, why: '' } : { ok: false, why: `claude exited ${status}` };
}

if (isMain(import.meta.url)) {
  const [file, dir = '.'] = process.argv.slice(2);
  if (!file) { console.error('plugin-test: usage: node scripts/plugin-test.mjs <file> [dir]'); process.exit(1); }
  const win = process.platform === 'win32';
  // A quote (on Windows also a percent sign) in an argument would escape the cmd.exe quoting below.
  if ([file, dir].some((a) => a.includes('"') || (win && a.includes('%')))) { console.error('plugin-test: an argument holds a quote or percent sign'); process.exit(1); }
  // claude is a .cmd shim on Windows: it needs a shell there, with plain quoting (as lib/check.mjs does).
  const args = ['plugin', 'test', '--file', file, dir];
  const r = spawnSync('claude', win ? args.map((a) => `"${a}"`) : args, { shell: win, encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'], maxBuffer: 1 << 26 });
  process.stdout.write(r.stdout ?? '');
  const v = r.error ? { ok: false, why: `cannot run claude: ${r.error.message}` } : verdict(r.stdout, r.status);
  if (!v.ok) console.error(`plugin-test: ${v.why}`);
  process.exit(v.ok ? 0 : 1);
}
