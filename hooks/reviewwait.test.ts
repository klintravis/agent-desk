import { expect, test } from 'claude-code/testing'

import { REVIEW_TYPES } from './agenttypes.mjs'
import * as reviewwait from './reviewwait.mjs'

const { reviewWait, runsMerge } = reviewwait

const DESK_MJS = 'C:/AgentDesk/Desk/node_modules/agent-desk/bin/desk.mjs'
const held = (type: string) => `a reviewer of this loop is still running (${type}): wait for its report, then merge`
const agent = (type: string, status: string, parentId?: string) => ({ id: `${type}-${status}`, type, description: 'd', status, ...(parentId === undefined ? {} : { parentId }) })
const lead = (id: string, description: string, parentId?: string) => ({ id, type: 'agent-desk:lead', description, status: 'running', ...(parentId === undefined ? {} : { parentId }) })
const ofSlug = (slug: string, type: string) => `a reviewer of ${slug} is still running (${type}): wait for its report, then merge`
const ofLoop = (type: string, target: string) => `a reviewer of this loop is still running (${type}) and holds every merge, ${target} included: wait for its report, then merge`
const noSlug = (type: string) => `a reviewer under a lead whose description names no slug (want "Lead <slug> T-n") is still running (${type}) and holds every merge: wait for its report, then merge`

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
  for (const type of REVIEW_TYPES) {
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
  expect(reviewWait([lead('lead1', 'd'), agent('agent-desk:reviewer', 'running', 'lead1')], undefined)).toBe(held('reviewer'))
  expect(reviewWait([lead('lead1', 'd'), lead('impl1', 'd', 'lead1'), agent('agent-desk:verifier', 'waiting', 'impl1')], undefined)).toBe(held('verifier'))
  expect(reviewWait([lead('lead1', 'd'), lead('impl1', 'd', 'lead1'), agent('agent-desk:verifier', 'waiting', 'impl1')], 'lead1')).toBe(held('verifier'))
  expect(reviewWait([lead('lead1', 'd'), agent('agent-desk:reviewer', 'completed', 'lead1')], undefined)).toBe(null)
  expect(reviewWait([lead('lead1', 'd'), lead('lead2', 'd'), agent('agent-desk:reviewer', 'running', 'lead1')], 'lead2')).toBe(null)
  for (const caller of [undefined, 'lead1']) expect(reviewWait([lead('a', 'd', 'b'), lead('b', 'd', 'a'), agent('agent-desk:reviewer', 'running', 'a')], caller)).toBe(null)
})

// T-1139: a review under a lead holds only the merge of that lead's slug, read from its `Lead <slug> T-n` description.
test("reviewWait: another branch's lead does not hold this slug's merge, this slug's lead does", () => {
  const under = (description: string) => [lead('L', description), agent('reviewer', 'running', 'L')]
  expect(reviewWait(under('Lead bar T-2'), undefined, ['foo'])).toBe(null)
  expect(reviewWait(under('Lead foo T-1'), undefined, ['foo'])).toBe(ofSlug('foo', 'reviewer'))
  expect(reviewWait(under('Lead foo-bar T-3'), undefined, ['foo'])).toBe(null)
  expect(reviewWait(under('Lead foo T-1'), undefined, ['foo-bar'])).toBe(null)
  expect(reviewWait(under('Lead foo T-1'), undefined, ['bar', 'foo'])).toBe(ofSlug('foo', 'reviewer'))
  const impl = { ...agent('agent-desk:implementer', 'running', 'L'), id: 'impl' }
  expect(reviewWait([lead('L', 'Lead foo T-1'), impl, agent('agent-desk:verifier', 'waiting', 'impl')], undefined, ['foo'])).toBe(ofSlug('foo', 'verifier'))
  expect(reviewWait([lead('L', 'Lead foo T-1'), lead('L2', 'Lead bar T-2', 'L'), agent('reviewer', 'running', 'L2')], undefined, ['foo'])).toBe(null) // the nearest lead names the branch
  expect(reviewWait([lead('L', 'Lead bar T-2'), agent('reviewer', 'running', 'L'), agent('verifier', 'running')], undefined, ['foo'])).toBe(ofLoop('verifier', 'foo'))
})

