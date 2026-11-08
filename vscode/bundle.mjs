// Copies the kit (what the npm package ships, from git) into vscode/kit/ for the .vsix. Runs as `vscode:prepublish`.
// It copies working-tree bytes, so it refuses a tree where a shipped file differs from HEAD: what ships is what was reviewed.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export function bundleKit(to = join(here, 'kit'), root = join(here, '..')) {
  const { files } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const git = (...a) => execFileSync('git', [...a, '--', ...files, 'package.json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const dirty = git('status', '--porcelain', '--untracked-files=no').trim();
  if (dirty) throw new Error(`refusing to bundle a kit that differs from HEAD; commit or stash first:\n${dirty}`);
  const tracked = git('ls-files', '-z').split('\0').filter(Boolean);
  rmSync(to, { recursive: true, force: true });
  for (const f of ['package.json', ...tracked.filter((f) => !/^hooks\/[^/]+\.test\.tsx?$/.test(f))]) {
    mkdirSync(dirname(join(to, f)), { recursive: true });
    cpSync(join(root, f), join(to, f));
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) bundleKit();
