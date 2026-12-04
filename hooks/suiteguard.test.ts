import { expect, test, type TestBody } from 'claude-code/testing'
import { suiteDenial } from './suiteguard.mjs'

const done = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
const HOME = JSON.stringify({ home: '/desk', scratch: null, suiteLines: ['node scripts/check.mjs --quick', 'cd x && npm run lint', 'npm test', 'pytest'] })

const DENIED = [
  'npm test', 'npm t', 'npm run test', 'cd wt && npm test', 'rtk npm test', 'npm test 2>&1 | tail -n 40', 'npm test > out.txt',
  'claude plugin test .', 'claude plugins test .', 'claude plugin test','claude plugin test hooks/x.test.ts', 'npm test -- --test-name-pattern=x',
  'node scripts/check.mjs --quick', 'node scripts/check.mjs --quick --more', 'cd x && npm run lint',
  'npm test --x', 'pytest', 'pytest -q',
  'node scripts/test.mjs', 'node ./scripts/test.mjs', 'node "C:\\k\\scripts\\test.mjs"', 'node scripts/check.mjs', 'node scripts/check.mjs --suite core',
  'npm.cmd test', 'npx npm test', "bash <<'EOF'\nnpm test\nEOF", 'python -m pytest', 'python3 -m pytest -q', 'py -m pytest',
  'npm.cmd run test', "sh <<'EOF'\nnpm test\nEOF", "zsh -s <<'EOF'\nnpm test\nEOF", "bash <<'EOF'; true\nclaude plugin test\nEOF",
  "cat <<--'EOF'\n-EOF\nnpm test\nEOF", // `<<-` then delimiter -EOF: npm test is no body line
  "cat <<'EOF' |& bash\nnpm test\nEOF", "cat <<'EOF' | bash\nnpm test\nEOF","cat <<'EOF' | sh -s\nnpm test\nEOF", "cat <<'EOF' | tee x | bash\nnpm test\nEOF",
  // A wrapper option's value is no command, read as getopt reads it: clusters, glued values, long prefixes, the wrapper's case and path
  'env -u X npm test', 'sudo -u bob npm test', 'nice -n 5 npm test', 'timeout -s KILL 60 npm test', 'env -C x npm test', 'exec -a x npm test', 'time -o f npm test',
  'sudo -Hu bob npm test', 'env -iu X npm test', 'env -uX npm test', 'env --uns X npm test', 'env --unset=X npm test', 'timeout --sig KILL 60 npm test', 'env -- npm test',
  ...[...'CDghpRrTtUu'].map((c) => `sudo -${c} x npm test`), 'sudo --user bob npm test', 'sudo --chd x npm test',
  'xargs -a f npm test', 'xargs --arg-file f npm test', 'xargs -E x npm test', 'xargs -0 -n 1 npm test', 'xargs --max-lines npm test', 'xargs --process-slot-var V npm test',
  'ENV -u X npm test', 'Sudo -u bob npm test', 'TIMEOUT -s KILL 60 npm test', '/usr/bin/env -u X npm test', '/usr/bin/sudo -u bob npm test',
]
// A direct one-file plugin run exits 0 on a failing test: refused with its own text that names the wrapper.
const FILE_DENIED = ['claude plugin test --file hooks/x.test.ts .', 'claude plugin test --file=hooks/x.test.ts .', 'claude plugin test --file', 'claude plugins test --file x .', 'claude.exe plugin test --file x .', 'claude plugin test --file=', 'cd wt && claude plugin test . --file x.test.ts']
// The escape variable is denied in its ordinary inline forms, even beside a quote the scanner cannot read; its reason says it is the owner's.
const ESCAPES = [
  'DESK_ALLOW_SUITE=1 node scripts/test.mjs', 'export DESK_ALLOW_SUITE=1', 'env DESK_ALLOW_SUITE=1 npm test', 'set "DESK_ALLOW_SUITE=1"',
  "$env:DESK_ALLOW_SUITE = '1'", 'Set-Item env:DESK_ALLOW_SUITE 1', "[Environment]::SetEnvironmentVariable('DESK_ALLOW_SUITE', '1')",
  'DESK_ALLOW_SUITE=1 node scripts/test.mjs; echo "open',
  'DESK_ALLOW_SUITE+=1 bash x.sh', 'export DESK_ALLOW_SUITE+=1', "$env:DESK_ALLOW_SUITE += '1'", 'printf -v DESK_ALLOW_SUITE 1', 'read DESK_ALLOW_SUITE <<< 1',
  "process.env['DESK_ALLOW_SUITE']='1'", "process.env.DESK_ALLOW_SUITE='1'", 'echo ${DESK_ALLOW_SUITE:=1}',
  'CI=1 ./desk check', 'GITHUB_ACTIONS=1 bash x.sh', 'export CI=1', '$env:CI = 1', 'export GITHUB_ACTIONS=true', 'env CI=1 npm test', 'set "CI=1"', 'CI+=1 bash x.sh',
  'Set-Item env:CI 1', "$env:GITHUB_ACTIONS='1'", "[Environment]::SetEnvironmentVariable('CI', '1')", 'printf -v CI 1', 'read -r CI <<< 1', 'read GITHUB_ACTIONS <<< 1',
  "process.env.CI='1'", "process.env['GITHUB_ACTIONS']='1'",
  // lower case (Windows env names are case-insensitive)
  'ci=1 bash flake.sh', 'export ci=1',
  // a lower-case name is a shell variable only as a whole segment of assignments; anywhere else it can reach a Windows child as CI
  'CI=1', 'GITHUB_ACTIONS=1', 'ci=1 node scripts/test.mjs', 'ci=1; export ci', 'set -a; ci=1; node scripts/test.mjs', 'set -o allexport; ci=1; true', 'set -ea; github_actions=1; true',
  'set -ae; ci=1; true', 'shopt -so allexport; ci=1; true', "set -o all''export; github_actions=1; true",
  'git commit -m "export ci"',
  'env GITHUB_ACTIONS=1 npm test', 'env github_actions=1 npm test', 'export github_actions=1', 'set GITHUB_ACTIONS=1', 'set ci=1', 'cmd /c set CI=1', "$env:ci = '1'",
  // only the quoted args of desk todo/board/decide are data: what follows, what is glued before and what a substitution runs stays code
  'desk todo note T-1 x; CI=1 npm test', 'desk todo note T-1 x && export CI=1', 'CI=1 desk todo note T-1 x', 'desk todo note T-1 "$(export CI=1)"', 'desk todo note T-1 "$(CI=1 npm test)"',
  'desk todo note T-1 "`export CI=1`"', 'desk todo note T-1 x > $(export CI=1)', 'desk todo note T-1 "CI=1"; CI=1 npm test', 'CI=1 npm test; desk todo note T-1 "CI=1"',
  "desk todo note T-1 $'\\x43I=1'; CI=1 npm test", 'desk wt note T-1 "export CI=1"', 'echo "export CI=1"', 'DESK_ALLOW_SUITE=1 desk todo note T-1 x', 'desk todo note T-1 "x"; DESK_ALLOW_SUITE=1 true',
  "bash <<'EOF'\ndesk todo note T-1 x; CI=1 npm test\nEOF",
  'desk todo note T-1 x || CI=1 npm test', 'desk todo note T-1 x | CI=1 npm test', 'desk todo note T-1 x |& export CI=1', 'desk todo note T-1 x & export GITHUB_ACTIONS=1', 'desk todo note T-1 x\nCI=1 npm test',
  'desk todo note T-1 @"\n$(Set-Item env:CI 1)\n"@',
  // cmd.exe parses a batch file's args again (`desk.cmd`, or a bare `desk` PowerShell resolves to one): there a quote can leave `& set CI=1` outside quotes
  "./desk.cmd todo note T-1 'x\" & set CI=1& npm test& \"y z'", "desk todo note T-1 'x\" & set CI=1& npm test& \"y z'", "desk todo note T-1 'a&CI=1'",
  // quoted or backslash-split names
  "export 'CI'=1", "env 'CI'=1 bash f.sh", "env CI''=1", "declare -x 'C'I=1", 'export C\\I=1', 'env C\\I=1', 'eval "C""I=1"',
  "printf -v 'CI'", 'printf -v "CI"', "export 'DESK_ALLOW'_SUITE=1", 'export DESK_ALLOW_SUIT\\E=1',
  // other builtins that set a name
  ': ${CI:=1}; export CI', 'read -p x CI', 'read a CI', 'read -d "" CI', 'printf -vCI 1', 'declare -n r=CI; r=1; export CI',
  // PowerShell providers and setx
  'Set-Item env:\\CI 1', 'New-Item -Path Env:\\CI', 'Set-Item env:/CI', 'cd env:; Set-Item CI 1', 'Rename-Item env:FOO CI', 'setx CI 1',
  // interpreter code
  "node -e \"Object.assign(process.env,{CI:'1'})\"", "node -e \"spawn('x',[],{env:{...process.env,CI:'1'}})\"",
  'node -e "process.env[`CI`]=\'1\'"', 'node -e "process.env . CI = 1"', "node -e \"Reflect.set(process.env,'CI','1')\"",
  "python -c \"import os; os.environ['CI']='1'\"", "python -c \"import os; os.putenv('CI','1')\"",
  // a printing command's label is data only as its own argument: a prefix, a wrapper, a substitution, a shell that runs it, a pipe or a redirect stays refused
  'echo $(CI=1 npm test)', 'CI=1 echo x', 'echo x; CI=1 npm test', 'printf -v ci 1', 'printf -vci 1', 'bash -c "echo ci=1; CI=1 npm test"', 'echo ci=1 | sh',
  'echo CI=1 >> .env', 'echo ci=1 >> .env', 'echo "CI=1" >> $GITHUB_ENV', 'echo ci=1 > x.sh && sh x.sh', 'echo ci=1 2>&1', 'echo>x ci=1', '>x echo ci=1', 'Write-Output ci=1 | iex',
  'eval echo ci=1', 'eval "echo x; CI=1 npm test"', 'xargs echo ci=1', 'echo ci=1 | xargs env', 'echo "ci=$(CI=1 npm test)"',
  'echo ci=1 | xargs -I{} env {} npm test', '{ echo ci=1 npm test; } | sh', 'if true; then\necho ci=1 npm test\nfi | sh',
  'for i in 1; do echo ci=1 npm test; done > x.sh', '& { echo ci=1 npm test } | iex',
  // accepted false positives: the upper-case name, and a print that is not the command's last segment
  'echo CI=1', 'echo ci=$?; sh x.sh',
  // a function, an alias, a DEBUG trap, enable or an exec redirect can reroute what a print runs or where its text goes
  'echo() { env "$@"; }; echo ci=1 npm test', 'shopt -s expand_aliases; alias echo=env; echo ci=1 npm test', 'Set-Alias echo cmd; echo /c set ci=1',
  'function echo { cmd /c set @args }; echo ci=1', 'exec > >(sh); echo ci=1 npm test', 'enable -n echo; echo ci=1 npm test',
  'trap \'eval "${BASH_COMMAND#echo }"\' DEBUG; echo ci=1 npm test', 'filter Write-Host { & env.exe @args }; Write-Host ci=1 npm test',
  'command_not_found_handle() { shift; env "$@"; }; Write-Host ci=1 npm test', 'sal echo cmd; echo /c set ci=1', 'nal echo cmd; echo /c set ci=1',
  'shopt -s expand_aliases\nBASH_ALIASES[echo]=env\necho ci=1 npm test', 'shopt -s expand_aliases\nBASH_ALIASES[echo]=cmd\necho /c set ci=1',
  // the label is exempt only as the print's last argument, so a print rerouted by something unseen (a sourced file) runs no command after it
  'echo ci=1 npm test', 'Write-Host ci=1 npm test', '. ./a.sh\necho ci=1 npm test', 'source a.sh; echo ci=1 npm test',
  // the owner's own name is refused in a print too: only a read passes
  'echo desk_allow_suite=1', 'Write-Host DESK_ALLOW_SUITE=1',
  // a desk arg is data only when its expansions are all plain reads
  './desk todo note T-1 "${CI:=1}"', './desk todo note T-1 "${ci=1}"', './desk todo note T-1 "$((ci=1))"', './desk todo note T-1 "rc $? $(export ci=1)"',
  './desk todo note T-1 "rc $? `export ci=1`"', 'desk todo note T-1 "x $(Set-Item env:CI 1)"', './desk todo note T-1 "$x export CI=1"',
]
// The name must be the target of a setter: right before an assignment, or after a setter word (export, read, set-item, process.env ...) in the same shell segment.
// Accepted false positives: `git commit -m "export ci"`, `python -c "os.environ.get('CI')"`. A bare `ci` elsewhere in the command (`wt ci`, `--workflow ci`) is allowed.
// Out of reach (not tested; the spec states evasion as out of scope), for example: `x=CI; export "$x=1"`, `x=C; y=I; export "$x$y=1"`, a generated script or .env file, the settings env, ProcessStartInfo.
const ALLOWED = [
  'desk wt check s', './desk wt check s --quick', "node 'C:/d/node_modules/agent-desk/bin/desk.mjs' wt check s", 'desk wt check s -- npm test',
  'node --test test/x.test.mjs', 'node --test --test-name-pattern=x test/x.test.mjs', 'npm test -- test/x.test.mjs', 'npm test test/x.test.mjs',
  "node scripts/plugin-test.mjs hooks/x.test.ts .", "node 'C:/d/node_modules/agent-desk/scripts/plugin-test.mjs' hooks/x.test.ts",
  'git commit -m "npm test"', 'cd x',
  'pytest tests/test_x.py', 'python -m pytest tests/test_x.py',
  'node scripts/test.mjs test/x.test.mjs', 'node scripts/check.mjs --list', 'node scripts/check.mjs --quick --list', 'npm.cmd test test/x.test.mjs',
  'echo $DESK_ALLOW_SUITE', 'echo $env:DESK_ALLOW_SUITE', 'echo ${DESK_ALLOW_SUITE}', 'echo $CI', 'echo $env:CI', 'git commit -m "ci: x"', 'npm ci',
  'node --test test/ci.test.mjs', 'XCI=1 node --test x.test.mjs', 'node x.mjs --ci=1', '[ "$CI" == 1 ]', 'desk wt check s -- node scripts/test.mjs', 'desk wt check s --dir c -- node scripts/check.mjs',
  'DESK_HOME=/c/AgentDesk/Desk ./desk wt ci suite-gaps --max 2',
  "$env:DESK_HOME = 'C:\\AgentDesk\\Desk'; node 'C:\\AgentDesk\\Desk\\node_modules\\agent-desk\\bin\\desk.mjs' wt ci suite-gaps --max 2",
  'GH_PAGER= gh run list -R o/r --workflow ci', 'export DESK_HOME=x && ./desk wt ci s', 'gh run list --workflow=ci.yml', 'FOO=1 make ci',
  'NODE_ENV=production npm ci','node -e "console.log(process.env.CI)"', 'node -e "console.log(process.env.DESK_ALLOW_SUITE)"', 'jest --ci --coverage',
  // desk todo/board/decide args are data (a note may name the escape); a lower-case ci is a bash variable (an exit code kept for an echo)
  'desk todo note T-1 "the guard refuses DESK_ALLOW_SUITE, export CI=1 and CI=1"', './desk todo note T-1 "set CI=1 or DESK_ALLOW_SUITE=1"',
  "node 'C:/d/node_modules/agent-desk/bin/desk.mjs' todo note T-1 \"export CI=1; DESK_ALLOW_SUITE=1 x\"", 'desk board post s "DESK_ALLOW_SUITE=1 CI=1"', 'desk decide T-1 "export CI=1"',
  "node 'C:/d/node_modules/agent-desk/bin/desk.mjs' todo note T-1 'accept: x | CI=1 npm test && y | exit 0'",
  "node 'C:/d/node_modules/agent-desk/bin/desk.mjs' todo note T-1 'say \"export CI=1\"'",
  "desk todo note T-1 'GITHUB_ACTIONS=1' && echo ok", 'DESK_HOME=/d ./desk todo note T-1 "export CI=1"', 'rtk desk todo note T-1 "CI=1"',
  'node scripts/plugin-test.mjs x.test.ts .; ci=$?; echo "exit $ci"', 'ci=$?', 'Ci=1', 'github_actions=1', 'ci=$?; echo $ci; exit $ci',
  "git commit -F - <<'EOF'\nRan `npm test`\nEOF",
  "cat <<'EOF' | tee out.txt\nRan `npm test`\nEOF",
  "git commit -m \"$(cat <<'EOF'\n- `npm test` passes\nEOF\n)\"",
  "gh pr create --body \"$(cat <<'EOF'\n## Test plan\n- [x] `npm test` passes\nEOF\n)\"",
  // a printing command's label (an exit code), and desk note text whose only expansions are plain reads
  './desk wt ci s --max 2; echo ci=$?', 'echo "github_actions=$x"', 'git status 2>&1 | tail -1; echo ci=$?',
  'desk todo note T-1 "exit as ci=$?"', './desk todo note T-1 "CI run 123 is red"', './desk todo note T-1 "read CI run 123"', './desk todo note T-1 "the local check and CI failed"',
  './desk todo note T-1 "read CI run 123, rc $?"', "node 'C:/d/node_modules/agent-desk/bin/desk.mjs' todo note T-1 \"local CI run $n, rc ${rc}\"",
]
// A print is exempt only under the shell that defines it; elsewhere the name is a PATH lookup that could run its args.
const PRINT_PS = ['Write-Host ci=1', 'Write-Output ci=$?']
const PRINT_BASH = ['printf "%s\\n" ci=1']

