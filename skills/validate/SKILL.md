---
name: validate
description: >-
  Prove a change does what it claims with fresh evidence: each acceptance claim made falsifiable,
  run on the base and on the head, compared, and judged VERIFIED, NOT VERIFIED or INCONCLUSIVE. Also
  how to write acceptance claims at plan time. Use for "validate", "verify this", "prove it works",
  "did this fix it", and in the `validator` agent.
---

# Validate

Validation is not a recap or a review: it runs the real thing and compares. Passing tests do not show the bug is gone.

## Writing claims (plan time)

Every todo that changes behaviour gets at least one acceptance claim before implementation, as a note:

`desk todo note T-n "accept: <claim> | <command> | <expected>"`

- **claim**: falsifiable, with a condition and a threshold: "an empty cart charges nothing", not "checkout works".
- **command**: one command that shows it (a test, a CLI call, a curl, a script the implementer will add). `wt prove`
  runs it with POSIX `sh -c` on every OS (Git's `sh` on Windows): write it as in Bash.
- **expected**: one of the three forms `wt prove` judges from exit codes, or a measured number with its limit on a perf todo:
  - `exit 0 on the head; fails on the base`: the change makes it pass. A test new in the branch is claimed this way: the base has no such test, so it fails there.
  - `exit 0 on the head and on the base`: a guard that must keep passing. The base runs its own tests, so name files the base has (a test file the branch adds is `head only: <why>`).
  - `head only: <why>`: no meaningful base (fix, refactor, perf); never on a feature (judged against its `red:` receipt).

  Turn the output into an exit code inside the command (`bash -c '! grep -q x file'`; a leading `!` is refused).

A command that runs a whole test file proves only that the file passes; a base-fails claim names its new test case (runner filter).
A claim whose command only searches a test file's text (a `grep` for a test name) is `head only: <why>`: a base-fails claim's base gets the head's test files, so it always matches there.

What each kind must prove:

- **fix**: the repro or new test fails on the base and passes on the head; a regression guard that must still pass says `exit 0 on the head and on the base` and is VERIFIED when both pass; a claim with no meaningful base (the fix is the test file, a stability run) says `head only: <why>` and runs on the head alone;
- **refactor**: the pinned tests and the equivalence output are the same on the base and the head (the base runs its own tests: a pin test the branch adds is `head only: <why>`), and
  no pinned test was edited after the commit that pinned it (`git diff <pin commit>..HEAD -- <test paths>`
  lists any; each needs the implementer's reason);
- **perf**: one measured claim at least: the number against its baseline (expected text with neither
  `fails on the base` nor `head only:`), run per the `stack-lens` skill's `lenses/perf.build.md`. A test
  claim says `fails on the base`; one with no meaningful base (a new test file) says `head only: <why>`.
  A measured claim never takes `head only:`: its number needs the base. Never add a check only so the base fails.
  `wt prove` reads it INCONCLUSIVE, so the validator times it and records it with
  `desk wt prove <slug> --measured "<claim>: <base figure> -> <head figure>"` (see `proving.md`);
- **feature**: each behaviour its spec or todo promises, on the head; its test commit (`test: ...`,
  body `red: <cmd> | exit <n>` or `red: n/a <why>`) fails on the behaviour's assertion and passes on the head. `wt prove`
  runs the claim's base at the newest receipt whose `red:` line names the claim's command, else the oldest that touches a test file the command names, else the oldest, and its block
  says which (`receipt: <sha7>`); `<cmd>` is the claim's command as written. A claim that says `exit 0 on the head and on the base`
  runs its base at the merge base with the base's own tests, not at a receipt.

In a repo with a spec workflow, each new scenario is a claim, and its check phase must pass.
A prove that exits 3 (`unproven:`) posts no verdict.

## Proving claims

The `validator` agent proves them; its steps and report format are in `proving.md` next to this file.
