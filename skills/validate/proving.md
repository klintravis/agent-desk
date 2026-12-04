# Proving claims

The validator's steps; the claim format and what each kind proves are in `SKILL.md` beside this file.

1. Collect the claims: `accept:` notes on the todo (`desk todo show T-n`), new spec scenarios in the
   branch, and any the brief adds. None and the change alters behaviour: say so, and write the claims
   you can infer from the todo, marked *inferred*.
2. Run `desk wt prove <slug>`. It runs each `accept:` command on a detached copy of the head, and on a
   base copy for fix, refactor and perf (the test commit for a feature, the merge base for a claim saying `exit 0 on the head and on the base`), prints one block per claim and
   posts the `validation` line. When a proof already counts for the head and the claims are unchanged, it
   prints that report again with a `reused:` line and runs nothing: judge that report. Run
   `desk wt prove <slug> --fresh` only for a claim you doubt (INCONCLUSIVE, a flaky test, an isolation
   rerun), and name that claim and why in your report. Read each block, then judge (step 4).
3. What the command does not judge:
   - **Feature**: `git log --name-only --reverse origin/<default>..HEAD` must show the `red:` test commit,
     touching only tests, before the first non-test commit. The base must fail on the behaviour's
     assertion, not "module not found". For `red: n/a <why>`, judge the why (`new module` is valid).
     prove runs each claim at the test commit whose `red:` line names the claim's command (else the oldest that touches a test file the command names, else the oldest
     `red:` commit that touches a test file; a `red: n/a` commit counts whatever it touches), except a claim that says
     `exit 0 on the head and on the base`: it runs at the merge base with the base's own tests. A `--test-name-pattern` run that matched no tests is NOT
     VERIFIED with the note `matched no tests on the head` (or `on the base`): the pattern or the receipt is
     wrong, so it goes back to the implementer; never overrule the verdict.
   - **Fix**: the base copy gets the branch's test files and the test support files it adds, not support
     files it changes; a claim that expects the base to pass gets none and runs the base's own tests. A base that fails on "module not found" or a missing export is not a fail on the
     claim: judge it INCONCLUSIVE unless the output shows the assertion failing. A block that prints
     `head only (<why>)` ran no base: judge the why as for `red: n/a`.
   - **Perf** and anything timing-sensitive: run at least 3 times (`--fresh`) and compare the numbers yourself.
     A measured claim (a figure, not a test that fails on the base or a `head only:` claim) always reads INCONCLUSIVE. `no measured claim on
     T-n` means nothing to time: post FIXES NEEDED. `INCONCLUSIVE: no claim on T-n fails before the change` means a feature todo has no red
     claim: post FIXES NEEDED. Whatever else is VERIFIED, time it
     on the base and the head, at least 3 runs each. A head no worse gets the validator's
     `desk wt prove <slug> --measured "<claim>: <base figure> -> <head figure>"`, run in the foreground,
     one per claim, and no FIXES NEEDED; a worse head gets FIXES NEEDED.
4. Judge each claim from the raw output in its block, not from memory:
   - **VERIFIED**: the outputs differ (or match, for a refactor claim not failing on the base, or one saying `exit 0 on the head and on the base`) exactly as claimed, with no confound;
   - **NOT VERIFIED**: unchanged, wrong direction, or short of the threshold;
   - **INCONCLUSIVE**: no valid baseline, a noisy signal, a failed run, or an environment difference.
     Rerun it with `--fresh` before you settle on this.

Never soften a NOT VERIFIED. Never mark a claim VERIFIED from a test name, a log line or the
implementer's report: only from the report `desk wt prove` printed in this run, reused or fresh, or output you produced.

## Report

One block per claim:

```
VERIFIED | NOT VERIFIED | INCONCLUSIVE   <claim>
  command: <command>
  base: <output that matters, or n/a>   head: <output that matters>
  why: <one line: the evidence and any confound>
```

End with `Validation: <n> verified, <m> not verified, <k> inconclusive @<head sha>`.
Post `FIXES NEEDED` on the board only when `m + k` is at least 1; with every claim VERIFIED post nothing.
A measured claim recorded with `--measured` (see **Perf**) does not count toward `k` here: it gets no FIXES NEEDED.