test('a Monitor call with no command is not denied and does not throw', async ($, on) => {
  on('process.run', () => done(HOME))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  const r = await $.tool.call({ tool: 'Monitor', ws: 'ws://x' } as never)
  expect('deny' in r).toBe(false)
  // prove runs claims through cmd.exe, so a note's text is exempt only under a named shell
  const note = "desk todo note T-1 'x & set CI=1& npm test & rem'"
  expect(suiteDenial(note, undefined, [])).not.toBeNull()
  expect(suiteDenial(note, 'Bash', [])).toBeNull()
})

// T-1027: commands refused 2026-11-16 (Desk context/T-1027-refused.md), cases 3 and 5 as written there.
const NOTE3 = `"lead 7fad2920: stopped at the brief's stop condition, no commits, worktree clean at dc04ce8 and still claimed. Planner: rebrief or drop (note 3341b4d6 says drop if the whole run exits non-zero, which the static read says it does). Open: CI pins 2.1.317, not inspected; a slot run with one failing hooks test would prove it."`
const NOTE5 = `"verbatim refusals from lead transcripts (7fad2920 subagents), all read-only. (a) 17:13:21Z finish-bookkeeping, agent af691bac: 'git diff 888279b...HEAD | grep -c \\"DESK_ALLOW_SUITE\\|GITHUB_ACTIONS\\|--whole\\"; ...' refused with 'Desk rule: DESK_ALLOW_SUITE is the owner's escape, not an agent's; never set it.' [...]"`

