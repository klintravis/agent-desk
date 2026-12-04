// wt merge --ready in a `merge: "review"` repo: the stack (lib/stack.mjs) ends in one PR from <branchPrefix>stack instead of a push to the
// default branch, and a later --ready closes its members once that PR's merge is on the default branch. The board notes are the record:
// `stack push @<sha40>` (slug stack) before each push, and `in stack PR #<n> @<sha40>, own <head40>` per member once the PR is open.
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { worktreeList, hasOrigin } from './config.mjs';
import { read, post, counts, checkFor, cycle, closes, parseVerdict, lastVerdict, proofFor } from './board.mjs';
import { takeLock, dropLock, todos, OPEN } from './todo.mjs';
import { gh, ghBody } from './wt-ci.mjs';
import { stackBody, splitEyes, prFaults } from './pr-body.mjs';
import { claims } from './prove.mjs';
import { matchLenses } from './lenses.mjs';
import { prsFor, merge } from './wt-merge.mjs';
import { git, gitOk } from './wt.mjs';
import { mergeStack, closeMembers, stacks } from './stack.mjs';

const first = (e) => e.message.trim().split('\n')[0];
const NOTE = /^in stack PR #(\d+) @([0-9a-f]{40}), own ([0-9a-f]{40})$/;
const findingsPath = (dir, slug) => join(dir, `${slug}-findings.md`);

// The newest stack note in the slug's cycle as { n, tip, own }, or undefined.
export const stackNote = (lines, slug) => {
  const m = cycle(lines, slug).map((l) => l.kind === 'note' && NOTE.exec(l.text ?? '')).findLast(Boolean);
  return m ? { n: Number(m[1]), tip: m[2], own: m[3] } : undefined;
};

// The review repos with a worktree in a stack PR: --ready visits them with no ready branch, so the close runs.
export const stackRepos = (c, lines) => new Set(worktreeList(c).filter((w) => w.repo.merge === 'review' && stackNote(lines, w.slug)).map((w) => w.repo));

// The stack PR the slug's newest stack note names when it is OPEN, or MERGED with its merge commit on origin/<default> after a fetch
// (closeStack's recut rule from the other side); else undefined, with no gh call for a direct repo or a slug with no note. A failed list
// or fetch throws. `seen` carries the list and the fetch across one run's slugs.
// shortcut: a stack PR past gh pr list's newest 30 is not seen, so its member is formed and not refused; look it up by number if that bites.
export function stackPrOf(repo, lines, slug, seen = {}) {
  const s = repo.merge === 'review' && stackNote(lines, slug);
  if (!s) return;
  if (!('prs' in seen)) try { seen.prs = prsFor(repo, repo.branchPrefix + 'stack'); } catch (e) { seen.prs = e; }
  if (seen.prs instanceof Error) throw seen.prs;
  const pr = seen.prs.find((p) => p.number === s.n), mc = pr?.mergeCommit?.oid;
  if (pr?.state === 'OPEN') return pr;
  if (pr?.state !== 'MERGED' || !mc) return;
  if (!(seen.fetched ??= gitOk(repo.path, 'fetch', '-q', 'origin'))) throw new Error('git fetch origin failed');
  return gitOk(repo.path, 'merge-base', '--is-ancestor', mc, `origin/${repo.defaultBranch}`) ? pr : undefined;
}

// wt merge <slug> on a member of an open or landed stack PR would open a second PR for the same commits: refused.
export function refuseStacked(repo, slug) {
  const pr = stackPrOf(repo, read(), slug);
  if (pr?.state === 'OPEN') throw new Error(`${slug} is in stack PR #${pr.number}, still open: ${pr.url}; members close with desk wt merge --ready once it merges`);
  if (pr) throw new Error(`${slug} is in stack PR #${pr.number}, merged as ${pr.mergeCommit.oid.slice(0, 7)}: ${pr.url}; close its members with desk wt merge --ready`);
}

