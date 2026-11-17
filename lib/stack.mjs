// wt merge --ready for a repo with one or more ready branches (a wave): stack them (each rebased onto the one below it), run the check
// once, whole, on the top one (the tip), and push the tip to the default branch. A refusal before that push resets every member to its
// old head and merges them one at a time, each by wt rebase then wt merge.
import { execFileSync, spawnSync } from 'node:child_process';
import { wtDir, baseRef } from './config.mjs';
import { resolveSettings } from './settings.mjs';
import { mergeOk, checkBlock, checkFor, validationBlock, unprovenText, openClaims, post, read, holdOf } from './board.mjs';
import { overlaps, changedMap, bookkeeping } from './overlap.mjs';
import { me } from './common.mjs';
import { tierOf } from './lenses.mjs';
import { ciConclusion } from './wt-ci.mjs';
import { openStackPr } from './stack-pr.mjs';
import { rebaseOnto, carryLine, carryBlocked, finish, mergeGates, checkWhy, cleanWt, notInside, overlapping, rebase, merge, closeMerged, commitDeskState } from './wt.mjs';

const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const first = (e) => e.message.trim().split('\n')[0];
const LEFT = 'left alone: its HEAD or tree changed during the stack';

// Why a branch is skipped before anything runs ('' when none): read fresh, so a claim posted during an earlier branch's CI wait counts.
function heldWhy(slug) {
  const lines = read(), holder = openClaims(lines).find((x) => x.slug === slug && x.from !== me()), hold = holdOf(lines, slug);
  return holder ? `claimed by session ${holder.from}` : hold ? `held: ${hold}` : '';
}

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

