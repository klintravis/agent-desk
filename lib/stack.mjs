// wt merge --ready for a repo with one or more ready branches (a wave): stack them (each rebased onto the one below it), run the check
// once, whole, on the top one (the tip), and push the tip to the default branch. A refusal before that push resets every member to its
// old head and merges them one at a time, each by wt rebase then wt merge.
// Forming (formStack, also `desk wt stack`) rebases in a temporary worktree and keeps each formed commit under refs/desk/stack/<slug>
// with a `stack <i>/<n> ...` note; only the landing step of --ready moves a member's worktree.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { wtDir, baseRef, hasOrigin, worktreeList } from './config.mjs';
import { resolveSettings } from './settings.mjs';
import { mergeOk, parseVerdict, checkFor, validationBlock, unprovenText, openClaims, post, read, holdOf, formed, lastVerdict, recordWhy, recordText, conflictText, waitText, lastStackNote, everStacked, stackClear, parentText, parentRecords } from './board.mjs';
import { overlaps, changedMap, bookkeeping } from './overlap.mjs';
import { me, clean } from './common.mjs';
import { tierOf } from './lenses.mjs';
import { ciConclusion } from './wt-ci.mjs';
import { openStackPr, stackPrOf } from './stack-pr.mjs';
import { takeLock, dropLock } from './todo.mjs';
import { sameRange } from './rebase-test.mjs';
import { validationGate, perfGate } from './prove.mjs';
import { stopOlder, tipHold } from './slots.mjs';
import { landed } from './wt-env.mjs';
import { rebaseOnto, lockTries, carryLine, carryBlocked, finish, cleanWt, notInside, rebase, claimBase, git } from './wt.mjs';
import { mergeGates, channelRefuse, memberCheckWhy, overlapping, merge, closeMerged, commitDeskState, readyBranches, unstampedMerge, restamp } from './wt-merge.mjs';

const gitTry = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
const first = (e) => { const l = String(e.stderr ?? '').split('\n').map((x) => x.trim()).filter(Boolean); return [e.message.trim().split('\n')[0], l.find((x) => /^(fatal|error):/.test(x)) ?? l[0]].filter(Boolean).join(': '); }; // a git() failure: its command, then git's reason (not a warning before it)
const LEFT = 'left alone: its HEAD or tree changed during the stack';
const still = (m, head = m.head) => { try { return git(m.dir, 'rev-parse', 'HEAD') === head && !git(m.dir, '--no-optional-locks', 'status', '--porcelain'); } catch { return false; } }; // at head, clean; --no-optional-locks: a read writes no index refresh (hygiene)

// wt finish and wt rebase: post the parent record (parentText) when the worktree's base is an open parent whose local head the worktree's
// head holds, unless the newest record for this head names that parent already.
export function parentRecord(repo, dir, slug) {
  const { base } = claimBase(repo, dir, slug);
  if (base === baseRef(repo)) return;
  const head = git(dir, 'rev-parse', 'HEAD'), parent = gitTry(dir, 'rev-parse', '--verify', '-q', `refs/heads/${base.replace(/^origin\//, '')}`).stdout.trim(); // the ref chain reads as the parent's head
  if (!parent || gitTry(dir, 'merge-base', '--is-ancestor', parent, head).status !== 0) return;
  if (parentRecords(read(), slug, head).at(-1) !== parent.slice(0, 12)) post('note', slug, parentText(head, parent), repo.id);
}

// The stack mark wt rebase and the stack form read: the slug's everStacked ref, or '' once its stackClear review holds in git: the sha is a
// commit, at least one parent head is known (the `from` ref, or origin/<ref> once the local branch is gone, while either resolves, and every
// recorded parent head, each of which must resolve), and the merge-base of the sha with each is on the default branch, so the reviewed range
// holds none of the parent's commits. With no closing line for the parent (it merged as a PR), mb = merge-base(sha, default branch) must
// instead hold every head and a commit none of them holds (the landing, or main after it): the reviewed head stands on a default branch that
// already landed the parent, not on a parent head that later landed as it was. Any git failure keeps the ref.
export function stackedRef(repo, dir, lines, slug) {
  const ref = everStacked(lines, slug, repo.defaultBranch), clear = ref && stackClear(lines, slug, repo.defaultBranch, repo.branchPrefix);
  if (!clear) return ref;
  const commit = (r) => { const p = gitTry(dir, 'rev-parse', '--verify', '-q', `${r}^{commit}`); return p.status === 0 && p.stdout.trim(); };
  const sha = commit(clear.sha), from = commit(ref) || commit(`origin/${ref.replace(/^origin\//, '')}`);
  const heads = [...clear.parents.map(commit), ...(from ? [from] : [])];
  if (!sha || !heads.length || !heads.every(Boolean)) return ref;
  const isAncestor = (a, b) => gitTry(dir, 'merge-base', '--is-ancestor', a, b).status === 0;
  if (clear.closed) return heads.every((h) => { const mb = gitTry(dir, 'merge-base', sha, h); return mb.status === 0 && isAncestor(mb.stdout.trim(), baseRef(repo)); }) ? '' : ref;
  const p = gitTry(dir, 'merge-base', sha, baseRef(repo)), mb = p.status === 0 && p.stdout.trim();
  if (!mb || !heads.every((h) => isAncestor(h, mb))) return ref;
  const past = gitTry(dir, 'rev-list', '-n1', mb, '--not', ...heads);
  return past.status === 0 && past.stdout.trim() ? '' : ref;
}

