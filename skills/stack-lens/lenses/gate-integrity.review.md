# Gate integrity: review (always on, review only)

A gate is a test, check, CI step, spec or acceptance line that is meant to fail when the work is wrong.
Look for hunks that could make a gate pass without a fix:

- a test removed, or `.skip` / `.only` / `xit` added (`wt finish` already refuses an added `.only` and a deleted test file; look for the rest)
- a snapshot or golden file regenerated while its test is untouched
- a placeholder, `TODO` or stub committed as the result
- a test that cannot fail (asserts on its own setup, no assertion, swallowed rejection)
- acceptance or spec text edited to match what was delivered
- product code that branches on CI or `NODE_ENV=test`
- `@ts-ignore`, `@ts-expect-error` or `eslint-disable` added
- `[skip ci]`, `continue-on-error`, `--no-verify`
- a timeout, retry or tolerance raised; a threshold lowered; an exact assertion loosened
- an empty `catch`
- a check that ran zero tests and still exited 0

This is judgment per flagged hunk, not a blocking scan. Ask: does the relaxation hide a failure, or does
a measurement or decision in this diff (or its todo or spec) justify it? Only the unjustified hunk is a
finding, reported with the concrete case: which gate, and what bad change would now get through.
