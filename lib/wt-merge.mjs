// The merge side of `desk wt`: the merge gates, `wt merge` (plain, --into, merge: "review") and `wt merge --ready` (lib/wt.mjs holds the rest).
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { SLUG, locate, wtDir, worktreeList, hasOrigin, baseRef } from './config.mjs';
import { landed } from './wt-env.mjs';
import { resolveSettings } from './settings.mjs';
import { doneSlug, todos, OPEN, gateId } from './todo.mjs';
import { mergeOk, headBlock, lastVerdict, rawVerdict, counts, parseVerdict, openClaims, post, read, checkFor, checkBlock, cycle, holdOf } from './board.mjs';
import { wholeGate } from './whole.mjs';
import { me, samePath, wtState } from './common.mjs';
import { mergeGuard } from './guard.mjs';
import { gateTier } from './lenses.mjs';
import { PROSE } from './patch.mjs';
import { overlaps, changedMap } from './overlap.mjs';
import { remoteLines, publish, budgetMs } from './comms-events.mjs';
import { channelGate } from './merge-channel.mjs';
import { validationGate } from './prove.mjs';
import { mergeStack, mergePlain, readyByRepo, stacks } from './stack.mjs';
import { reviewReady, stackRepos, refuseStacked, prInputs } from './stack-pr.mjs';
import { gh, ghBody, ciConclusion } from './wt-ci.mjs';
import { prBody, prTitle } from './pr-body.mjs';
import { authorGate } from './author.mjs';
import { git, gitOk, run, registered, notInside, notPr, remove, worktreeOf } from './wt.mjs';

// The done note wt merge <slug> --into <into's branch> leaves on the source's todos; fragmentGate reads it back.
const intoNote = (into, slug) => `merged into ${into} (${slug})`;

// A branch off a base that keeps changelog.d/ carries a changelog.d/T-<n>.md fragment, unless its started todos are all docs
// (or, with none started, it changes only prose files). With todos started, <n> is the gate id of one of them: a fragment added
// under another number refuses, one only changed under another number neither refuses nor counts. A pure rename (the same diff deletes the base's T-<old>.md, the text is unchanged, and todo <old>'s gate id is the new number) neither refuses nor counts. The gate ids of todos closed by
// wt merge <src> --into this branch (or into a branch merged into it) count too: their fragments came with the merge.
export function fragmentGate(repo, slug, branch, sha, base) {
  if (!gitOk(repo.path, 'cat-file', '-e', `${base}:changelog.d`)) return;
  const all = [...todos().values()], mine = all.filter((x) => x.slug === slug && OPEN.has(x.status)), ids = new Set(mine.map(gateId)), counted = new Set(ids);
  for (const into = [branch]; into.length;) {
    const b = into.pop();
    for (const x of all) if (x.status === 'done' && !counted.has(gateId(x)) && x.notes.some((n) => n.endsWith(intoNote(b, x.slug)))) { counted.add(gateId(x)); into.push(repo.branchPrefix + x.slug); }
  }
  // --no-renames: a base fragment renamed to another number is an added file, not one git hides as R
  const diff = git(repo.path, 'diff', '--raw', '--no-renames', '--abbrev=40', '--diff-filter=ADM', `${base}...${sha}`).split('\n').filter(Boolean).map((l) => { const [meta, f] = l.split('\t'), p = meta.split(' '); return [p[4], f, p[2], p[3]]; });
  const rows = diff.filter(([status]) => status !== 'D');
  const gone = diff.filter(([status]) => status === 'D').map(([, f, blob]) => [/^changelog\.d\/(T-\d+)\.md$/.exec(f)?.[1], blob]).filter(([old]) => old);
  // A pure rename: the same diff deletes the base fragment of a todo whose home is the new number, with the same text (both blobs come from this one diff).
  const renamed = (blob, n) => gone.some(([old, oldBlob]) => oldBlob === blob && all.some((x) => x.id === old && gateId(x) === n));
  const frags = rows.map(([status, f, , blob]) => [status, f, /^changelog\.d\/(T-\d+)\.md$/.exec(f)?.[1], blob]).filter(([status, , n, blob]) => n && !(status === 'A' && renamed(blob, n)));
  const stray = mine.length && frags.find(([status, , n]) => status === 'A' && !counted.has(n));
  if (stray) throw new Error(`${stray[1]} on ${branch} names no todo started on ${slug}: rename it to ${[...ids].map((n) => `changelog.d/${n}.md`).join(' or ')}`);
  if (frags.some(([, , n]) => !mine.length || counted.has(n))) return;
  if (mine.length ? mine.every((x) => x.kind === 'docs') : rows.every(([, f]) => PROSE.test(f))) return;
  throw new Error(`no changelog.d fragment on ${branch}: the scribe writes changelog.d/T-<n>.md`);
}

