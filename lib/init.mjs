// `desk init [--repo <id>=<path> ...] [--worktrees <dir>] [--harness claude,copilot]`: makes the
// current folder a desk. A path with `.git` becomes a git repo, any other folder a
// `kind: "folder"` entry. Writes desk.config.json, AGENTS.md (+ CLAUDE.md importing it),
// agent-rules.md, empty todo.jsonl/board.jsonl/decisions.jsonl, .gitignore, the .code-workspace and
// package.json pinning the kit (git repos get install/build/check guessed from their root manifest), then `npm install` (--no-install skips it).
// Never overwrites: an existing file is kept and reported. Run `desk sync` next.
import { existsSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import { HARNESSES, KIT, kitVersion, SLUG, deskKit, psq, parseJson, checkDeskServices, config } from './config.mjs';

const tryGit = (dir, ...a) => { try { return execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
// owner/name from a GitHub remote URL (https or ssh), else ''.
export const ghName = (url) => /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url)?.[1] ?? '';

const PROFILES = ['developer', 'research'], ADDONS = ['comms'];
const NPM_NO_TEST = 'echo "Error: no test specified" && exit 1';
const LOCKS = [['package-lock.json', 'npm ci'], ['pnpm-lock.yaml', 'pnpm install --frozen-lockfile'], ['yarn.lock', 'yarn install --frozen-lockfile'], ['bun.lock', 'bun install'], ['bun.lockb', 'bun install']];
const cmds = (install, build, check) => ({ install, build, check });

// install/build/check guessed from the first manifest at the repo root; files are only read, nothing runs.
function detectCommands(abs) {
  const has = (f) => existsSync(join(abs, f));
  const text = (f) => readFileSync(join(abs, f), 'utf8');
  const rootFiles = readdirSync(abs).map((f) => f.toLowerCase());
  const gw = !has('gradlew') ? 'gradle' : process.platform === 'win32' ? 'gradlew' : './gradlew'; // cmd.exe rejects ./
  const makefile = ['Makefile', 'makefile', 'GNUmakefile'].find(has); // exact case: Linux filesystems are case-sensitive
  const target = (t) => new RegExp(`^${t}\\s*:(?!=|:=)`, 'm').test(text(makefile));
  const table = [ // ordered, first match decides all three
    ['package.json', () => {
      let pkg;
      try { pkg = parseJson(text('package.json')); } catch { /* malformed: left empty */ }
      if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return cmds('', '', '');
      const scripts = pkg.scripts ?? {};
      return cmds(LOCKS.find(([f]) => has(f))?.[1] ?? 'npm install', scripts.build ? 'npm run build' : '', scripts.test && scripts.test !== NPM_NO_TEST ? 'npm test' : '');
    }],
    ['pyproject.toml', () => cmds('', '', 'pytest')],
    ['go.mod', () => cmds('go mod download', 'go build ./...', 'go test ./...')],
    ['Cargo.toml', () => cmds('cargo fetch', 'cargo build', 'cargo test')],
    [() => rootFiles.some((f) => f.endsWith('.sln') || f.endsWith('.csproj')), () => cmds('dotnet restore', 'dotnet build', 'dotnet test')],
    [() => has('build.gradle') || has('build.gradle.kts'), () => cmds('', `${gw} build`, `${gw} test`)],
    [() => makefile, () => cmds('', target('build') ? 'make build' : '', target('test') ? 'make test' : '')],
  ];
  const hit = table.find(([m]) => (typeof m === 'string' ? has(m) : m()));
  return hit ? hit[1]() : cmds('', '', '');
}

function repoEntry(home, id, path) {
  if (!SLUG.test(id)) throw new Error(`repo id "${id}" must be lowercase letters, digits and dashes`);
  const abs = resolve(home, path);
  if (!existsSync(abs)) throw new Error(`${abs} does not exist`);
  const rel = relative(home, abs), p = rel === '' ? '.' : !isAbsolute(rel) ? rel.replace(/\\/g, '/') : abs.replace(/\\/g, '/');
  if (!existsSync(join(abs, '.git'))) return { id, kind: 'folder', path: p }; // not a checkout: a plain folder
  const head = tryGit(abs, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD').replace(/^origin\//, '')
    || tryGit(abs, 'branch', '--show-current'); // no origin: the local branch checked out
  return { id, kind: 'git', path: p, gh: ghName(tryGit(abs, 'remote', 'get-url', 'origin')), defaultBranch: head || 'main',
    worktreePrefix: `${id}-`, branchPrefix: 'agent/', ...detectCommands(abs) };
}

function init(argv = []) {
  const home = resolve(process.cwd()); // never DESK_HOME: init makes a new desk, and DESK_HOME may name another
  const repos = [], harnesses = [];
  const addons = [];
  let worktreesDir = '../worktrees', profile = 'developer', commsRoot, commsUrl, commsChannel;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--repo') {
      const [id, ...p] = (argv[++i] ?? '').split('=');
      if (repos.some((r) => r.id === id)) throw new Error(`repo id "${id}" given twice`);
      repos.push(repoEntry(home, id, p.join('=') || '.'));
    }
    else if (argv[i] === '--worktrees') worktreesDir = argv[++i];
    else if (argv[i] === '--harness') { if (!argv[++i]) throw new Error('--harness needs a value, e.g. --harness claude,copilot'); for (const h of argv[i].split(',')) { if (!HARNESSES.includes(h)) throw new Error(`--harness "${h}" must be one of ${HARNESSES.join(', ')}`); harnesses.push(h); } }
    else if (argv[i] === '--profile') { profile = argv[++i]; if (!profile) throw new Error('--profile needs a value, e.g. --profile research'); if (!PROFILES.includes(profile)) throw new Error(`--profile "${profile}" must be one of ${PROFILES.join(', ')}`); }
    else if (argv[i] === '--with') { if (!argv[++i]) throw new Error('--with needs a value, e.g. --with comms'); for (const a of argv[i].split(',')) { if (!ADDONS.includes(a)) throw new Error(`--with "${a}" must be one of ${ADDONS.join(', ')}`); if (!addons.includes(a)) addons.push(a); } }
    else if (argv[i] === '--comms-root' || argv[i] === '--comms-url' || argv[i] === '--comms-channel') {
      const v = argv[i + 1];
      if (!v || v.startsWith('--')) throw new Error(`${argv[i]} needs a value`);
      const flag = argv[i++];
      if (flag === '--comms-root') commsRoot = v; else if (flag === '--comms-url') commsUrl = v; else commsChannel = v;
    }
    else throw new Error(`unknown argument ${argv[i]}; usage: desk init [--repo <id>=<path> ...] [--worktrees <dir>] [--harness claude,copilot] [--profile developer|research] [--with comms] [--comms-root <path> | --comms-url <url> --comms-channel <name>] [--no-install]`);
  }
  if ((commsRoot !== undefined || commsUrl !== undefined) && !addons.includes('comms')) throw new Error('--comms-root and --comms-url need --with comms');
  if (commsRoot !== undefined && commsUrl !== undefined) throw new Error('give --comms-root or --comms-url, not both');
  if (commsUrl !== undefined && commsChannel === undefined) throw new Error('--comms-url needs --comms-channel <name>');
  if (commsChannel !== undefined && commsUrl === undefined) throw new Error('--comms-channel goes with --comms-url');
  const services = addons.includes('comms') ? { comms: commsUrl ? { backend: 'http', url: commsUrl, channel: commsChannel } :{ backend: 'folder', root: commsRoot ?? '../comms' } } : {};
  const cfg = { kitVersion: kitVersion(), worktreesDir, scratchDir: 'scratch', repos,
    harnesses: harnesses.length ? harnesses : ['claude', 'copilot'],
    profile, addons, services,
    permissions: { deny: [], additionalDirectories: [] } };
  checkDeskServices(cfg, home); // refuse a bad service value before anything is written
  const tpl = (f) => readFileSync(join(KIT, 'templates', f), 'utf8');
  const files = {
    'desk.config.json': JSON.stringify(cfg, null, 2) + '\n',
    'AGENTS.md': tpl('AGENTS.md'),
    'CLAUDE.md': '@AGENTS.md\n', // Claude Code imports the one instructions file
    'agent-rules.md': tpl('agent-rules.md'),
    'todo.jsonl': '', 'board.jsonl': '', 'decisions.jsonl': '',
    '.gitignore': 'board.jsonl\nfindings.jsonl\nfilter-savings.jsonl\ntodo.jsonl.lock\ntickets.jsonl.lock\nscratch/\nstreams/\n.vscode/\n.claude/settings.local.json\n.claude/settings.local.json.*.tmp\n.claude/synced-permissions.json\n.mcp.json\nnode_modules/\n*.log\n/desk\n.desk/\n',
  };
  for (const [f, text] of Object.entries(files)) {
    const p = join(home, f);
    if (existsSync(p)) {
      console.log(`kept  ${p}`);
      if (f === '.gitignore') { // kept as is, but `git add .` would commit what the desk's own file ignores
        const have = new Set(readFileSync(p, 'utf8').split(/\r?\n/).map((l) => l.trim()));
        const lack = text.split('\n').filter((l) => l && !have.has(l));
        if (lack.length) console.log(`warn  ${p} lacks ${lack.join(', ')}: add them, or \`git add .\` can commit those files`);
      }
      continue;
    }
    writeFileSync(p, text);
    console.log(`wrote ${p}`);
  }
  pinKit(home);
  process.env.DESK_HOME = home; // the rest of this run reads the desk just written
  return home;
}

// The release tag this kit is at: the newest `## x.y.z - ` heading of CHANGELOG.md, since bump-merge moves the manifests past it
// and no tag exists for that version. A published kit has no CHANGELOG.md and its manifests hold the tag's version.
export function kitTag(dir = KIT) {
  const log = join(dir, 'CHANGELOG.md');
  return (existsSync(log) && /^## (\d+\.\d+\.\d+) - /m.exec(readFileSync(log, 'utf8'))?.[1]) || kitVersion(dir);
}

// The desk pins its kit like husky or commitlint: a devDependency on the release tag, so every
// generated hook calls <desk>/node_modules/agent-desk and an upgrade is one tag bump.
const KIT_SPEC = `github:klintravis/agent-desk#v${kitTag()}`;
function pinKit(home) {
  const p = join(home, 'package.json');
  const pkg = existsSync(p) ? parseJson(readFileSync(p, 'utf8')) : { name: basename(home).toLowerCase().replace(/[^a-z0-9-]/g, '-'), private: true };
  if (pkg.devDependencies?.['agent-desk']) return console.log(`kept  ${p} (agent-desk ${pkg.devDependencies['agent-desk']})`);
  pkg.devDependencies = { ...pkg.devDependencies, 'agent-desk': KIT_SPEC };
  writeFileSync(p, JSON.stringify(pkg, null, 2) + '\n');
  console.log(`wrote ${p} (agent-desk ${KIT_SPEC})`);
}

function npmInstall(home) {
  // shell on Windows: npm is a .cmd shim there.
  const r = spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: home, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) console.log(`warn npm install failed in ${home}: hooks use this kit (${KIT}) until it succeeds; run \`npm install\`, then \`./desk sync\``);
}

export async function initCmd(argv) {
  const install = !argv.includes('--no-install');
  const home = init(argv.filter((a) => a !== '--no-install'));
  if (install) npmInstall(home);
  const s = await import('./sync.mjs');
  s.workspace();
  for (const f of s.writeShim(home)) console.log(`wrote ${f} (the desk command: not on PATH, call it by path)`);
  let synced = false;
  if (Object.keys(config().services ?? {}).length) {
    try {
      await s.sync([]);
      synced = !process.exitCode;
    } catch (e) {
      console.log(`warn desk sync did not run in ${home}: ${e.message}; run \`./desk sync\``);
    }
    const spec = parseJson(readFileSync(join(home, 'package.json'), 'utf8')).devDependencies['agent-desk'];
    console.log(`kit     agent-desk ${spec} (${kitVersion(deskKit(home))}, ${deskKit(home)})`);
  } else for (const l of [...s.commsHints(config()), ...s.checksHints(config())]) console.log(l);
  const mjs = join(deskKit(home), 'bin', 'desk.mjs');
  const then = synced ? '' : `, then \`./desk sync\` (PowerShell: \`$env:DESK_HOME = ${psq(home)}; node ${psq(mjs)} sync\`; cmd: \`set "DESK_HOME=${home}" && node "${mjs}" sync\`)`;
  console.log(`\nDesk ready in ${home}. Next: review/fill install/build/check per repo in desk.config.json${then}.`);
}
