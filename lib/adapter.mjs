// `desk adapter test`: the MCP contract's stdio MCP client and conformance runner (schemas: lib/schema.mjs).
// Ported from research-desk@f06b08b bin/mcp.mjs and bin/rdesk.mjs parseConformanceArgs (same owner),
// with a comms role added.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { validate } from './schema.mjs';

const CONTRACT = new URL('../contract/', import.meta.url);
export const ROLES = {
  tracker: ['tracker_search', 'tracker_get', 'tracker_create', 'tracker_comment', 'tracker_transitions', 'tracker_transition'],
  wiki: ['wiki_search', 'wiki_get'],
  comms: ['comms_read', 'comms_post', 'comms_since'],
};
// The contract tools that change the outside world; a caller that must not write refuses these.
export const WRITE_TOOLS = ['tracker_create', 'tracker_comment', 'tracker_transition', 'wiki_publish', 'comms_post'];

export function loadContract() {
  const contract = {};
  for (const file of readdirSync(CONTRACT)) {
    if (file.endsWith('.schema.json')) {
      contract[file.slice(0, -'.schema.json'.length)] = JSON.parse(readFileSync(new URL(file, CONTRACT), 'utf8'));
    }
  }
  return contract;
}

// Newline-delimited JSON-RPC 2.0 over the child's stdio. A JSON-RPC error rejects with `rpc: true`;
// anything else (exit, non-JSON stdout) is fatal for the connection; a timeout rejects only its own request.
export function connect(cmd, args, { timeout = 30000, env } = {}) {
  const child = spawn(cmd, args, { shell: false, stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } });
  const pending = new Map();
  let nextId = 1;
  let dead = null;
  const fail = (err) => {
    dead ??= err;
    for (const p of pending.values()) p.reject(dead);
    pending.clear();
  };
  const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);

  child.on('error', (err) => fail(new Error(`cannot run ${cmd}: ${err.message}`)));
  child.on('close', (code, signal) => fail(new Error(`exited (${signal ?? `code ${code}`})`)));
  child.stdin.on('error', () => {}); // EPIPE once the server is gone; 'close' reports it
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return fail(new Error(`stdout line is not JSON: ${JSON.stringify(line.slice(0, 80))}`));
    }
    if (msg.method !== undefined) {
      if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: 'Method not found' } });
      return;
    }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.reject(Object.assign(new Error(`${msg.error.message} (${msg.error.code})`), { rpc: true }));
    else p.resolve(msg.result);
  });

  return {
    request(method, params) {
      if (dead) return Promise.reject(dead);
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method}: no answer within ${timeout} ms`));
        }, timeout);
        const settle = (fn) => (v) => {
          clearTimeout(timer);
          fn(v);
        };
        pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
        send({ id, method, params });
      });
    },
    notify(method, params) {
      if (!dead) send({ method, params });
    },
    close() {
      // Destroy the pipes first: a wrapper's grandchild (`cmd /c ...`) may hold them and would keep desk alive.
      // The grandchild itself may outlive the run.
      child.stdin.destroy();
      child.stdout.destroy();
      child.kill();
    },
  };
}

// connect plus the MCP handshake; closes the child when the handshake fails.
export async function open(cmd, args, opts) {
  const client = connect(cmd, args, opts);
  try {
    await client.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'agent-desk', version: '0.0.0' },
    });
  } catch (err) {
    client.close();
    throw err;
  }
  client.notify('notifications/initialized');
  return client;
}

// structuredContent wins; else the first text block parsed as JSON.
export function readResult(res) {
  const text = res?.content?.find((c) => c.type === 'text')?.text;
  if (res?.isError) throw new Error(`tool error: ${(text ?? '').slice(0, 200)}`);
  if (res?.structuredContent !== undefined) return res.structuredContent;
  if (text === undefined) throw new Error('no structuredContent and no text block');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('text block is not JSON');
  }
}

export function checkInputSchema(tool, contract) {
  const s = tool.inputSchema;
  if (s?.type !== 'object') return [`${tool.name}: inputSchema type is not "object"`];
  const want = contract.$defs.input;
  const out = [];
  for (const key of Object.keys(want.properties)) {
    if (!Object.hasOwn(s.properties ?? {}, key)) out.push(`${tool.name}: inputSchema lacks property ${key}`);
  }
  for (const key of s.required ?? []) {
    if (!(want.required ?? []).includes(key)) out.push(`${tool.name}: inputSchema requires ${key}, which the contract leaves optional or unknown`);
  }
  return out;
}

const MAX_PAGES = 100;
export const DEFAULTS = { retries: 5, retryDelay: 2000, timeout: 30000 };

export async function conformance(opts) {
  const { role, container, query, retries, retryDelay, timeout, command, parentKind, childKind, publishSpace } = { ...DEFAULTS, ...opts };
  const contract = loadContract();
  const failures = [];
  const skipped = [];
  let checks = 0;
  const expect = (ok, line) => {
    checks++;
    if (!ok) failures.push(line);
  };
  let client;

  const send = (tool, args) => {
    const bad = validate(contract[tool].$defs.input, args);
    if (bad.length) throw new Error(`runner sent off-contract ${tool} input: ${bad.join('; ')}`);
    return client.request('tools/call', { name: tool, arguments: args });
  };

  // For a call that must fail: true when the server flagged an error (isError or a JSON-RPC error).
  const flagged = async (tool, args) => {
    try {
      return Boolean((await send(tool, args)).isError);
    } catch (err) {
      if (!err.rpc) throw err;
      return true;
    }
  };

  // Returns the tool's output, or null after recording why it failed. `refused` runs on an isError result
  // (instead of failing) and the call returns null.
  const call = async (tool, args, { refused } = {}) => {
    let res;
    try {
      res = await send(tool, args);
    } catch (err) {
      if (!err.rpc) throw err;
      expect(false, `${tool}: ${err.message}`);
      return null;
    }
    if (refused && res.isError) {
      refused();
      return null;
    }
    let value;
    try {
      value = readResult(res);
    } catch (err) {
      expect(false, `${tool}: ${err.message}`);
      return null;
    }
    const problems = validate(contract[tool].$defs.output, value);
    expect(!problems.length, `${tool}: ${problems.join('; ')}`);
    return problems.length ? null : value;
  };

  try {
    client = await open(command[0], command.slice(1), { timeout });
    const tools = [];
    const seen = new Set();
    let cursor;
    do {
      const page = await client.request('tools/list', cursor ? { cursor } : {});
      tools.push(...(page.tools ?? []));
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw new Error(`tools/list: cursor ${JSON.stringify(cursor)} repeated`);
      if (cursor && seen.size >= MAX_PAGES) throw new Error(`tools/list: more than ${MAX_PAGES} pages`);
      seen.add(cursor);
    } while (cursor);

    let missing = false;
    for (const name of [...ROLES[role], ...(publishSpace ? ['wiki_publish'] : [])]) {
      const tool = tools.find((t) => t.name === name);
      expect(tool, `${name}: not listed by the server`);
      if (!tool) missing = true;
      else for (const line of checkInputSchema(tool, contract[name])) expect(false, line);
    }
    if (!missing) {
      await { tracker: trackerRoundTrip, wiki: wikiRead, comms: commsRoundTrip }[role]();
      if (publishSpace) await publishRoundTrip();
    }
  } catch (err) {
    failures.push(`server: ${err.message}`);
  } finally {
    client?.close();
  }
  return { failures, checks, skipped };

  // Repeats `attempt` (true = done) up to `retries` times, `retryDelay` ms apart: SMB caches directories for ~10 s.
  async function retry(attempt) {
    for (let n = 1; ; n++) {
      if (await attempt()) return true;
      if (n >= retries) return false;
      await sleep(retryDelay);
    }
  }

  async function trackerRoundTrip() {
    const label = `desk-adapter-test-${Date.now()}`;
    const title = `desk adapter test ${label}`;
    const create = (kind, itemTitle, acceptance, extra) =>
      call('tracker_create', {
        container,
        kind,
        title: itemTitle,
        body: 'Created by desk adapter test; safe to close.',
        acceptance: [acceptance],
        labels: [label],
        priority: 4,
        ...extra,
      });
    const created = await create('task', title, 'conformance item reads back');
    if (!created) return;
    const { id } = created;
    const item = await call('tracker_get', { id });
    if (item) {
      expect(item.title === title, `tracker_get: title ${JSON.stringify(item.title)} is not the created title`);
      expect(item.kind === 'task', `tracker_get: kind ${item.kind} is not task`);
      expect(item.labels.includes(label), `tracker_get: labels lack ${label}`);
      await transitionDryRun(id, item.status);
    }
    await call('tracker_comment', { id, body: 'desk adapter test comment' });
    const linked = await create('task', `${title} linked`, 'conformance link reads back', { links: [{ rel: 'relates', id }] });
    if (linked) {
      const got = await call('tracker_get', { id: linked.id });
      if (got) expect(got.links.some((l) => l.rel === 'relates' && l.id === id), `tracker_get: links lack relates ${id}`);
    }
    if (parentKind) {
      const made = (kind, parent) => create(kind, `${title} ${kind}`, `conformance ${kind} reads back`, parent && { parent });
      const top = await made(parentKind);
      const child = top && (await made(childKind, top.id));
      const got = child && (await call('tracker_get', { id: child.id }));
      if (got) {
        expect(got.parent === top.id, `tracker_get: parent ${JSON.stringify(got.parent)} is not ${top.id}`);
        expect(got.kind === childKind, `tracker_get: kind ${got.kind} is not ${childKind}`);
      }
    }
    let broken = false;
    const found = await retry(async () => {
      const res = await call('tracker_search', { labels: [label], container });
      broken = !res;
      return broken || res.items.some((i) => i.id === id);
    });
    if (!found) expect(false, `tracker_search: item ${id} not found by label ${label} after ${retries} attempts`);
  }

  // Reads the item's transitions and dry-runs one that needs no input; the item must not move. Never a real move.
  async function transitionDryRun(id, status) {
    const listed = await call('tracker_transitions', { id });
    if (!listed) return;
    expect(listed.status === status, `tracker_transitions: status ${JSON.stringify(listed.status)} differs from tracker_get ${JSON.stringify(status)}`);
    const target = listed.transitions.find((t) => !t.needsInput);
    if (!target) return void skipped.push('transition dry run skipped: no target without input');
    const out = await call('tracker_transition', { id, to: target.to, dryRun: true }, { refused: () => skipped.push('transition dry run skipped: server refused it') });
    if (!out) return;
    expect(
      out.moved === false && out.to === target.to && out.from === status && out.status === status,
      `tracker_transition: dry run to ${JSON.stringify(target.to)} answered moved ${out.moved}, from ${JSON.stringify(out.from)}, to ${JSON.stringify(out.to)}, status ${JSON.stringify(out.status)}`,
    );
    const after = await call('tracker_get', { id });
    if (after) expect(after.status === status, `tracker_get: status ${JSON.stringify(status)} changed to ${JSON.stringify(after.status)} after a transition dry run`);
  }

  async function commsRoundTrip() {
    const read = await call('comms_read', {});
    if (!read) return;
    const posted = await call('comms_post', { slug: 'adapter-test', text: `desk adapter test ${Date.now()}` });
    if (!posted) return;
    let broken = false;
    const found = await retry(async () => {
      const res = await call('comms_since', { cursor: read.cursor });
      broken = !res;
      return broken || res.posts.some((p) => p.id === posted.id);
    });
    if (!found) expect(false, `comms_since: post ${posted.id} not found after ${retries} attempts`);
  }

  async function publishRoundTrip() {
    const key = `desk-adapter-test-${Date.now()}`;
    const marker = `desk-marker-${Date.now()}`;
    const page = (k, body, extra = {}) => ({ key: k, space: publishSpace, title: `desk adapter test ${k}`, body, ...extra });
    const body1 = `# desk adapter test\n\n${marker} first`;
    const body2 = `# desk adapter test\n\n${marker} second`;
    // Stops at its first failed check: a misbehaving live wiki gets no further writes.
    const start = failures.length;
    const failed = () => failures.length > start;
    const first = await call('wiki_publish', page(key, body1));
    if (!first) return;
    const read = await call('wiki_get', { id: first.id });
    if (read) expect(read.body.includes(marker), `wiki_get: body of ${first.id} lacks the published marker`);
    if (failed()) return;
    const again = await call('wiki_publish', page(key, body1));
    if (again) expect(again.id === first.id, `wiki_publish: same key and body returned id ${again.id}, expected ${first.id}`);
    if (failed()) return;
    const current = again.version;
    const next = await call('wiki_publish', page(key, body2, { expectVersion: current }));
    if (next) {
      expect(next.id === first.id, `wiki_publish: update returned id ${next.id}, expected ${first.id}`);
      expect(next.version === current + 1, `wiki_publish: update with expectVersion ${current} returned version ${next.version}, expected ${current + 1}`);
    }
    if (failed()) return;
    const staleBody = `# desk adapter test\n\n${marker} stale`;
    expect(await flagged('wiki_publish', page(key, staleBody, { expectVersion: current })), 'wiki_publish: stale expectVersion was accepted instead of failing with isError');
    if (failed()) return;
    const after = await call('wiki_get', { id: first.id });
    if (after) {
      expect(
        after.version === next.version && after.body.includes(`${marker} second`),
        `wiki_publish: stale expectVersion overwrote the page (now v${after.version}, stale body written: ${after.body.includes(`${marker} stale`)})`,
      );
    }
    if (failed()) return;
    const childKey = `${key}-child`;
    const childBody = `# child\n\n${marker} child`;
    const child = await call('wiki_publish', page(childKey, childBody, { parentKey: key }));
    const got = child && (await call('wiki_get', { id: child.id }));
    if (got) expect(got.parent === first.id, `wiki_get: parent ${JSON.stringify(got.parent)} is not ${first.id}`);
    if (failed()) return;
    const root = await call('wiki_publish', page(childKey, childBody));
    const moved = root && (await call('wiki_get', { id: root.id }));
    if (moved) expect(moved.parent === undefined, `wiki_get: parent ${JSON.stringify(moved.parent)} after a publish without parentKey, expected none`);
  }

  async function wikiRead() {
    const found = await call('wiki_search', { text: query, limit: 5 });
    if (!found) return;
    expect(found.items.length, `wiki_search: no hits for query ${JSON.stringify(query)}`);
    if (!found.items.length) return;
    const [hit] = found.items;
    const page = await call('wiki_get', { id: hit.id, version: hit.version });
    if (page) {
      expect(
        page.id === hit.id && page.version === hit.version,
        `wiki_get: read ${page.id}@v${page.version}, expected ${hit.id}@v${hit.version}`,
      );
    }
    if (hit.version === 1) {
      skipped.push('older-version check skipped: hit is v1');
      return;
    }
    const older = await call('wiki_get', { id: hit.id, version: hit.version - 1 });
    if (older) {
      expect(
        older.id === hit.id && older.version === hit.version - 1,
        `wiki_get: read ${older.id}@v${older.version}, expected ${hit.id}@v${hit.version - 1}`,
      );
    }
  }
}