export const checkWhy = (state, at, slug) => ({
  failed: `check on ${at} failed; fix it and desk wt finish ${slug}`,
  running: `check on ${at} is still running; wait for desk wt finish ${slug}, or re-run it if it died`,
  queued: `check on ${at} is waiting for a check slot; wait for desk wt finish ${slug}, or re-run it if it died`,
  none: `no check line for ${at}: run desk wt finish ${slug}`,
})[state];

// A stack member's own check gate on `sha`, for pick() and mergeGates alike (T-1244): a failed or running check refuses; with gh, CI
// success stands in for a missing or queued one, else the CI text. Without gh, checkWhy's text as for any merge.
export function memberCheckWhy(repo, lines, slug, branch, sha) {
  const state = checkBlock(lines, slug, sha, !!repo.check), at = `${branch} (${sha.slice(0, 7)})`;
  if (!repo.gh || state === 'failed' || state === 'running') return checkWhy(state, at, slug);
  if (!state) return;
  const ci = ciConclusion(repo, sha);
  if (ci !== 'success') return `CI on ${at} is '${ci}', not success`;
}

const refuseHeld = (lines, slug) => {
  const hold = holdOf(lines, slug);
  if (hold) throw new Error(`${slug} is held: ${hold}; lift it with desk wt unhold ${slug}`);
};

// A channel note for `slug` (channelGate reads the holds back), awaited: true when the service stored it. The board line's id when there is one.
const note = (repo, slug, text, id) => publish('note', slug, repo.id, id || randomBytes(8).toString('hex'), text, budgetMs());
const onChannel = (c) => c.services?.comms?.backend === 'http';
// wt hold and wt unhold post the notes holdOf reads, the first board gate, for a worktree here; on an http backend they also send them to
// the team channel, where no worktree is needed. --all is a channel note on the slug merge-hold only. Any session may hold or lift any branch: a hold only ever blocks.
function holdTarget(c, slug, f) {
  const repo = locate(c, slug, f.repo), here = !f.all && existsSync(wtDir(c, repo, slug));
  if (!here && !f.all && !onChannel(c)) worktreeOf(c, slug, f); // its no-worktree refusal
  return { repo, here };
}
const noNote = (slug, f) => new Error(f.all ? 'not sent to the team channel: nothing changed' : `no worktree of ${slug} here and the team channel took no note: nothing changed`);
const tail = (c, sent, ok) => (!onChannel(c) ? '' : sent ? ok : '; not sent to the team channel');
export async function hold(c, slug, f, why) {
  if (!why) throw new Error('usage: desk wt hold <slug> "<why>"');
  const { repo, here } = holdTarget(c, slug, f), id = here && post('note', slug, `hold: ${why}`, repo.id);
  if (here && !id) throw new Error(`the hold on ${slug} was not posted`);
  const sent = onChannel(c) && await note(repo, slug, `hold: ${why}`, id);
  if (!here && !sent) throw noNote(slug, f);
  console.log(f.all ? `every merge of ${repo.id} is held: ${why}; for 8 h, on every desk` : `${slug} is held: ${why}${tail(c, sent, '; other desks hold it for 8 h')}`);
}
export async function unhold(c, slug, f) {
  const { repo, here } = holdTarget(c, slug, f), held = here && holdOf(read(), slug), id = held && post('note', slug, 'hold lifted', repo.id);
  if (held && !id) throw new Error(`the hold on ${slug} was not lifted`);
  const sent = onChannel(c) && await note(repo, slug, 'hold lifted', id);
  if (!here && !sent) throw noNote(slug, f);
  console.log(f.all ? `merge hold of ${repo.id} lifted` : !here ? `${slug}: hold lifted on the team channel` : `${slug} ${held ? 'hold lifted' : 'is not held'}${tail(c, sent, '; hold lifted on the team channel')}`);
}

