#!/usr/bin/env node
// Evidence for the `untangle` skill: where a repo's structure fights its changes. No model, no dependencies, prints JSON.
// `node scripts/untangle.mjs [--json] [--days 90] [--top 15] [--min-co 3] [--max-commit-files 30] [<repo>]`
import { readFileSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve, dirname, posix } from 'node:path';
import { isMain } from '../lib/config.mjs';

const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST = /(?:^|\/)tests?\/|\.test\.|\.spec\./;
const SPECIAL = {
  emptyCatch: /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g,
  retryOrSleep: /\b(?:sleep|retry|retries|setTimeout)\b/gi,
  skippedTest: /\b(?:test|it|describe)\.(?:skip|todo)\(|\b(?:xit|xdescribe)\(/g,
  literalIf: /\bif\s*\([^)\n]*===?\s*(['"])[^'"\n]*\1/g,
};
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])(\.{1,2}\/[^'"\n]*)\1/g;

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
const top = (n, rows) => rows.slice(0, n);

export function analyze(root, { days = 90, top: n = 15, minCo = 3, maxCommitFiles = 30 } = {}) {
  const files = git(root, 'ls-files').split('\n').filter((f) => CODE.test(f) && existsSync(join(root, f)));
  const set = new Set(files);
  const text = new Map(files.map((f) => [f, readFileSync(join(root, f), 'utf8')]));
  const lines = (f) => text.get(f).split('\n').length;

  // Churn: commits per file in the window, and the file set of each commit.
  const commits = [], churn = new Map();
  for (const block of git(root, 'log', `--since=${days}.days`, '--name-only', '--pretty=format:%x00').split('\0').slice(1)) {
    const fs = block.split('\n').filter((f) => set.has(f));
    commits.push(fs.filter((f) => !TEST.test(f))); // a source and its test change together by design
    for (const f of fs) churn.set(f, (churn.get(f) || 0) + 1);
  }
  const hotspots = [...churn].map(([file, c]) => ({ file, commits: c, lines: lines(file), score: c * lines(file) })).sort((a, b) => b.score - a.score);

  // Co-change: pairs in different top folders that change in the same commit (bulk commits say nothing).
  const dir = (f) => (f.includes('/') ? f.split('/')[0] : '.');
  const pairs = new Map();
  for (const fs of commits) {
    if (fs.length < 2 || fs.length > maxCommitFiles) continue;
    for (let i = 0; i < fs.length; i++) for (let j = i + 1; j < fs.length; j++) {
      if (dir(fs[i]) === dir(fs[j])) continue;
      const k = [fs[i], fs[j]].sort().join('\0');
      pairs.set(k, (pairs.get(k) || 0) + 1);
    }
  }
  const coupling = [...pairs].filter(([, c]) => c >= minCo).map(([k, c]) => {
    const [a, b] = k.split('\0');
    return { a, b, together: c, confidence: +(c / Math.min(churn.get(a), churn.get(b))).toFixed(2) };
  }).sort((x, y) => y.together - x.together || y.confidence - x.confidence);

  // Import cycles: strongly connected groups of the relative import graph (Tarjan).
  const resolveSpec = (from, spec) => {
    const base = posix.normalize(posix.join(posix.dirname(from), spec));
    const bare = base.replace(/\.[cm]?js$/, '');
    return [base, ...['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.mts'].flatMap((e) => [base + e, bare + e, `${base}/index${e}`])].find((c) => set.has(c));
  };
  const edges = new Map(files.map((f) => [f, [...new Set([...text.get(f).matchAll(IMPORT)].map((m) => resolveSpec(f, m[2])).filter((t) => t && t !== f))]]));
  const cycles = [], idx = new Map(), low = new Map(), stack = [], on = new Set();
  const visit = (v) => {
    idx.set(v, idx.size); low.set(v, idx.get(v)); stack.push(v); on.add(v);
    for (const w of edges.get(v)) {
      if (!idx.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); } else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) {
      const scc = [];
      for (let w; w !== v;) { w = stack.pop(); on.delete(w); scc.push(w); }
      if (scc.length > 1) cycles.push(scc.sort());
    }
  };
  for (const f of files) if (!idx.has(f)) visit(f);
  cycles.sort((a, b) => b.length - a.length);

  const specialCases = {};
  for (const [name, re] of Object.entries(SPECIAL)) {
    const rows = files.map((file) => ({ file, count: (text.get(file).match(re) || []).length })).filter((r) => r.count).sort((a, b) => b.count - a.count);
    specialCases[name] = { total: rows.reduce((s, r) => s + r.count, 0), files: top(n, rows) };
  }
  return { root, days, files: files.length, commits: commits.length, hotspots: top(n, hotspots), coupling: top(n, coupling), cycles: top(n, cycles), specialCases };
}

if (isMain(import.meta.url)) {
  const num = { days: 90, top: 15, 'min-co': 3, 'max-commit-files': 30 }, argv = process.argv.slice(2), rest = [];
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(.+)$/.exec(argv[i]);
    if (!m || m[1] === 'json') { if (!m) rest.push(argv[i]); continue; } // --json: the only output is JSON
    const v = Number(argv[++i]);
    if (!(m[1] in num) || !(v > 0)) { console.error(`untangle: bad flag ${argv[i - 1]} ${argv[i] ?? ''}`); process.exit(1); }
    num[m[1]] = v;
  }
  const root = resolve(rest[0] || '.');
  if (!existsSync(root) || !statSync(root).isDirectory() || !existsSync(join(root, '.git'))) { console.error(`untangle: ${root} is not a git checkout`); process.exit(1); }
  console.log(JSON.stringify(analyze(root, { days: num.days, top: num.top, minCo: num['min-co'], maxCommitFiles: num['max-commit-files'] }), null, 2));
}
