// Folder backend: notes as JSON lines in <root>/<channel>/posts/<UTC day>/<writer>.jsonl, one file per writer process,
// no locks and no server (design decisions 3 to 7 and 9). Imports only node: modules and ./client.mjs.
// The share is untrusted: any writer on it can forge any file, so every line is checked and only post fields come back.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { ChannelError } from './client.mjs';

// Same as service/handler.mjs, which mcp/ cannot import: the VS Code extension ships mcp/ without service/.
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
// Bidi controls and Unicode tag characters; cleanText also drops zero-width space, word joiner and BOM (not joiners), isShortString does not.
const HIDDEN = String.raw`\p{Bidi_Control}\u{E0000}-\u{E007F}`;
const REMOVED = new RegExp(`[${HIDDEN}\\u{200B}\\u{2060}\\u{FEFF}]`, 'gu');
const REFUSED = new RegExp(`[\\p{Cc}\\p{Zl}\\p{Zp}${HIDDEN}]`, 'u');
export const cleanText = (text) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').replace(REMOVED, '').trim();
const isShortString = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 100 && !REFUSED.test(v);

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DAY_MS = 86_400_000;
const UNREACHABLE = 'comms: folder unreachable';
const NOT_WRITABLE = 'comms: folder not writable; check its permissions';
// Why a write failed, where the folder itself is there; any other code reads as unreachable.
const WRITE_CAUSE = { EACCES: NOT_WRITABLE, EPERM: NOT_WRITABLE, EROFS: NOT_WRITABLE, ENOSPC: 'comms: folder is full; free some space' };
// A file that is locked, busy or gone is skipped for this read; its cursor offset is kept.
// ELOOP: a link swapped in after the listing, which O_NOFOLLOW refuses.
const SKIP = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOENT', 'ELOOP']);
export const MAX_FILE_BYTES = 1 << 20;
// Files read per day folder.
export const MAX_FILES = 1000;
// A listed file name's JSON form, quotes included, in bytes: names longer than that are not read.
const MAX_NAME_JSON = 130;
// Two days of MAX_FILES cursor entries, each at most 22 bytes (`"<11 chars>":<7 digits>,`), are about 59 KB in base64url.
export const MAX_CURSOR = 65_536;
// Files open at once: macOS allows 256 descriptors by default.
const BATCH = 64;

const { O_RDONLY, O_RDWR, O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
const READ_FLAGS = O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0);
const WRITE_FLAGS = O_RDWR | O_APPEND | O_CREAT | (O_NOFOLLOW ?? 0);

// The cursor key of a day file: a short hash keeps the cursor small whatever the names are.
const fileKey = (day, name) => createHash('sha256').update(`${day}/${name}`).digest('base64url').slice(0, 11);

async function inBatches(items, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += BATCH) out.push(...await Promise.all(items.slice(i, i + BATCH).map(fn)));
  return out;
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const part = (value, fallback, max) => value.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, max) || fallback;
function username() {
  try {
    return os.userInfo().username;
  } catch {
    return ''; // a uid without a passwd entry
  }
}
const USER = part(username(), 'user', 32);
// The random part keeps cloned machines apart, which share host names and can share pids.
const WRITER = `${USER}@${part(os.hostname(), 'host', 64)}.${process.pid}.${randomBytes(3).toString('hex')}.jsonl`;

// shortcut: fs calls have no time limit, so a dead SMB share can block a call for tens of seconds; add one if users hit it.
async function checkRoot(root) {
  const stat = await fs.stat(root).catch(() => null);
  if (!stat?.isDirectory()) throw new ChannelError(UNREACHABLE);
}

function decode(cursor) {
  if (cursor === undefined) return {};
  let data;
  if (cursor.length <= MAX_CURSOR && /^[A-Za-z0-9_-]+$/.test(cursor)) {
    try {
      data = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    } catch {}
  }
  const ok = isObject(data) && data.v === 1 && isObject(data.f) && Object.values(data.f).every((n) => Number.isSafeInteger(n) && n >= 0);
  if (!ok) throw new ChannelError('channel: invalid cursor');
  return data.f;
}
const encode = (f) => Buffer.from(JSON.stringify({ v: 1, f })).toString('base64url');