// The branches the stack may hold: on their current head a MERGE at the review tier of base...head (tierOf), a clean check, CI
// success, no unverified claim and no unproven head.
function pick(c, repo, candidates, out) {
  const lines = read(), tasks = resolveSettings(c).tasks;
  return candidates.filter(({ slug }) => {
    try {
      const { dir, branch } = cleanWt(c, slug, { repo: repo.id }), sha = git(dir, 'rev-parse', 'HEAD'), at = `${branch} (${sha.slice(0, 7)})`;
      notInside(dir); // as merge() does: remove() could not delete a folder this process stands in
      const why = mergeOk(lines, slug, sha, tierOf(tasks, repo, baseRef(repo), sha));
      if (why) throw new Error(`merge blocked: ${why}`);
      const blocked = checkWhy(checkBlock(lines, slug, sha, true), at, slug);
      if (blocked) throw new Error(blocked);
      const ci = ciConclusion(repo, sha);
      if (ci !== 'success') throw new Error(`CI on ${at} is '${ci}', not success`);
      const proof = validationBlock(lines, slug, () => false, sha);
      if (proof?.why === 'unverified') throw new Error(`${slug} has claims not verified: run desk wt prove ${slug}`);
      if (proof?.why === 'unproven') throw new Error(unprovenText(slug, proof.detail));
      return true;
    } catch (e) { out.skipped.push(`${slug} (${first(e)})`); return false; }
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

// Rebase each member onto the one below it (the first onto the default branch), filling in its heads. A moved branch stays only when
// its MERGE can be carried; one that conflicts or cannot carry is reset, dropped and skipped, and the next goes onto the same parent.
// A member a throw leaves unfilled has nothing to reset and takes the plain path.
function chain(c, repo, members, out) {
  console.log(`Stack old heads (to reset by hand): ${members.map(({ slug }) => `${slug} ${git(wtDir(c, repo, slug), 'rev-parse', 'HEAD')}`).join(', ')}`);
  git(repo.path, 'fetch', '-q', 'origin');
  let parent = git(repo.path, 'rev-parse', baseRef(repo));
  for (const m of [...members]) {
    const dir = wtDir(c, repo, m.slug), branch = repo.branchPrefix + m.slug, drop = (why) => { members.splice(members.indexOf(m), 1); out.skipped.push(`${m.slug} (${why})`); };
    let r;
    try { r = rebaseOnto(repo, m.slug, dir, branch, parent); } catch (e) {
      if (!e.rebaseAborted) throw e;
      drop(e.message.trim().split('\n').at(-1));
      continue;
    }
    Object.assign(m, { dir, branch, old: r.old, head: r.head, reviewed: r.reviewed, parent, moved: !r.noop, allSame: r.allSame });
    const why = r.noop ? '' : carryBlocked(read(), m.slug, r.reviewed, r.old) ? 'a blocker on the board' : r.carriable ? '' : `its rebase on ${parent.slice(0, 7)} changed a patch, so its MERGE cannot be carried`;
    if (why) { git(dir, 'reset', '-q', '--hard', r.old); drop(why); continue; }
    parent = r.head;
  }
}

// The tip's check, whole, with one retry of a failed check while CI is not red; '' when it passed whole with CI success, else why the stack falls back.
async function tipRun(c, repo, tip) {
  const at = `tip ${tip.branch} (${tip.head.slice(0, 7)})`, was = process.env.DESK_CHECK_WHOLE;
  try {
    for (let i = 0; ; i++) {
      try {
        const { ci } = await finish(c, tip.slug, { repo: repo.id, stackTip: true, rebased: true, fromRebase: true });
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
  } finally { if (was === undefined) delete process.env.DESK_CHECK_WHOLE; else process.env.DESK_CHECK_WHOLE = was; } // finish leaves it set
}

// A review repo's tip run pushed the tip's own branch at the rebased head for its CI: push its old head back, so every member branch
// on origin ends the cut where it began. The lease holds only while the branch is where the run put it; a push someone made since stays.
function restoreTip(repo, tip, out) {
  const r = spawnSync('git', ['-C', repo.path, 'push', `--force-with-lease=refs/heads/${tip.branch}:${tip.head}`, 'origin', `${tip.old}:refs/heads/${tip.branch}`], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
  if (r.status !== 0) out.skipped.push(`${tip.slug} (origin/${tip.branch} not pushed back to its own head ${tip.old.slice(0, 7)}: ${r.stderr.trim().split('\n').at(-1)}; someone pushed it since the tip run, so it stays as it is)`);
}

const still = (m) => { try { return git(m.dir, 'rev-parse', 'HEAD') === m.head && !git(m.dir, 'status', '--porcelain'); } catch { return false; } };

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

// Pick, order, chain, tip run, gates, push; '' when no member is left or the push is done, else why it fell back.
// A review repo ends in openStackPr after the gates: the main checkout and the default branch are not its business.
async function stack(c, repo, candidates, run, out, dir) {
  const main = repo.defaultBranch, { members } = run;
  const picked = pick(c, repo, candidates.filter(({ slug }) => { const w = heldWhy(slug); if (w) out.skipped.push(`${slug} (${w})`); return !w; }), out);
  members.push(...picked.map(({ slug }) => ({ slug }))); // no head yet: nothing to reset, and a throw before the chain fills them merges each plainly
  if (members.length < 1) return '';
  members.splice(0, members.length, ...order(repo, picked).map(({ slug }) => ({ slug })));
  chain(c, repo, members, out);
  if (members.length < 1) return '';
  const tip = run.tip = members.at(-1), t0 = Date.now(), why = await tipRun(c, repo, tip);
  if (why) return why;
  const lines = read(), pending = members.filter((m) => m.moved).map((m) => carryLine(lines, m.slug, m.reviewed, m.head, m.old, `clean rebase, ${m.allSame ? 'every patch equal' : 'context changed'}`)).filter(Boolean);
  for (const m of members) {
    if (!still(m)) return `${m.branch}: ${LEFT}`;
    try { mergeGates(c, repo, m.slug, m.branch, m.head, true, { parent: m.parent, tip: tip.head, tipSlug: tip.slug, tipBranch: tip.branch, reviewed: m.reviewed, pending }); }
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
  if (spawnSync('git', ['-C', repo.path, 'merge', '-q', '--ff-only', members.at(-1).head], { stdio: 'inherit' }).status !== 0)
    console.warn(`warning: origin/${main} is at ${tip7} but the main checkout ${repo.path} cannot fast-forward to it; fix it by hand`);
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
