#!/usr/bin/env node
// Change-aware check: `--list` prints the suites the branch's diff selects (JSON, one line), `--suite <name>` runs one,
// no flag runs the selected ones. Base: merge-base with origin/develop, else develop; `--quick` takes DESK_CHECK_SINCE instead when it
// is a strict ancestor of HEAD. An empty diff or no base selects every suite; so does `--quick` under DESK_CHECK_WHOLE=1 (`desk wt check --whole`, `desk wt whole`).
// `--rebase` selects from DESK_REBASE_PATHS, not the diff, and needs no check slot.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMain } from '../lib/config.mjs';
import { requireSuiteSlot } from '../lib/slots.mjs';
import { useRealGit } from '../lib/common.mjs';

// Any test that reads a docs-allowlisted path must be in the docs file list below.
export const SUITES = {
  core: ['npm test', 'claude plugin test', 'claude plugin validate .'],
  docs: ['node scripts/test.mjs test/docs-check.test.mjs test/release.test.mjs test/context.test.mjs test/vscode-readme.test.mjs test/envkeys.test.mjs'],
  comms: ['cd addons/comms && npm ci --ignore-scripts && npm run check'],
};
// shortcut: a fixed limit for this box; make it a config key when a second machine runs the check
const LIMIT_MIN = 16;
const DOCS = /^(?:[^/]+\.md|(?:changelog\.d|docs|openspec)\/.*)$/;
// The add-on's conformance test runs `desk adapter test` against its MCP server (lib/adapter.mjs, lib/schema.mjs, contract/), so those cross-route.
// `desk comms` loads the sign-in core (core/*.mjs, which imports mcp/client.mjs), so those cross-route too.
const COMMS_AND_CORE = /^(?:addons\/comms\/mcp\/(?:server|client)\.mjs|addons\/comms\/core\/[^/]+\.mjs|addons\/comms\/(?:.*\/)?package\.json|hooks\/secretpatterns\.mjs|lib\/(?:adapter|schema)\.mjs|contract\/.*)$/;
const suiteOf = (p) => (COMMS_AND_CORE.test(p) ? ['comms', 'core'] : p.startsWith('addons/comms/') ? ['comms'] : DOCS.test(p) ? ['docs'] : ['core']);

export const suites = (paths) => (paths.length ? [...new Set(paths.flatMap(suiteOf))] : Object.keys(SUITES)).sort();

const git = (...a) => spawnSync('git', a, { encoding: 'utf8' });

// `since` (a sha from `wt finish`) is the base only when it is a commit, a strict ancestor of HEAD; else the merge-base.
export function base(since) {
  const s = since && git('rev-parse', '--verify', '-q', `${since}^{commit}`);
  if (s && s.status === 0) {
    const sha = s.stdout.trim();
    if (git('merge-base', '--is-ancestor', sha, 'HEAD').status === 0 && sha !== git('rev-parse', 'HEAD').stdout.trim()) return sha;
  }
  for (const ref of ['origin/develop', 'develop']) {
    const b = git('merge-base', 'HEAD', ref);
    if (b.status === 0) return b.stdout.trim();
  }
  return null;
}

function changed(b = base()) {
  if (!b) return [];
  const d = git('diff', '--name-only', '--no-renames', '-z', b, 'HEAD');
  return d.status === 0 ? d.stdout.split('\0').filter(Boolean) : [];
}

// True when the file's diff only touches "version" lines. At most 4 changed lines: one version pair in package.json, or a couple in plugin.json
// (a bigger diff runs full).
function versionOnly(path, b) {
  if (!b) return false;
  const d = git('diff', '-U0', '--no-renames', b, 'HEAD', '--', path);
  if (d.status !== 0) return false;
  const lines = d.stdout.split('\n').filter((l) => /^[+-]/.test(l) && !/^(?:---|\+\+\+)/.test(l));
  return lines.length > 0 && lines.length <= 4 && lines.every((l) => /^[+-]\s*"version":/.test(l));
}

// Quick check: typecheck plus only the tests the changed paths select. Not an import trace: a test that reaches a module only
// through another module can be missed (`wt finish` runs the full check). Shared test inputs and unmatched paths run everything,
// except under hooks/, skills/ and agents/, which never fall back: they select the tests that name them plus the plugin checks.
// A lib/ or scripts/ path also selects the tests that name a module importing it (one level), so a split-out module keeps its importer's tests.
// With mode 'batch' (DESK_WHOLE_CHECK=batch) and a non-empty diff, nothing falls back to the full list: shared and unnamed paths select too.
// Fixtures are not shared: they match like any other path, by a test that names them.
// A schemas/ or contract/ *.schema.json selects the tests naming it plus the tests its loader (lib/schema.mjs, lib/adapter.mjs) would select.
const LOADER = { schemas: 'lib/schema.mjs', contract: 'lib/adapter.mjs' };
const SHARED = /^(?:package\.json|scripts\/test\.mjs|test\/(?:helpers|gh-stub)\.mjs)$/;
const PLUGIN = /^(?:hooks|skills|agents)\//;
const CONTENT = /^(?:skills|agents)\//;

// A release bump touches only these files' version fields; it counts as a CHANGELOG.md change (docs suite).
const BUMP = /^(?:package\.json|vscode\/package\.json|\.claude-plugin\/plugin\.json|addons\/comms\/extension\/package(?:-lock)?\.json)$/;

