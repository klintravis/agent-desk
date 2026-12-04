// The PR body of a `merge: "review"` repo: a pure function of plain values (no git, no board read), so a person
// reading it on a server the desk does not own gets the verdict sha, the todos' own words and the findings, and nothing else.
import { secretShaped } from '../hooks/secretpatterns.mjs';

export const FINDINGS_MAX = 60000;
const BODY_MAX = 65536;
const EYES_MAX = 8;
// A fence longer than the longest backtick run in the text, so nothing inside can close it.
export const fenced = (text) => { const tick = '`'.repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((r) => r.length + 1))); return `${tick}\n${text.trimEnd()}\n${tick}`; };
// The findings' `## Needs eyes` block (heading to the next heading), split into bullet lines and the findings without it.
const EYES_BLOCK = /^## Needs eyes[ \t]*\r?\n([\s\S]*?)(?=^#{1,6} |(?![\s\S]))/m;
export const splitEyes = (findings) => ({
  lines: (EYES_BLOCK.exec(findings)?.[1] ?? '').split('\n').map((l) => l.replace(/^\s*[-*] /, '').trim()).filter(Boolean),
  rest: findings.replace(EYES_BLOCK, ''),
});
// Todo and findings text outside a fence is live markdown: escape what opens a span, fence, link, entity or ATX heading
// (in any container), break a setext underline, a mention, an issue link, a bare URL (a zero-width space before `://` and `www.` stops the autolink) and HTML.
// Applied after the secret check, since a mark inside `user:pw@host` would hide it from that check.
export const inert = (s) => s.replace(/[\\`~[&#]/g, '\\$&').replace(/^([ \t>]*)(?=[=-]+[ \t]*$)/gm, '$1\\').replace(/\bGH-(?=\d)/gi, '$&\u200b').replace(/@/g, '@​').replace(/#(?=\d)/g, '#​').replace(/:\/\/|www\./gi, '​$&').replace(/</g, '&lt;');
const oneLine = (s, esc) => esc(s.replace(/\s+/g, ' ').trim());

// The newest `pr: <text>` note over all the todos: by noteTs (a note with no time is oldest), the later todo on a tie.
export const prNote = (todos) => todos.flatMap((t) => t.notes.map((n, i) => ({ text: /^\S+ \S+: pr: ([\s\S]*)$/.exec(n)?.[1], ts: t.noteTs?.[i] ?? '' })))
  .filter((n) => n.text !== undefined).reduce((a, n) => (a && a.ts > n.ts ? a : n), undefined)?.text.trim();

const TODO_ID = /\bT-\d+\b/;
const PROSE = [[/`/, 'a backtick'], [/\w\/\w/, 'a path or a slash between words'], [/[\r\n]/, 'a line break'], [/\p{Extended_Pictographic}/u, 'an emoji']];
const flat = (s) => s.replace(/\s+/g, ' ').trim();

// What may not go out, as one-line faults (empty: fine). Todo numbers are per desk, so none may reach the PR page.
export function prFaults({ todos, claims, slug }) {
  if (!todos.length) return [`no open todo is started on this branch: desk todo start <id> --slug ${slug ?? '<slug>'}`];
  const note = prNote(todos);
  const why = [];
  if (note === undefined) why.push('is missing');
  else {
    if (note.length < 80) why.push('is under 80 characters');
    if (note.length > 600) why.push('is over 600 characters');
    if ((note.match(/[.!?](?=\s|$)/g) ?? []).length < 2) why.push('has fewer than two sentences');
    if (TODO_ID.test(note)) why.push('holds a todo id (todo numbers are per desk)');
    const prose = PROSE.find(([re]) => re.test(note));
    if (prose) why.push(`holds ${prose[1]}`);
  }
  return [
    ...(why.length ? [`the pr: note ${why.join(', ')}; run desk todo note ${todos[0].id} "pr: <two to four plain sentences: what the change does for the person using the desk, and why it was needed>"`] : []),
    // A name shaped like a secret is not echoed: the message goes to a terminal.
    ...claims.filter((c) => !c.retired && TODO_ID.test(c.name)).map((c) => `the claim ${secretShaped(c.name, c.name) ? '(name left out)' : `"${flat(c.name).slice(0, 60)}"`} holds a todo id (todo numbers are per desk)`),
  ];
}

// The PR title: the first todo's summary or title, then ` +n` for n more open todos. Plain text, as a title is not markdown.
export function prTitle(todos, slug) {
  if (!todos.length) throw new Error(`${prFaults({ todos, claims: [], slug })[0]}. Nothing was sent`);
  const raw = todos[0].summary || todos[0].title, text = flat(raw);
  if (secretShaped(raw, text)) throw new Error('the PR title (a todo summary or title) holds something shaped like a secret; remove it. Nothing was sent');
  if (TODO_ID.test(text)) throw new Error(`the PR title "${text.slice(0, 80)}" holds a todo id (todo numbers are per desk); run desk todo set ${todos[0].id} --summary "<plain words>". Nothing was sent`);
  return todos.length > 1 ? `${text} +${todos.length - 1}` : text;
}

const checked = ({ claims, validation, check, esc }) => [
  ...(check?.state === 'passed' ? [`- Check: passed (${check.scope}) at ${check.sha.slice(0, 7)}`] : []),
  ...(validation?.n === undefined || !/^[0-9a-f]{7,40}$/.test(validation.sha) ? [] : [`- Validation: ${validation.n}/${validation.m}/${validation.k} at ${validation.sha.slice(0, 7)}`]),
  ...claims.filter((c) => !c.retired).map((c) => `- ${oneLine(c.name, esc)}`),
].join('\n');