// The team channel's gate (channelGate) on `sha`, before the board's: another desk's hold or open verdict refuses the merge.
export async function channelRefuse(repo, slug, sha) {
  const why = await channelGate(repo, slug, sha);
  if (why) throw new Error(`merge blocked: ${why}`);
}

// The gates every merge passes: not held, pushed, no failed check, CI green, a board verdict for exactly this head. `stack` (lib/stack.mjs only,
// no command passes it): { parent, tip, tipSlug, tipBranch, reviewed, pending }. The tip covers the pushed head, CI and the whole gate;
// the member keeps its own check (CI success in place of a missing or queued one, with gh) and CI on `reviewed`, its MERGE (with
// the unposted carried lines `pending`), validation, and its fragment and diff guard on parent...sha. No gate reads a `stacked:` line.
export function mergeGates(c, repo, slug, branch, sha, remote, stack) {
  refuseHeld(read(), slug);
  const pushed = stack ? [stack.tipBranch, stack.tip] : [branch, sha];
  if (remote && (!gitOk(repo.path, 'rev-parse', '--verify', '-q', `origin/${pushed[0]}`) || git(repo.path, 'rev-parse', `origin/${pushed[0]}`) !== pushed[1]))
    throw new Error(`${pushed[0]} has unpushed commits; run desk wt finish ${stack?.tipSlug ?? slug} first`);
  const tip7 = stack?.tip.slice(0, 7);
  if (stack && !gitOk(repo.path, 'merge-base', '--is-ancestor', sha, stack.tip)) throw new Error(`${branch} (${sha.slice(0, 7)}) is not in the stack tip ${tip7}`);
  const fresh = read(), lines = stack ? [...fresh, ...stack.pending] : fresh, at = `${branch} (${sha.slice(0, 7)})`;
  const own = checkBlock(lines, slug, sha, !!repo.check); // under a stack the new head has no check line of its own: the tip's run is its check
  const blocked = checkWhy(stack && (own === 'none' || sha === stack.reviewed) ? undefined : own, at, slug) // memberCheckWhy covers an unmoved head
    ?? (stack && memberCheckWhy(repo, lines, slug, branch, stack.reviewed));
  if (blocked) throw new Error(blocked);
  if (stack) {
    const t = checkFor(lines, stack.tipSlug, stack.tip);
    if (t?.state !== 'passed' || t.scope !== 'whole') throw new Error(`stack tip ${stack.tipBranch} has no ${tip7} passed (whole) line${t ? `; its newest is ${t.text}` : ''}`);
    const late = mergeOk(fresh, slug, stack.reviewed); // a pending carry counts only while the reviewed MERGE is still the newest verdict
    if (late) throw new Error(`merge blocked: ${late}`);
  }
  if (repo.gh) {
    for (const [name, s] of stack ? [[branch, stack.reviewed], [stack.tipBranch, stack.tip]] : [[branch, sha]]) {
      const ci = ciConclusion(repo, s);
      if (ci !== 'success') throw new Error(`CI on ${name} (${s}) is '${ci}', not success`);
    }
  } else console.log(`No gh repo in desk.config.json for ${repo.id}: CI gate skipped.`);
  // A sha the base already holds passed these when it landed; a rerun after a failed close must still close (base...sha is empty then).
  const base = baseRef(repo, remote), from = stack?.parent ?? base;
  if (!gitOk(repo.path, 'merge-base', '--is-ancestor', sha, base)) {
    fragmentGate(repo, slug, branch, sha, from);
    authorGate(repo.path, branch, sha, from);
    mergeGuard(repo, sha, from);
    validationGate(lines, slug, sha);
    wholeGate(repo, lines, stack?.tip ?? sha, base, stack?.tipSlug ?? slug);
  }
  // The review gate: the newest board verdict must be MERGE for exactly this head, at the tier of from...sha (gateTier).
  const why = mergeOk(lines, slug, sha, gateTier(resolveSettings(c).tasks, repo, from, sha, base));
  const raw = rawVerdict(lines, slug);
  const skipped = raw && !counts(raw) ? `; the newest verdict "${raw.text}" was posted by ${raw.agent ?? 'unknown'}, and a MERGE counts only from a reviewer, a verifier or the main session${raw.stamped ? '' : '; it has no plugin stamp: the merge ran in the same call as the post (run it in its own call), the post ran in the background or through Monitor, the command did not name desk as plain words (`bash -c "./desk ..."`, a desk path in a variable), the agent-desk plugin is off or its function hooks are (CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1), the plugin or the desk CLI is out of date (update both and restart the session), or the plugin\'s hooks stopped in the session that ran the agent'}` : '';
  // A blocker on the head names its own way out (a new commit, or an override); a plain MERGE would not clear it.
  if (why) {
    const next = unstampedMerge(lines, slug, () => sha) ? `; next: ${restamp(slug)}` : headBlock(lines, slug, sha) || /^(MERGE by |no verdict at the review tier)/.test(why) ? '' : `; after a clean review a reviewer or verifier posts "MERGE @${sha} by <model>/<effort>"`;
    throw new Error(`merge blocked: ${why}${skipped}${next}`);
  }
  const v = lastVerdict(lines, slug);
  if ((v.agent ?? 'unknown') === 'unknown') console.warn(`warning: "${v.text}" has no agent stamp (posted outside the Claude plugin); it counts as the owner's`);
}

