// Spawn tier guard (T-979): in a desk, an `agent-desk:<type>` Agent call ranked below its type's tier (`tiers` of `desk home --json`)
// is denied, naming the model and effort to pass. Pure and Node-free like suiteguard.mjs; the CLI imports tiersOf from here.
// Fails open: no table, a type with no tier, a model outside the board's order. No escape flag: a spawn at the tier always passes.
import { deskType, REVIEWER_TIER } from './agenttypes.mjs';
import { EFFORTS, MODELS, rankOf, rankParts } from './verdictstamp.mjs';

/**
 * Agent type to `model/effort`: the lowest model and the lowest effort over the settings rows naming it. Componentwise, so with rows that
 * do not order (opus/low, sonnet/high) it is weaker than "below every row", never stricter.
 * @param {Record<string, { agent: string, model: string, effort: string }>} tasks resolveSettings(c).tasks
 * @returns {Record<string, string>}
 */
export function tiersOf(tasks) {
  /** @type {Record<string, [number, number]>} */
  const low = {};
  for (const { agent, model, effort } of Object.values(tasks)) {
    const [m, e] = rankParts(`${model}/${effort}`), [lm, le] = low[agent] ?? [m, e];
    low[agent] = [Math.min(m, lm), Math.min(e, le)];
  }
  return Object.fromEntries(Object.entries(low).map(([agent, [m, e]]) => [agent, `${MODELS[m]}/${EFFORTS[e]}`]));
}

/**
 * The `model` and `effort` lines of an agent file's front matter (the first `---` block), only those present.
 * @param {string} text @returns {{ model?: string, effort?: string }}
 */
export function frontMatter(text) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  /** @type {{ model?: string, effort?: string }} */
  const out = {};
  for (const key of /** @type {const} */ (['model', 'effort'])) {
    const v = new RegExp(`^${key}:[ \\t]*(\\S+)`, 'm').exec(block)?.[1];
    if (v) out[key] = v;
  }
  return out;
}

/**
 * The `tiers` key a desk type is judged by, or undefined when it has none. A lens or PR reviewer runs at the review rows, which name `reviewer`.
 * @param {string | undefined} type @param {Record<string, string> | null | undefined} tiers
 */
export function tierKey(type, tiers) {
  if (!type || !tiers) return undefined;
  const key = REVIEWER_TIER.has(type) && !Object.hasOwn(tiers, type) ? 'reviewer' : type;
  return Object.hasOwn(tiers, key) ? key : undefined;
}

/**
 * The denial for a spawn below its type's tier, else null. The rank is the call's model and effort, each falling back to the agent file's.
 * @param {{ subagent_type?: string, model?: string, effort?: string }} call
 * @param {{ model?: string, effort?: string }} file the agent file's front matter
 * @param {Record<string, string> | null | undefined} tiers
 * @returns {string | null}
 */
export function spawnDenial(call, file, tiers) {
  const type = deskType(call.subagent_type);
  const key = tierKey(type, tiers);
  const tier = key && tiers ? tiers[key] : undefined;
  if (typeof tier !== 'string') return null;
  const rank = rankOf(call.model ?? file.model ?? '', call.effort ?? file.effort);
  const [m, e] = rankParts(rank), [tm, te] = rankParts(tier);
  if (m < 0 || tm < 0 || te < 0) return null;
  if (m >= tm && (e < 0 || e >= te)) return null; // no known effort: only the model is judged
  return `agent-desk: ${type} runs at ${tier} in this desk's settings and this spawn is ${rank}: pass model "${MODELS[tm]}" and effort "${EFFORTS[te]}"`;
}
