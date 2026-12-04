// Comms events: claim, release and merged sent to the team channel with the paths a branch touches (openspec comms-events),
// verdicts and hold notes with their text, and the channel read back: the teammates' live claims (remoteClaims, remoteLines,
// which prints the slug's overlap lines) and the merge gate's read (channelRead; the gate is lib/merge-channel.mjs).
// Only on the http backend, signed in, with services.comms.events not false. Every failure is swallowed and a command's
// exit code never changes, nor its output beyond those overlap lines; one 2 s budget bounds the git reads, the token
// discovery and the POSTs. A token refresh starts only with REFRESH_MIN_MS left and, once sent, runs to its answer (the add-on's 10 s).
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SLUG, baseRef, config, deskKit, gitRepos, worktreeList } from './config.mjs';
import { clean, git, gitWithin, me, tryOr, writeText } from './common.mjs';
import { changedFiles, filesLine, readyNote, remoteOverlaps } from './overlap.mjs';
import { todos } from './todo.mjs';
import { secretShaped } from '../hooks/secretpatterns.mjs';

export const DEADLINE_MS = 2000;
// A send's or read's budget (post(), the watch's heartbeat, remoteClaims, remoteLines): DESK_COMMS_BUDGET_MS when a positive integer, else DEADLINE_MS.
// Test-only: delivery tests widen it.
export const budgetMs = (v = process.env.DESK_COMMS_BUDGET_MS) => (/^[1-9]\d*$/.test(v ?? '') ? Number(v) : DEADLINE_MS);
const HOUR_MS = 3600e3, MAX_PATHS = 50, MAX_BODY = 4096, REFRESH_MIN_MS = 500;
const LOCKFILE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/;
// A path worth sharing: not a lockfile or a changelog fragment.
const shared = (f) => !LOCKFILE.test(f) && !f.startsWith('changelog.d/');
// The service's paths rule (comms-api "Paths field"): a path it would refuse is never sent, only counted.
const servable = (p) => p.length <= 200 && !/\p{Cc}/u.test(p);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Untrusted channel text: a string with no control or format character (escape sequences, bidi marks).
export const plain = (v) => typeof v === 'string' && !/[\p{Cc}\p{Cf}]/u.test(v);
const PAGE = 200, MAX_POSTS = 2000; // the claims read: posts per page asked for, and at most this many read in all
const stateFile = () => join(config().home, '.desk', 'comms-events.json');
// Missing, unreadable or not JSON: empty. readJson would print a warning.
const readState = () => { try { const s = JSON.parse(readFileSync(stateFile(), 'utf8')); return isObject(s) ? s : {}; } catch { return {}; } };

// sha256 of the origin as host/owner/name (lower case, no .git), first 16 hex: the ssh and https forms give one key.
export function repoKey(url) {
  const u = url.trim().replace(/\\/g, '/');
  const [, host = '', path = u] = /^[^/@:]+@([^/:]+):(.*)$/.exec(u) ?? /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.*)$/i.exec(u) ?? [];
  return sha256(`${host}/${path}`.replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase()).slice(0, 16);
}

// services.comms when events are on, else undefined.
const role = () => { const r = config().services?.comms; return r?.backend === 'http' && r.events !== false ? r : undefined; };

// git for the reads before a send, which are sync, so the deadline signal cannot cut them. Starting the process is itself
// sync and takes up to seconds on a loaded Windows machine, before any timeout runs: a read starts only while more time
// is left than the last one took, and is killed when the time left runs out.
function gitUntil(end) {
  let took = 0;
  return (dir, ...a) => {
    const start = Date.now();
    if (end - start <= took) throw new Error('comms events: deadline spent');
    try { return gitWithin(end - start)(dir, ...a); } finally { took = Date.now() - start; }
  };
}

// The held worktree of `slug` (in repo `repoId` when given) with its repo key; undefined with no worktree or no origin.
// `keys` (repo path -> key or null) spares a heartbeat one git call per slug of the same repo.
function held(slug, repoId, run, keys = new Map()) {
  const w = worktreeList(config()).find((x) => x.slug === slug && (!repoId || x.repo.id === repoId));
  if (!w) return undefined;
  if (!keys.has(w.repo.path)) keys.set(w.repo.path, tryOr(() => repoKey(run(w.repo.path, 'remote', 'get-url', 'origin')), null));
  return keys.get(w.repo.path) ? { ...w, key: keys.get(w.repo.path) } : undefined;
}

