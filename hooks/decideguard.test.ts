import type { ToolCheckResult } from 'claude-code'
import { expect, test, type TestBody } from 'claude-code/testing'

import { DECIDE_DENY } from './decideguard.mjs'

type Desk = {
  setting: boolean | 'exit1' | 'nojson' | 'throw'
  userFile: string
  envFile?: string
  options: { label: string }[] | null // `decide --json T-n`; null: the lookup fails
  unknownKey: boolean // desk.config.json holds a key the strict load refuses: `settings` exits 1 unless DESK_LENIENT=1
  beneath: ToolCheckResult
  inDesk: boolean
  reads: number
}

const BENEATH: ToolCheckResult = { decision: 'ask', reason: 'beneath', rule: 'Bash(x:*)' }
const USER_FILE = 'C:\\Users\\me\\.agent-desk\\settings.json'

// A desk session whose `desk settings --json` and `desk decide --json` answer from `d`, and whose verdict beneath is `d.beneath`.
async function start($: Parameters<TestBody>[0], on: Parameters<TestBody>[1], over: Partial<Desk> = {}): Promise<Desk> {
  const d: Desk = { setting: true, userFile: USER_FILE, options: [{ label: 'Ship' }, { label: 'Hold' }], unknownKey: false, beneath: BENEATH, inDesk: true, reads: 0, ...over }
  const answer = (exitCode: number, stdout: string) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_$, e) => {
    if (e.argv[2] === 'home') return d.inDesk ? answer(0, JSON.stringify({ home: '/desk', scratch: null, suiteLines: [] })) : answer(1, '')
    if (d.unknownKey && e.init?.env?.DESK_LENIENT !== '1') return answer(1, '')
    if (e.argv[2] === 'settings') {
      d.reads++
      if (d.setting === 'throw') throw new Error('spawn failed')
      if (d.setting === 'exit1') return answer(1, '')
      if (d.setting === 'nojson') return answer(0, 'not json')
      return answer(0, JSON.stringify({ userFile: d.userFile, decidePrompt: { value: d.setting, source: d.setting ? 'user' : 'kit' } }))
    }
    if (JSON.stringify(e.argv.slice(2)) === '["decide","--json","T-5"]') return d.options ? answer(0, JSON.stringify({ id: 'T-5', title: 't', context: null, options: d.options })) : answer(1, '')
    if (e.argv[2] === 'decide') return answer(1, '')
    return answer(0, '{}')
  })
  on('env.get', (_$, e) => ({ value: e.name === 'AGENT_DESK_SETTINGS' ? d.envFile : undefined }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/desk' }))
  on('session.root', () => ({ value: '/desk' }))
  on('tool.check', () => d.beneath)
  await $.session.start({ cwd: '/desk', surface: 'terminal', isInteractive: false })
  return d
}

type Approver = 'person' | 'host' | 'other' | undefined
// BENEATH is an ask too, so every ask the guard makes is compared whole; the engine stamps `plugin` on it, which makes it a person's to answer.
const ask = (reason: string) => ({ decision: 'ask', reason, plugin: 'agent-desk' })
const ruling = (words: string) => ask(`Desk: an agent asks to record a ruling on T-5. Its words, not the owner's: "${words}"`)
const SWITCH = ask("Desk: an agent asks to change decidePrompt, the owner's ruling guard")
const shell = (command: string, tool = 'Bash') => ({ tool, input: { command } })
const edit = (file_path: string, tool = 'Edit') => ({ tool, input: { file_path, old_string: 'a', new_string: 'b' } })

test('a ruling line asks a person, its words labelled as the agent\'s, one line cut to 300 characters', async ($, on) => {
  await start($, on)
  const check = (call: object, approver: Approver = 'person') => $.tool.check({ ...call, approver } as never)
  expect(await check(shell("desk decide T-5 'ship it'"))).toEqual(ruling('ship it'))
  for (const line of ['rtk desk decide T-5 x', 'cd C:/AgentDesk/Desk && ./desk decide T-5 x', 'desk.cmd decide T-5 x', 'C:/AgentDesk/Desk/desk decide T-5 x',
    "desk de''cide T-5 x"]) { // the quotes a shell removes still spell decide
    expect([line, await check(shell(line))]).toEqual([line, ruling('x')])
  }
  expect(await check(shell('desk decide T-5 --json'))).toEqual(ruling('--json')) // the CLI records --json as the ruling
  expect(await check(shell("desk decide T-5 'a&b'", 'PowerShell'))).toEqual(ruling('a&b')) // every argument word counts
  expect(await check(shell('desk decide T-5 x', 'Monitor'))).toEqual(ruling('x'))
  const long = (await check(shell(`desk decide T-5 'one\ntwo ${'w'.repeat(400)}'`))).reason ?? ''
  expect([long.length, long.includes('\n'), long.endsWith('…'), long.includes('one two')]).toEqual([300, false, true, true])
})

test('a pick names the option and its label when the lookup answers', async ($, on) => {
  const d = await start($, on)
  const check = (command: string) => $.tool.check({ ...shell(command), approver: 'person' } as never)
  expect(await check('./desk decide T-5 --pick 2')).toEqual(ask('Desk: an agent asks to record a ruling on T-5: option 2: "Hold"'))
  expect(await check('node C:/x/bin/desk.mjs decide T-5 --rows a,b --pick 1')).toEqual(ask('Desk: an agent asks to record a ruling on T-5: option 1: "Ship", rows a,b'))
  d.options = null
  expect(await check('./desk decide T-5 --pick 2')).toEqual(ask('Desk: an agent asks to record a ruling on T-5: option 2'))
})

test('where no person answers, a ruling line is refused with the Desk rule', async ($, on) => {
  await start($, on)
  for (const approver of ['host', 'other', undefined] as Approver[]) {
    expect([approver, await $.tool.check({ ...shell("desk decide T-5 'ship it'"), approver } as never)]).toEqual([approver, { decision: 'deny', reason: DECIDE_DENY }])
  }
  expect(DECIDE_DENY).toBe("Desk rule: a ruling needs the owner's approval; ask the owner")
})

test('read forms and decide named as data keep the verdict beneath and read no setting', async ($, on) => {
  const d = await start($, on)
  const lines = ['desk decide', 'desk decide --list 5', 'desk decide --json', 'desk decide --json T-5', 'desk decide T-5',
    "git commit -m 'decide T-5 ship'", 'grep -n decide lib/decide.mjs', 'cd C:/w/adesk-decide-prompt', 'desk todo show T-580', 'ls',
    // a hand-off whose own words do not name desk and decide, and a desk script run by its path
    'cd C:/w/adesk-decide-prompt && bash scripts/x.sh', 'grep -n decide x | sh', 'echo decide | xargs grep -n desk', 'find . -name decide.mjs',
    'node C:/x/bin/desk.mjs decide --list']
  for (const line of lines) expect([line, await $.tool.check({ ...shell(line), approver: 'person' } as never)]).toEqual([line, BENEATH])
  expect(d.reads).toBe(0)
})

// Lines the reader cannot read as one desk call, with the tool that runs them: expansion, more than one call, and text handed to another reader.
const UNREADABLE: [string, string][] = [
  ['$D decide T-5 x', 'Bash'], ['desk decide T-5 "$(cat r)"', 'Bash'], ['desk $(echo decide) T-5 x', 'Bash'], ["desk decide T-5 'x", 'Bash'],
  ['desk decide T-5 a; desk decide T-6 b', 'Bash'],
  ['bash -c "desk decide T-5 x"', 'Bash'], ['cmd /c desk decide T-5 ship', 'PowerShell'], ['pwsh -Command desk decide T-5 ship', 'PowerShell'],
  ['powershell -c node C:/x/bin/desk.mjs decide T-5 ship', 'PowerShell'], ['cmd /c desk settings reset decidePrompt', 'PowerShell'],
  ['pwsh -Command desk settings set decidePrompt false', 'PowerShell'], ["bash -c \"desk de''cide T-5 x\"", 'Bash'],
  ["node -e \"run('desk decide T-5 x')\"", 'Bash'], ["node --input-type=module -e \"run('desk decide T-5 x')\"", 'Bash'],
  ["node -pe \"run('desk decide T-5 x')\"", 'Bash'],
  ["eval 'desk decide T-5 ship'", 'Bash'], ["eval 'desk settings set decidePrompt false'", 'Bash'],
  ["iex 'desk decide T-5 ship'", 'PowerShell'], ["Invoke-Expression 'desk settings set decidePrompt false'", 'PowerShell'],
  ["source <(echo 'desk decide T-5 ship')", 'Bash'], [". <(echo 'desk settings set decidePrompt false')", 'Bash'],
  ["echo 'desk decide T-5 ship' | sh", 'Bash'], ["echo 'desk settings set decidePrompt false' | bash -s", 'Bash'],
  ["echo 'ship it' | xargs ./desk decide T-5", 'Bash'], ['echo false | xargs -n1 desk settings set decidePrompt', 'Bash'],
  ['find . -exec desk decide T-5 ship \\;', 'Bash'], ['find . -execdir desk settings reset decidePrompt \\;', 'Bash'],
]

test('an unreadable line that names decide is asked about, and refused without a person', async ($, on) => {
  await start($, on)
  for (const [line, tool] of UNREADABLE) {
    const reason = `Desk: an agent asks to run a line the guard cannot read, which may record a ruling: ${line}`
    expect([line, await $.tool.check({ ...shell(line, tool), approver: 'person' } as never)]).toEqual([line, ask(reason)])
    expect([line, await $.tool.check(shell(line, tool) as never)]).toEqual([line, { decision: 'deny', reason: DECIDE_DENY }])
  }
})

test('the off switch is guarded: a shell set or reset, and an edit of the user file in any letter case', async ($, on) => {
  const d = await start($, on, { envFile: 'D:/s/mine.json' })
  const deny = { decision: 'deny', reason: DECIDE_DENY }
  const guarded = [shell('desk settings set decidePrompt false'), shell('./desk settings reset decidePrompt', 'PowerShell'), shell("desk settings set dec''idePrompt false"),
    edit('c:/users/ME/.agent-desk/settings.json'), edit(USER_FILE, 'Write'), edit('C:/Users/me/.agent-desk/settings.json', 'MultiEdit')]
  for (const call of guarded) {
    expect([call, await $.tool.check({ ...call, approver: 'person' } as never)]).toEqual([call, SWITCH])
    expect([call, await $.tool.check(call as never)]).toEqual([call, deny])
  }
  d.userFile = 'D:/s/mine.json'
  expect(await $.tool.check({ ...edit('D:\\s\\mine.json', 'Write'), approver: 'person' } as never)).toEqual(SWITCH) // AGENT_DESK_SETTINGS names it
  for (const call of [edit('C:/AgentDesk/Desk/.claude/settings.json'), edit('C:/AgentDesk/Desk/desk.config.json'), shell('desk settings set leads 3')]) {
    expect([call, await $.tool.check({ ...call, approver: 'person' } as never)]).toEqual([call, BENEATH])
  }
})

const RULING_CALLS = [shell("desk decide T-5 'ship it'"), shell('./desk decide T-5 --pick 1', 'PowerShell'), shell('$D decide T-5 x', 'Monitor'),
  shell('desk settings set decidePrompt false'), edit(USER_FILE), edit(USER_FILE, 'Write'), edit(USER_FILE, 'MultiEdit'),
  shell("echo 'desk decide T-5 x' | sh"), shell("iex 'desk decide T-5 x'", 'PowerShell'), shell('pwsh -Command desk settings set decidePrompt false', 'PowerShell')]

test('off, the answer is the verdict beneath for every call and approver', async ($, on) => {
  const d = await start($, on, { setting: false })
  for (const beneath of [BENEATH, { decision: 'allow' as const }, { decision: 'deny' as const, reason: 'no' }]) {
    d.beneath = beneath
    for (const call of RULING_CALLS) for (const approver of ['person', 'host', undefined] as Approver[]) {
      expect([call, approver, await $.tool.check({ ...call, approver } as never)]).toEqual([call, approver, beneath])
    }
  }
})

test('on, a deny beneath stays that deny and nothing else is read', async ($, on) => {
  const d = await start($, on, { beneath: { decision: 'deny', reason: 'rule beneath' } })
  for (const call of RULING_CALLS) expect(await $.tool.check({ ...call, approver: 'person' } as never)).toEqual({ decision: 'deny', reason: 'rule beneath' })
  expect(d.reads).toBe(0)
})

test('the setting is read per call: a toggle applies to the next line', async ($, on) => {
  const d = await start($, on, { setting: false })
  const check = () => $.tool.check({ ...shell("desk decide T-5 'ship it'"), approver: 'person' } as never)
  expect(await check()).toEqual(BENEATH)
  d.setting = true
  expect(await check()).toEqual(ruling('ship it'))
  d.setting = false
  expect(await check()).toEqual(BENEATH)
  expect(d.reads).toBe(3) // one read per call: the site is registered once
  d.setting = true
  for (const call of RULING_CALLS) expect([call, (await $.tool.check(call as never)).decision]).toEqual([call, 'deny'])
  expect(d.reads).toBe(3 + RULING_CALLS.length)
})

test('a settings read that fails, prints no JSON or throws leaves the verdict beneath', async ($, on) => {
  const d = await start($, on)
  for (const setting of ['exit1', 'nojson', 'throw'] as const) {
    d.setting = setting
    for (const call of RULING_CALLS) expect([setting, call, await $.tool.check({ ...call, approver: 'person' } as never)]).toEqual([setting, call, BENEATH])
  }
})

test('a desk.config.json key the strict load refuses does not turn the guard off: the setting is read leniently', async ($, on) => {
  await start($, on, { unknownKey: true })
  expect(await $.tool.check({ ...shell("desk decide T-5 'ship it'"), approver: 'person' } as never)).toEqual(ruling('ship it'))
  expect(await $.tool.check({ ...shell('./desk decide T-5 --pick 2'), approver: 'person' } as never)).toEqual(ask('Desk: an agent asks to record a ruling on T-5: option 2: "Hold"'))
})

test('outside a desk the guard keeps the verdict beneath', async ($, on) => {
  const d = await start($, on, { inDesk: false })
  for (const call of RULING_CALLS) expect(await $.tool.check({ ...call, approver: 'person' } as never)).toEqual(BENEATH)
  expect(d.reads).toBe(0)
})