test('reviewWait: a reviewer with no lead above it holds every merge', () => {
  for (const [list, caller] of [[[agent('reviewer', 'pending')], undefined], [[agent('agent-desk:verifier', 'running', 'lead1')], 'lead1']] as const) {
    const type = list[0].type.split(':').at(-1) ?? ''
    expect(reviewWait([...list], caller, ['s'])).toBe(ofLoop(type, 's'))
  }
  // a lead merging its own branch: the caller is never read as the reviewer's lead
  expect(reviewWait([lead('L', 'Lead foo T-1'), agent('reviewer', 'running', 'L')], 'L', ['bar'])).toBe(ofLoop('reviewer', 'bar'))
})

test('reviewWait fails closed: a lead with no Lead <slug> description holds every merge, an unread command is held by every descendant', () => {
  for (const description of ['d', 'run the pipeline', 'Lead', 'Lead Foo T-1', 'lead foo T-1', '']) {
    expect([description, reviewWait([lead('L', description), agent('reviewer', 'running', 'L')], undefined, ['foo'])]).toEqual([description, noSlug('reviewer')])
  }
  for (const description of ['Lead bar T-2', 'd']) {
    for (const slugs of [undefined, null, []]) expect([description, slugs, reviewWait([lead('L', description), agent('reviewer', 'running', 'L')], undefined, slugs)]).toEqual([description, slugs, held('reviewer')])
  }
  expect(reviewWait([agent('reviewer', 'running')], undefined, null)).toBe(held('reviewer'))
})

// T-1139: the slugs are read only when the whole command is one literal merge; each word reader tried before let a form through.
const PS_FORM = `$env:DESK_HOME = 'C:\\AgentDesk\\Desk'; node 'C:\\AgentDesk\\Desk\\node_modules\\agent-desk\\bin\\desk.mjs' wt merge foo`
const QUOTED_FORMS = ['"C:/AgentDesk/Desk/desk" wt merge foo', '"./desk" wt merge foo', '"desk" wt merge foo', `node "${DESK_MJS}" wt merge foo`,
  '"C:/AgentDesk/Desk/desk" wt merge foo --repo adesk']
test('mergeSlugs reads a literal merge in Bash and PowerShell, a merge scoped per slug', () => {
  const { mergeSlugs } = reviewwait
  const forms: [string, string[]][] = [['desk wt merge foo', ['foo']], ['./desk wt merge foo', ['foo']], ['C:/AgentDesk/Desk/desk wt merge foo', ['foo']],
    [`node ${DESK_MJS} wt merge foo`, ['foo']], [' ./desk  wt merge foo bar-2 ', ['foo', 'bar-2']],
    ['desk wt merge foo --repo adesk', ['foo']], ['./desk wt merge foo bar-2 --repo adesk', ['foo', 'bar-2']]]
  const cases = ['Bash', 'PowerShell', 'Monitor'].flatMap((tool) => forms.map(([cmd, slugs]): [string, string, string[]] => [tool, cmd, slugs]))
  cases.push(['PowerShell', PS_FORM, ['foo']], ['PowerShell', `${PS_FORM} --repo adesk`, ['foo']])
  // T-1143: the session context prints the launcher in double quotes; Bash reads a quoted plain path as written
  for (const tool of ['Bash', 'Monitor']) for (const cmd of QUOTED_FORMS) cases.push([tool, cmd, ['foo']])
  for (const [tool, cmd, slugs] of cases) {
    expect([tool, cmd, mergeSlugs(cmd, tool)]).toEqual([tool, cmd, slugs])
    const merge = (description: string) => reviewWait([lead('L', description), agent('reviewer', 'running', 'L')], undefined, mergeSlugs(cmd, tool))
    expect([tool, cmd, merge('Lead bar T-2'), merge('Lead foo T-1')]).toEqual([tool, cmd, null, ofSlug('foo', 'reviewer')])
  }
})

