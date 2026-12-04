---
name: fix
description: >-
  Correction approach: reproduce a defect, find its root cause, land the smallest fix in the shared
  code, prove it with a test that failed before and passes after. Ponytail at level full. Use when
  a brief names the `fix` approach, or for "fix this bug", "this is broken", "regression", a failing
  check with a known or unknown cause.
---

# Fix

A correction changes behaviour that is wrong and nothing else. Ponytail's rules hold in full: the
smallest complete change, the existing structure kept. Every shipped line traces to evidence; a change
that "might help" is a guess and does not ship. Steps 1-4 find the cause; a `debug` run does them when
the cause is unknown, and an implementer briefed with its repro, test and cause starts at step 5.

1. **Reproduce first.** Turn the report into a falsifiable claim: input or steps, what happens, what
   should happen. Reproduce it on the same surface the user hit (the test runner, the CLI, the running
   app). It won't reproduce: tighten the conditions or add logging until it does; still nothing, stop
   and report what you tried. The gate: one command (a test, a script or a headless-browser run), already run, that fails on this
   symptom, the same way each time, fast, and runnable by you. No such command: stop and report; no
   hypothesis yet. Then shrink the repro until every piece left matters. Tag temporary debug logs with
   one unique marker, so one grep removes them all before you commit.
2. **Pin it.** Where a cheap local test path exists, write the regression test now (an assertion in the closest test that builds the state) and run it: it must
   fail, for the reason the bug gives. Commit it on its own (`test: <bug>`), before the fix, unless a
   commit hook runs the tests: then commit it with the fix and keep its failing output. No cheap path:
   keep the repro command and its output instead, and say why there is no test.
   No seam where a test reaches the real bug is itself a finding: report it.
3. **Root cause.** Ask why until the answer is a wrong decision in the code, not a consequence of an
   earlier one. Read the actual state; don't guess. If the state that broke the code is legitimate, the
   code that broke on it is the cause. If the state should never exist, find what made it: a guard where
   it surfaced hides the bug. Write 3-5 ranked hypotheses, each falsifiable ("if X, then changing Y
   makes it go away"), and test the top one first.
4. **Two failed fixes on one premise:** stop. Write the premise down in one sentence and test it
   directly before a third fix.
5. **Fix once, in the shared code.** `git grep` every caller of what you change. Fix the cause, not
   each caller. The same fault elsewhere in your scope: fix it too; outside your scope: report it.
6. **Prove it.** The test from step 2 passes; the repo's check (its `quickCheck` when set), run as `desk wt check <slug> --quick` so it takes a check slot, exits 0. Paste the failing-before and
   passing-after output.

Never: weaken or edit an existing assertion to pass, add a retry, a swallowed error or a clamp that
hides the state, refactor around the fix, or add an option nobody asked for.

## Done when

- a test or repro failed before the fix and passes after, both outputs in the report;
- the fix sits where the fault is, and the diff has no unrelated change;
- the report names the root cause in one sentence and any sibling fault left out of scope.