test('data arg: a desk note is data whatever quotes wrote it; the same text outside a desk call is not', async () => {
  for (const shell of ['Bash', 'PowerShell']) expect([shell, suiteDenial(`./desk todo note T-986 ${NOTE3} ; echo rc=$?`, shell, [])]).toEqual([shell, null])
  // Bash runs a path ending /desk as the sh shim, never a .cmd, so an escaped quote in the note is no cmd.exe quote
  for (const c of [`cd /c/AgentDesk/Desk && ./desk todo note T-1027 ${NOTE5} | tail -0; echo ok`, `C:/d/desk board post s ${NOTE5}`, `"C:/d/desk" todo note T-1027 ${NOTE5}`]) {
    expect([c, suiteDenial(c, 'Bash', [])]).toEqual([c, null])
  }
  for (const text of [NOTE3, NOTE5]) for (const shell of ['Bash', 'PowerShell']) expect([shell, text, suiteDenial(`git commit -m ${text}`, shell, []) !== null]).toEqual([shell, text, true])
  // a batch shim re-reads its args in cmd.exe: a bare desk, desk.cmd, any desk form under PowerShell, and a substituted command word keep the quote rule; a name read stays node-only
  const shim = [[`desk todo note T-1 'x" & set CI=1& npm test& "y z'`, 'Bash'], [`./desk.cmd todo note T-1 'x" & set CI=1& npm test& "y z'`, 'Bash'], [`$d/desk todo note T-1 'x" & set CI=1& npm test& "y z'`, 'Bash'],
    [`./desk todo note T-1 'x" & set CI=1& npm test& "y z'`, 'PowerShell'], [`./desk todo note T-1027 ${NOTE5}`, 'PowerShell'], [`./desk todo note T-1 "read CI run 12, rc $? in $dir"`, 'Bash'],
    [`desk todo note T-1027 ${NOTE5}`, 'Bash'], [`./desk.cmd todo note T-1027 ${NOTE5}`, 'Bash'], [`$d/desk todo note T-1027 ${NOTE5}`, 'Bash']]
  for (const [c, shell] of shim) expect([c, shell, suiteDenial(c, shell, []) !== null]).toEqual([c, shell, true])
  // a quote the parser cannot read still exempts nothing
  expect(suiteDenial(`./desk todo note T-1 "say \\"export CI=1\\"" "open`, 'Bash', [])).not.toBeNull()
})