// The post fields of one line, or null when the line is not a valid note.
function parse(text) {
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(v)) return null;
  const { id, ts, kind, slug, text: body, author, session } = v;
  const ok = typeof id === 'string' && ID.test(id)
    && typeof ts === 'string' && ISO.test(ts) && !Number.isNaN(Date.parse(ts))
    && kind === 'note'
    && typeof slug === 'string' && slug.length <= 100 && SLUG.test(slug)
    && typeof body === 'string' && body === cleanText(body) && [...body].length <= 300
    && (author === undefined || isShortString(author))
    && (session === undefined || isShortString(session));
  if (!ok) return null;
  // Whoever can write the share can write any author: no folder post has a verified one.
  return { id, ts, kind, slug, text: body, ...(author !== undefined && { author }), ...(session !== undefined && { session }), unverified: true };
}

// The *.jsonl files of one day folder: those the cursor names first, so a flood of new names never displaces a file
// being read, then by sorted name, up to MAX_FILES. A missing folder has none.
async function dayFiles(cfg, day, offsets) {
  const dir = path.join(cfg.root, cfg.channel, 'posts', day);
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw new ChannelError(UNREACHABLE);
  }
  const picked = entries
    .filter((e) => (e.isFile() || e.isSymbolicLink()) && e.name.endsWith('.jsonl') && Buffer.byteLength(JSON.stringify(e.name)) <= MAX_NAME_JSON)
    .map((e) => ({ e, key: fileKey(day, e.name) }))
    .sort((a, b) => Number(Object.hasOwn(offsets, b.key)) - Number(Object.hasOwn(offsets, a.key)) || compare(a.e.name, b.e.name))
    .slice(0, MAX_FILES);
  // Windows lists every reparse point as a link, OneDrive placeholders included; lstat tells those from real links.
  const files = await inBatches(picked, async ({ e, key }) => {
    const file = path.join(dir, e.name);
    const ok = e.isFile() || (await fs.lstat(file).catch(() => null))?.isFile();
    return ok && { key, file };
  });
  return files.filter(Boolean);
}

// The file as of its size when opened, or null when it is skipped (not a regular file, over the size cap, or failing
// with a SKIP code). Where the flags exist, the open does not follow a link and does not block on a pipe.
async function readFile(file) {
  let fh;
  try {
    fh = await fs.open(file, READ_FLAGS);
    const stat = await fh.stat();
    const { size } = stat;
    if (!stat.isFile() || size > MAX_FILE_BYTES) return null;
    const buf = Buffer.alloc(size);
    const { bytesRead } = await fh.read(buf, 0, size, 0);
    return buf.subarray(0, bytesRead);
  } catch (err) {
    if (SKIP.has(err.code)) return null;
    throw new ChannelError(UNREACHABLE);
  } finally {
    await fh?.close();
  }
}

// Complete lines with their start byte; bytes after the last \n are a torn line, and `end` is where they start.
function splitLines(buf) {
  const lines = [];
  let start = 0;
  for (let nl = buf.indexOf(0x0a); nl !== -1; nl = buf.indexOf(0x0a, start)) {
    lines.push({ start, text: buf.toString('utf8', start, nl) });
    start = nl + 1;
  }
  return { lines, end: start };
}

// File path -> { size, lines: [{ start, post }], end } of its last read, so an unchanged file is not read again.
// Only lines that parse to a post are kept, so junk files on the share cost no memory.
// shortcut: the size is the key, since a writer file only grows; a same-size rewrite on the untrusted share is not seen
// until the size changes (a forger gains nothing a new line would not give). Every line check stays in parse().
const cache = new Map();

// The parsed file, from the cache when its size has not changed; null when it is skipped.
async function readParsed(file) {
  const size = (await fs.lstat(file).catch(() => null))?.size;
  const hit = cache.get(file);
  if (hit && hit.size === size) return hit;
  const buf = await readFile(file);
  if (!buf) {
    cache.delete(file);
    return null;
  }
  const { lines, end } = splitLines(buf);
  const entry = { size: buf.length, lines: lines.map(({ start, text }) => ({ start, post: parse(text) })).filter((l) => l.post), end };
  cache.set(file, entry);
  return entry;
}