// wt remove, discard and merge post release after the worktree is gone: the repo comes from its id, with no `dir`.
function removed(slug, repoId, run) {
  const repo = repoId && config().repos.find((x) => x.id === repoId);
  const key = repo && tryOr(() => repoKey(run(repo.path, 'remote', 'get-url', 'origin')), null);
  return key ? { slug, repo, key } : undefined;
}

const todoOf = (slug) => [...todos().values()].findLast((x) => x.slug === slug);

// The worktree's changed files; for a claim with none yet, the Files: line of its todo's brief. Lockfiles and changelog.d/
// left out, sorted: the set a claim records. held() found origin, so the base is origin's (no second get-url call).
function pathSet(w, todo, claim, run) {
  let files = [...changedFiles(w.dir, w.repo, baseRef(w.repo, true), run)].filter(shared);
  if (!files.length && claim && todo && readyNote(todo)) {
    try { files = (filesLine(readFileSync(join(config().home, readyNote(todo)), 'utf8')) ?? []).filter(shared); } catch { files = []; }
  }
  return files.sort();
}

// The post, or undefined when its text (`raw`, before clean() turned U+FEFF, VT, FF and NEL into spaces) or a path looks like
// a secret. At most 50 paths, then cut from the end until the body fits the service's 4096 bytes; `+<n>` counts every path left out.
function body(kind, id, w, raw, text, set) {
  if (secretShaped(raw, text) || set.some((t) => secretShaped(t, t))) return undefined;
  const paths = set.filter(servable).slice(0, MAX_PATHS);
  const post = { id, kind, slug: w.slug, repo: w.key, session: me(), desk: basename(config().home), text, paths: [] };
  for (;;) {
    const n = set.length - paths.length;
    post.paths = n ? [...paths, `+${n}`] : [...paths];
    if (Buffer.byteLength(JSON.stringify(post)) <= MAX_BODY || !paths.length) return post;
    paths.pop();
  }
}

// Re-read just before the write: the posts of one heartbeat settle in any order.
function remember({ key, slug, set }) {
  const s = readState();
  s[key] = { ...(isObject(s[key]) ? s[key] : {}), [slug]: { hash: sha256(JSON.stringify(set)), paths: set, at: new Date().toISOString() } };
  writeText(stateFile(), JSON.stringify(s, null, 2) + '\n');
}

// A token and a fetch bound by `end` (epoch ms), or undefined when signed out or too little time is left.
async function session(r, end) {
  const { sessionFile } = await import('./comms.mjs'); // dynamic: lib/comms.mjs loads lib/sync.mjs
  const cli = await import(pathToFileURL(join(deskKit(config().home), 'addons', 'comms', 'core', 'cli.mjs')).href); // lib/ never imports addons/ statically
  const left = end - Date.now();
  if (left < REFRESH_MIN_MS) return;
  const deadline = AbortSignal.timeout(left);
  const bounded = (url, init = {}) => globalThis.fetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
  // The session's only POST is the token refresh: cut once sent, the IdP may have rotated the refresh token and the new one
  // would be lost (the next refresh then signs the person out). So it is never cut, and not started near the end.
  // Discovery's GETs store nothing and stay bounded.
  const fetch = (url, init = {}) => (init.method !== 'POST' ? bounded(url, init)
    : end - Date.now() < REFRESH_MIN_MS ? Promise.reject(new Error('comms events: no time left for a refresh')) : globalThis.fetch(url, init));
  // The session lock's wait ignores the signal, so it gets its own share of what is left.
  const token = await cli.accessToken(r, { file: sessionFile(), fetch, giveUpMs: Math.min(DEADLINE_MS / 2, end - Date.now()) });
  return token && { token, bounded };
}

const postsUrl = (r) => `${r.url.replace(/\/+$/, '')}/posts?channel=${encodeURIComponent(r.channel)}`;

// One token and one POST per post, all done by `end` (epoch ms); a 200 or 201 records a claim's set. The body of the answer
// is never read (an older service that drops desk and paths still answers 201). Resolves, per post, whether it was stored.
async function send(r, posts, end) {
  // The clock, not a timeout signal: the sync git reads before this never let a timer fire.
  if (!posts.length) return;
  const s = await session(r, end);
  if (!s) return;
  const { token, bounded } = s, url = postsUrl(r);
  return Promise.all(posts.map(async ({ post, record }) => {
    const res = await bounded(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(post), redirect: 'error' }).catch(() => undefined);
    res?.body?.cancel().catch(() => {});
    const stored = res?.status === 200 || res?.status === 201;
    if (record && stored) remember(record);
    return stored;
  }));
}