test('named suite: a check.mjs --suite run stays refused, and its reason does not call it the full suite', async () => {
  const why = suiteDenial('cd C:/w; node scripts/check.mjs --suite docs > C:/s/docs.txt 2>&1; echo rc=$?; tail -5 C:/s/docs.txt', 'Bash', [])
  expect(why).not.toBeNull()
  expect(why).toContain('check slot')
  expect(why).toContain('desk wt check <slug>')
  expect(why).not.toContain('full suite')
  expect(suiteDenial('node scripts/check.mjs', 'Bash', [])).toContain('full suite')
})

// A print rerouted by something the guard cannot see (BASH_ENV, a sourced file) sets the label for every command after it.
test('middle print: kept refused, a command after a rerouted print would inherit the label it sets', async () => {
  const c = `./desk wt ci merge-stack --max 2; echo ci=$?; grep '"slug":"merge-stack"' board.jsonl | grep '"check"' | tail -1 | cut -c80-170`
  for (const shell of ['Bash', 'PowerShell']) expect([shell, suiteDenial(c, shell, []) !== null]).toEqual([shell, true])
})

test('way out: the escape refusal names the Grep tool for a look at the name', async () => {
  for (const c of ['export DESK_ALLOW_SUITE=1', 'export CI=1', 'git diff x | grep -c "DESK_ALLOW_SUITE\\|GITHUB_ACTIONS\\|--whole"']) {
    const why = suiteDenial(c, 'Bash', [])
    expect(why).toContain('Grep tool')
    expect(why).toContain('hosted run')
  }
})

