// Scans the files git tracks in the working folder for the words of a private-names list (one per line, # comments).
// Usage: node check-names.mjs [--list <path>]; default list ~/.agent-desk/private-names.txt. Prints file:line: word, never the line.
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const i = process.argv.indexOf('--list');
const list = i > 0 && process.argv[i + 1] ? process.argv[i + 1] : join(homedir(), '.agent-desk', 'private-names.txt');
if (!existsSync(list)) { console.log(`check-names: skipped, no list at ${list}`); process.exit(0); }

const words = readFileSync(list, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
if (!words.length) { console.log(`check-names: skipped, no words in ${list}`); process.exit(0); }
const rules = words.map((w) => [w, new RegExp(`(?<![\\p{L}\\p{N}_])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'iu')]);
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean);
let hits = 0;
for (const f of files) {
  let text;
  try { text = readFileSync(f, 'utf8'); } catch { continue; }
  if (text.includes('\0')) continue;
  text.split(/\r?\n/).forEach((line, n) => {
    for (const [w, re] of rules) if (re.test(line)) { console.log(`${f}:${n + 1}: ${w}`); hits++; }
  });
}
if (hits) process.exit(1);
console.log('check-names: no hits');