// board post's claim, release or merged as that kind, with the board line's id. Everything up to the first await runs
// inside post(): wt merge removes the worktree right after it. wt remove, discard and merge post release once it is gone, so
// that release takes the repo from its id and the last claim's paths. The `ms` budget covers the git reads and the
// send, so the command ends at most `ms` later, or later by a token refresh in flight; on a machine so loaded that the
// reads use it up, the send is dropped.
// A verdict or note sends `boardText` itself and no paths; with no worktree held here it takes the repo of `repoId`, else the
// desk's only git repo. Resolves true when the service stored the post (a 200 or 201).
// Resolves on every failure: a spent budget or a failed git read sends nothing, a later one (token, POST, state write) is swallowed.
export async function publish(kind, slug, repoId, id, boardText, ms = DEADLINE_MS, rawText = boardText) {
  try {
    const r = role();
    if (!r) return;
    const end = Date.now() + ms, run = gitUntil(end), texted = kind === 'verdict' || kind === 'note';
    const only = gitRepos(config()), fallback = repoId ?? (only.length === 1 ? only[0].id : undefined);
    const w = held(slug, repoId, run) ?? (kind === 'release' ? removed(slug, repoId, run) : texted ? removed(slug, fallback, run) : undefined);
    if (!w) return;
    let raw, text, set;
    if (texted) [raw, text, set] = [String(rawText ?? ''), clean(boardText, 300), []];
    else {
      const todo = todoOf(slug), title = todo?.title ?? slug;
      [raw, text] = [String(title), clean(title, 120)];
      const sha = kind === 'merged' && /=([0-9a-f]{7})/.exec(boardText ?? '')?.[1];
      if (sha) text = `${clean(title, 111)} @${sha}`;
      if (kind === 'merged' || !w.dir) { // the last claim's paths: the branch is merged or its worktree gone
        const last = readState()[w.key]?.[slug]?.paths;
        set = Array.isArray(last) ? last.filter((p) => typeof p === 'string') : [];
      } else set = pathSet(w, todo, kind === 'claim', run);
    }
    const post = body(kind, id, w, raw, text, set);
    if (post && (await send(r, [{ post, record: kind === 'claim' && { key: w.key, slug, set } }], end))?.[0]) return true;
  } catch { /* the module's contract: swallowed */ }
}

// A new claim (new id) for each held slug whose path set changed since its last record, or whose record is over an hour old.
// A command passes its budget in ms (post()), which then covers the git reads too; the watch passes none, so its git reads
// over every slug don't use up the send's budget (budgetMs()).
// Resolves on every failure, as publish does.
export async function heartbeat(slugs, ms, read = git) { // read: a test seam, so a loaded box's reads do not drop the send in the refresh test
  try {
    const r = role();
    if (!r) return;
    const end = ms === undefined ? undefined : Date.now() + ms, run = end === undefined ? read : gitUntil(end);
    const state = readState(), posts = [], keys = new Map();
    for (const slug of slugs) {
      try {
        const w = held(slug, undefined, run, keys);
        if (!w) continue;
        const todo = todoOf(slug), set = pathSet(w, todo, true, run), last = state[w.key]?.[slug];
        if (last?.hash === sha256(JSON.stringify(set)) && Date.now() - Date.parse(last.at) <= HOUR_MS) continue;
        const title = String(todo?.title ?? slug), post = body('claim', randomBytes(8).toString('hex'), w, title, clean(title, 120), set);
        if (post) posts.push({ post, record: { key: w.key, slug, set } });
      } catch { /* a worktree mid-removal, or a spent budget */ }
    }
    await send(r, posts, end ?? Date.now() + budgetMs());
  } catch { /* a token, POST or state write that throws */ }
}