// prBody's inputs for one branch at sha against origin/<default>; mergeReview and the stack PR both build from it.
export function prInputs(repo, slug, sha, findings) {
  const main = repo.defaultBranch, mine = [...todos().values()].filter((x) => x.slug === slug && OPEN.has(x.status)), lines = read(), proof = proofFor(lines, slug, sha);
  const range = `origin/${main}...${sha}`, changed = git(repo.path, 'diff', '--name-only', range).split('\n').filter(Boolean), { lines: eyesLines, rest } = splitEyes(findings);
  return {
    sha, slug, check: checkFor(lines, slug, sha), findings: rest, todos: mine, claims: claims(mine), validation: proof.counts ? proof : undefined, files: git(repo.path, 'diff', '--stat', range),
    eyes: { critical: matchLenses({ files: changed, critical: repo.critical }).find((l) => l.lens === 'critical')?.files ?? [], lines: eyesLines },
    rank: parseVerdict(lastVerdict(lines, slug)?.text).by, commits: git(repo.path, 'log', '--oneline', '--no-decorate', `origin/${main}..${sha}`),
  };
}

// Why a member's findings file cannot go in a body ('' when it can): missing, or older than its newest own MERGE, one a rebase carried
// aside (tidy never removes it).
function findingsWhy(lines, slug, dir) {
  const own = (l) => l.kind === 'verdict' && l.slug === slug && counts(l) && parseVerdict(l.text).word === 'MERGE' && !parseVerdict(l.text).carriedBy;
  const path = findingsPath(dir, slug), ts = lines.findLast(own)?.ts;
  let mtime;
  try { mtime = statSync(path).mtimeMs; } catch { return `${slug} (no findings file ${path}; write the review's PR findings block there)`; }
  return ts && mtime < Date.parse(ts) ? `${slug} (findings ${path} is older than its MERGE of ${ts}; write it again from that review)` : '';
}

// Why a member's todos cannot make a PR body ('' when they can): no open todo, a missing or unplain pr: note, a claim name with a todo id.
function prWhy(slug) {
  const mine = [...todos().values()].filter((x) => x.slug === slug && OPEN.has(x.status)), faults = prFaults({ todos: mine, claims: claims(mine), slug });
  return faults.length ? `${slug} (${faults.join('; ')})` : '';
}

// One branch through wt merge under review; a worktree it removed (its own PR merged) counts as done.
async function reviewOne(c, repo, w, f, out) {
  try { await merge(c, w.slug, { repo: repo.id, ...f }); } catch (e) { return void out.skipped.push(`${w.slug} (${first(e)})`); }
  if (!worktreeList(c).some((x) => x.dir === w.dir)) out.done.push(w.slug);
}

