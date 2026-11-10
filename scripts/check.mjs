#!/usr/bin/env node
// Change-aware check: `--list` prints the suites the branch's diff selects (JSON, one line), `--suite <name>` runs one,
// no flag runs the selected ones. Base: merge-base with origin/develop, else develop; an empty diff or no base selects every suite.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isMain } from '../lib/config.mjs';

// Any test that reads a docs-allowlisted path must be in the docs file list below.
export const SUITES = {
  core: ['npm test', 'claude plugin test', 'claude plugin validate .'],
  docs: ['node scripts/test.mjs test/docs-check.test.mjs test/release.test.mjs test/context.test.mjs'],
  comms: ['cd addons/comms && npm ci --ignore-scripts && npm run check'],
};
const DOCS = /^(?:[^/]+\.md|(?:changelog\.d|docs|openspec)\/.*)$/;
// The add-on's conformance test runs `desk adapter test` against its MCP server (lib/adapter.mjs, lib/schema.mjs, contract/), so those cross-route.
const COMMS_AND_CORE = /^(?:addons\/comms\/mcp\/server\.mjs|addons\/comms\/(?:.*\/)?package\.json|lib\/(?:adapter|schema)\.mjs|contract\/.*)$/;
const suiteOf = (p) => (COMMS_AND_CORE.test(p) ? ['comms', 'core'] : p.startsWith('addons/comms/') ? ['comms'] : DOCS.test(p) ? ['docs'] : ['core']);

export const suites = (paths) => (paths.length ? [...new Set(paths.flatMap(suiteOf))] : Object.keys(SUITES)).sort();

const git = (...a) => spawnSync('git', a, { encoding: 'utf8' });

function base() {
  for (const ref of ['origin/develop', 'develop']) {
    const b = git('merge-base', 'HEAD', ref);
    if (b.status === 0) return b.stdout.trim();
  }
  return null;
}

function changed() {
  const b = base();
  if (!b) return [];
  const d = git('diff', '--name-only', '--no-renames', '-z', b, 'HEAD');
  return d.status === 0 ? d.stdout.split('\0').filter(Boolean) : [];
}

// True when the file's diff only touches "version" lines. At most 4 changed lines: one version pair in package.json, or a couple in plugin.json
// (a bigger diff runs full).
function versionOnly(path) {
  const b = base();
  if (!b) return false;
  const d = git('diff', '-U0', '--no-renames', b, 'HEAD', '--', path);
  if (d.status !== 0) return false;
  const lines = d.stdout.split('\n').filter((l) => /^[+-]/.test(l) && !/^(?:---|\+\+\+)/.test(l));
  return lines.length > 0 && lines.length <= 4 && lines.every((l) => /^[+-]\s*"version":/.test(l));
}

// Quick check: typecheck plus only the tests the changed paths select. Not an import trace: a test that reaches a module only
// through another module can be missed (`wt finish` runs the full check). Shared test inputs and unmatched paths run everything,
// except under hooks/, skills/ and agents/, which never fall back: they select the tests that name them plus the plugin checks.
const SHARED = /^(?:package\.json|scripts\/test\.mjs|test\/(?:helpers|gh-stub)\.mjs|test\/fixtures\/.*)$/;
const PLUGIN = /^(?:hooks|skills|agents)\//;
const CONTENT = /^(?:skills|agents)\//;

// A release bump touches only these files' version fields; it counts as a CHANGELOG.md change (docs suite).
const BUMP = /^(?:package\.json|vscode\/package\.json|\.claude-plugin\/plugin\.json|addons\/comms\/extension\/package(?:-lock)?\.json)$/;

export function quick(paths, testFiles, read, isBump = () => false) {
  const bumped = paths.filter((p) => BUMP.test(p) && isBump(p));
  if (bumped.length) paths = [...paths.filter((p) => !bumped.includes(p)), 'CHANGELOG.md'];
  const full = ['npm run typecheck', ...Object.values(SUITES).flat()];
  if (!paths.length || paths.some((p) => SHARED.test(p))) return full;
  const tests = new Set();
  const has = (suite) => paths.some((p) => suiteOf(p).includes(suite));
  for (const p of paths.filter((p) => suiteOf(p).includes('core'))) {
    const base = p.split('/').pop();
    const name = base.replace(/\.[^.]+$/, '');
    const mention = new RegExp(`[/'"]${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
    const hit = testFiles.filter((t) => t === p || t === `test/${name}.test.mjs` || t.startsWith(`test/${name}-`) || (p.startsWith('vscode/') && /^test\/vscode-.*\.test\.mjs$/.test(t)) || mention.test(read(t)));
    if (!hit.length && !PLUGIN.test(p)) return full;
    hit.forEach((t) => tests.add(t));
  }
  return [
    'npm run typecheck',
    ...(tests.size ? [`node scripts/test.mjs ${[...tests].sort().join(' ')}`] : []),
    ...(has('docs') || paths.some((p) => CONTENT.test(p)) ? SUITES.docs : []),
    ...(has('comms') ? SUITES.comms : []),
    ...(paths.some((p) => PLUGIN.test(p)) ? ['claude plugin test'] : []),
    ...(paths.some((p) => CONTENT.test(p)) ? ['claude plugin validate .'] : []),
  ];
}

export function run(names, table = SUITES) {
  return runCommands(names.flatMap((n) => table[n]));
}

function runCommands(cmds) {
  let failed = false;
  for (const cmd of cmds) {
    console.log(`> ${cmd}`);
    if (spawnSync(cmd, { shell: true, stdio: 'inherit', env: { ...process.env, OPENSPEC_TELEMETRY: '0' } }).status !== 0) failed = true;
  }
  return failed ? 1 : 0;
}

if (isMain(import.meta.url)) {
  const [flag, name] = process.argv.slice(2);
  if (flag === '--quick') {
    const testFiles = existsSync('test') ? readdirSync('test').filter((f) => f.endsWith('.test.mjs')).map((f) => `test/${f}`) : [];
    const cmds = quick(changed(), testFiles, (f) => readFileSync(f, 'utf8'), versionOnly);
    if (name === '--list') console.log(JSON.stringify(cmds));
    else process.exit(runCommands(cmds));
    process.exit(0);
  }
  if (flag === '--suite') {
    if (!SUITES[name]) { console.error(`unknown suite: ${name} (${Object.keys(SUITES).join(', ')})`); process.exit(1); }
    process.exit(run([name]));
  }
  const names = suites(changed());
  if (flag === '--list') console.log(JSON.stringify(names));
  else process.exit(run(names));
}