// Bash matches the } of a ${...} past quotes (in "..." too) where the reader stops at the first }: the reader calls these unreadable (T-1055).
// The sh-shim exemption must widen nothing here: a note row gets the escape refusal, an echo row the unreadable one (the base allowed the first six).
const BRACED = ['${x:-"} "}', `"\${x:-'"'}" ' '`, `"\${x:-'}"'}" ' '`]
test('braced forms: each refused, a setter as the escape, a suite run as unreadable', async () => {
  const answer = (c: string) => { try { const why = suiteDenial(c, 'Bash', []); return why === null ? null : why.includes("owner's") ? 'escape' : why.includes('could not read') ? 'unreadable' : 'suite' } catch { return 'threw' } }
  const cmds = [...BRACED.flatMap((b) => [`./desk todo note T-1 ${b};CI=1;npm test #${b.startsWith('"') ? "'" : '"'}`, `echo ${b};npm test #${b.startsWith('"') ? "'" : '"'}`]),
    `./desk todo note T-1 "\${x:-" '"}";CI=1;npm test #'`]
  const base = ['escape', 'unreadable', 'escape', 'unreadable', 'escape', 'unreadable', 'escape']
  expect(cmds.map((c) => [c, answer(c)])).toEqual(cmds.map((c, i) => [c, base[i]]))
})

