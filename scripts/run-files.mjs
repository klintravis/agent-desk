// The main pass of scripts/test.mjs: `node scripts/run-files.mjs --failed <file> [--seconds <file>] [--concurrency <n>] <test files...>`.
// `node --test` sorts its file arguments by name; run() from node:test starts them in the order given, which is what the longest-first order needs.
// Reporters: spec on a terminal, else TAP, to stdout (the monitor reads TAP's `# tests`/`# fail` lines); the failed-files list to --failed; with --seconds the per-file seconds.
// Exit 1 when any test that is not a todo fails (a crashed or cancelled file is a failed test too), else 0.
import { run } from 'node:test';
import { spec, tap } from 'node:test/reporters';
import { createWriteStream } from 'node:fs';
import { constants } from 'node:os';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import failedFiles from './failed-files.mjs';
import fileSeconds from './file-seconds.mjs';

const { values, positionals } = parseArgs({ options: { failed: { type: 'string' }, seconds: { type: 'string' }, concurrency: { type: 'string' } }, allowPositionals: true });
// Node 20 exports spec as a class, Node 22 too; tap is a generator function. Like the CLI: a class gets `new`.
const reporter = (r) => (r.prototype && Object.getOwnPropertyDescriptor(r.prototype, 'constructor') ? new r() : r);
// run()'s concurrency defaults to false (one file at a time); true is Node's own count (availableParallelism() - 1).
// The signal makes run() kill the test-file processes when test.mjs stops us; without it they outlive us on Linux.
const stop = new AbortController();
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stop.abort(); process.exit(128 + constants.signals[sig]); });
const events = run({ files: positionals, signal: stop.signal, concurrency: values.concurrency ? Number(values.concurrency) : true });

const sinks = [
  [reporter(process.stdout.isTTY ? spec : tap), process.stdout, { end: false }],
  [failedFiles, createWriteStream(values.failed)],
  ...(values.seconds ? [[fileSeconds, createWriteStream(values.seconds)]] : []),
];
// One stream per reporter: two consumers of one events stream would split its chunks between them.
const feeds = sinks.map(() => new PassThrough({ objectMode: true }));
let failed = false;
events.on('data', (e) => {
  if (e.type === 'test:fail' && e.data.todo === undefined) failed = true;
  for (const f of feeds) f.write(e);
});
events.on('end', () => { for (const f of feeds) f.end(); });
await Promise.all(sinks.map(([r, out, ...opts], i) => pipeline(feeds[i], r, out, ...opts)));
process.exitCode = failed ? 1 : 0;