// A branch left out of the stack: into out.skipped for the summary line, and printed now with its reason.
const leaveOut = (out, slug, why) => { out.skipped.push(`${slug} (${why})`); console.log(`left out: ${slug} (${why})`); };

// Why a branch is skipped before anything runs ('' when none): read fresh, so a claim posted during an earlier branch's CI wait counts.
const claimWhy = (lines, slug) => { const h = openClaims(lines).find((x) => x.slug === slug && x.from !== me()); return h ? `claimed by session ${h.from}` : ''; };
function heldWhy(slug) {
  const lines = read(), hold = holdOf(lines, slug);
  return claimWhy(lines, slug) || (hold ? `held: ${hold}` : '');
}

// The ready branches (readyBranches) of each repo, `f.repo` only when set, and each of `also` with none, as [repo, branches]; a held
// branch goes into out.skipped. The holds are read as each repo comes up, so one posted during an earlier repo's merge counts.
// `f.skip` (wt merge --ready --skip a,b): those slugs are left out before the holds and named in out.notes; a name that is no open
// worktree throws before the first repo, so before anything merges.
export function* readyByRepo(c, f, out, also = []) {
  const skip = f.skip?.split(',') ?? [], open = new Set(skip.length ? worktreeList(c).map((w) => w.slug) : []), bad = skip.filter((s) => !open.has(s));
  if (bad.length) throw new Error(`--skip names no open worktree: ${bad.join(', ')}; nothing was merged`);
  if (skip.length) out.notes.push(`skipped by --skip: ${skip.join(', ')}`);
  const byRepo = new Map(), board = read(), ready = readyBranches(c, board);
  for (const w of ready) if (!skip.includes(w.slug)) byRepo.set(w.repo, [...(byRepo.get(w.repo) ?? []), w]);
  for (const w of worktreeList(c)) {
    if (skip.includes(w.slug) || (f.repo && w.repo.id !== f.repo) || ready.some((r) => r.slug === w.slug)) continue;
    const un = unstampedMerge(board, w.slug, () => gitTry(w.repo.path, 'rev-parse', '--verify', '-q', `refs/heads/${w.repo.branchPrefix}${w.slug}`).stdout.trim()); // no branch (detached): '' names nothing
    if (un) out.skipped.push(`${w.slug} (MERGE @${parseVerdict(un.text).sha} has no plugin stamp and does not count: ${restamp(w.slug)})`);
  }
  for (const repo of also) if (!byRepo.has(repo)) byRepo.set(repo, []);
  for (const [repo, all] of byRepo) {
    if (f.repo && repo.id !== f.repo) continue;
    const lines = read();
    yield [repo, all.filter(({ slug }) => { const h = holdOf(lines, slug); if (h) out.skipped.push(`${slug} (held: ${h})`); return !h; })];
  }
}

// Whether a repo's unheld ready branches `ws` go to the stack: a check, gh and origin, and two or more, or a lone one under
// wholeCheck "batch" outside a review repo (there a lone branch gets its own PR).
export const stacks = (repo, ws) => Boolean(repo.check && repo.gh && hasOrigin(repo)) && (ws.length > 1 || (repo.merge !== 'review' && repo.wholeCheck === 'batch'));