test('sh shim: only a desk command word with nothing before it skips the cmd.exe quote rule', async () => {
  const c = `sudo ./desk todo note T-1 'x" & set CI=1& npm test& "y z'`
  expect([c, suiteDenial(c, 'Bash', []) !== null]).toEqual([c, true])
})

// A } or { arg, an escaped ; or a heredoc body line is no command start to Bash: ./desk and the note go to cmd, which reads the quote again (verifier board 6cca1a3a).
test('sh shim: a brace word before the desk word is no command start', async () => {
  const note = `./desk todo note T-1 'x" & set CI=1& npm test& "y z'`
  const cmds = [`cmd //c } ${note}`, `cmd //c { ${note}`, `cmd //c \\; ${note}`, `cmd //c \\;${note}`, `cmd <<'E'\n${note}\nE`, `cmd <<E\n${note}\nE`,
    `cmd //c } >& ${note}`, `cmd //c } >| ${note}`, `cmd //c >& ${note}`, `cmd //c <& ${note}`]
  expect(cmds.map((c) => [c, suiteDenial(c, 'Bash', []) !== null])).toEqual(cmds.map((c) => [c, true]))
})

// A " nested in a quoted ${...} default is unreadable (T-1055): Bash runs the setter and the suite run a reader stopping at the first } would take as a quoted note.
test('sh shim: a command with a $ or a backtick anywhere keeps the cmd.exe quote rule', async () => {
  const deny = (c: string) => { try { return String(suiteDenial(c, 'Bash', [])) } catch { return 'threw' } }
  const cmds = [`./desk todo note T-1 "\${x:-" '"}";CI=1;npm test #'`, `./desk todo note T-1 "\${x:-\`" '\`}";CI=1;npm test #'`, `./desk todo note T-1 \`true\` 'x" ;CI=1;npm test'`]
  expect(cmds.map((c) => [c, deny(c).includes("owner's")])).toEqual(cmds.map((c) => [c, true]))
})