// One review repo's --ready, under a lock per repo: close the members of every merged stack PR, send a branch with its own PR (open,
// merged, or closed at its head) to wt merge with its findings file when fresh, then (with no
// stack PR open) one candidate to its own PR, or two or more to one stack PR. `dir` holds the <slug>-findings.md files.
export async function reviewReady(c, repo, ws, dir, out) {
  const no = ['check', 'gh', 'origin'].find((k) => !(k === 'origin' ? hasOrigin(repo) : repo[k]));
  if (no) return void ws.forEach(({ slug }) => out.skipped.push(`${slug} (${repo.id} merges by review and has no ${no})`));
  const lock = join(c.scratchDir, `stack-${repo.id}.lock`);
  mkdirSync(c.scratchDir, { recursive: true });
  let token;
  try { token = takeLock(lock, Infinity, 0); } catch (e) {
    if (!/ held over /.test(e.message)) throw e;
    return void out.skipped.push(`stack (${lock} is held by another --ready; delete it if no desk command is running)`);
  }
  try {
    const prs = prsFor(repo, repo.branchPrefix + 'stack').toSorted((a, b) => b.number - a.number), [pr] = prs, gone = new Set(), rest = [], board = read();
    for (const p of prs.filter((x) => x.state !== 'CLOSED' && !tipOf(board, repo, x.number))) orphan(c, repo, board, p, gone, out);
    for (const p of [...prs, ...unlisted(c, repo, prs, gone, out)].filter((x) => x.state === 'MERGED')) for (const s of await closeStack(c, repo, p, out)) gone.add(s); // not only the newest
    for (const w of ws.filter((x) => !gone.has(x.slug))) {
      const branch = repo.branchPrefix + w.slug, own = prsFor(repo, branch), last = own.toSorted((a, b) => b.number - a.number)[0];
      // never in two PRs; one closed unmerged at this head is mergeReview's refusal
      if (own.some((p) => p.state === 'OPEN' || p.state === 'MERGED') || (last?.state === 'CLOSED' && last.headRefOid === git(repo.path, 'rev-parse', `refs/heads/${branch}`))) {
        await reviewOne(c, repo, w, findingsWhy(read(), w.slug, dir) ? {} : { findings: findingsPath(dir, w.slug) }, out);
      } else rest.push(w);
    }
    if (pr?.state === 'OPEN') { // re-forming an open stack PR is T-1078
      const lines = read(), waiting = rest.filter(({ slug }) => stackNote(lines, slug)?.n !== pr.number).map((w) => w.slug);
      return void out.notes.push(`stack PR #${pr.number} open: ${pr.url}; waiting: ${waiting.join(', ') || '-'}`);
    }
    const lines = read(), whys = rest.map((w) => findingsWhy(lines, w.slug, dir) || prWhy(w.slug)).filter(Boolean); // before any rebase, check or push
    if (whys.length) return void out.skipped.push(rest.length > 1 ? `stack (${whys.join('; ')})` : whys[0]);
    if (stacks(repo, rest)) return await mergeStack(c, repo, rest, out, dir);
    if (rest.length) await reviewOne(c, repo, rest[0], { findings: findingsPath(dir, rest[0].slug) }, out);
  } catch (e) { out.skipped.push(`stack (${first(e)})`); } finally { dropLock(lock, token); }
}

// The final tip of stack PR #n: the newest `in stack PR #<n>` note of the repo, or undefined when no note names it.
const tipOf = (lines, repo, n) => lines.map((l) => l.kind === 'note' && l.repo === repo.id && NOTE.exec(l.text ?? '')).findLast((m) => m && Number(m[1]) === n)?.[2];

// An open or merged stack PR no note names (a cut stopped between its push and its notes): the open worktrees its `stack: a, b` title
// names, in the cycle they had at its `stack push @<head>` note, go to the by-hand line (into `gone`), never to a new cut.
// shortcut: a title edited on the server names no one, and a PR past gh pr list's newest 30 is not seen; adopt from the `stack push` note if either bites.
// shortcut: a head the server moved matches no push note, so every worktree the title names is held, a reused slug too; read the PR's commits if that bites.
function orphan(c, repo, board, p, gone, out) {
  const named = /^stack: (.+)$/.exec(p.title ?? '')?.[1].split(', ') ?? [];
  const push = board.findLastIndex((l) => l.kind === 'note' && l.slug === 'stack' && l.repo === repo.id && l.text === `stack push @${p.headRefOid}`);
  const since = (s) => push >= 0 && board.findLastIndex((l) => l.slug === s && closes(l)) > push; // a reused slug: its cycle began after the push
  const slugs = worktreeList(c).filter((w) => w.repo === repo && named.includes(w.slug) && !since(w.slug)).map((w) => w.slug);
  if (!slugs.length) return;
  slugs.forEach((s) => gone.add(s));
  const how = p.state === 'MERGED' ? `discard them by hand: their code may be on ${repo.defaultBranch} already` : 'merge or discard them by hand';
  out.skipped.push(`stack PR #${p.number} (${p.state.toLowerCase()}, but no stack note names it, as when a cut stopped between its push and its notes: none of ${slugs.join(', ')} is cut again; check the PR, then ${how})`);
}