const USAGE = `usage: desk adapter test <tracker|wiki|comms> [--container <c>] [--query <text>] [--retries <n>] [--retry-delay <ms>] [--timeout <ms>]
         [--parent-kind <k> --child-kind <k>] [--publish-space <space>] -- <command> [args...]`;
const str = { type: 'string' };
const MIN = { retries: 1, retryDelay: 0, timeout: 1 };
const MAX_TIMER = 2 ** 31 - 1; // a longer setTimeout fires after 1 ms

// The conformance options, or null for a usage error.
export function parseAdapterArgs(argv) {
  // shortcut: the server command is required; reading it from `services` in desk.config.json comes with T-437.
  const sep = argv.indexOf('--');
  if (sep < 0 || sep === argv.length - 1) return null;
  let parsed;
  try {
    parsed = parseArgs({
      args: argv.slice(0, sep),
      options: { container: str, query: str, retries: str, 'retry-delay': str, timeout: str, 'parent-kind': str, 'child-kind': str, 'publish-space': str },
      strict: true,
      allowPositionals: true,
    });
  } catch {
    return null;
  }
  const { values: opts, positionals } = parsed;
  const [role] = positionals;
  if (positionals.length !== 1 || !Object.hasOwn(ROLES, role)) return null;
  const { container, query, 'parent-kind': parentKind, 'child-kind': childKind, 'publish-space': publishSpace } = opts;
  const kinds = [parentKind, childKind];
  if (kinds.some((k) => k === undefined) !== kinds.every((k) => k === undefined)) return null;
  if (parentKind !== undefined && role !== 'tracker') return null;
  if (publishSpace !== undefined && role !== 'wiki') return null;
  if (publishSpace === '' || publishSpace?.startsWith('-')) return null;
  if (kinds.some((k) => k !== undefined && !/^[a-z][a-z0-9-]*$/.test(k))) return null;
  const out = { role, container, query, command: argv.slice(sep + 1), parentKind, childKind, publishSpace };
  for (const [key, min] of Object.entries(MIN)) {
    const raw = opts[key === 'retryDelay' ? 'retry-delay' : key];
    if (raw === undefined) continue;
    if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > MAX_TIMER) return null;
    out[key] = Number(raw);
  }
  if ((role === 'tracker' && !container) || (role === 'wiki' && !query)) return null;
  return out;
}

// desk adapter test ...: exit 0 conforming, 1 any failure, 2 usage (set here; desk's own usage exit is 1).
export async function adapter([sub, ...argv]) {
  const opts = sub === 'test' ? parseAdapterArgs(argv) : null;
  if (!opts) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const { failures, checks, skipped } = await conformance(opts);
  // Server text goes into failure lines: escape control characters so each stays one line.
  for (const line of failures) console.log(line.replace(/[\x00-\x1f\x7f-\x9f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
  if (failures.length) {
    process.exitCode = 1;
    return;
  }
  console.log(`OK ${opts.role} conformance: ${checks} checks${skipped.length ? ` (${skipped.join('; ')})` : ''}`);
}
