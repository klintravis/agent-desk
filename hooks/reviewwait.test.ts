import { expect, test } from 'claude-code/testing'

import { reviewWait, runsMerge } from './reviewwait.mjs'

const DESK_MJS = 'C:/AgentDesk/Desk/node_modules/agent-desk/bin/desk.mjs'
const held = (type: string) => `a reviewer of this loop is still running (${type}): wait for its report, then merge`
const agent = (type: string, status: string, parentId?: string) => ({ id: `${type}-${status}`, type, description: 'd', status, ...(parentId === undefined ? {} : { parentId }) })

test('runsMerge reads wt merge by words, in Bash and PowerShell', () => {
  for (const tool of ['Bash', 'PowerShell']) {
    for (const cmd of ['desk wt merge s', './desk wt merge --ready', `node ${DESK_MJS} wt merge s`]) expect([tool, cmd, runsMerge(cmd, tool)]).toEqual([tool, cmd, true])
  }
  for (const cmd of ['./desk wt merge s; echo ${x:-"none"}', "./desk wt merge s; echo ${x:-'none'}"]) expect([cmd, runsMerge(cmd, 'Bash')]).toEqual([cmd, true])
  expect(runsMerge(`$env:DESK_HOME = 'C:\\AgentDesk\\Desk'; node 'C:\\AgentDesk\\Desk\\node_modules\\agent-desk\\bin\\desk.mjs' wt merge s`, 'PowerShell')).toBe(true)
})

test('runsMerge is false for quoted words and another wt command', () => {
  for (const cmd of ['git commit -m "desk wt merge s"', 'desk todo note T-1 "desk wt merge"', 'desk wt finish s']) {
    expect([cmd, runsMerge(cmd, 'Bash')]).toEqual([cmd, false])
  }
})

// An unreadable command fails closed: it counts as a merge when its words, quotes removed, name one (`git commit -m "desk wt merge" "open` is the accepted false positive).
test('reviewwait: an unreadable merge is held, unreadable text naming no merge is not', () => {
  for (const cmd of ['desk wt merge "unterminated', `desk wt merge s; echo "\${x:-'none'}"`, './desk wt merge s;echo "open', 'git commit -m "desk wt merge" "open']) expect([cmd, runsMerge(cmd, 'Bash')]).toEqual([cmd, true])
  for (const cmd of ['echo "unterminated', 'desk wt finish s; echo "open']) expect([cmd, runsMerge(cmd, 'Bash')]).toEqual([cmd, false])
})

// Ruling 3 (T-1055): beside an unreadable expansion the command is also read the base way (the ${...} ends at its first }), and either reading holds.
test('reviewwait: a merge the base reading holds stays held beside an unreadable expansion', () => {
  const cmds = ['./desk wt merge>log s', './desk >log wt merge s', "$'\\x64esk' wt merge s", './desk > "my log" wt merge s'].map((c) => `${c}; echo "\${x:-'a'}"`)
    .concat('echo "${x:-$(./desk wt merge>log s)}"')
  expect(cmds.map((c) => [c, runsMerge(c, 'Bash')])).toEqual(cmds.map((c) => [c, true]))
})

// A backtick body's \${...} is a real expansion to Bash: unreadable there too, so the base reading judges the line.
test('reviewwait: a merge after an escaped expansion in a backtick body stays held', () => {
  const cmds = ["echo `echo \\${x:-\\\\a #}`; ./desk wt merge s", "echo `echo \\${x:-$(true) #}`; ./desk wt merge s", "echo `echo \\${x:-\\\" #}`; ./desk wt merge s",
    "echo `echo \\${x:-a'}`; ./desk wt merge>log s", "echo `echo \\${x:-\\}} \\\\'; ./desk wt merge s; echo \\\\'`"]
  expect(cmds.map((c) => [c, runsMerge(c, 'Bash')])).toEqual(cmds.map((c) => [c, true]))
})

test('reviewWait holds for each review type of the calling loop while pending, running or waiting', () => {
  for (const type of ['reviewer', 'verifier', 'validator', 'structure-reviewer']) {
    for (const full of [type, `agent-desk:${type}`]) {
      for (const status of ['pending', 'running', 'waiting']) expect([full, status, reviewWait([agent(full, status, 'lead1')], 'lead1')]).toEqual([full, status, held(type)])
    }
  }
})

test('reviewWait holds for the main loop: no id, a child with no parent', () => {
  expect(reviewWait([agent('agent-desk:reviewer', 'pending')], undefined)).toBe(held('reviewer'))
  expect(reviewWait([agent('agent-desk:reviewer', 'running', 'lead1')], undefined)).toBe(null) // lead1 not in the list: no chain
})

test('reviewWait holds for a live review-type descendant through its parent chain', () => {
  const lead = (id: string, parentId?: string) => ({ id, type: 'agent-desk:lead', description: 'd', status: 'running', ...(parentId === undefined ? {} : { parentId }) })
  expect(reviewWait([lead('lead1'), agent('agent-desk:reviewer', 'running', 'lead1')], undefined)).toBe(held('reviewer'))
  expect(reviewWait([lead('lead1'), lead('impl1', 'lead1'), agent('agent-desk:verifier', 'waiting', 'impl1')], undefined)).toBe(held('verifier'))
  expect(reviewWait([lead('lead1'), lead('impl1', 'lead1'), agent('agent-desk:verifier', 'waiting', 'impl1')], 'lead1')).toBe(held('verifier'))
  expect(reviewWait([lead('lead1'), agent('agent-desk:reviewer', 'completed', 'lead1')], undefined)).toBe(null)
  expect(reviewWait([lead('lead1'), lead('lead2'), agent('agent-desk:reviewer', 'running', 'lead1')], 'lead2')).toBe(null)
  for (const caller of [undefined, 'lead1']) expect(reviewWait([lead('a', 'b'), lead('b', 'a'), agent('agent-desk:reviewer', 'running', 'a')], caller)).toBe(null)
})

test('reviewWait passes finished reviewers, other types and other loops', () => {
  for (const status of ['completed', 'failed', 'killed', 'idle']) expect([status, reviewWait([agent('agent-desk:reviewer', status, 'lead1')], 'lead1')]).toEqual([status, null])
  for (const type of ['implementer', 'agent-desk:scribe', 'agent-desk:archiver']) expect([type, reviewWait([agent(type, 'running', 'lead1')], 'lead1')]).toEqual([type, null])
  expect(reviewWait([agent('agent-desk:reviewer', 'running', 'lead2')], 'lead1')).toBe(null)
  expect(reviewWait([agent('agent-desk:reviewer', 'running')], 'lead1')).toBe(null)
  expect(reviewWait([agent('agent-desk:implementer', 'running', 'lead1'), agent('agent-desk:verifier', 'running', 'lead1')], 'lead1')).toBe(held('verifier'))
})