// The stack PRs a worktree's newest note names that `gh pr list` (the newest 30) left out, looked up by number. One the lookup cannot
// read sends its members to the by-hand line (into `gone`), never to a new cut.
function unlisted(c, repo, prs, gone, out) {
  const lines = read(), by = new Map(), got = [];
  for (const w of worktreeList(c).filter((x) => x.repo === repo)) {
    const n = stackNote(lines, w.slug)?.n;
    if (n !== undefined && !prs.some((p) => p.number === n)) by.set(n, [...(by.get(n) ?? []), w.slug]);
  }
  for (const [n, slugs] of by) {
    try { got.push(JSON.parse(gh(repo, 'pr', 'view', String(n), '--json', 'number,state,headRefOid,url,mergeCommit'))); } catch (e) {
      slugs.forEach((s) => gone.add(s));
      out.skipped.push(`stack PR #${n} (not in gh pr list, and gh pr view ${n} failed: ${first(e)}: none of ${slugs.join(', ')} is closed; check the PR, then merge or discard them by hand)`);
    }
  }
  return got;
}

// The members of the MERGED stack PR `pr`, once its final tip T (the newest `in stack PR #<n>` note of the repo) is in the fetched
// pull/<n>/head and its merge commit is on origin/<default>. Only worktrees whose newest stack note names #<n> and T close; one
// that moved, or whose own files a server commit after T touches, is skipped. A MERGED PR that fails one of those tests while a worktree
// waits on it is one skipped line naming the test; its members are skipped too (their code may be on the default branch already),
// except after the last test, a merge that never reached the default branch: they stay candidates. Returns the slugs it closed or skipped.
async function closeStack(c, repo, pr, out) {
  const gone = new Set(), closed = [];
  const lines = read(), n = pr.number, mc = pr.mergeCommit?.oid;
  const T = tipOf(lines, repo, n);
  const members = worktreeList(c).filter((x) => x.repo === repo && stackNote(lines, x.slug)?.n === n);
  if (!T || !members.length) return gone; // nothing waits on this PR: an old merged one stays quiet
  const tests = [ // in order: each fetch runs only after the one before it worked; [ok, why, the members are cut again]
    [() => mc, 'gh names no merge commit'],
    [() => gitOk(repo.path, 'fetch', '-q', 'origin'), 'git fetch origin failed'],
    [() => gitOk(repo.path, 'fetch', '-q', 'origin', `pull/${n}/head`), `git fetch of pull/${n}/head failed`],
    [() => gitOk(repo.path, 'merge-base', '--is-ancestor', T, 'FETCH_HEAD'), `pull/${n}/head does not hold its tip ${T.slice(0, 7)} (rebased on the server, as GitHub's Update branch does)`],
    [() => gitOk(repo.path, 'merge-base', '--is-ancestor', mc, `origin/${repo.defaultBranch}`), `its merge commit ${mc?.slice(0, 7)} is not on origin/${repo.defaultBranch}`, true],
  ];
  const [, failed, recut] = tests.find(([ok]) => !ok()) ?? [];
  if (failed) {
    if (!recut) for (const w of members) gone.add(w.slug);
    out.skipped.push(`stack PR #${n} (merged, but ${failed}: none of ${members.map((w) => w.slug).join(', ')} is closed; ${recut ? 'they stay candidates and are cut again into the next stack PR' : 'check the PR, then merge or discard them by hand'})`);
    return gone;
  }
  // The PR's own commits after T: not main's commits an Update branch merged in (reachable from mc^1, which holds main before the merge).
  // shortcut: --no-merges misses an edit made while resolving that merge's conflicts; read the merge's own diff if one turns up.
  const names = (...a) => git(repo.path, ...a).split('\n').filter(Boolean), files = (...a) => names('diff', '--name-only', ...a);
  const after = new Set(names('log', '--no-merges', '--format=', '--name-only', `${T}..FETCH_HEAD`, `^${mc}^1`));
  for (const w of members) {
    const s = stackNote(lines, w.slug);
    if (s.tip !== T) continue; // a member of another tip is not this merge's
    gone.add(w.slug);
    if (git(w.dir, 'rev-parse', 'HEAD') !== s.own || git(w.dir, 'status', '--porcelain')) {
      out.skipped.push(`${w.slug} (moved since its cut into stack PR #${n}: not at its own head ${s.own.slice(0, 7)} with a clean tree; merge or discard it by hand)`);
      continue;
    }
    // own's changes since its fork from the default branch: mc^1 is main before the merge, or the previous copy after a rebase merge
    const touched = after.size ? files(`${mc}^1...${s.own}`).filter((x) => after.has(x)) : [];
    if (touched.length) out.skipped.push(`${w.slug} (stack PR #${n} has commits after its tip ${T.slice(0, 7)} that touch ${touched.join(', ')}; check them, then merge or discard it by hand)`);
    else closed.push({ slug: w.slug });
  }
  await closeMembers(c, repo, closed, () => `stack PR #${n}`, out);
  return gone;
}

