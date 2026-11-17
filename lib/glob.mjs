// Glob match: `**/` is zero or more directories, `**` anything, `*` and `?` stay in a segment, all else literal.
// Walks a set of path positions per token (O(glob x path)): a RegExp backtracks catastrophically on hostile globs.
// No imports: config.mjs uses it, and lenses.mjs (which imports config.mjs) re-exports it.
// shortcut: no {a,b}, [abc] or !, add them when a repo needs them.
export function globMatch(glob, path) {
  let at = new Set([0]);
  for (const t of glob.match(/\*\*\/|\*\*|[\s\S]/gu) ?? []) {
    const next = new Set();
    for (const p of at) {
      if (t === '**/') { next.add(p); for (let j = p; j < path.length; j++) if (path[j] === '/') next.add(j + 1); }
      else if (t === '**') for (let j = p; j <= path.length; j++) next.add(j);
      else if (t === '*') for (let j = p; j <= path.length && (j === p || path[j - 1] !== '/'); j++) next.add(j);
      else if (p < path.length && (t === '?' ? path[p] !== '/' : path[p] === t)) next.add(p + 1);
    }
    at = next;
  }
  return at.has(path.length);
}