// An unquoted default whose quote closes before its } reads as plain text; one in "..." or holding a backslash is unreadable (T-1055). The suite run beside either stays refused.
test('closed quote: a quoted default in ${...} leaves the suite run before it refused', async () => {
  const deny = (c: string) => { try { return String(suiteDenial(c, 'Bash', [])) } catch { return 'threw' } }
  const read = ['npm test; echo ${x:-"none"}', "npm test; echo ${x:-'none'}"]
  expect(read.map((c) => [c, deny(c).includes('full suite')])).toEqual(read.map((c) => [c, true]))
  const unread = [`npm test; echo "\${x:-'none'}"`, `npm test; echo "\${x:-'}'}"`, 'npm test; echo ${x:-\\"}', "npm test; echo ${x:-$'a\\'b'}"]
  expect(unread.map((c) => [c, deny(c).includes('could not read')])).toEqual(unread.map((c) => [c, true]))
})

const startIn = async ($: Parameters<TestBody>[0], on: Parameters<TestBody>[1], cwd: string) => {
  on('process.run', () => (cwd === '/desk' ? done(HOME) : done('', 1)))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: 'ran' }) as never)
  await $.session.start({ cwd, surface: 'terminal', isInteractive: false })
}

// T-1052: a command the reader cannot read is judged on its raw text cut at every separator, whatever the quoting; it fails closed on what it names.
const LINES = ['cd x && npm run lint', 'pytest']
const reason = (c: string, shell?: string, lines: string[] = LINES) => { try { return String(suiteDenial(c, shell, lines)) } catch { return 'threw' } }
const unreadable = (why: string) => why.includes('could not read') && why.includes('nested quoting')

// Bash matches the } of a ${...} past quotes (in "..." too); the reader now calls such an expansion unreadable instead of reading a setter or a suite run behind it as text (T-1055).
test('unreadable quote: a quote inside ${...} makes the escape check read the whole text', async () => {
  const cmds = BRACED.map((b) => `./desk todo note T-1 ${b};CI=1;npm test #${b.startsWith('"') ? "'" : '"'}`)
  expect(cmds.map((c) => [c, reason(c, 'Bash').includes("owner's")])).toEqual(cmds.map((c) => [c, true]))
})

test('unreadable quote: a quote inside ${...} hides no suite run, the guard refuses it as unreadable', async () => {
  const cmds = BRACED.map((b) => `echo ${b};npm test #${b.startsWith('"') ? "'" : '"'}`)
  expect(cmds.map((c) => [c, unreadable(reason(c, 'Bash'))])).toEqual(cmds.map((c) => [c, true]))
})

test('unreadable: a whole-suite, one-file plugin or configured run beside an open quote is refused, under Bash and PowerShell', async () => {
  const cmds = ['npm test; echo "open', 'echo "a" "b; npm test', 'node scripts/test.mjs 2>&1 | tail -5\necho "open', 'claude plugin test --file hooks/x.test.ts .; echo "open',
    'cd x && npm run lint; echo "open', 'pytest -q > out.txt; echo "open', '{ npm test; }; echo "open']
  for (const shell of ['Bash', 'PowerShell']) expect(cmds.map((c) => [shell, c, unreadable(reason(c, shell))])).toEqual(cmds.map((c) => [shell, c, true]))
})

test('unreadable: a separator inside an unreadable expansion, quote or heredoc body still cuts the suite run off', async () => {
  const cmds = ['echo ${x:-"} "}; npm test', 'echo ${x:-"} "}; git commit -m "x; npm test"', "bash <<'EOF'\necho ${x:-$(echo a)}; npm test\nEOF", 'npm \\\ntest; echo ${x:-$(date)}']
  expect(cmds.map((c) => [c, unreadable(reason(c, 'Bash'))])).toEqual(cmds.map((c) => [c, true]))
})

test('unreadable: text that names nothing guarded passes, and with no shell named (a proved claim) it still throws', async () => {
  for (const shell of ['Bash', 'PowerShell']) expect([shell, reason('echo "open', shell)]).toEqual([shell, 'null'])
  expect(reason('git status; echo ${x:-$(date)}', 'Bash')).toBe('null')
  for (const c of ['npm test; echo "open', 'echo "open']) expect([c, reason(c, undefined)]).toEqual([c, 'threw'])
})

// Ruling 3 (T-1055): beside an unreadable expansion the command is also read the base way (the ${...} ends at its first }), and either reading refuses.
const TAIL = `; echo "\${x:-'a'}"`
const refused = (why: string) => why.startsWith('Desk rule')

