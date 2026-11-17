---
name: validate
description: >-
  Prove a change does what it claims with fresh evidence: each acceptance claim made falsifiable,
  run on the base and on the head, compared, and judged VERIFIED, NOT VERIFIED or INCONCLUSIVE. Also
  how to write acceptance claims at plan time. Use for "validate", "verify this", "prove it works",
  "did this fix it", and in the `validator` agent.
---

# Validate

Validation is not a recap and not a review. It runs the real thing and compares. A passing test suite
shows the tests pass; it does not show the bug is gone or the feature works for its user.

## Writing claims (plan time)

Every todo that changes behaviour gets at least one acceptance claim before implementation, as a note:

`desk todo note T-n "accept: <claim> | <command> | <expected>"`

- **claim**: falsifiable, with a condition and a threshold: "an empty cart charges nothing", not "checkout works".
- **command**: one command that shows it (a test, a CLI call, a curl, a script path the implementer will add). `wt prove`
  runs it with POSIX `sh -c` on every OS (Git's own `sh` on Windows), so write it as you would in Bash.
- **expected**: one of the three forms `wt prove` judges from exit codes, or a measured number with its limit on a perf todo:
  - `exit 0 on the head; fails on the base`: the change makes it pass. A test new in the branch is claimed this way: the base has no such test, so it fails there.
  - `exit 0 on the head and on the base`: a guard that must keep passing.
  - `head only: <why>`: no meaningful base. Not on a feature, which is judged against its `red:` receipt.

  `todo note` refuses an expected text asking for what prove cannot judge: empty output, no output, an exit code other than 0,
  a count of lines, a red commit. Turn the output into an exit code inside the command instead (`bash -c '! grep -q x file'`; a leading `!` is refused).

A command that runs a whole test file proves only that the file passes; a base-fails claim names its new test case (narrow it with the runner's filter).

What each kind must prove (this is the one list; the orchestrator and the validator both use it):

- **fix**: the repro or new test fails on the base and passes on the head; a regression guard that must still pass says `exit 0 on the head and on the base` and is VERIFIED when both pass; a claim with no meaningful base (the fix is the test file, a stability run) says `head only: <why>` and runs on the head alone;
- **refactor**: the pinned tests and the equivalence output are the same on the base and the head, and
  no pinned test was edited after the commit that pinned it (`git diff <pin commit>..HEAD -- <test paths>`
  lists any; each needs the implementer's reason);
- **perf**: a test claim says `fails on the base` and is judged like a fix; a measured claim is the
  number against its baseline, run per the `stack-lens` skill's `lenses/perf.build.md`. `wt prove`
  reads it INCONCLUSIVE, so the validator times it and records it with
  `desk wt prove <slug> --measured "<claim>: <base figure> -> <head figure>"` (see `proving.md`);
- **feature**: each behaviour its spec or todo promises, on the head; its test commit (`test: ...`,
  body `red: <cmd> | exit <n>` or `red: n/a <why>`) fails on the behaviour's assertion and passes on the head. `wt prove`
  runs the claim's base at the newest receipt whose `red:` line names the claim's command, else the oldest, and its block
  says which (`receipt: <sha7>`); `<cmd>` in the receipt is the claim's command as written.

In a repo with a spec workflow, each new scenario is a claim, and its check phase must pass.

## Proving claims

The `validator` agent proves them; its steps and report format are in `proving.md` next to this file.
