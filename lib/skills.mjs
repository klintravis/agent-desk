// desk skills [hours=168] [--json]: which skills the sessions used (a Skill call or a read of its SKILL.md), by which agent,
// and which installed skills went unused. Counts come from tokenRows (fold keeps a skill's name and nothing else).
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { config, deskKit } from './config.mjs';
import { cachedTokenRows } from './tokens.mjs';

// Folders with a SKILL.md under the kit's skills/ and the .claude/skills and .github/skills of the desk and each repo.
export function installedSkills(cf = config()) {
  const roots = [join(deskKit(cf.home), 'skills'), ...[cf.home, ...cf.repos.map((r) => r.path)].flatMap((d) => [join(d, '.claude', 'skills'), join(d, '.github', 'skills')])];
  return new Set(roots.filter(existsSync).flatMap((root) => readdirSync(root).filter((n) => existsSync(join(root, n, 'SKILL.md')))));
}

export function skillUsage(rows, installed) {
  const by = new Map();
  for (const r of rows) for (const [key, n] of Object.entries(r.skills || {})) {
    const [kind, skill] = key.split(' ');
    const a = by.get(skill) || { skill, uses: 0, call: 0, read: 0, agents: {}, installed: installed.has(skill) };
    const type = r.type ? r.type.replace(/\/.*$/, '') : 'main'; // tokenRows: type is `reviewer/high`, absent on main sessions
    a.uses += n; a[kind] += n; a.agents[type] = (a.agents[type] || 0) + n;
    by.set(skill, a);
  }
  return { skills: [...by.values()].sort((a, b) => b.uses - a.uses || a.skill.localeCompare(b.skill)), unused: [...installed].filter((s) => !by.has(s)).sort() };
}

export function skills(argv) {
  // shortcut: the default 168 h outruns the token cache's 24 h (dropStale), so each run re-reads the older transcripts; keep dropStale's window at the longest default if that gets slow.
  const hours = Number(argv.find((a) => /^\d+(\.\d+)?$/.test(a)) || 168);
  const out = { hours, ...skillUsage(cachedTokenRows(hours), installedSkills()) };
  if (argv.includes('--json')) return console.log(JSON.stringify(out));
  console.log(`Skills used in the last ${hours}h`);
  for (const s of out.skills) console.log(`  ${s.skill.padEnd(28)} ${String(s.uses).padStart(4)}  (${s.call} call, ${s.read} read)  ${Object.entries(s.agents).map(([a, n]) => `${a} ${n}`).join(', ')}${s.installed ? '' : '  [not installed]'}`);
  console.log(`Unused in ${hours}h: ${out.unused.join(', ') || '(none)'}`);
}