test('unreadable: a suite run the base reading refuses stays refused beside an unreadable expansion', async () => {
  const cmds = ['npm test>out.txt', 'npm test<in.txt', 'npm>out.txt test', "$'npm' test", '$"npm" test', 'X="a b" npm test', 'npm test -- "--grep x"',
    'node scripts/test.mjs "--grep x"', 'npm test 2> "my log.txt"'].map((c) => c + TAIL)
    .concat('X=${x:-\\ #} npm test', 'X=${x:-$(true) #} npm test', 'echo "${x:-$(npm test>o)}"', 'echo "${x:-`npm test>o`}"')
  expect(cmds.map((c) => [c, refused(reason(c, 'Bash'))])).toEqual(cmds.map((c) => [c, true]))
})

test('unreadable: a configured line holding an unreadable expansion still lets the other lines refuse', async () => {
  expect(refused(reason('make check', 'Bash', ['echo "${x:-$(a)}"', 'make check']))).toBe(true)
})

// A backtick body's \${...} is a real expansion to Bash: unreadable there too, so the base reading judges the line.
test('unreadable: a suite run after an escaped expansion in a backtick body stays refused', async () => {
  const cmds = ["echo `echo \\${x:-\\\\a #}`; npm test", "echo `echo \\${x:-$(true) #}`; npm test", "echo `echo \\${x:-\\\" #}`; npm test",
    "echo `echo \\${x:-a'}`; npm test>o", "echo `echo \\${x:-\\}} \\\\'; npm test; echo \\\\'`"]
  expect(cmds.map((c) => [c, refused(reason(c, 'Bash'))])).toEqual(cmds.map((c) => [c, true]))
})

test('unreadable: the hook denies an unreadable suite run from every shell tool in a desk', async ($, on) => {
  await startIn($, on, '/desk')
  for (const tool of ['Bash', 'PowerShell', 'Monitor']) {
    const r = await $.tool.call({ tool, command: 'npm test; echo "open' } as never)
    expect([tool, unreadable(String((r as { deny?: unknown }).deny))]).toEqual([tool, true])
  }
})

for (const [name, cwd] of [['in a desk', '/desk'], ['outside a desk', '/elsewhere']] as const) {
  for (const tool of ['Bash', 'PowerShell', 'Monitor']) {
    test(`suite guard ${name}: ${tool}`, { timeoutMs: 30000 }, async ($, on) => {
      const inDesk = cwd === '/desk'
      await startIn($, on, cwd)
      for (const command of DENIED) {
        const r = await $.tool.call({ tool, command } as never)
        expect([tool, command, 'deny' in r]).toEqual([tool, command, inDesk])
        if (inDesk) {
          const deny = String((r as { deny: unknown }).deny)
          expect(deny).toContain('desk wt check')
          expect(deny).toContain('scripts/plugin-test.mjs')
          expect(deny).not.toContain('claude plugin test --file')
        }
      }
      for (const command of FILE_DENIED) {
        const r = await $.tool.call({ tool, command } as never)
        expect([tool, command, 'deny' in r]).toEqual([tool, command, inDesk])
        if (inDesk) expect(String((r as { deny: unknown }).deny)).toContain('exits 0 on a failing test')
      }
      for (const command of ESCAPES) {
        const r = await $.tool.call({ tool, command } as never)
        expect([tool, command, 'deny' in r]).toEqual([tool, command, inDesk])
        if (inDesk) expect(String((r as { deny: unknown }).deny)).toContain("owner's")
      }
      // The timeout wrapper rule (test/suiteguard-timeout.test.mjs) rides the same call; PowerShell has none.
      const timed = await $.tool.call({ tool, command: 'timeout 170 desk wt finish s' } as never)
      expect([tool, 'deny' in timed]).toEqual([tool, inDesk && tool !== 'PowerShell'])
      for (const command of ALLOWED) expect([tool, command, 'deny' in (await $.tool.call({ tool, command } as never))]).toEqual([tool, command, false])
      for (const command of PRINT_PS) expect([tool, command, 'deny' in (await $.tool.call({ tool, command } as never))]).toEqual([tool, command, inDesk && tool !== 'PowerShell'])
      for (const command of PRINT_BASH) expect([tool, command, 'deny' in (await $.tool.call({ tool, command } as never))]).toEqual([tool, command, inDesk && tool === 'PowerShell'])
    })
  }
}
