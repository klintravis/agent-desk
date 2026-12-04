#!/usr/bin/env node
// Release helper: `bump [<version>]` (no version: the next major), `bump-merge` (the next minor, run after each merge),
// `notes <tag>` and `publish <tag>`. No dependencies.
import { readFileSync, writeFileSync, readdirSync, unlinkSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { join, relative, resolve, basename } from 'node:path';
import { isMain, KIT as ROOT } from '../lib/config.mjs';
import { hasSecret, secretMatches } from '../hooks/secretpatterns.mjs';
import { kitFiles } from '../vscode/bundle.mjs';

const RELEASE_REPO = 'klintravis/agent-desk';
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const VERSION = /("version"\s*:\s*")([^"]*)(")/;

// The top-level entries `publish` ships. An allowlist: a new private folder stays out until named here.
export const KEEP = new Set(['bin', 'lib', 'scripts', 'templates', 'schemas', 'contract', 'skills', 'agents', 'hooks', 'types', 'vscode',
  '.claude-plugin', 'docs', 'README.md', 'LICENSE', 'THIRD-PARTY.md', 'SECURITY.md', 'package.json', '.gitignore', '.gitattributes']);

const INSTALL = /((?:(?:npx|install -g) github:|marketplace add )klintravis\/agent-desk)(?:#[\w.-]+)?(?![\w-])/g;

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
  const writeVersion = versionWriter(root, version);
  // The fragments' lines follow the legacy Unreleased lines, all under the new version heading.
  const next = log.replace(/^## Unreleased(?: - [^\r\n]*)?[ \t]*\r?\n[\s\S]*?(?=^## |(?![\s\S]))/m, () => `## Unreleased\n\n## ${version} - ${date}\n\n${lines}\n\n`);
  if (next === log) throw new Error('CHANGELOG.md has no ## Unreleased heading to move');
  writeFileSync(join(root, 'CHANGELOG.md'), next);
  writeVersion();
  // The README's bootstrap installs name the release tag, so a new user does not get the default branch.
  writeFileSync(join(root, 'README.md'), read(root, 'README.md').replace(INSTALL, `$1#v${version}`));
  for (const f of frags) unlinkSync(join(root, f.file));
}

// Parses every addon lock now and returns the writes of `version` into each manifest and lock, so a corrupt lock throws before any write.
// An addon's lockfile repeats its version; `npm ci` and the comms manifest test read it.
function versionWriter(root, version) {
  const locks = manifests(root).filter((m) => m.startsWith('addons/')).map((f) => join(root, f.replace(/package\.json$/, 'package-lock.json'))).filter(existsSync).map((file) => {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    j.version = version;
    if (j.packages?.['']) j.packages[''].version = version;
    return [file, j];
  });
  return () => {
    for (const f of manifests(root)) writeFileSync(join(root, f), read(root, f).replace(VERSION, `$1${version}$3`));
    for (const [file, j] of locks) writeFileSync(file, JSON.stringify(j, null, 2) + '\n');
  };
}

// The version between releases: minor plus one, patch 0, in the manifests and locks only. '' while nothing is unreleased,
// so the commit right after a `bump` (the one a release is tagged on) keeps the release version.
export function bumpMerge(root = ROOT) {
  const m = SEMVER.exec(agreed(root));
  if (!m) throw new Error(`version must be x.y.z, got ${versions(root)[0]}`);
  if (!section(read(root, 'CHANGELOG.md'), 'Unreleased') && !fragments(root).length) return '';
  const version = `${m[1]}.${Number(m[2]) + 1}.0`;
  versionWriter(root, version)();
  return version;
}

// `bump` with no version: one major above the newest v<x.y.z> tag reachable from main.
export function nextMajor(root = ROOT) {
  let tags = '';
  try { tags = gitIn(root, 'tag', '--merged', 'main', '--list', 'v*', '--sort=-v:refname'); } catch { /* no main: same answer as no tag */ }
  const m = tags.split('\n').map((t) => SEMVER.exec(t.trim().slice(1))).find(Boolean); // every listed name starts with v
  if (!m) throw new Error('no v<x.y.z> tag on main: pass the version');
  return `${Number(m[1]) + 1}.0.0`;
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

const gitIn = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const mktree = (dir, entries) => execFileSync('git', ['-C', dir, 'mktree', '-z'], { encoding: 'utf8', input: entries.map((e) => e + '\0').join('') }).trim();
// One tree from `<mode> <type> <sha>\t<path>` entries: a path with folders becomes nested trees.
function nest(dir, entries) {
  const top = [], sub = new Map();
  for (const e of entries) {
    const tab = e.indexOf('\t'), path = e.slice(tab + 1), slash = path.indexOf('/');
    if (slash < 0) { top.push(e); continue; }
    const name = path.slice(0, slash);
    sub.set(name, [...(sub.get(name) ?? []), e.slice(0, tab + 1) + path.slice(slash + 1)]);
  }
  return mktree(dir, [...top, ...[...sub].map(([name, es]) => `040000 tree ${nest(dir, es)}\t${name}`)]);
}

// The tree `publish` pushes: the ref's top-level entries named in KEEP, plus the add-on files the ref's package.json `files`
// lists under addons/ (each one a file: a folder there would ship the add-on's tests and server). Root entries are
// `<mode> <type> <sha>\t<name>`; the kept subtrees are reused as they are, the ref is not touched.
export function publishTree(dir, ref) {
  const kept = gitIn(dir, 'ls-tree', '-z', ref).split('\0').filter((e) => KEEP.has(e.slice(e.indexOf('\t') + 1)));
  const { files = [] } = JSON.parse(gitIn(dir, 'show', `${ref}:package.json`));
  const addons = [...new Set(files.filter((f) => f.startsWith('addons/')))];
  const found = addons.length ? gitIn(dir, 'ls-tree', '-z', ref, '--', ...addons).split('\0').filter(Boolean) : [];
  const blobs = new Set(found.filter((e) => e.split(' ')[1] === 'blob').map((e) => e.slice(e.indexOf('\t') + 1)));
  const bad = addons.filter((f) => !blobs.has(f));
  if (bad.length) throw new Error(`package.json files must name each add-on file, not a folder or a missing path: ${bad.join(', ')}`);
  return nest(dir, [...kept, ...found]);
}

// These two are the secret check's own code and fixtures: they hold secret-shaped text on purpose. They are scanned, and
// a file passes only while every string the check flags in the whole file, sorted and joined by newlines, hashes to the
// sha256 (hex) pinned here; any change to a flagged string, or a new one, is a hit. A test pins the hashes to today's files.
export const SCAN_ALLOW = {
  'hooks/secretpatterns.mjs': 'ed328c8ce5fd86c1f70a126823ba73de7c456bb35184f7ca7113540dc5289450',
  'hooks/redact.test.ts': '3ec7a06d170d73dce8c45dc045e2515b6dec46b659945a4778d5acc053a4dfdb',
};

const BOMS = [[[0xff, 0xfe], 'utf-16le'], [[0xfe, 0xff], 'utf-16be']];
// Text of a blob, or null for binary: a NUL in the first 8000 bytes, unless a UTF-16 BOM says it is text.
function textOf(blob) {
  const enc = BOMS.find(([b]) => blob[0] === b[0] && blob[1] === b[1])?.[1];
  if (enc) return new TextDecoder(enc).decode(blob.subarray(2));
  return blob.subarray(0, 8000).includes(0) ? null : blob.toString('utf8');
}

// The files of `tree` (regular, text, and named by `only` when given) that the secret check flags; an allowed file only when
// its flagged strings differ from the pin. Blobs come through one `git cat-file --batch`.
export function secretFiles(dir, tree, only = () => true) {
  const files = gitIn(dir, 'ls-tree', '-r', '-z', tree).split('\0').filter(Boolean).map((e) => {
    const tab = e.indexOf('\t'), [mode, , sha] = e.slice(0, tab).split(' ');
    return { mode, sha, name: e.slice(tab + 1) };
  }).filter((f) => (f.mode === '100644' || f.mode === '100755') && only(f.name));
  const blobs = execFileSync('git', ['-C', dir, 'cat-file', '--batch'], { input: files.map((f) => f.sha + '\n').join(''), maxBuffer: 1 << 30 });
  const hits = [];
  let pos = 0;
  for (const f of files) {
    const nl = blobs.indexOf(10, pos), header = blobs.toString('latin1', pos, nl), [, type, len] = header.split(' '), size = Number(len);
    if (nl < 0 || type !== 'blob' || !Number.isFinite(size)) throw new Error(`unexpected cat-file header for ${f.name}`);
    const blob = blobs.subarray(nl + 1, nl + 1 + size);
    pos = nl + size + 2;
    const text = textOf(blob), pin = SCAN_ALLOW[f.name];
    if (text === null) continue;
    if (pin === undefined ? hasSecret(text) : createHash('sha256').update(secretMatches(text).sort().join('\n')).digest('hex') !== pin) hits.push(f.name);
  }
  return hits;
}

// The public repo gets one commit per release: the tag's publishTree, on top of
// its own main, so the private history and the private folders stay out. Never push a private branch or tag to it.
// `gh(args)` (returns stdout), `pack(vscodeDir, outFile)` and `checkNames` (the path of the private-names script) are injected so a test never reaches the real gh, npx or name list; the real ones are wired in the isMain block.
// Every refusal (names, secrets, an existing release asset) comes before `pack` and before the push. The vsix is built from the tag's tree in a temp worktree; the GitHub release follows the push, or a re-run of it.
export function publish(tag, root = ROOT, remote = 'public', { gh, pack, checkNames } = {}) {
  if (!gh || !pack || !checkNames) throw new Error('publish needs the gh and pack runners and checkNames');
  const body = notes(tag, root);
  const git = (...a) => gitIn(root, ...a);
  // notes read the checkout, the push ships the tag's tree: they must agree.
  // The tag is resolved once: every later step reads this commit, so a tag moved mid-run cannot split the checks from the push.
  let at;
  try { at = git('rev-parse', '--verify', `${tag}^{commit}`); } catch { throw new Error(`no tag ${tag}`); }
  // vscode/bundle.mjs too: the vsix kit scan below lists files with the checkout's kitFiles, the vsix build with the tag's.
  try { git('diff', '--quiet', at, '--', ...manifests(root), 'CHANGELOG.md', 'vscode/bundle.mjs'); } catch { throw new Error(`${tag} does not match the checked-out version files or vscode/bundle.mjs`); }
  try { git('merge-base', '--is-ancestor', at, 'main'); } catch { throw new Error(`tag ${tag} is not on main`); }
  const tree = publishTree(root, at);
  // A tag already public with this tree is a re-run (the release step failed last time); another tree is refused.
  // Read FETCH_HEAD at once: the main fetch below overwrites it. --no-tags keeps the private tag of the same name.
  const published = git('ls-remote', remote, `refs/tags/${tag}`).split(/\s/)[0];
  if (published) {
    git('fetch', '-q', '--no-tags', remote, `refs/tags/${tag}`);
    if (git('rev-parse', 'FETCH_HEAD^{tree}') !== tree) throw new Error(`${tag} is already on ${remote} with a different tree`);
  }
  const tmp = mkdtempSync(join(tmpdir(), 'release-'));
  const vsix = join(tmp, `agent-desk-${tag}.vsix`);
  try {
    git('worktree', 'add', '-q', '--detach', join(tmp, 'src'), at);
    let names;
    try { names = execFileSync(process.execPath, [checkNames], { cwd: join(tmp, 'src'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) {
      throw new Error(`check-names refused ${tag}: ${String(e.stdout || e.stderr || e.message).trim()}`);
    }
    if (names.trim() !== 'check-names: no hits') throw new Error(`check-names did not report "check-names: no hits" (skipped or unclear): ${names.trim()}`);
    const leaks = secretFiles(root, tree);
    if (leaks.length) throw new Error(`the published files hold a secret: ${leaks.join(', ')}`);
    // The vsix carries the kit bundleKit copies from the tag, which `files` picks, not KEEP: scan exactly those paths too.
    const kit = new Set(kitFiles(join(tmp, 'src')));
    const kitLeaks = secretFiles(root, at, (name) => kit.has(name));
    if (kitLeaks.length) throw new Error(`the vsix kit holds a secret: ${kitLeaks.join(', ')}`);
    if (hasSecret(body)) throw new Error(`the release notes for ${tag} hold a secret`);
    // Read-only, so it runs before pack and the push: a refused run leaves the public repo untouched.
    const repo = ['--repo', RELEASE_REPO], assetName = basename(vsix);
    let view = null;
    try { view = gh(['release', 'view', tag, ...repo, '--json', 'assets']); } catch (e) {
      // Only gh's "release not found" means no release yet; an auth or network failure must not look like one.
      if (!/release not found/i.test(`${e.stderr ?? ''}${e.message}`)) throw new Error(`gh release view ${tag} failed: ${String(e.stderr || e.message).trim()}`);
    }
    if (view !== null) {
      const have = JSON.parse(view).assets.map((a) => a.name);
      const clash = [assetName, 'SHA256SUMS'].find((n) => have.includes(n));
      if (clash) throw new Error(`release ${tag} already has ${clash}; delete it by hand (gh release delete-asset) to replace it`);
    }
    pack(join(tmp, 'src', 'vscode'), vsix);
    const sums = join(tmp, 'SHA256SUMS');
    writeFileSync(sums, `${createHash('sha256').update(readFileSync(vsix)).digest('hex')}  ${assetName}\n`);
    let commit = published;
    if (!published) {
      const head = git('ls-remote', remote, 'refs/heads/main').split(/\s/)[0];
      if (head) git('fetch', '-q', remote, 'refs/heads/main');
      commit = git('commit-tree', tree, ...(head ? ['-p', head] : []), '-m', `Release ${tag}`);
      git('push', '-q', '--atomic', remote, `${commit}:refs/heads/main`, `${commit}:refs/tags/${tag}`);
    }
    if (view !== null) gh(['release', 'upload', tag, vsix, sums, ...repo]);
    else {
      writeFileSync(join(tmp, 'notes.md'), body);
      gh(['release', 'create', tag, vsix, sums, ...repo, '--verify-tag', '--title', tag, '--notes-file', join(tmp, 'notes.md')]);
    }
    return commit;
  } finally {
    try { git('worktree', 'remove', '--force', join(tmp, 'src')); } catch { /* never added */ }
    // A held file (Windows) must not turn a finished publish into a failure, nor hide the real error of a failed one.
    try { rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch (e) { console.warn(`release: could not remove ${tmp}: ${e.message}`); }
  }
}

// The private-names script publish runs: the one AGENT_DESK_CHECK_NAMES names, else this kit's own.
export const namesScript = (env = process.env) => env.AGENT_DESK_CHECK_NAMES ? resolve(env.AGENT_DESK_CHECK_NAMES) : join(ROOT, 'scripts/check-names.mjs');

// Run only as the entry point; isMain compares real paths, so a node_modules/agent-desk junction still runs it.
if (isMain(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === 'bump') { const v = arg ?? nextMajor(); bump(v); console.log(`bumped to ${v}`); }
    else if (cmd === 'bump-merge' && !arg) { const v = bumpMerge(); console.log(v ? `version ${v}` : `version stays ${versions()[0]}: nothing is unreleased`); }
    else if (cmd === 'notes' && arg) console.log(notes(arg));
    else if (cmd === 'publish' && arg) {
      const checkNames = namesScript();
      // stdout is returned (publish reads `release view`); stderr is piped so a failure's text is in publish's error.
      const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'] });
      // One command string with a shell: Windows cannot spawn npx.cmd directly (as in scripts/test.mjs). The -o path is relative with forward slashes, so nothing needs quoting.
      const pack = (cwd, out) => {
        const r = spawnSync(`npx --yes @vscode/vsce@4.1.0 package --no-dependencies -o ${relative(cwd, out).replaceAll('\\', '/')}`, { shell: true, cwd, stdio: 'inherit' });
        if (r.status !== 0) throw new Error('vsce package failed');
      };
      console.log(`published ${arg} as ${publish(arg, ROOT, 'public', { gh, pack, checkNames })}; release: https://github.com/${RELEASE_REPO}/releases/tag/${arg}`);
    }
    else throw new Error('usage: release.mjs bump [<x.y.z>] | bump-merge | notes v<x.y.z> | publish v<x.y.z>');
  } catch (e) { console.error(`release: ${e.message}`); process.exit(1); }
}
