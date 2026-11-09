#!/usr/bin/env node
// Release helper: `bump <version>`, `notes <tag>` and `publish <tag>`. No dependencies.
import { readFileSync, writeFileSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from '../lib/config.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const VERSION = /("version"\s*:\s*")([^"]*)(")/;

// The top-level entries `publish` ships. An allowlist: a new private folder stays out until named here.
export const KEEP = new Set(['bin', 'lib', 'scripts', 'templates', 'schemas', 'contract', 'skills', 'agents', 'hooks', 'types', 'vscode',
  '.claude-plugin', 'docs', 'README.md', 'LICENSE', 'THIRD-PARTY.md', 'package.json', '.gitignore', '.gitattributes']);

const INSTALL = /((?:npx|install -g) github:klintravis\/agent-desk)(?:#[\w.-]+)?(?![\w-])/g;

const read = (root, f) => readFileSync(join(root, f), 'utf8');
// Every version file: the three fixed ones plus one folder level of plugins/*, adapters/* and addons/*.
export function manifests(root = ROOT) {
  const sub = (dir, rest) => { try { return readdirSync(join(root, dir)).map((n) => `${dir}/${n}/${rest}`); } catch { return []; } };
  return ['package.json', '.claude-plugin/plugin.json', 'vscode/package.json',
    ...sub('plugins', '.claude-plugin/plugin.json'), ...sub('adapters', 'package.json'), ...sub('addons', 'extension/package.json')]
    .filter((f) => existsSync(join(root, f))).sort();
}
export const versions = (root = ROOT) => manifests(root).map((f) => VERSION.exec(read(root, f))?.[2]);
function agreed(root) {
  const v = versions(root);
  if (new Set(v).size > 1) throw new Error(`versions disagree: ${manifests(root).map((f, i) => `${f} (${v[i]})`).join(', ')}`);
  return v[0];
}
const gt = (a, b) => { const [x, y] = [a, b].map((v) => SEMVER.exec(v).slice(1).map(Number)); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

// The text of `## <title>` up to the next `## ` heading (null if there is no such section).
// `title` matches exactly, or as `<title> - <date>`.
export function section(changelog, title) {
  const lines = changelog.split(/\r?\n/);
  const i = lines.findIndex((l) => l.trimEnd() === `## ${title}` || l.startsWith(`## ${title} - `));
  if (i < 0) return null;
  let j = lines.findIndex((l, k) => k > i && l.startsWith('## '));
  if (j < 0) j = lines.length;
  return lines.slice(i + 1, j).join('\n').trim();
}

// `merge=union` keeps both sides of a reworded entry, so a rebase leaves two lines for one change.
// A gap per section: an entry line repeated, or two entries naming the same `OpenSpec change \`x\``
// or the same todo id. Only an id right after "(" or "," counts, so "todo set T-1" or "(T-277 review)" in prose does not.
export function changelogGaps(changelog) {
  const out = [];
  let title = '', lines = new Set(), changes = new Set(), todos = new Set();
  for (const l of changelog.split(/\r?\n/)) {
    if (l.startsWith('## ')) { title = l.slice(3).trim(); lines = new Set(); changes = new Set(); todos = new Set(); continue; }
    if (!l.startsWith('- ')) continue;
    if (lines.has(l)) out.push(`${title}: duplicate entry "${l.slice(0, 60)}"`);
    lines.add(l);
    for (const t of new Set([...l.matchAll(/[(,]\s*(T-\d+)(?=[,)])/g)].map((m) => m[1]))) {
      if (todos.has(t)) out.push(`${title}: two entries name ${t}`);
      todos.add(t);
    }
    for (const c of new Set([...l.matchAll(/OpenSpec change `([^`]+)`/g)].map((m) => m[1]))) {
      if (changes.has(c)) out.push(`${title}: two entries name OpenSpec change \`${c}\``);
      changes.add(c);
    }
  }
  return out;
}

export function bump(version, root = ROOT, date = new Date().toLocaleDateString('sv')) {
  if (!SEMVER.test(version)) throw new Error(`version must be x.y.z, got ${version}`);
  const pkg = agreed(root);
  if (!gt(version, pkg)) throw new Error(`${version} is not greater than the current ${pkg}`);
  const log = read(root, 'CHANGELOG.md'), frags = fragments(root), old = section(log, 'Unreleased');
  if (!old && !frags.length) throw new Error('CHANGELOG.md has no entries under ## Unreleased and there is no changelog.d fragment');
  const lines = [old, ...frags.map((f) => f.line)].filter(Boolean).join('\n');
  const gaps = changelogGaps(`## Unreleased\n${lines}`);
  if (gaps.length) throw new Error(`CHANGELOG.md: ${gaps.join('; ')}`);
  // An addon's lockfile repeats its version; `npm ci` and the comms manifest test read it. Parsed before any write.
  const locks = manifests(root).filter((m) => m.startsWith('addons/')).map((f) => join(root, f.replace(/package\.json$/, 'package-lock.json'))).filter(existsSync).map((file) => {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    j.version = version;
    if (j.packages?.['']) j.packages[''].version = version;
    return [file, j];
  });
  // The fragments' lines follow the legacy Unreleased lines, all under the new version heading.
  const next = log.replace(/^## Unreleased(?: - [^\r\n]*)?[ \t]*\r?\n[\s\S]*?(?=^## |(?![\s\S]))/m, () => `## Unreleased\n\n## ${version} - ${date}\n\n${lines}\n\n`);
  if (next === log) throw new Error('CHANGELOG.md has no ## Unreleased heading to move');
  writeFileSync(join(root, 'CHANGELOG.md'), next);
  for (const f of manifests(root)) writeFileSync(join(root, f), read(root, f).replace(VERSION, `$1${version}$3`));
  for (const [file, j] of locks) writeFileSync(file, JSON.stringify(j, null, 2) + '\n');
  // The README's bootstrap installs name the release tag, so a new user does not get the default branch.
  writeFileSync(join(root, 'README.md'), read(root, 'README.md').replace(INSTALL, `$1#v${version}`));
  for (const f of frags) unlinkSync(join(root, f.file));
}

// The branch's changelog entries: `changelog.d/T-<n>.md`, one `- ` line each, in todo-number order. Other files are ignored.
export function fragments(root = ROOT) {
  let names;
  try { names = readdirSync(join(root, 'changelog.d')); } catch { return []; }
  return names.map((n) => [/^T-(\d+)\.md$/.exec(n)?.[1], n]).filter(([num]) => num).sort((a, b) => a[0] - b[0]).map(([, n]) => {
    const file = `changelog.d/${n}`, line = read(root, file).trimEnd();
    if (!line.startsWith('- ') || /[\r\n]/.test(line)) throw new Error(`${file} must be exactly one line starting with "- "`);
    return { file, line };
  });
}

export function notes(tag, root = ROOT) {
  const pkg = agreed(root);
  if (tag !== `v${pkg}`) throw new Error(`tag ${tag} is not v${pkg}`);
  const body = section(read(root, 'CHANGELOG.md'), pkg);
  if (body === null) throw new Error(`CHANGELOG.md has no section for ${pkg}`);
  return body;
}

// The public repo gets one commit per release: the tag's top-level entries named in KEEP, on top of
// its own main, so the private history and the private folders stay out. Never push a private branch or tag to it.
export function publish(tag, root = ROOT, remote = 'public') {
  notes(tag, root);
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  // notes read the checkout, the push ships the tag's tree: they must agree.
  try { git('diff', '--quiet', tag, '--', ...manifests(root), 'CHANGELOG.md'); } catch { throw new Error(`${tag} does not match the checked-out version files`); }
  try { git('merge-base', '--is-ancestor', tag, 'main'); } catch { throw new Error(`tag ${tag} is not on main`); }
  const head = git('ls-remote', remote, 'refs/heads/main').split(/\s/)[0];
  if (head) git('fetch', '-q', remote, 'refs/heads/main');
  // Root entries are `<mode> <type> <sha>\t<name>`; the kept subtrees are reused as they are, the tag is not touched.
  const kept = git('ls-tree', '-z', tag).split('\0').filter((e) => KEEP.has(e.slice(e.indexOf('\t') + 1)));
  const tree = execFileSync('git', ['-C', root, 'mktree', '-z'], { encoding: 'utf8', input: kept.map((e) => e + '\0').join('') }).trim();
  const commit = git('commit-tree', tree, ...(head ? ['-p', head] : []), '-m', `Release ${tag}`);
  git('push', '-q', '--atomic', remote, `${commit}:refs/heads/main`, `${commit}:refs/tags/${tag}`);
  return commit;
}

// Run only as the entry point; isMain compares real paths, so a node_modules/agent-desk junction still runs it.
if (isMain(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === 'bump' && arg) { bump(arg); console.log(`bumped to ${arg}`); }
    else if (cmd === 'notes' && arg) console.log(notes(arg));
    else if (cmd === 'publish' && arg) console.log(`published ${arg} as ${publish(arg)}`);
    else throw new Error('usage: release.mjs bump <x.y.z> | notes v<x.y.z> | publish v<x.y.z>');
  } catch (e) { console.error(`release: ${e.message}`); process.exit(1); }
}
