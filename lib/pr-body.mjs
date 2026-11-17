// The PR body of a `merge: "review"` repo: a pure function of plain values (no git, no board read), so a person
// reading it on a server the desk does not own gets the verdict sha, the todos' own words and the findings, and nothing else.
import { hasSecret } from '../hooks/secretpatterns.mjs';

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
// A code span whose delimiter is one backtick longer than any run inside, so the text cannot close it.
const span = (t) => { const tick = '`'.repeat(Math.max(0, ...(t.match(/`+/g) ?? []).map((r) => r.length)) + 1); return /^`|`$/.test(t) ? `${tick} ${t} ${tick}` : `${tick}${t}${tick}`; };
const oneLine = (s, esc) => esc(s.replace(/\s+/g, ' ').trim());

const proof = ({ claims, validation, esc }) => [
  ...claims.map((c) => c.retired ? `- ${esc(c.name)}: retired (${oneLine(c.expected ?? '', esc)})` : c.cmd === undefined ? `- ${esc(c.name)}` : `- ${esc(c.name)}: ${span(c.cmd)}`),
  ...(validation?.n === undefined || !/^[0-9a-f]{7,40}$/.test(validation.sha) ? [] : [`Validation: ${validation.n}/${validation.m}/${validation.k} at ${validation.sha}`]),
].join('\n');

const eyes = ({ critical, lines, esc }) => {
  const all = [...critical, ...lines];
  return [...all.slice(0, EYES_MAX).map((l) => `- ${oneLine(l, esc)}`), ...(all.length > EYES_MAX ? [`and ${all.length - EYES_MAX} more`] : [])].join('\n');
};

// Sections in body order; one whose text is empty is dropped. Todo notes never come in: only title, summary and why.
const SECTIONS = [
  ['Summary', (i) => i.todos.map((t) => `- ${oneLine(t.summary || t.title, i.esc)} (${t.id})`).join('\n')],
  ['Why', (i) => i.todos.filter((t) => t.why).map((t) => i.esc(t.why.trim())).join('\n\n')],
  ['What changed', (i) => i.files.trim() && fenced(i.files)],
  ['Proof', proof],
  ['Needs eyes', (i) => eyes({ ...i.eyes, esc: i.esc })],
  ['Verdict', (i) => `Reviewed: MERGE @${i.sha}${i.rank ? `\nReviewer: ${i.rank}` : ''}`],
  ['Findings', (i) => i.findings.trim() && fenced(i.findings)],
  ['Commits', (i) => i.commits.trim() && fenced(i.commits)],
];

// A secret anywhere in the body is refused rather than masked. `rank` is the reviewer's `<model>/<effort>` stamp; `level` is the headings' depth.
export function prBody({ sha, todos = [], claims = [], validation, files = '', eyes: e = {}, findings = '', commits = '', rank, level = 2 }) {
  if (findings.length > FINDINGS_MAX) throw new Error(`findings are ${findings.length} characters, over the ${FINDINGS_MAX} limit; nothing was sent`);
  const input = { sha, todos, claims, validation, files, eyes: { critical: e.critical ?? [], lines: e.lines ?? [] }, findings, commits, rank };
  const build = (esc) => SECTIONS.map(([head, f]) => [head, f({ ...input, esc })]).filter(([, text]) => text).map(([head, text]) => `${'#'.repeat(level)} ${head}\n\n${text}\n`).join('\n');
  if (hasSecret(build((s) => s))) throw new Error('the PR body (a todo, a claim, the findings or a commit subject) holds something shaped like a secret; remove it. Nothing was sent');
  const body = build(inert);
  if (body.length > BODY_MAX) throw new Error(`the PR body is ${body.length} characters, over the ${BODY_MAX} limit; nothing was sent`);
  return body;
}

const STACK_MAX = 60000; // under BODY_MAX, leaving room for the top part
const CUTS = [['commits', 'Commits', () => "see the PR's commits"], ['findings', 'Findings', (slug) => `see ${slug}-findings.md on the desk`]];

// The stack PR's body: a top part (members bottom first, the pushed sha `tip`, the tip's whole `check` line), then per member a
// `## <slug>` section holding its prBody one level down. Over STACK_MAX, Commits fences and then Findings fences are cut, largest first.
export function stackBody({ members, tip, check }) {
  const top = `Stack of ${members.length}, bottom first: ${members.map((m) => m.slug).join(', ')}\n\nPushed: ${tip}\nCheck: ${check}\n`;
  const secs = members.map((m) => ({ m, text: `## ${m.slug}\n\n${prBody({ ...m, level: 3 })}` }));
  const join = () => [top, ...secs.map((s) => s.text)].join('\n');
  if (hasSecret(join())) throw new Error('the stack PR body (its top part or a member section) holds something shaped like a secret; remove it. Nothing was sent');
  for (const [key, head, see] of CUTS) {
    for (const s of secs.filter((x) => x.m[key]?.trim()).sort((a, b) => b.m[key].length - a.m[key].length)) {
      if (join().length <= STACK_MAX) return join();
      s.text = s.text.replace(`### ${head}\n\n${fenced(s.m[key])}`, () => `### ${head}\n\n(cut: ${s.m[key].length} characters; ${see(s.m.slug)})`);
    }
  }
  const body = join();
  if (body.length > STACK_MAX) throw new Error(`the stack PR body is ${body.length} characters, over the ${STACK_MAX} limit after every cut; nothing was sent`);
  return body;
}