// One branch the plain way: rebase() (push, check, CI wait, carry), then merge() with its own gates. `out` collects done and skipped.
// Never in a review repo: rebase() would force-push a member branch.
export async function mergePlain(c, repo, slug, out) {
  const why = repo.merge === 'review' ? `${repo.id} merges by review` : heldWhy(slug);
  if (why) return void out.skipped.push(`${slug} (${why})`);
  try {
    await rebase(c, slug, { repo: repo.id }); // a red CI is refused by merge()'s own gate
    await merge(c, slug, { repo: repo.id });
    out.done.push(slug);
  } catch (e) { out.skipped.push(`${slug} (${first(e)})`); }
}

// The branches the stack may hold: on their current head a MERGE at the review tier of base...head (tierOf), no failed or running
// check (CI success stands in for a missing or queued one), CI success, no unverified claim and no unproven head. A MERGE on the branch's
// stack head is first carried to its head (headCarry) and judged with the rest.
function pick(c, repo, candidates, out) {
  const all = read(), tasks = resolveSettings(c).tasks, seen = {};
  return candidates.filter(({ slug }) => {
    try {
      const pr = stackPrOf(repo, all, slug, seen); // before headCarry, which posts a verdict
      if (pr) throw new Error(pr.state === 'OPEN' ? `in stack PR #${pr.number}, still open: ${pr.url}; it waits for that merge` : `in stack PR #${pr.number}, merged as ${pr.mergeCommit.oid.slice(0, 7)}; desk wt merge --ready closes it`);
      const { dir, branch, head: sha } = cleanWt(c, slug, { repo: repo.id }), at = `${branch} (${sha.slice(0, 7)})`;
      const carried = headCarry(repo, all, slug, dir, sha), lines = carried ? [...all, carried] : all;
      const why = mergeOk(lines, slug, sha, tierOf(tasks, repo, claimBase(repo, dir, slug).base, sha)); // a re-parented member: not its parent's diff
      if (why) throw new Error(`merge blocked: ${why}`);
      const blocked = memberCheckWhy(repo, lines, slug, branch, sha);
      if (blocked) throw new Error(blocked);
      const ci = ciConclusion(repo, sha);
      if (ci !== 'success') throw new Error(`CI on ${at} is '${ci}', not success`);
      const proof = validationBlock(lines, slug, () => false, sha);
      if (proof?.why === 'unverified') throw new Error(`${slug} has claims not verified: run desk wt prove ${slug}`);
      if (proof?.why === 'unproven') throw new Error(unprovenText(slug, proof.detail));
      perfGate(lines, slug, sha);
      return true;
    } catch (e) { leaveOut(out, slug, first(e)); return false; }
  });
}

// Stack order: branches that overlap no other candidate first, then each overlapping one followed by its partners, verdict order within.
// Bookkeeping paths (changelog.d, inventories) overlap everything and decide nothing.
function order(repo, picked) {
  const names = new Set(picked.map((w) => w.slug)), tag = `${repo.id}:`, files = new Map();
  for (const [slug, set] of changedMap()) if (names.has(slug)) files.set(slug, new Set([...set].filter((f) => !bookkeeping(f.startsWith(tag) ? f.slice(tag.length) : f))));
  const partners = new Map(picked.map((w) => [w.slug, new Set()]));
  for (const l of overlaps(files)) { const [, a, b] = /^(\S+) \+ (\S+): /.exec(l); partners.get(a).add(b); partners.get(b).add(a); }
  const out = picked.filter((w) => !partners.get(w.slug).size);
  for (const w of picked) if (!out.includes(w)) out.push(w, ...picked.filter((x) => partners.get(w.slug).has(x.slug) && !out.includes(x)));
  return out;
}

