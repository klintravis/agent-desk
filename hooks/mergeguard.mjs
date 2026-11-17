// The merge guard's rule: under `merge: review`, no shell command pushes to, deletes or merges into a
// branch outside the repo's branchPrefix, and no `gh pr merge`. A guardrail, not a wall: the server rule
// is the wall. Not seen, all of it allowed: `bash -c`, `cmd /c`, `eval`, `Invoke-Expression`, `powershell -c`, `pwsh -c`, scripts, aliases,
// a branch switch by `git switch -`, `git checkout @{-1}`, `git checkout $X` or any other command (`git rebase x main`, `gh pr checkout`, `git symbolic-ref`),
// `$VAR` and `$(...)` as names, `gh api`, `rtk run`, bash `git {push,} origin main`, `a[ 0 ]=x git push`, `a[x y]=x git push`, `a["]"]=x git push`, `a[b[0]]=x git push`, `env GH_REPO=o/a GH_REPO+=b gh pr merge` (env sets `GH_REPO+`, read here as an append), `GH_REPO=o/a env GH_REPO+=b gh pr merge 1`,
// `` echo `echo '`; git push; echo `echo '` `` (a backtick body with an odd quote is read past its backtick), PowerShell
// `[string] $x = git push`, `$a[$i + 1] = git push`, `$a[ 0 ] = git push`, `($a,$b) = git push`, `$o.($k) = git push`,
// `$o[($k)] = git push`, `[Console]::Title = git push`, `$a <# x #> = git push`, `<# x #> git push`, `return git push`,
// `$(git push)` inside `@"..."@`, `@{ x = git push }` and its family (a PowerShell hashtable value whose key is only a `$(...)`, sits in parentheses, or has no `$`: `@{ "$(a)" = git push origin main }`, `@{ "$()" = ... }`, `@{ ("$x") = ... }`, `@{ "x" = ... }`, `@{ $() = ... }`), `. git push` and PowerShell 7's "pu`u{73}h".
// A line the parser cannot read is refused when it names push or merge, or has a backslash after $'; beside an unreadable ${...} it is also judged as read before T-1055 (each ${...} ends at its first }). A line it misreads but can read is judged as read, so a parser miss can still be a bypass.
// A known false positive, refused though git never runs: `"$x y" = git push` (PowerShell rejects the target) and `& "$x y" = git push` (`&` calls the string). A lone string reads the same as a hashtable key, `@{ "$x" = git push }`, which does run git. Another: a lone word after `git checkout` is read as a branch though it may be a file, tag, commit or remote ref, `git checkout package.json; git push` (write `git checkout -- package.json`), `git checkout --track origin/agent/y; git push`. And heredoc text with a line starting `git checkout main`, before a bare push.
// Shared, Node-free. This file reads the command; scripts/merge-guard.mjs maps its directories to repos.

// shortcut: a `cd` counts as run, even one behind `&`, a pipe or a failed `&&`, and `popd` and `cd -` are not followed; the server rule covers those.
// shortcut: a `git checkout|switch` counts as run, even one that fails, for every later push or merge on the line whatever its directory, and it only adds a branch to judge, so `git checkout main; git checkout agent/x; git push` and `git -C ../b checkout main; git push` are refused; upgrade by following HEAD per repo, which needs to know the checkout worked.

import { command, firstBraceReading, is, scan, unquote } from './shellwords.mjs';

const CD = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);
const GIT_VALUE_FLAGS = new Set(['-c', '--work-tree', '--namespace', '--config-env', '--exec-path', '--attr-source']);
const SHORT_PUSH = '[ufvqnd46]';


/**
 * The branch `git checkout|switch` lands on. Unknown options are skipped, so a name after one still counts.
 * @param {string} sub @param {{ t: string, dyn: boolean }[]} args
 * @returns {string | null} null for a file checkout, a detached head, or a name only git knows
 */