// Posts after the cursor in today's and yesterday's day folders, oldest first, each id once.
export async function list(cfg, cursor, limit) {
  const offsets = decode(cursor);
  await checkRoot(cfg.root);
  const now = Date.now();
  const days = [now - DAY_MS, now].map((t) => new Date(t).toISOString().slice(0, 10));
  const files = (await Promise.all(days.map((day) => dayFiles(cfg, day, offsets)))).flat();
  const listed = new Set(files.map((f) => f.file));
  for (const file of cache.keys()) if (!listed.has(file)) cache.delete(file);
  const next = {};
  const fresh = [];
  const seen = new Set();
  await inBatches(files, async ({ key, file }) => {
    const prev = Object.hasOwn(offsets, key) ? offsets[key] : 0;
    const parsed = await readParsed(file);
    if (!parsed) {
      if (prev) next[key] = prev;
      return;
    }
    const { lines, end, size } = parsed;
    // Past the end (rewritten shorter) or mid-line (replaced by a sync tool): read the file from its start.
    // The cache keeps only post lines, so an offset that is not one of them is checked on the bytes.
    let offset = prev;
    if (prev > size) offset = 0;
    else if (prev > 0 && prev !== end && !lines.some((l) => l.start === prev)) {
      const buf = await readFile(file);
      if (!buf) {
        next[key] = prev;
        return;
      }
      if (buf[prev - 1] !== 0x0a) offset = 0;
    }
    lines.forEach(({ start, post }, index) => {
      if (start < offset) seen.add(JSON.stringify(post));
      else fresh.push({ post, key, index });
    });
    if (end) next[key] = end;
  });
  fresh.sort((a, b) => compare(a.post.ts, b.post.ts) || compare(a.key, b.key) || a.index - b.index);
  // Whole posts, not ids: a forged line cannot hide a real post by reusing its id.
  const posts = [];
  for (const { post } of fresh) {
    const whole = JSON.stringify(post);
    if (seen.has(whole)) continue;
    seen.add(whole);
    posts.push(post);
  }
  return { posts: limit ? posts.slice(-limit) : posts, cursor: encode(next) };
}

async function write(cfg, post) {
  await checkRoot(cfg.root);
  const dir = path.join(cfg.root, cfg.channel, 'posts', post.ts.slice(0, 10));
  const file = path.join(dir, WRITER);
  let fh;
  try {
    // Not recursive first, so a root that vanished since the check is never recreated.
    await fs.mkdir(path.join(cfg.root, cfg.channel)).catch((err) => {
      if (err.code !== 'EEXIST') throw err;
    });
    await fs.mkdir(dir, { recursive: true });
    if (O_NOFOLLOW === undefined) {
      const stat = await fs.lstat(file).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
      if (stat && !stat.isFile()) throw new Error('not a regular file');
    }
    fh = await fs.open(file, WRITE_FLAGS);
    const { size } = await fh.stat();
    const last = size ? (await fh.read(Buffer.alloc(1), 0, 1, size - 1)).buffer[0] : 0x0a;
    const data = `${last === 0x0a ? '' : '\n'}${JSON.stringify(post)}\n`;
    if (size + Buffer.byteLength(data) > MAX_FILE_BYTES) throw new ChannelError('channel: writer file full');
    await fh.write(data);
  } catch (err) {
    throw err instanceof ChannelError ? err : new ChannelError(WRITE_CAUSE[err.code] ?? UNREACHABLE);
  } finally {
    await fh?.close();
  }
}

// One append at a time in this process, so two posts cannot interleave the last-byte check and the write.
let queue = Promise.resolve();

export async function append(cfg, { slug, text, session }) {
  if (typeof slug !== 'string' || slug.length > 100 || !SLUG.test(slug)) throw new ChannelError('channel: invalid slug');
  const clean = cleanText(text);
  if ([...clean].length > 300) throw new ChannelError('channel: text too long');
  if (session && !isShortString(session)) throw new ChannelError('channel: invalid session');
  const post = { id: randomUUID(), ts: new Date().toISOString(), kind: 'note', slug, text: clean, author: USER, ...(session && { session }) };
  const run = queue.then(() => write(cfg, post));
  queue = run.catch(() => {});
  await run;
  return { id: post.id };
}