const FORM_BRANCH = 'desk-stack-form';
const refOf = (repo, slug) => gitTry(repo.path, 'rev-parse', '--verify', '-q', `refs/desk/stack/${slug}`).stdout.trim();
// Any session can move a ref and post a note, so a record is reused only when its ref stands on `parent` and is `own` itself or
// `own`'s commits replayed with every patch equal (a context-only change is re-formed: its hunks could have moved), with no merge
// commit (range-diff skips merges), no binary change in any commit (range-diff shows one only as `differ`, the tree check sees only the tip)
// and the tree a replay of `own` onto `parent` gives.
function proven(repo, own, parent, ref, from) {
  const p = repo.path;
  if (gitTry(p, 'merge-base', '--is-ancestor', parent, ref).status !== 0) return false;
  if (ref === own) return true;
  if (!plain(repo, parent, ref) || !sameRange(p, own, parent, ref, { from }).equal) return false;
  const replay = gitTry(p, 'merge-tree', '--write-tree', `--merge-base=${from || gitTry(p, 'merge-base', own, parent).stdout.trim()}`, parent, own); // git 2.40+; older fails: re-formed
  return replay.status === 0 && replay.stdout.split('\n')[0] === gitTry(p, 'rev-parse', `${ref}^{tree}`).stdout.trim();
}
// pick: the slug's newest MERGE, when it names its refs/desk/stack/<slug> commit, carried to the worktree `head` and posted; the line,
// else undefined. Only for a member not stacked whose newest record is current with every patch equal and whose ref proven holds as
// head's own commits: a MERGE on any other sha posts nothing and pick leaves the member out as before.
function headCarry(repo, lines, slug, dir, head) {
  const sha = /^MERGE @([0-9a-f]{7,40})\b/.exec(lastVerdict(lines, slug)?.text ?? '')?.[1];
  if (!sha || head.startsWith(sha)) return;
  if (claimBase(repo, dir, slug).base !== baseRef(repo) || stackedRef(repo, repo.path, lines, slug)) return;
  const ref = refOf(repo, slug), rec = formed(lines, slug);
  if (!ref.startsWith(sha) || !rec?.allSame || !ref.startsWith(rec.formed) || !head.startsWith(rec.own)) return;
  const parent = gitTry(repo.path, 'rev-parse', '--verify', '-q', `${rec.parent}^{commit}`).stdout.trim();
  if (!parent || !proven(repo, head, parent, ref)) return;
  const line = carryLine(read(), slug, ref, head, head, 'clean rebase, every patch equal'); // fresh: a blocker posted during pick stops it
  if (line && post('verdict', slug, line.text, repo.id, line.agent, line.from)) return line;
}
// No merge commit and no binary change in any commit of a..b: range-diff skips merges and shows a binary change only as `differ`.
function plain(repo, a, b) {
  const stat = gitTry(repo.path, 'log', '--numstat', '--format=', `${a}..${b}`);
  return stat.status === 0 && !/^-\t-\t/m.test(stat.stdout) && gitTry(repo.path, 'rev-list', '--merges', '--count', `${a}..${b}`).stdout.trim() === '0';
}
const quiet = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { stdio: 'ignore' });
const dropTmp = (repo, tmp) => {
  quiet(repo.path, 'worktree', 'remove', '--force', tmp);
  if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true });
  quiet(repo.path, 'worktree', 'prune');
  quiet(repo.path, 'branch', '-D', FORM_BRANCH);
};

// Pick, order and chain the candidates (unheld: readyByRepo; a claimed one is formed too, as forming writes no member's worktree or
// branch) into `members`, which it fills right after pick so a throw still names every picked branch. Run by `desk wt stack` and by --ready before landing.
export function formStack(c, repo, candidates, out, members = []) {
  const picked = pick(c, repo, candidates, out);
  members.push(...picked.map(({ slug }) => ({ slug })));
  if (!members.length) return members;
  members.splice(0, members.length, ...order(repo, picked).map(({ slug }) => ({ slug })));
  mkdirSync(c.scratchDir, { recursive: true });
  const lock = join(c.scratchDir, `stack-form-${repo.id}.lock`), token = takeLock(lock, 600000, 120000), tmp = join(c.scratchDir, `stack-form-${repo.id}`);
  try {
    dropTmp(repo, tmp); // a crashed run's leftover
    chain(c, repo, members, out, tmp);
    for (const ref of git(repo.path, 'for-each-ref', '--format=%(refname)', 'refs/desk/stack/').split('\n').filter(Boolean))
      if (!existsSync(wtDir(c, repo, ref.slice('refs/desk/stack/'.length)))) git(repo.path, 'update-ref', '-d', ref); // merged or discarded
  } finally { dropTmp(repo, tmp); dropLock(lock, token); }
  return members;
}