// Anything else could merge a slug the text does not show: null, held by every review-type descendant.
test('mergeSlugs is null for every command that is not a literal merge', () => {
  const { mergeSlugs } = reviewwait
  const cmds = ['desk wt merge $s', 'desk wt merge "$s"', 'desk wt merge ${S}', 'for s in foo; do desk wt merge $s; done', 'desk wt merge foo$s', 'desk wt merge $(cat slug)',
    'desk wt merge `cat slug`', 'desk wt merge f*', 'desk wt merge {foo,bar}', 'desk wt merge {foo}', 'desk wt merge foo,bar', 'echo foo | xargs desk wt merge',
    'echo foo | xargs.exe -I x desk wt merge x', 'echo foo | parallel.exe desk wt merge', 'echo bar | xargs -I x desk wt merge x', 'desk wt merge (Get-Content slug)',
    "desk wt merge ('foo')", "desk wt merge 'foo'bar", 'desk wt merge "foo`0"', 'desk wt merge "foo"', 'desk wt merge --ready', 'desk wt merge', 'desk wt merge foo --into develop',
    'desk wt merge --repo adesk foo', 'desk wt merge foo; desk wt merge --ready', 'desk wt merge a; desk wt merge b', 'desk wt merge foo && echo ok', 'desk wt merge foo >log',
    './desk wt merge foo\nbar', `desk wt merge s; echo "\${x:-'none'}"`, 'desk wt merge "unterminated', 'git commit -m "desk wt merge s"', 'desk wt merge Foo',
    'C:\\AgentDesk\\Desk\\desk wt merge foo', 'xdesk wt merge foo', 'C:/x/notdesk wt merge foo', 'FOO=1 desk wt merge foo',
    '"C:/$d/desk" wt merge foo', '"C:/`x`/desk" wt merge foo', '"C:\\x\\desk" wt merge foo', '"C:/a b/desk" wt merge foo', '"C:/a"b"/desk" wt merge foo',
    '"desk"x wt merge foo', '"desk wt merge foo', "'desk' wt merge foo", 'desk wt merge foo --repo', 'desk wt merge foo --repo a --repo b',
    'desk wt merge foo --repo $r', 'desk wt merge foo --repo=adesk', 'desk wt merge foo --repo Adesk', 'desk wt merge --repo adesk --ready',
    'desk wt merge foo --repo adesk --into bar', 'cd C:/x && desk wt merge foo', '"desk" wt merge "foo"']
  const cases = ['Bash', 'PowerShell', 'Monitor'].flatMap((tool) => cmds.map((cmd): [string, string] => [tool, cmd]))
    .concat([['Bash', PS_FORM], ['Monitor', PS_FORM]], QUOTED_FORMS.map((cmd): [string, string] => ['PowerShell', cmd]))
  const under = [lead('L', 'Lead foo T-1'), agent('reviewer', 'running', 'L')]
  expect(cases.map(([tool, cmd]) => [tool, cmd, mergeSlugs(cmd, tool), reviewWait(under, undefined, mergeSlugs(cmd, tool))]))
    .toEqual(cases.map(([tool, cmd]) => [tool, cmd, null, held('reviewer')]))
})

test('mergeSlugs lists the slugs in order, so the denial names the merged branch', () => {
  const { mergeSlugs } = reviewwait
  expect(reviewWait([agent('reviewer', 'running')], undefined, mergeSlugs('./desk wt merge foo bar', 'Bash'))).toBe(ofLoop('reviewer', 'foo'))
})

test('reviewWait passes finished reviewers, other types and other loops', () => {
  for (const status of ['completed', 'failed', 'killed', 'idle']) expect([status, reviewWait([agent('agent-desk:reviewer', status, 'lead1')], 'lead1')]).toEqual([status, null])
  for (const type of ['implementer', 'agent-desk:scribe', 'agent-desk:archiver']) expect([type, reviewWait([agent(type, 'running', 'lead1')], 'lead1')]).toEqual([type, null])
  expect(reviewWait([agent('agent-desk:reviewer', 'running', 'lead2')], 'lead1')).toBe(null)
  expect(reviewWait([agent('agent-desk:reviewer', 'running')], 'lead1')).toBe(null)
  expect(reviewWait([agent('agent-desk:implementer', 'running', 'lead1'), agent('agent-desk:verifier', 'running', 'lead1')], 'lead1')).toBe(held('verifier'))
})

// T-1171: `<launcher> wt merge --ready [--skip <slug>[,<slug>...]] [--repo <id>]` is read as literally as a named merge.
const PS_READY = PS_FORM.replace('wt merge foo', 'wt merge --ready')
const busyOf = (...slugs: string[]) => `reviewers of ${slugs.join(', ')} are still running: run desk wt merge --ready --skip ${slugs.join(',')}`
test('readyMerge reads a literal ready merge in Bash and PowerShell', () => {
  const { readyMerge } = reviewwait
  const forms: [string, { skip: string[], repo: string }][] = [['desk wt merge --ready', { skip: [], repo: '' }], ['./desk wt merge --ready --skip a', { skip: ['a'], repo: '' }],
    [`node ${DESK_MJS} wt merge --ready --skip a,b-2 --repo adesk`, { skip: ['a', 'b-2'], repo: 'adesk' }], ['desk wt merge --ready --repo adesk', { skip: [], repo: 'adesk' }]]
  const cases = ['Bash', 'PowerShell', 'Monitor'].flatMap((tool) => forms.map(([cmd, want]): [string, string, unknown] => [tool, cmd, want]))
  cases.push(['Bash', '"C:/AgentDesk/Desk/desk" wt merge --ready --skip a', { skip: ['a'], repo: '' }], ['PowerShell', PS_READY, { skip: [], repo: '' }],
    ['PowerShell', `${PS_READY} --skip a --repo adesk`, { skip: ['a'], repo: 'adesk' }])
  expect(cases.map(([tool, cmd]) => [tool, cmd, readyMerge(cmd, tool)])).toEqual(cases)
})

