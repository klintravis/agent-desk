// `desk wt drift <slug>`: the lines of the tracked docs at HEAD that still hold a value the branch's diff removed.
// Candidates for a person to judge, not a gate: nothing here changes an exit code but its own.
import { spawnSync } from 'node:child_process';
import { baseRef } from './config.mjs';
import { gitIn } from '../bin/desk.mjs';
import { addedLines, TEST_FILE } from './lenses.mjs';
import { removedLines } from './guard.mjs';

const DOCS = ['openspec/specs', 'docs', 'agents', 'skills', 'README.md'];
const CAP = 5;
const NUMBER = /\d+(?:\.\d+)*/g;
const QUOTED = /'([^'\n]+)'|"([^"\n]+)"|`([^`\n]+)`/g;
// The keyword with one word on each side that exists on its line; the bare keyword is never a token.
const PHRASE = /(?:(\w+)[ \t]+)?\b(never|always|only|skips)\b(?:[ \t]+(\w+))?/g;
// Files the search skips keep old values on purpose, so their added lines cancel nothing.
const SKIPPED = /^(openspec\/changes\/|changelog\.d\/|CHANGELOG\.md$)/;

// All tokens of a text: numbers of 2+ characters, quoted strings of 3+ characters (inner text), short phrases around never|always|only|skips.
function tokens(text) {
  const out = new Set();
  for (const [n] of text.matchAll(NUMBER)) if (n.length >= 2) out.add(n);
  for (const m of text.matchAll(QUOTED)) { const s = m[1] ?? m[2] ?? m[3]; if (s.length >= 3 && /\w/.test(s)) out.add(s); }
  for (const m of text.matchAll(PHRASE)) {
    const phrase = [m[1], m[2], m[3]].filter(Boolean).join(' ');
    if (phrase !== m[2]) out.add(phrase);
  }
  return out;
}

// patch: a `git diff -U0` text. The tokens in a removed line and in no added line; removed lines of test files are noise.
export function driftTokens(patch) {
  const gone = [...removedLines(patch).lines].filter(([f]) => !TEST_FILE.test(f)).map(([, t]) => t).join('\n');
  const kept = tokens([...addedLines(patch)].filter(([f]) => !SKIPPED.test(f)).map(([, t]) => t).join('\n'));
  return [...tokens(gone)].filter((t) => !kept.has(t));
}

// Greps HEAD for the tokens, prints them with their hits, returns the number of hits.
export function drift(dir, repo) {
  const patch = gitIn(dir, '-c', 'core.quotePath=false', 'diff', '--src-prefix=a/', '--dst-prefix=b/', '-U0', '--no-color', '--no-ext-diff', '--merge-base', baseRef(repo), 'HEAD');
  let total = 0;
  for (const t of driftTokens(patch)) {
    const r = spawnSync('git', ['-C', dir, 'grep', '-n', '-F', '-w', '-e', t, 'HEAD', '--', ...DOCS], { encoding: 'utf8' });
    if (r.status > 1 || r.error) throw new Error(`git grep failed: ${r.stderr || r.error}`);
    const hits = r.stdout.split('\n').filter(Boolean).map((l) => l.replace(/^HEAD:([^:]*):(\d+):/, '$1:$2: '));
    if (!hits.length) continue;
    total += hits.length;
    console.log([t, ...hits.slice(0, CAP), ...(hits.length > CAP ? [`  +${hits.length - CAP} more`] : [])].join('\n'));
  }
  return total;
}