// Rebase each member onto the one below it (the first onto the default branch) in the temporary worktree `tmp`, filling in m.formed;
// a member whose record is current (own head, parent and ref unchanged, the ref proven) is filled from it with no rebase. One that conflicts, cannot
// carry its MERGE, or is stacked on an open parent not below it is dropped and skipped (leaveOut prints why), and the next goes onto the same
// parent. One that has or had a stack parent (stackedRef: until a review on the default branch) carries only by `link` (else its wait note):
// the range-diff of its own commits never sees the parent's, so `link` also needs the parent records of its reviewed head (parentRecord),
// every one naming the parent's reviewed head.
function chain(c, repo, members, out, tmp) {
  git(repo.path, 'fetch', '-q', 'origin');
  const def = baseRef(repo), n = members.length, lines = read();
  let parent = git(repo.path, 'rev-parse', def);
  const note = (slug, text) => { // cut as post cuts it, so an unchanged long conflict note matches the newest and is not posted again
    text = clean(text, 120);
    if (lastStackNote(read(), slug)?.text !== text) post('note', slug, text, repo.id);
  };
  git(repo.path, '-c', `core.hooksPath=${devNull}`, 'worktree', 'add', '-q', '--detach', tmp, parent);
  for (const [i, m] of [...members].entries()) {
    const dir = wtDir(c, repo, m.slug), branch = repo.branchPrefix + m.slug, own = git(repo.path, 'rev-parse', `refs/heads/${branch}`);
    const drop = (why) => { members.splice(members.indexOf(m), 1); leaveOut(out, m.slug, why); };
    const { base } = claimBase(repo, dir, m.slug), on = base.replace(/^origin\//, ''), below = members.slice(0, members.indexOf(m)).find((x) => x.branch === on);
    if (base !== def && !below) { drop(`stacked on ${on}, which is not below it in this stack`); continue; }
    const from = below && git(repo.path, 'merge-base', own, below.old); // re-parented: replay and compare its own commits only
    // A stack is involved (a `from` claim off the default branch no review on it cleared, an open parent): it stays at its own head, or carries only when the parent
    // is formed directly below it with every patch equal from the very head the child stands on and the parent's MERGE names (from ===
    // below.old), the child's parent records for `own` all name that head (refs alone would count a parent's dropped tail as the child's own
    // commits), and neither formed range holds a merge or binary change; the caller adds the child's own every-patch-equal range.
    const rec = formed(lines, m.slug), ref = refOf(repo, m.slug), up = stackedRef(repo, repo.path, lines, m.slug) || (base !== def && on);
    const recs = parentRecords(lines, m.slug, own);
    const stackedWhy = below ? `stacked on ${up} (wt new or wt rebase --base): its new head needs a new review`
      : `stacked on ${up} (no review on ${repo.defaultBranch} since its parent landed): run desk wt rebase ${m.slug} and get a new review`;
    const link = (head) => below?.formed === parent && from === below.old && recs.length > 0 && recs.every((p) => below.old.startsWith(p))
      && below.allSame && plain(repo, below.parent, below.formed) && plain(repo, parent, head);
    const stackedOn = Boolean(below); // below exists only for an open parent (so `up` holds): a moved member with one carried by `link`
    if (rec && !recordWhy(rec, { own, parent, ref }) && (!up || ref === own || link(ref)) && proven(repo, own, parent, ref, from)) {
      Object.assign(m, { dir, branch, old: own, formed: ref, reviewed: own, parent, moved: ref !== own, allSame: true, stackedOn }); // pick holds the MERGE on own
    } else {
      git(tmp, '-c', `core.hooksPath=${devNull}`, 'checkout', '-q', '-B', FORM_BRANCH, own);
      let r;
      try { r = rebaseOnto(repo, m.slug, tmp, FORM_BRANCH, parent, { from }); } catch (e) {
        if (!e.rebaseAborted) throw e;
        if (e.rebaseAborted.lock) { drop(e.message.trim().split('\n').at(-1)); continue; }
        const files = [...new Set([...e.message.matchAll(/^CONFLICT \([^)]*\): (?:Merge conflict in )?(\S+)/gm)].map((x) => x[1]))].join(', ') || 'see git rebase';
        drop(`rebase of ${branch} on ${parent} conflicts in ${files}; its worktree is unchanged`);
        note(m.slug, up ? waitText(up, repo.defaultBranch) : conflictText(parent, files));
        continue;
      }
      const why = r.noop ? '' : up && !(r.allSame && link(r.head)) ? stackedWhy : carryBlocked(read(), m.slug, r.reviewed, r.old) ? 'a blocker on the board' : r.carriable ? '' : `its rebase on ${parent.slice(0, 7)} changed a patch, so its MERGE cannot be carried`;
      if (why) { drop(why); note(m.slug, up ? waitText(up, repo.defaultBranch) : conflictText(parent, why)); continue; }
      git(repo.path, 'update-ref', `refs/desk/stack/${m.slug}`, r.head); // a noop too: its record is then current on the next run
      Object.assign(m, { dir, branch, old: own, formed: r.head, reviewed: r.reviewed, parent, moved: !r.noop, allSame: r.noop || r.allSame, cut: r.cut, stackedOn });
    }
    note(m.slug, recordText({ i: i + 1, n, parent, formed: m.formed, own, allSame: m.allSame }));
    parent = m.formed;
  }
}