test('readyMerge is null for every command that is not a literal ready merge, and such a command is held', () => {
  const { readyMerge } = reviewwait
  const cmds = ['--ready --skip a | tail', '--ready --skip "a"', '--ready --skip a --into x', '--skip a --ready', '--repo adesk --ready', '--ready --skip', '--ready --skip a, b',
    '--ready --skip=a', '--ready --skip a --skip b', '--ready --repo adesk --skip a', '--ready --skip A', '--ready --skip a,', 'foo'].map((s) => `desk wt merge ${s}`)
    .concat('cd C:/x && desk wt merge --ready', 'desk wt merge --ready; desk wt merge foo')
  const cases = ['Bash', 'PowerShell'].flatMap((tool) => cmds.map((cmd): [string, string] => [tool, cmd])).concat([['Bash', PS_READY]])
  const under = [lead('L', 'Lead foo T-1'), agent('reviewer', 'running', 'L')]
  expect(cases.map(([tool, cmd]) => [tool, cmd, readyMerge(cmd, tool), reviewWait(under, undefined, readyMerge(cmd, tool))]))
    .toEqual(cases.map(([tool, cmd]) => [tool, cmd, null, held('reviewer')]))
})

test('reviewWait under a ready merge: a busy slug holds unless skipped, and the denial names the command to run', () => {
  const { readyMerge } = reviewwait
  const ready = (args = '') => readyMerge(`./desk wt merge --ready${args}`, 'Bash')
  const rev = (id: string, parentId: string) => ({ ...agent('reviewer', 'running', parentId), id })
  const a = [lead('La', 'Lead a T-1'), rev('ra', 'La')], b = [lead('Lb', 'Lead b T-2'), rev('rb', 'Lb'), rev('rb2', 'Lb')]
  expect(reviewWait(a, undefined, ready())).toBe(busyOf('a'))
  expect(reviewWait([...b, ...a], undefined, ready())).toBe(busyOf('a', 'b'))
  expect(reviewWait(a, undefined, ready(' --skip a'))).toBe(null)
  expect(reviewWait([...a, ...b], undefined, ready(' --skip a'))).toBe(busyOf('a', 'b'))
  expect(reviewWait([...a, ...b], undefined, ready(' --skip b,a'))).toBe(null)
  expect(reviewWait([...a, ...b], undefined, ready(' --skip a,b,c'))).toBe(null)
  expect(reviewWait(a, undefined, ready(' --repo adesk'))).toBe(`${busyOf('a')} --repo adesk`)
  expect(reviewWait([lead('L', 'Lead foo-bar T-3'), rev('r', 'L')], undefined, ready(' --skip foo'))).toBe(busyOf('foo-bar'))
  expect(reviewWait([agent('reviewer', 'completed', 'La'), lead('La', 'Lead a T-1')], undefined, ready())).toBe(null)
  expect(reviewWait([], undefined, ready())).toBe(null)
})

test('reviewWait under a ready merge: a reviewer it cannot tie to a slug holds whatever is skipped, wherever it stands', () => {
  const { readyMerge } = reviewwait
  const a = [lead('La', 'Lead a T-1'), { ...agent('reviewer', 'running', 'La'), id: 'ra' }]
  for (const args of ['', ' --skip a', ' --skip a,x --repo adesk']) {
    const target = readyMerge(`./desk wt merge --ready${args}`, 'Bash')
    for (const loose of [[agent('verifier', 'running')], [lead('L', 'run the pipeline'), agent('verifier', 'waiting', 'L')]]) {
      const want = loose.length === 1 ? held('verifier') : noSlug('verifier')
      expect([args, reviewWait([...a, ...loose], undefined, target), reviewWait([...loose, ...a], undefined, target)]).toEqual([args, want, want])
    }
  }
})