// `gh pr list` answers [] with exit 0 for no PR, so any failure is a real one: stop, never go on without it.
export function prsFor(repo, branch) {
  try { return JSON.parse(gh(repo, 'pr', 'list', '--head', branch, '--state', 'all', '--json', 'number,state,headRefOid,url,isCrossRepository,mergeCommit,title')).filter((p) => !p.isCrossRepository); } // --head matches the branch name only: a fork's PR from the same name is not ours
  catch (e) { throw new Error(`${e.code === 'ENOENT' ? 'gh is not installed' : `gh pr list failed: ${String(e.stderr ?? e.message).trim()}`}; nothing was merged`); }
}

// When the desk is the top level of its own git repository, commit its state files (the archive's todo.jsonl files that desk
// tidy --apply moved lines to, and board.jsonl if tracked) as `<slug> <word>`. Only those paths: `--only` leaves other staged
// files staged, and archive/*/context/ stays as the desk keeps context/. Never fails the caller: the work is already closed.
export function commitDeskState(c, slug, word) {
  const q = (...a) => spawnSync('git', ['-C', c.home, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const top = q('rev-parse', '--show-toplevel');
  if (top.status !== 0 || samePath(top.stdout.trim()) !== samePath(c.home)) return;
  const tracked = q('ls-files', '--', 'board.jsonl').stdout.trim() !== '';
  // -uall: an untracked archive/ would show as one folder, context and all
  const listed = q('status', '--porcelain', '-uall', '--', 'todo.jsonl', 'decisions.jsonl', ':(glob)archive/*/todo.jsonl', ...(tracked ? ['board.jsonl'] : []));
  const paths = listed.stdout.split('\n').filter(Boolean).map((l) => l.slice(3));
  if (!paths.length) return;
  const steps = [['add', '--', ...paths], ['diff', '--cached', '--quiet', 'HEAD', '--', ...paths], ['commit', '-q', '--only', '-m', `${slug} ${word}`, '--', ...paths]];
  for (const [i, a] of steps.entries()) {
    const r = q(...a);
    if (i === 1 && r.status === 0) return; // a concurrent merge already committed these
    if (i === 1 ? r.status > 1 : r.status !== 0) return void console.warn(`warning: desk state not committed: ${(r.stderr || r.stdout || r.error?.message || '').split('\n')[0]}; commit ${paths.join(' ')} by hand`);
  }
}

// The close after the merge happened elsewhere: the local branch may share no commits with its base, hence merged.
export async function closeMerged(c, repo, slug, f, text, note, { commit = true } = {}) {
  post('merged', slug, text, repo.id);
  doneSlug(slug, note); // todos started with --slug close on merge
  await remove(c, slug, { ...f, repo: repo.id, afterMerge: true, merged: true });
  if (commit) commitDeskState(c, slug, 'merged');
}

// merge: "review": the desk opens the PR and a person merges it on the server. Returning here is what
// keeps this path off the fast-forward and push below.
async function mergeReview(c, repo, slug, f) {
  const main = repo.defaultBranch, branch = repo.branchPrefix + slug, remote = hasOrigin(repo);
  if (!repo.gh || !remote) throw new Error(`merge: review needs gh and origin on ${repo.id}; nothing was merged`);
  refuseStacked(repo, slug);
  run('git', ['-C', repo.path, 'fetch', '-q', 'origin'], undefined, 'git fetch failed; nothing was merged');
  const sha = git(repo.path, 'rev-parse', `refs/heads/${branch}`);
  const prs = prsFor(repo, branch);
  const pr = prs.find((p) => p.state === 'OPEN') ?? prs.toSorted((a, b) => b.number - a.number)[0];
  // A failed fetch counts as no proof: FETCH_HEAD would still be the previous fetch's.
  const holdsHead = pr?.state === 'MERGED' && gitOk(repo.path, 'fetch', '-q', 'origin', `pull/${pr.number}/head`) && gitOk(repo.path, 'merge-base', '--is-ancestor', sha, 'FETCH_HEAD');
  if (holdsHead) {
    const hold = holdOf(read(), slug); // the merged line closeMerged posts ends the hold's cycle
    if (hold) console.log(`${slug} was held when it merged: ${hold}`); // not refused: the code is on the default branch already
    return await closeMerged(c, repo, slug, f, `PR #${pr.number}`);
  }
  if (pr?.state === 'CLOSED' && pr.headRefOid === sha) throw new Error(`PR #${pr.number} was closed unmerged at this head; add commits and get a new verdict, or desk wt discard ${slug}`);
  if (pr?.state === 'OPEN' && !f.findings) { console.log(`PR #${pr.number} is ${pr.state}: ${pr.url}`); return; }
  await channelRefuse(repo, slug, sha);
  mergeGates(c, repo, slug, branch, sha, remote);
  if (!f.findings) throw new Error(`no open PR for ${branch}: pass --findings <file> with the review's findings; nothing was created`);
  let findings;
  try { findings = readFileSync(f.findings, 'utf8'); } catch (e) { throw new Error(`cannot read ${f.findings}: ${e.message}; nothing was sent`); }
  const inputs = prInputs(repo, slug, sha, findings), body = prBody(inputs), title = prTitle(inputs.todos, slug);
  if (pr?.state === 'OPEN') {
    ghBody(repo, body, 'pr', 'edit', String(pr.number), '--title', title);
    post('note', slug, `PR #${pr.number} updated @${sha.slice(0, 7)}`, repo.id);
    console.log(pr.url);
    return;
  }
  const url = ghBody(repo, body, 'pr', 'create', '--base', main, '--head', branch, '--title', title).trim();
  post('note', slug, `PR #${/\/pull\/(\d+)/.exec(url)?.[1] ?? '?'} opened @${sha.slice(0, 7)}`, repo.id);
  console.log(url);
}

// Merge one worktree's branch into another's, on any policy: the target's own wt merge gates the combined head.
async function mergeInto(c, repo, slug, f) {
  if (f.findings) throw new Error('--findings goes with a PR, not with --into');
  if (!SLUG.test(f.into) || f.into === slug) throw new Error('--into needs the slug of another worktree');
  const source = wtDir(c, repo, slug), target = wtDir(c, repo, f.into), branch = repo.branchPrefix + slug, into = repo.branchPrefix + f.into;
  if (!existsSync(source)) throw new Error(`no worktree at ${source}`);
  if (!existsSync(target) || !registered(repo, target)) throw new Error(`no worktree of ${repo.id} at ${target}; --into needs both in the same repo`);
  notInside(source);
  for (const dir of [source, target]) if (git(dir, 'status', '--porcelain')) throw new Error(`${dir} has uncommitted changes`);
  if (git(target, 'branch', '--show-current') !== into) throw new Error(`${target} must be on ${into}`);
  const lines = read();
  for (const s of [slug, f.into]) refuseHeld(lines, s); // --force passes a claim, never a hold
  const holder = openClaims(lines).find((x) => (x.slug === slug || x.slug === f.into) && x.from !== me());
  if (holder && !f.force) throw new Error(`${holder.slug} is claimed by session ${holder.from}; ask it, or pass --force`);
  // Already an ancestor: a person resolved the merge by hand, or a re-run after a failed close.
  if (!gitOk(repo.path, 'merge-base', '--is-ancestor', branch, into)) {
    const r = spawnSync('git', ['-C', target, 'merge', '--no-edit', branch], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status !== 0) {
      const files = git(target, 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
      // No MERGE_HEAD: git refused before starting (an untracked file in the way), so nothing to undo.
      if (gitOk(target, 'rev-parse', '-q', '--verify', 'MERGE_HEAD')) git(target, 'merge', '--abort');
      throw new Error(`${branch} does not merge into ${into}${files.length ? `: conflict in ${files.join(', ')}` : `: ${r.stderr.trim()}`}; both are as they were. Merge by hand in ${target}, then re-run`);
    }
  }
  await closeMerged(c, repo, slug, f, `into ${into}`, intoNote(into, slug));
}

// The other open worktrees that changed a file this one changed. A failure counts as none: it never blocks a merge.
export function overlapping(slug) {
  try {
    return overlaps(changedMap()).map((l) => /^(\S+) \+ (\S+): /.exec(l)).filter((m) => m && (m[1] === slug || m[2] === slug)).map((m) => (m[1] === slug ? m[2] : m[1]));
  } catch { return []; }
}

export async function merge(c, slug, f) {
  const repo = locate(c, slug, f.repo), main = repo.defaultBranch, branch = repo.branchPrefix + slug;
  notPr(slug, repo);
  if (f.into) { notPr(f.into, repo); return await mergeInto(c, repo, slug, f); }
  if (!existsSync(wtDir(c, repo, slug))) throw new Error(`no worktree at ${wtDir(c, repo, slug)}`);
  notInside(wtDir(c, repo, slug));
  await remoteLines(slug);
  if (repo.merge === 'review') return await mergeReview(c, repo, slug, f);
  const remote = hasOrigin(repo);
  if (remote) run('git', ['-C', repo.path, 'fetch', '-q', 'origin'], undefined, 'git fetch failed');
  const sha = git(repo.path, 'rev-parse', `refs/heads/${branch}`); // the one sha every gate checks and the merge takes
  await channelRefuse(repo, slug, sha);
  mergeGates(c, repo, slug, branch, sha, remote);
  const { branch: on, head: base, dirty } = wtState(repo.path); // base is DESK_BASE: before this call moves the checkout
  if (on !== main || dirty) throw new Error(`main checkout ${repo.path} must be on ${main} and clean`);
  if (remote) run('git', ['-C', repo.path, 'merge', '-q', '--ff-only', `origin/${main}`], undefined, `main checkout cannot fast-forward to origin/${main}`);
  const others = overlapping(slug); // before the push: afterwards this branch's diff against the base is empty
  const notFf = `${branch} is not a fast-forward of ${main}; run desk wt rebase ${slug} (rebases on ${baseRef(repo, remote)}, pushes, waits for CI), then get a new review`;
  if (remote) {
    // Push first: a failed push leaves the default branch no further than origin. A sha origin already holds skips check and push, so a rerun after a failed local step closes the work even once origin moved on.
    if (!gitOk(repo.path, 'merge-base', '--is-ancestor', sha, `origin/${main}`)) {
      if (!gitOk(repo.path, 'merge-base', '--is-ancestor', main, sha)) throw new Error(notFf);
      await note(repo, slug, `merging @${sha.slice(0, 7)}`); // awaited: the sync git calls below would hold a detached send past the push
      run('git', ['-C', repo.path, 'push', 'origin', `${sha}:refs/heads/${main}`], undefined, `git push origin ${main} failed; the default branch was not moved past origin/${main} and the merge did not happen, so re-run desk wt merge ${slug} (run desk wt rebase ${slug} first if origin/${main} moved)`);
    }
  }
  run('git', ['-C', repo.path, 'merge', '--ff-only', sha], undefined, remote
    ? `${branch} is pushed to origin/${main} but the main checkout cannot fast-forward to it; re-run desk wt merge ${slug} (it catches up and closes the work), or fix ${repo.path} by hand`
    : notFf);
  landed(repo, slug, base, sha);
  post('merged', slug, `${main}=${sha.slice(0, 7)}; ${others.length ? `rebase before your own merge: overlaps ${others.join(', ')}` : 'no open branch overlaps'}`, repo.id);
  doneSlug(slug); // todos started with --slug close on merge
  await remove(c, slug, { ...f, repo: repo.id, afterMerge: true });
  commitDeskState(c, slug, 'merged');
}

// The newest verdict of the slug's cycle when it is a MERGE on the branch head (`head()`, read only then) that does not count and has
// no plugin stamp, and no blocker names that head (only a new commit or an override clears one, not a fresh verifier), else undefined.
// Only for refusal and skip text: such a MERGE never counts.
export function unstampedMerge(lines, slug, head) {
  const raw = rawVerdict(cycle(lines, slug), slug), sha = /^MERGE @([0-9a-f]{7,40})\b/.exec(raw?.text ?? '')?.[1];
  if (!sha || counts(raw) || raw.stamped) return undefined;
  const h = head();
  return h.startsWith(sha) && !headBlock(lines, slug, h) ? raw : undefined;
}
export const restamp = (slug) => `start a fresh verifier at desk board floor ${slug} from a newly started session`;

// wt merge --ready: every worktree whose newest verdict in its cycle is MERGE (a reused or closed slug's older MERGE never counts), oldest
// verdict first, each rebased (waits for CI) then merged by rebase() and merge() (mergePlain); a branch that fails a step is skipped with its reason and the train goes on.
export const readyBranches = (c, board) => worktreeList(c).flatMap((w) => {
  const v = lastVerdict(cycle(board, w.slug), w.slug);
  return parseVerdict(v?.text).word === 'MERGE' ? [{ ...w, ts: v.ts }] : [];
}).sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));

// The wave wait of a repo that stacks: a lone ready branch whose MERGE is younger than waveWait minutes waits while another slug of
// the repo that is neither held nor named by --skip holds an open claim (none is ready, or ws would hold it). The bound is the MERGE's own ts, so a dead claim
// never holds it longer; a ts that does not parse never waits. '' when the wave closes now.
function waveWait(c, repo, ws, f) {
  const m = repo.waveWait, age = (Date.now() - Date.parse(ws[0].ts)) / 60000;
  if (!(ws.length === 1 && m > 0 && age < m)) return '';
  const lines = read();
  const k = openClaims(lines).filter((x) => (x.repo ?? c.repos[0]?.id) === repo.id && x.slug !== ws[0].slug && !holdOf(lines, x.slug) && !f.skip?.split(',').includes(x.slug)).length;
  const after = new Date(Date.parse(ws[0].ts) + m * 60000).toTimeString().slice(0, 5); // local HH:MM, 24-hour
  return k ? `wave waits: ${ws[0].slug} ready ${Math.floor(age)} min, ${k} open in ${repo.id} (waveWait ${m}): run desk wt merge --ready again after ${after}` : '';
}

// The ready branches the channel gate lets through on their heads; a refused one is skipped with the gate's text before any rebase,
// so it neither stacks nor counts toward the wave wait.
async function channelPass(repo, ws, out) {
  const pass = [];
  for (const w of ws) {
    let why;
    try { why = await channelGate(repo, w.slug, git(repo.path, 'rev-parse', `refs/heads/${repo.branchPrefix}${w.slug}`)); } catch (e) { why = e.message.split('\n')[0]; }
    if (why) out.skipped.push(`${w.slug} (${why})`);
    else pass.push(w);
  }
  return pass;
}

// A repo that stacks (stacks in lib/stack.mjs) sends its ready branches to mergeStack: one whole check run on the tip.
// A lone ready branch stacks only with wholeCheck "batch", whose branch checks may not run whole; it may wait up to the repo's
// waveWait for company (waveWait above): a note, not a skip, so exit 0. A review repo goes to reviewReady (lib/stack-pr.mjs), also with
// no ready branch while a worktree of it is in a stack PR, so the close runs.
export async function mergeReady(c, f) {
  const out = { done: [], skipped: [], notes: [] };
  for (let [repo, ws] of readyByRepo(c, f, out, stackRepos(c, read()))) {
    ws = await channelPass(repo, ws, out);
    if (repo.merge === 'review') { await reviewReady(c, repo, ws, f.findings ?? c.scratchDir, out); continue; }
    if (!ws.length) continue; // a held branch never stacks, nor starts or joins the wave wait
    if (stacks(repo, ws)) {
      const wait = waveWait(c, repo, ws, f);
      if (wait) out.notes.push(wait);
      else await mergeStack(c, repo, ws, out);
    } else for (const { slug } of ws) await mergePlain(c, repo, slug, out);
  }
  console.log(`merged: ${out.done.join(', ') || '-'}; skipped: ${out.skipped.join(', ') || '-'}${out.notes.map((n) => `; ${n}`).join('')}`);
  process.exitCode = out.skipped.length ? 1 : 0;
}