function switchTarget(sub, args) {
  const pos = [];
  for (let a = 0; a < args.length; a++) {
    const w = args[a], t = w.t, flag = t.split('=')[0];
    if (t === '--') {
      if (sub === 'checkout' && args[a + 1]) return null; // `checkout main -- f` takes files; `switch -- main` is the branch
      pos.push(...args.slice(a + 1));
      break;
    }
    if (w.dyn || t === '-' || !t.startsWith('-')) { pos.push(w); continue; }
    const short = /^-[qftlmd]*[bBcC](.*)$/s.exec(t); // -b -B of checkout, -c -C of switch, in a cluster or glued to the name
    if (short || (flag !== '--force' && is(flag, '--create', '--force-create', '--orphan'))) {
      if (short?.[1]) return short[1];
      if (t !== flag) return t.slice(flag.length + 1);
      return args[a + 1] && !args[a + 1].dyn ? args[a + 1].t : null;
    }
    if (/^-[^-]*[dp23]/.test(t) || is(flag, '--detach', '--patch', '--ours', '--theirs')) return null;
    if (t === flag && is(flag, '--conflict', '--pathspec-from-file')) a++; // an empty pathspec file still switches, so the name after it counts
  }
  if (pos.length !== 1 || pos[0].dyn) return null; // `checkout main f` takes files
  return /^(HEAD$|@$|@\{|\.|-)/.test(pos[0].t) ? null : pos[0].t; // no branch starts with a dot: `checkout .`
}


/**
 * The commands the guard judges, each with the `cd` / `-C` steps that lead to its directory.
 * @param {string} cmd @param {string} [shell] the tool name; PowerShell has other escapes than bash
 * @returns {{ kind: 'push' | 'merge' | 'gh' | 'unreadable', dirs: (string | null)[], args: { t: string, dyn: boolean }[], repo?: string, switched?: string[], maybeFile?: string[] }[]} a null dir is not knowable here; switched holds the branches an earlier checkout or switch on the line named, maybeFile those a lone `git checkout <word>` named (may be files)
 */
export function parse(cmd, shell) {
  const ps = /powershell/i.test(shell ?? '');
  const ops = [], stack = [];
  let dirs = [];
  let switched = []; // outside `stack`: a checkout in a subshell still moves HEAD
  let maybeFile = []; // the names a lone `git checkout <word>` took: those may be files
  // PowerShell takes \ as a path separator on every OS; / reads the same on Windows.
  const path = (t) => (ps ? t.replace(/\\/g, '/') : t);
  const value = (w) => (!w || w.dyn ? null : path(w.t));
  let segs, unread = [];
  try { segs = scan(cmd, ps); } catch (e) {
    if (typeof cmd === 'string' && mentions(cmd)) unread = [{ kind: 'unreadable', dirs: [], args: [] }];
    segs = firstBraceReading(() => scan(cmd, ps, false, true), e);
  }
  for (const seg of segs) {
    if (seg === '(') { stack.push(dirs); continue; }
    if (seg === ')') { const before = stack.pop(); if (!ps) dirs = before; continue; } // bash subshell: its cd ends with it
    const { k, ghEnv, dirs: own } = command(seg);
    if (k >= seg.length) continue;
    const name = seg[k].t.split(/[\\/]/).pop().toLowerCase(), args = seg.slice(k + 1), here = [...dirs, ...own.map(value)];

    if (CD.has(name)) {
      const to = args.find((w) => !w.t.startsWith('-'));
      if (to) dirs = [...dirs, value(to)];
    } else if (name === 'git' || name === 'git.exe') {
      let a = 0, d = here;
      for (; a < args.length && args[a].t.startsWith('-'); a++) {
        const f = args[a].t;
        if (f === '-C' || f === '--git-dir') d = [...d, value(args[++a])];
        else if (f.startsWith('--git-dir=')) d = [...d, args[a].dyn ? null : path(f.slice(10))];
        else if (GIT_VALUE_FLAGS.has(f)) a++;
      }
      const sub = args[a]?.t;
      if (sub === 'push' || sub === 'merge') ops.push({ kind: sub, dirs: d, args: args.slice(a + 1), switched, maybeFile });
      else if (sub === 'checkout' || sub === 'switch') {
        const to = switchTarget(sub, args.slice(a + 1));
        if (to) { switched = [...switched, to]; if (sub === 'checkout' && args.length === a + 2) maybeFile = [...maybeFile, to]; }
      }
    } else if (name === 'gh' || name === 'gh.exe') {
      const pos = [];
      let repo = ghEnv;
      for (let a = 0; a < args.length; a++) {
        const f = args[a].t;
        if (f === '-R' || f === '--repo') repo = args[++a]?.t ?? '';
        else if (f.startsWith('--repo=')) repo = f.slice(7);
        else if (f.startsWith('-R')) repo = f.slice(2);
        else pos.push(args[a]);
      }
      if (pos[0]?.t === 'pr' && pos[1]?.t === 'merge') {
        const url = pos.slice(2).map((w) => w.t.match(/([^/]+\/[^/]+)\/pull\/\d+/)).find(Boolean);
        ops.push({ kind: 'gh', dirs: here, args: [], repo: (repo || url?.[1] || '').split('/').slice(-2).join('/') });
      }
    }
  }
  return [...unread, ...ops];
}

/** @param {ReturnType<typeof parse>[number]} op @param {string} prefix @param {string} [current] current branch, empty when detached @returns {string | null} what it would do, or null to allow */
export function judge(op, prefix, current = '') {
  const outside = (b) => !b.startsWith(prefix) || b === prefix + 'stack'; // the stack PR's branch: only wt merge --ready pushes it
  const onCurrent = (verb) => { const b = [current, ...(op.switched ?? [])].find((x) => x && outside(x)); return b ? `git ${verb} ${b}${b !== current && (op.maybeFile ?? []).includes(b) ? ` (if ${b} is a file, write git checkout -- ${b})` : ''}` : null; };
  if (op.kind === 'gh') return 'gh pr merge';
  if (op.kind === 'unreadable') return "a line that names push or merge, or has a backslash after $', and that the guard cannot read (check its quotes, and any ${...} that holds \\, $(, a backtick or another ${, or a quote)";
  if (op.kind === 'merge') return op.args.some((w) => is(w.t, '--abort', '--quit')) ? null : onCurrent('merge into');

  const pos = [];
  let del = false, tags = false;
  for (let a = 0; a < op.args.length; a++) {
    const w = op.args[a], t = w.t;
    if (t === '--') { pos.push(...op.args.slice(a + 1)); break; }
    if (w.dyn || !t.startsWith('-')) { pos.push(w); continue; }
    if (is(t, '--all', '--mirror', '--branches')) return `git push ${t}`;
    if (is(t, '--tags')) tags = true;
    else if (is(t, '--delete')) del = true;
    else if (is(t, '--repo', '--receive-pack', '--exec', '--push-option')) a++;
    else if (new RegExp(`^-${SHORT_PUSH}*o$`).test(t)) a++;
    else if (new RegExp(`^-${SHORT_PUSH}+$`).test(t) && t.includes('d')) del = true;
  }
  const specs = pos.slice(1); // the first is the remote; a URL decides nothing
  if (!specs.length) return tags || del ? null : onCurrent('push from');
  for (let s = 0; s < specs.length; s++) {
    if (specs[s].dyn) continue;
    if (specs[s].t === 'tag' && !del) { s++; continue; } // `git push origin tag v1` names a tag
    const spec = specs[s].t.replace(/^\+/, ''), colon = spec.lastIndexOf(':');
    const dst = colon < 0 ? spec : spec.slice(colon + 1) || spec.slice(0, colon);
    if (!dst) return 'git push origin : (every matching branch)';
    if (dst === 'HEAD' || dst === '@') { const why = onCurrent('push from'); if (why) return why; continue; }
    if (dst.startsWith('refs/') && !dst.startsWith('refs/heads/')) continue; // tags and the like are no branch
    const branch = dst.replace(/^refs\/heads\//, '');
    if (!outside(branch)) continue;
    const verb = del || (colon === 0) ? 'git push --delete' : 'git push to';
    return `${verb} ${branch}${colon < 0 && !del ? ` (if ${branch} is a tag, write refs/tags/${branch})` : ''}`;
  }
  return null;
}

/** @param {string} why @param {string} prefix @param {string} [where] */
export const reason = (why, prefix, where = 'this repo has merge "review"') => `Desk rule, ${where}: ${why} is refused. Work on a ${prefix}* branch and run \`desk wt merge <slug>\`; a person merges on the server.`;

/** The pure verdict, for one repo of the given prefix. @returns {string | null} */
export function verdict(cmd, { prefix = 'agent/', current = '', shell = 'Bash' } = {}) {
  for (const op of parse(cmd, shell)) { const why = judge(op, prefix, current); if (why) return why; }
  return null;
}

/** @param {string} cmd */
export const mentions = (cmd) => /\$'[^\\]*\\/.test(cmd) || /\b(push|merge)\b/.test(unquote(cmd));
