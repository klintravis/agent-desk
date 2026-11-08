#!/usr/bin/env node
// Change-aware check: `--list` prints the suites the branch's diff selects (JSON, one line), `--suite <name>` runs one,
// no flag runs the selected ones. Base: merge-base with origin/develop, else develop; an empty diff or no base selects every suite.
import { spawnSync } from 'node:child_process';
import { isMain } from '../lib/config.mjs';

// Any test that reads a docs-allowlisted path must be in the docs file list below.
export const SUITES = {
  core: ['npm test', 'claude plugin test', 'claude plugin validate .'],
  docs: ['node scripts/test.mjs test/docs-check.test.mjs test/release.test.mjs test/context.test.mjs'],
};
const DOCS = /^(?:[^/]+\.md|(?:changelog\.d|docs|openspec)\/.*)$/;

export const suites = (paths) => (paths.length ? [...new Set(paths.map((p) => (DOCS.test(p) ? 'docs' : 'core')))] : Object.keys(SUITES)).sort();

const git = (...a) => spawnSync('git', a, { encoding: 'utf8' });

function changed() {
  for (const ref of ['origin/develop', 'develop']) {
    const b = git('merge-base', 'HEAD', ref);
    if (b.status !== 0) continue;
    const d = git('diff', '--name-only', '--no-renames', '-z', b.stdout.trim(), 'HEAD');
    return d.status === 0 ? d.stdout.split('\0').filter(Boolean) : [];
  }
  return [];
}

export function run(names, table = SUITES) {
  let failed = false;
  for (const n of names) for (const cmd of table[n]) {
    console.log(`> ${cmd}`);
    if (spawnSync(cmd, { shell: true, stdio: 'inherit', env: { ...process.env, OPENSPEC_TELEMETRY: '0' } }).status !== 0) failed = true;
  }
  return failed ? 1 : 0;
}

if (isMain(import.meta.url)) {
  const [flag, name] = process.argv.slice(2);
  if (flag === '--suite') {
    if (!SUITES[name]) { console.error(`unknown suite: ${name} (${Object.keys(SUITES).join(', ')})`); process.exit(1); }
    process.exit(run([name]));
  }
  const names = suites(changed());
  if (flag === '--list') console.log(JSON.stringify(names));
  else process.exit(run(names));
}