// Live teammate claims in `posts` (oldest first). ctx: { keys: repo key -> path tag ('' or '<repo id>:'), desk: this desk's
// folder name, own: Set of '<key>/<slug>' this desk holds or has recorded }. The newest post of an author+repo+slug+desk
// decides: a claim with paths is live, release and merged close it. Each result is { author, slug, files: Set }.
// The posts are untrusted: a post that is not an object, or an author, slug or path that is not plain text (escape
// sequences, bidi marks) is dropped, so nothing printed from them can move the cursor or reorder a line. An author with
// ':' or ',', or a slug that is no desk slug, is dropped too: the pane parses `a + b: files` lines back into rows.
export function liveClaims(posts, { keys, desk, own }) {
  const last = new Map();
  for (const p of posts) {
    if (isObject(p) && plain(p.author) && !/[:,]/.test(p.author) && plain(p.slug) && SLUG.test(p.slug) && ['claim', 'release', 'merged'].includes(p.kind)) last.set(JSON.stringify([p.author, p.repo, p.slug, p.desk]), p);
  }
  const out = [];
  for (const p of last.values()) {
    if (p.kind !== 'claim' || !keys.has(p.repo) || (p.desk === desk && own.has(`${p.repo}/${p.slug}`))) continue;
    const files = new Set((Array.isArray(p.paths) ? p.paths : []).filter((f) => plain(f) && !/^\+\d+$/.test(f) && shared(f)).map((f) => keys.get(p.repo) + f));
    if (files.size) out.push({ author: clean(p.author, 100), slug: clean(p.slug, 100), files });
  }
  return out;
}

// The channel's posts of the last 8 hours, oldest first, read by `end`; undefined when signed out or the read is not complete.
// Pages of 200 are read while one is full, up to 2000 posts. Pages come oldest first, so a read cut short (the budget,
// an error or bad page, a page over 200 whose cursor skips the rest, the cap) would miss the later posts that close older
// ones (a release, a hold lifted): it gives none.
async function readChannel(r, end) {
  const s = await session(r, end);
  if (!s) return;
  const posts = [], base = postsUrl(r);
  let since = new Date(Date.now() - 8 * HOUR_MS).toISOString();
  while (posts.length < MAX_POSTS) {
    const res = await s.bounded(`${base}&limit=${PAGE}&since=${encodeURIComponent(since)}`, { headers: { authorization: `Bearer ${s.token}` }, redirect: 'error' }).catch(() => undefined);
    const page = res?.ok ? await res.json().catch(() => undefined) : (res?.body?.cancel().catch(() => {}), undefined);
    if (!Array.isArray(page?.posts) || page.posts.length > PAGE) return;
    posts.push(...page.posts);
    if (page.posts.length < PAGE || !page.cursor) return posts;
    since = page.cursor;
  }
}

// The live teammate claims on this desk's repos from the last 8 hours, read inside `ms`; [] on every failure, with events
// off and when the read is not complete (readChannel).
export async function remoteClaims(ms = budgetMs()) {
  try {
    const r = role();
    if (!r) return [];
    const end = Date.now() + ms, run = gitUntil(end), cf = config();
    const keys = new Map(), own = new Set(), byPath = new Map();
    for (const repo of cf.repos) {
      const key = tryOr(() => repoKey(run(repo.path, 'remote', 'get-url', 'origin')), null);
      if (key) { keys.set(key, cf.repos.length > 1 ? `${repo.id}:` : ''); byPath.set(repo.path, key); }
    }
    for (const w of worktreeList(cf)) if (byPath.has(w.repo.path)) own.add(`${byPath.get(w.repo.path)}/${w.slug}`);
    for (const [key, slugs] of Object.entries(readState())) for (const slug of Object.keys(isObject(slugs) ? slugs : {})) own.add(`${key}/${slug}`);
    const posts = await readChannel(r, end);
    return posts ? liveClaims(posts, { keys, desk: basename(cf.home), own }) : [];
  } catch { return []; }
}

// The merge gate's read (lib/merge-channel.mjs): { key: `repo`'s key, posts: the channel's posts of the last 8 hours, oldest first },
// or undefined when the read is not complete (events false, signed out, the service down, the budget spent, also on the origin's url).
export async function channelRead(repo) {
  try {
    const end = Date.now() + budgetMs(), key = repoKey(gitUntil(end)(repo.path, 'remote', 'get-url', 'origin'));
    const r = role(), posts = r && await readChannel(r, end);
    return posts ? { key, posts } : undefined;
  } catch { return undefined; }
}

// Prints the teammate overlap lines of one slug (its changed files, or its brief's Files: line before it has any); nothing on any failure.
// One `ms` budget covers its own git reads and the claims read, so a command waits at most that long.
export async function remoteLines(slug, ms = budgetMs()) {
  try {
    const end = Date.now() + ms, run = gitUntil(end), w = held(slug, undefined, run);
    if (!w || !role()) return;
    const tag = config().repos.length > 1 ? `${w.repo.id}:` : '';
    const lines = remoteOverlaps(new Map([[slug, new Set(pathSet(w, todoOf(slug), true, run).map((f) => tag + f))]]), await remoteClaims(end - Date.now()));
    for (const l of lines) console.log(l);
  } catch { /* swallowed, like the rest of the module */ }
}