const GUARD = 'test/spawn-budget.test.mjs';
const BUDGET = 'test/budget.test.mjs';
const mentionOf = (p) => new RegExp(`[/'"]${p.split('/').pop().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

export function quick(paths, testFiles, read, isBump = () => false, sources = [], mode = 'branch') {
  const bumped = paths.filter((p) => BUMP.test(p) && isBump(p));
  if (bumped.length) paths = [...paths.filter((p) => !bumped.includes(p)), 'CHANGELOG.md'];
  // npm test (core) already runs the docs files, so the whole list leaves SUITES.docs out.
  const full = ['npm run typecheck', ...SUITES.core, ...SUITES.comms];
  if (!paths.length || (mode !== 'batch' && paths.some((p) => SHARED.test(p)))) return full;
  const tests = new Set(testFiles.includes(BUDGET) ? [BUDGET] : []); // the size ratchet runs on every branch
  const has = (suite) => paths.some((p) => suiteOf(p).includes(suite));
  const hitsOf = (p) => {
    const name = p.split('/').pop().replace(/\.[^.]+$/, '');
    const mention = mentionOf(p);
    return testFiles.filter((t) => t === p || t === `test/${name}.test.mjs` || t.startsWith(`test/${name}-`) || (p.startsWith('vscode/') && /^test\/vscode-.*\.test\.mjs$/.test(t)) || mention.test(read(t)));
  };
  for (const p of paths.filter((p) => suiteOf(p).includes('core'))) {
    const viaImporters = (src) => {
      const mention = mentionOf(src);
      return sources.filter((s) => s !== src && mention.test(read(s))).flatMap(hitsOf);
    };
    const loader = LOADER[p.match(/^(schemas|contract)\/[^/]+\.schema\.json$/)?.[1]];
    let hit = hitsOf(p);
    if (hit.length && /^test\/.*\.test\.mjs$/.test(p) && testFiles.includes(GUARD)) hit = [...hit, GUARD];
    if (loader) hit = [...hit, ...(hitsOf(loader).length ? hitsOf(loader) : viaImporters(loader))];
    else if (/^(?:lib|scripts)\//.test(p)) hit = [...hit, ...viaImporters(p)];
    if (!hit.length && !PLUGIN.test(p) && mode !== 'batch') return full;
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

// 'whole' when the commands are the full list (no diff, no base), else 'selected'.
export const scope = (cmds) => (cmds.join('\n') === quick([], [], () => '').join('\n') ? 'whole' : 'selected');

export function run(names, table = SUITES, now = Date.now) {
  return runCommands(names.filter((n) => !(n === 'docs' && names.includes('core'))).flatMap((n) => table[n]), now);
}

function runCommands(cmds, now = Date.now) {
  let failed = false;
  for (const cmd of cmds) {
    if (failed) { console.log(`skipped after a failure: ${cmd}`); continue; }
    console.log(`> ${cmd}`);
    // claude writes <configdir>/backups; a throwaway dir keeps that out of the worktree
    const cfg = cmd.startsWith('claude ') ? mkdtempSync(join(tmpdir(), 'check-claude-')) : null;
    const env = { ...process.env, OPENSPEC_TELEMETRY: '0', ...(cfg && { CLAUDE_CONFIG_DIR: cfg }) };
    const t0 = now();
    const r = spawnSync(cmd, { shell: true, stdio: 'inherit', env });
    const min = Math.floor((now() - t0) / 60000);
    if (r.status !== 0) { failed = true; console.error(`failed: ${cmd} (${r.status !== null ? `exit ${r.status}` : r.signal ? `signal ${r.signal}` : r.error?.message})`); }
    if (min > LIMIT_MIN && (cmd === 'npm test' || cmd.startsWith('node scripts/test.mjs'))) console.error(`tests took ${min} min, limit ${LIMIT_MIN}: see AGENTS.md "Writing tests"`);
    if (cfg) rmSync(cfg, { recursive: true, force: true });
  }
  return failed ? 1 : 0;
}

if (isMain(import.meta.url)) {
  useRealGit();
  const [flag, name] = process.argv.slice(2);
  const listing = flag === '--list' || (flag === '--quick' && name === '--list');
  if (!listing && flag !== '--rebase' && !(flag === '--suite' && !SUITES[name])) requireSuiteSlot();
  const testFiles = existsSync('test') ? readdirSync('test').filter((f) => f.endsWith('.test.mjs')).map((f) => `test/${f}`) : [];
  const sources = ['lib', 'scripts'].flatMap((d) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.mjs')).map((f) => `${d}/${f}`) : []));
  // wt rebase's rebaseTest, outside a slot: the quick selection (never batch) for DESK_REBASE_PATHS, less typecheck and comms; the whole list runs only the guard.
  if (flag === '--rebase') {
    const b = base();
    const cmds = quick((process.env.DESK_REBASE_PATHS ?? '').split('\n').filter(Boolean), testFiles, (f) => readFileSync(f, 'utf8'), (p) => versionOnly(p, b), sources, 'branch');
    if (scope(cmds) !== 'whole') process.exit(runCommands(cmds.filter((c) => c !== 'npm run typecheck' && !SUITES.comms.includes(c))));
    const code = runCommands([`node scripts/test.mjs ${GUARD}`]);
    console.log(`rebase test: the selection is the whole suite; ran only ${GUARD}`);
    process.exit(code);
  }
  if (flag === '--quick') {
    const b = base(process.env.DESK_CHECK_SINCE);
    const cmds = quick(process.env.DESK_CHECK_WHOLE === '1' ? [] : changed(b), testFiles, (f) => readFileSync(f, 'utf8'), (p) => versionOnly(p, b), sources, process.env.DESK_WHOLE_CHECK === 'batch' ? 'batch' : 'branch');
    if (name === '--list') console.log(JSON.stringify(cmds));
    else {
      // wt finish / wt check read this file: only a `whole` pass may be reused as a recorded full run
      if (process.env.DESK_CHECK_SCOPE) writeFileSync(process.env.DESK_CHECK_SCOPE, scope(cmds));
      process.exit(runCommands(cmds));
    }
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
