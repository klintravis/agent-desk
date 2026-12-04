// @ts-check
// The desk's agent types by job (T-1273): every gate and hook imports its set from here, and test/agenttypes.test.mjs fails
// until each agents/*.md name sits in a set or in UNLISTED. The sets differ on purpose. Node-free: hook modules import it.

/** Review steps: the review rebase guard (scripts/review-guard.mjs) refuses one on a worktree behind its base. */
export const REVIEW_STEPS = new Set(['reviewer', 'lens-reviewer', 'validator', 'structure-reviewer']);
/** Types whose pending, running or waiting run holds a loop's `desk wt merge` (reviewwait.mjs): the review steps and the verifier. */
export const REVIEW_TYPES = new Set([...REVIEW_STEPS, 'verifier']);
/** Agents that write no code, so they get the agent rules without Ponytail (scripts/subagent-context.mjs). `Explore` is built in. */
export const READ_ONLY = new Set(['Explore', 'archiver', 'ci-triage', 'lens-reviewer', 'pr-reviewer', 'reviewer', 'scribe', 'structure-reviewer', 'validator', 'verifier']);
/** Stamps a MERGE verdict counts from (verdictstamp.mjs): `main` is the main session's stamp, not an agent file. */
export const COUNTS = new Set(['reviewer', 'verifier', 'main']);
/** Types judged at the `reviewer` tier when no settings row names them (spawnguard.mjs tierKey). */
export const REVIEWER_TIER = new Set(['lens-reviewer', 'pr-reviewer']);
/** Agent files that belong in no set above. */
export const UNLISTED = new Set(['frontend', 'implementer', 'lead', 'proposer']);

/** A `subagent_type` without its `agent-desk:` prefix; a bare or other name as given. @param {unknown} t */
export const bareType = (t) => String(t ?? '').replace(/^agent-desk:/, '');
/**
 * The desk agent type of a `subagent_type`, safe as a file name; undefined for any other type, a bare name included.
 * @param {string | undefined} t
 */
export const deskType = (t) => /^agent-desk:([\w.-]+)$/.exec(t ?? '')?.[1];