// One line per claim for the fold: `<name>: <command>`, `<name>: retired (<why>)` or the bare name.
const claimsText = ({ claims }) => claims.map((c) => c.retired ? `${c.name}: retired (${(c.expected ?? '').replace(/\s+/g, ' ').trim()})` : c.cmd === undefined ? c.name : `${c.name}: ${c.cmd}`).join('\n');

const eyes = ({ critical, lines, esc }) => {
  const all = [...critical, ...lines];
  return [...all.slice(0, EYES_MAX).map((l) => `- ${oneLine(l, esc)}`), ...(all.length > EYES_MAX ? [`and ${all.length - EYES_MAX} more`] : [])].join('\n');
};

// Visible sections in body order, then folds; one whose text is empty is dropped. From the todos only the newest `pr:` note and the claims come in.
const SECTIONS = [
  ['📝 What and why', (i) => { const note = prNote(i.todos); return note && i.esc(note); }],
  ['✅ How it was checked', checked],
  ['👀 Where to look', (i) => eyes({ ...i.eyes, esc: i.esc })],
  ['🔎 Review', (i) => `MERGE at ${i.sha.slice(0, 7)}${i.rank ? ` by ${i.rank}` : ''}`],
];
const FOLDS = [
  ['Files changed', (i) => i.files],
  ['Claims with their commands', claimsText],
  ['Review findings', (i) => i.findings],
  ['Commits', (i) => i.commits],
];
// A fold's text is fenced and raw: the fence is longer than any backtick run inside, so todo text cannot close it, and the tags come from here only.
const foldOpen = (name) => `<details><summary>${name}</summary>\n\n`;
const fold = (name, text) => `${foldOpen(name)}${fenced(text)}\n\n</details>\n`;

// A secret anywhere in the body is refused rather than masked. `rank` is the reviewer's `<model>/<effort>` stamp; `level` is the headings' depth.
export function prBody({ sha, slug, todos = [], claims = [], check, validation, files = '', eyes: e = {}, findings = '', commits = '', rank, level = 2 }) {
  if (findings.length > FINDINGS_MAX) throw new Error(`findings are ${findings.length} characters, over the ${FINDINGS_MAX} limit; nothing was sent`);
  const faults = prFaults({ todos, claims, slug });
  if (faults.length) throw new Error(`${faults.join('; ')}. Nothing was sent`);
  const input = { sha, todos, claims, check, validation, files, eyes: { critical: e.critical ?? [], lines: e.lines ?? [] }, findings, commits, rank };
  const build = (esc) => [
    ...SECTIONS.map(([head, f]) => [head, f({ ...input, esc })]).filter(([, text]) => text).map(([head, text]) => `${'#'.repeat(level)} ${head}\n\n${text}\n`),
    ...FOLDS.map(([name, f]) => [name, f(input)]).filter(([, text]) => text.trim()).map(([name, text]) => fold(name, text)),
  ].join('\n');
  const plain = build((s) => s);
  // The Needs-eyes lines reach the body only through oneLine, and a retired claim's expected through claimsText, which turn
  // U+FEFF into a space: scan them raw too.
  const rawClaims = claims.flatMap((c) => [c.name, c.cmd, c.expected]).filter((v) => typeof v === 'string');
  if (secretShaped([plain, ...input.eyes.critical, ...input.eyes.lines].join('\n'), plain) || rawClaims.some((v) => secretShaped(v, v))) throw new Error('the PR body (a todo, a claim, the findings or a commit subject) holds something shaped like a secret; remove it. Nothing was sent');
  const body = build(inert);
  if (body.length > BODY_MAX) throw new Error(`the PR body is ${body.length} characters, over the ${BODY_MAX} limit; nothing was sent`);
  return body;
}

const STACK_MAX = 60000; // under BODY_MAX, leaving room for the top part
const CUTS = [['commits', 'Commits', () => "see the PR's commits"], ['findings', 'Review findings', (slug) => `see ${slug}-findings.md on the desk`]];

// The stack PR's body: a top part (members bottom first, the pushed sha `tip`, the tip's whole `check` line), then per member a
// `## <slug>` section holding its prBody one level down. Over STACK_MAX, Commits fences and then Findings fences are cut, largest first.
export function stackBody({ members, tip, check }) {
  const top = `Stack of ${members.length}, bottom first: ${members.map((m) => m.slug).join(', ')}\n\nPushed: ${tip}\nCheck: ${check}\n`;
  const secs = members.map((m) => ({ m, text: `## ${m.slug}\n\n${prBody({ ...m, level: 3 })}` }));
  const join = () => [top, ...secs.map((s) => s.text)].join('\n');
  const whole = join();
  if (secretShaped(whole, whole)) throw new Error('the stack PR body (its top part or a member section) holds something shaped like a secret; remove it. Nothing was sent');
  for (const [key, head, see] of CUTS) {
    for (const s of secs.filter((x) => x.m[key]?.trim()).sort((a, b) => b.m[key].length - a.m[key].length)) {
      if (join().length <= STACK_MAX) return join();
      s.text = s.text.replace(`${foldOpen(head)}${fenced(s.m[key])}`, () => `${foldOpen(head)}(cut: ${s.m[key].length} characters; ${see(s.m.slug)})`);
    }
  }
  const body = join();
  if (body.length > STACK_MAX) throw new Error(`the stack PR body is ${body.length} characters, over the ${STACK_MAX} limit after every cut; nothing was sent`);
  return body;
}