// --ready's landing step: each member's worktree to its formed commit, compare-and-swap (still at its own head, clean; reset --keep refuses
// to drop a local change; a held lock that touched nothing is waited for, lockTries). m.head is set only once the worktree is there, so mergeStack's
// reset touches only moved ones; a failed reset that left index and tree at formed but HEAD old (half reset) is put back here: formed is in git.
// Each member's waiting wt finish is stopped first, as merge() does: run later in the landed worktree it would post a check the gate refuses. '' when every member is in place, else why the stack falls back.
function land(members) {
  console.log(`Stack old heads (to reset by hand): ${members.map((m) => `${m.slug} ${m.old}`).join(', ')}`);
  for (const m of members) {
    if (!still(m, m.old)) return `${m.branch}: ${LEFT}`;
    stopOlder(m.dir, m.slug, { wait: true });
    const { r } = m.formed === m.old ? { r: { status: 0 } } : lockTries(() => { try { return git(m.dir, 'reset', '-q', '--keep', m.formed), { status: 0 }; } catch (e) { return e; } }, () => still(m, m.old));
    if (r.status !== 0) { if (git(m.dir, 'rev-parse', 'HEAD') === m.old && !gitTry(m.dir, 'diff', '--quiet', m.formed).status && !gitTry(m.dir, 'diff', '--quiet', '--cached', m.formed).status) git(m.dir, 'read-tree', '--reset', '-u', m.old); throw r; } // half reset: back, refs untouched (a held ref lock caused it)
    m.head = m.formed;
  }
  return '';
}

// The tip's check, whole, with one retry of a failed check while CI is not red; '' when it passed whole with CI success, else why the stack falls back.
// A head whose newest line is already `passed (whole)` with CI success skips the check; finish still pushes and waits for CI, which
// mergeGates (origin/<tip branch> at the tip) and restoreTip's lease rely on.
async function tipRun(c, repo, tip) {
  const at = `tip ${tip.branch} (${tip.head.slice(0, 7)})`, was = process.env.DESK_CHECK_WHOLE, had = checkFor(read(), tip.slug, tip.head);
  const skipCheck = had?.state === 'passed' && had.scope === 'whole' && ciConclusion(repo, tip.head) === 'success' ? tip.head.slice(0, 7) : undefined;
  // shortcut: finish rethrows a failed check only after its CI wait, so the held slot can idle up to CI_WATCH_MS; upgrade: rethrow a tip's failed check before the CI wait (lib/wt.mjs).
  tipHold(true);
  try {
    for (let i = 0; ; i++) {
      try {
        const { ci } = await finish(c, tip.slug, { repo: repo.id, stackTip: true, stackParent: tip.parent, rebased: true, fromRebase: true, skipCheck });
        if (ci !== 'success') return `${at} CI is '${ci}'`;
        const t = checkFor(read(), tip.slug, tip.head);
        return t?.state === 'passed' && t.scope === 'whole' ? '' : `${at} check is ${t?.text ?? 'missing'}, not passed (whole)`;
      } catch (e) {
        if (checkFor(read(), tip.slug, tip.head)?.state !== 'failed') return `${at}: ${first(e)}`;
        if (i) return `${at} check failed twice`;
        const ci = ciConclusion(repo, tip.head);
        if (!['', 'success', 'running'].includes(ci)) return `${at} CI is '${ci}'`;
      }
    }
  } finally { tipHold(false); if (was === undefined) delete process.env.DESK_CHECK_WHOLE; else process.env.DESK_CHECK_WHOLE = was; } // finish leaves it set
}

