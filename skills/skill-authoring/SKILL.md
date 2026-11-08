---
name: skill-authoring
description: >-
  Writing or editing a kit skill, agent file or AGENTS.md line: how to word it so the agent reaches it.
---

# Skill authoring

A skill description, an agent file's first lines and an AGENTS.md line are pointers. Their wording
decides whether an agent reaches the target. Write each one for the moment of choice.

- **Frontmatter.** Descriptions use `description: >-` (folded, trailing newline stripped), not `>`.
  A description loads in every session: keep it short, and lead with the trigger.
- **One trigger per branch.** Open with the word that fires it ("fix", "review", "brief"). Name each
  distinct case once and collapse synonyms; near-duplicates dilute the one that fires.
- **Say the target, not the ban.** "Fix the cause in the shared code" beats "don't patch symptoms":
  a banned behaviour still names the behaviour.
- **Leading words.** One concrete word ("tight", "red", "falsifiable") steers more than a sentence of
  qualifiers. Pick it, then use it the same way each time.
- **Done when.** End a skill with its completion criteria, each one checkable by command or by diff.
- **Disclose by branch.** What only some runs need goes in a file beside the skill, with a pointer
  that says when to open it. The main file stays what every run needs.
- **Don't restate the environment.** What `--help`, a config file or the code already says is a copy
  that goes stale. Point at the source.
- **Hunt no-op lines.** For each line ask what the agent would do differently without it. Nothing:
  delete it.

## Done when

- the description leads with its trigger and uses `>-`;
- every line changes what an agent does;
- optional detail sits in a file beside the skill, not in the body.