// After the Stacked merge gate: the body, the lease, the `stack push` note, the push, the PR, the member notes. '' when the PR is open,
// else why the cut stopped. lib/stack.mjs resets the members either way. reviewReady checked the findings files.
export function openStackPr(c, repo, members, tip, dir, run, out) {
  const lines = read(), branch = repo.branchPrefix + 'stack';
  const pushed = tip.head; // T-735: the version bump commit (commit-tree on tip.head) becomes `pushed` here; all below names `pushed`
  let body;
  try {
    const inputs = members.map((m) => ({ ...prInputs(repo, m.slug, m.old, readFileSync(findingsPath(dir, m.slug), 'utf8')), slug: m.slug }));
    body = stackBody({ members: inputs, tip: pushed, check: checkFor(lines, tip.slug, tip.head)?.text ?? `${tip.head.slice(0, 7)} has no check line` });
  } catch (e) { return first(e); }
  // The lease reads the server, never origin/<stack>, which a fetch may have moved; a sha a `stack push` note names is the desk's own.
  const at = git(repo.path, 'ls-remote', 'origin', `refs/heads/${branch}`).split(/\s/)[0];
  const way = `if nothing on it is needed, delete it on the server (the PR page's Delete branch, or gh api -X DELETE repos/${repo.gh}/git/refs/heads/${branch}) and run --ready again`;
  if (at && !lines.some((l) => l.kind === 'note' && l.slug === 'stack' && l.repo === repo.id && l.text === `stack push @${at}`)) return `origin/${branch} is at ${at}, which this desk did not push; ${way}`;
  post('note', 'stack', `stack push @${pushed}`, repo.id); // before the push: a push whose PR then fails is still known as the desk's
  const push = spawnSync('git', ['-C', repo.path, 'push', `--force-with-lease=refs/heads/${branch}:${at}`, 'origin', `${pushed}:refs/heads/${branch}`], { stdio: ['ignore', 'inherit', 'pipe'], encoding: 'utf8' });
  if (push.status !== 0) return `push of ${pushed.slice(0, 7)} to origin/${branch} refused: ${push.stderr.trim().split('\n').at(-1)}; ${way}`;
  run.pushed = true;
  let url;
  try { url = ghBody(repo, body, 'pr', 'create', '--base', repo.defaultBranch, '--head', branch, '--title', `stack: ${members.map((m) => m.slug).join(', ')}`).trim(); }
  catch (e) {
    // The server may have made the PR and the answer been lost (a timeout): no other PR was open from the branch when this cut began.
    try { url = prsFor(repo, branch).find((p) => p.state === 'OPEN')?.url; } catch { /* the create's own error says more */ }
    if (!url) return `gh pr create failed after the push: ${String(e.stderr || e.message).trim().split('\n')[0]}; run --ready again to open it, or to name the PR if the server made it`;
  }
  const n = /\/pull\/(\d+)/.exec(url)?.[1] ?? '?';
  for (const m of members) post('note', m.slug, `in stack PR #${n} @${pushed}, own ${m.old}`, repo.id);
  out.notes.push(`stack PR #${n}: ${url}`);
  return '';
}