// A review repo's tip run pushed the tip's own branch at the rebased head for its CI: push its old head back, so every member branch
// on origin ends the cut where it began. The lease holds only while the branch is where the run put it; a push someone made since stays.
function restoreTip(repo, tip, out) {
  const r = spawnSync('git', ['-C', repo.path, 'push', `--force-with-lease=refs/heads/${tip.branch}:${tip.head}`, 'origin', `${tip.old}:refs/heads/${tip.branch}`], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
  if (r.status !== 0) out.skipped.push(`${tip.slug} (origin/${tip.branch} not pushed back to its own head ${tip.old.slice(0, 7)}: ${r.stderr.trim().split('\n').at(-1)}; someone pushed it since the tip run, so it stays as it is)`);
}

// One repo's ready branches, into out.done, out.skipped and out.notes. Whatever stops the stack before its push (a returned reason or a
// throw) resets the members and merges them one at a time, except a lone member whose tip check failed; `run.pushed` switches that off.
// A review repo (`dir`: its findings folder) never falls back: the members are reset also after the push to the stack branch, and the
// tip's own branch is pushed back (restoreTip).
export async function mergeStack(c, repo, candidates, out, dir) {
  const run = { members: [], pushed: false }, review = repo.merge === 'review';
  let why, rejected;
  try { why = await stack(c, repo, candidates, run, out, dir); } catch (e) { why = first(e); } finally {
    // A lone member whose tip check failed has no plain path: rebase() would carry its old pass over the tree the check rejected.
    rejected = !run.pushed && run.members.length === 1 && run.members[0].head && checkFor(read(), run.members[0].slug, run.members[0].head)?.state === 'failed';
    if (!run.pushed || review) for (const m of run.members) { // back to the old heads; a member someone moved is not touched
      if (m.head && !still(m)) { out.skipped.push(`${m.slug} (${LEFT})`); m.left = true; continue; }
      if (m.head && m.head !== m.old) git(m.dir, 'reset', '-q', '--hard', m.old);
    }
    if (review && run.tip && run.tip.head !== run.tip.old) restoreTip(repo, run.tip, out);
  }
  if (review) return void (why && out.skipped.push(`stack (${why})`));
  if (run.pushed) { if (why) out.skipped.push(`stack close (${why}; the push is done)`); return; } // a throw in close(): fail the exit code, not the merge
  if (why) out.notes.push(`stack fell back: ${why}`);
  for (const m of run.members.filter((x) => !x.left)) {
    if (rejected) out.skipped.push(`${m.slug} (tip check failed twice)`);
    else await mergePlain(c, repo, m.slug, out);
  }
}

// Form, read each member's proof (validationGate), land, tip run, gates, push; '' when no member is left or the push is done, else why it fell back.
// A review repo ends in openStackPr after the gates: the main checkout and the default branch are not its business.
async function stack(c, repo, candidates, run, out, dir) {
  const main = repo.defaultBranch, { members } = run;
  const ok = candidates.filter(({ slug }) => {
    let w = claimWhy(read(), slug); // the holds: readyByRepo
    try { if (!w) notInside(wtDir(c, repo, slug)); } catch (e) { w = first(e); } // as merge() does: remove() could not delete a folder this process stands in
    if (w) out.skipped.push(`${slug} (${w})`);
    return !w;
  });
  formStack(c, repo, ok, out, members); // no head yet: nothing to reset, and a throw before the landing merges each plainly
  if (members.length < 1) return '';
  // m.formed, not m.head: the landing sets m.head to m.formed, and these run before it too.
  const carried = (lines) => members.filter((m) => m.moved).map((m) => carryLine(lines, m.slug, m.reviewed, m.formed, m.old, m.stackedOn ? 'stacked, both equal' : `clean rebase, ${m.cut ? `equal, ${m.cut} landed` : m.allSame ? 'every patch equal' : 'context changed'}`)).filter(Boolean);
  // The proofs need no tip result: read them as mergeGates will, before the landing, so a stale one costs no whole run and stops no
  // member's waiting finish. mergeGates reads them again after the tip run.
  const early = read(), earlyPending = carried(early);
  for (const m of members) {
    if (spawnSync('git', ['-C', repo.path, 'merge-base', '--is-ancestor', m.formed, baseRef(repo, true)]).status === 0) continue;
    try { validationGate([...early, ...earlyPending], m.slug, m.formed); } catch (e) { return `${m.branch}: ${first(e)}`; }
  }
  const landed = land(members);
  if (landed) return landed;
  const tip = run.tip = members.at(-1), t0 = Date.now(), why = await tipRun(c, repo, tip);
  if (why) return why;
  const lines = read(), pending = carried(lines);
  for (const m of members) {
    if (!still(m)) return `${m.branch}: ${LEFT}`;
    try { await channelRefuse(repo, m.slug, m.reviewed); mergeGates(c, repo, m.slug, m.branch, m.head, true, { parent: m.parent, tip: tip.head, tipSlug: tip.slug, tipBranch: tip.branch, reviewed: m.reviewed, pending }); }
    catch (e) { return `${m.branch}: ${first(e)}`; }
  }
  if (repo.merge === 'review') return openStackPr(c, repo, members, tip, dir, run, out);
  if (git(repo.path, 'branch', '--show-current') !== main || git(repo.path, 'status', '--porcelain')) return `main checkout ${repo.path} must be on ${main} and clean`;
  if (spawnSync('git', ['-C', repo.path, 'merge-base', '--is-ancestor', main, tip.head]).status !== 0) return `${main} in ${repo.path} is not behind the tip ${tip.head.slice(0, 7)}: it holds commits origin/${main} does not`;
  const slugs = new Set(members.map((m) => m.slug)), others = members.map((m) => overlapping(m.slug).filter((s) => !slugs.has(s))); // before the push: afterwards the diffs are empty
  const push = spawnSync('git', ['-C', repo.path, 'push', 'origin', `${tip.head}:refs/heads/${main}`], { stdio: ['ignore', 'inherit', 'pipe'], encoding: 'utf8' });
  if (push.status !== 0) return `push of ${tip.head.slice(0, 7)} to origin/${main} refused: ${push.stderr.trim().split('\n').at(-1)}`;
  run.pushed = true;
  await close(c, repo, members, pending, others, t0, out);
  return '';
}

// After the push: the main checkout, the carried MERGEs, the board lines, the todos, the worktrees, the desk state commit.
async function close(c, repo, members, pending, others, t0, out) {
  const main = repo.defaultBranch, tip7 = members.at(-1).head.slice(0, 7), n = members.length;
  const base = git(repo.path, 'rev-parse', 'HEAD'); // DESK_BASE: before the fast-forward below
  if (spawnSync('git', ['-C', repo.path, 'merge', '-q', '--ff-only', members.at(-1).head], { stdio: 'inherit' }).status !== 0)
    console.warn(`warning: origin/${main} is at ${tip7} but the main checkout ${repo.path} cannot fast-forward to it; fix it by hand`);
  for (const m of members) landed(repo, m.slug, base, members.at(-1).head);
  for (const l of pending) post('verdict', l.slug, l.text, repo.id, l.agent, l.from);
  for (const m of members.slice(0, -1)) post('check', m.slug, `${m.head.slice(0, 7)} stacked: whole pass on ${tip7}`, repo.id);
  const left = members.filter((m) => !still(m)).map((m) => m.slug); // merged, but its worktree holds work the stack never saw
  await closeMembers(c, repo, members, (m, i) => `${main}=${tip7}; stack ${i + 1}/${n}, own ${m.head.slice(0, 7)}; ${others[i].length ? `rebase before your own merge: overlaps ${others[i].join(', ')}` : 'no open branch overlaps'}`, out, (m) => left.includes(m.slug));
  out.notes.push(`stacked: ${n}, whole run on ${tip7} (${Math.round((Date.now() - t0) / 60e3)} min), ${n - 1} whole runs saved${left.length ? `; left alone after the merge: ${left.join(', ')}` : ''}`);
}

// Merged members, each into out.done with a `merged` line (textFor(m, i)), its todos done and its worktree removed, except one `stays`
// keeps (only the line); then one desk state commit for what closeMerged left: a stayed member's line, a close that threw.
export async function closeMembers(c, repo, members, textFor, out, stays = () => false) {
  for (const [i, m] of members.entries()) {
    out.done.push(m.slug);
    if (stays(m)) { post('merged', m.slug, textFor(m, i), repo.id); continue; }
    try { await closeMerged(c, repo, m.slug, {}, textFor(m, i), undefined, { commit: false }); } catch (e) { console.warn(`warning: ${m.slug} is merged but not removed: ${first(e)}`); }
  }
  if (members.length) commitDeskState(c, members.map((m) => m.slug).join(' '), 'merged');
}

// desk wt stack [--repo <id>]: form each stacking repo's ready branches (formStack), with no tip run, push, PR or verdict other than pick's
// head carry, a review repo too. Exit 1 when a branch was skipped (held, a conflict, a patch that cannot carry, a failed pick).
export function stackCmd(c, slug, f) {
  if (slug) throw new Error('wt stack takes no slug: it forms every ready branch of the repo (--repo <id>)');
  const out = { done: [], skipped: [], notes: [] };
  for (const [repo, ws] of readyByRepo(c, f, out)) {
    if (!ws.length) continue;
    if (!stacks(repo, ws)) { out.notes.push(`${repo.id} does not stack (no check, gh or origin, or a lone branch ${repo.merge === 'review' ? 'in a review repo' : 'without wholeCheck batch'})`); continue; }
    out.done.push(...formStack(c, repo, ws, out).map((m) => m.slug));
  }
  console.log(`formed: ${out.done.join(', ') || '-'}; skipped: ${out.skipped.join(', ') || '-'}${out.notes.map((n) => `; ${n}`).join('')}`);
  process.exitCode = out.skipped.length ? 1 : 0;
}
