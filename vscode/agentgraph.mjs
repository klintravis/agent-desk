// @ts-check
// The agent tree of each running desk session, from the rows of `desk tokens --json`. Pure: no imports, no I/O.

/** @typedef {{ id: string, type: string, about: string, model: string, effort: string, state: 'running' | 'finished' | '', depth: number, tokens: { fresh: number, cached: number, out: number, calls: number }, children: Node[] }} Node */
/** @typedef {{ session: string, title: string, last: string, root: Node }} Graph */

const MAX_SESSIONS = 3;

const tokens = (/** @type {any} */ r) => ({ fresh: (r.input || 0) + (r.write || 0), cached: r.read || 0, out: r.out || 0, calls: r.calls || 0 });

/** @param {any} r @param {number} depth @returns {Node} */
const node = (r, depth) => {
  const effort = String(r.effort ?? '');
  // desk tokens names the type `lead/medium`; the effort is its own field here.
  const t = String(r.type ?? ''), type = effort && t.endsWith(`/${effort}`) ? t.slice(0, -effort.length - 1) : t;
  return { id: String(r.id ?? r.file), type, about: String(r.about ?? ''), model: String(r.model ?? ''), effort, state: r.finished === true ? 'finished' : 'running', depth, tokens: tokens(r), children: [] };
};

/** @param {any} main @returns {Node} The session's own row: the group heading carries its title. */
const rootOf = (main) => ({ id: 'main', type: 'main', about: '', model: String(main.model ?? ''), effort: '', state: '', depth: 0, tokens: tokens(main), children: [] });

/** @param {any[]} rows `desk tokens --json` rows; a session runs when any of its rows has `running` @returns {Graph[]} */
export function agentGraph(rows) {
  /** @type {Map<string, any[]>} */
  const bySession = new Map();
  for (const r of rows) (bySession.get(r.session) ?? bySession.set(r.session, []).get(r.session)).push(r);
  const sessions = [];
  for (const [session, rs] of bySession) {
    const main = rs.find((r) => r.agent === 'main');
    const last = rs.reduce((a, r) => (r.last > a ? r.last : a), '');
    if (main && rs.some((r) => r.running === true)) sessions.push({ session, main, last, agents: rs.filter((r) => r !== main) });
  }
  sessions.sort((a, b) => b.last.localeCompare(a.last));
  return sessions.slice(0, MAX_SESSIONS).map(({ session, main, last, agents }) => {
    const root = rootOf(main);
    agents.sort((a, b) => String(a.first).localeCompare(String(b.first)));
    const seen = new Set();
    // Parent links are untrusted: the visited set stops a cycle, and what the walk from the root misses hangs from the root.
    const grow = (/** @type {Node} */ n) => {
      for (const a of agents) {
        if (seen.has(a) || (a.parent || 'main') !== n.id) continue;
        seen.add(a);
        const c = node(a, n.depth + 1);
        n.children.push(c);
        grow(c);
      }
    };
    grow(root);
    for (const a of agents) {
      if (seen.has(a)) continue;
      seen.add(a);
      const c = node(a, 1);
      root.children.push(c);
      grow(c);
    }
    return { session, title: String(main.title ?? ''), last, root };
  });
}
