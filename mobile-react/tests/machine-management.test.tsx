import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { resetComponentStore, setTestClient } from './component-mocks/app-store'
import { useAppearanceStore } from '../src/store/useAppearanceStore'
import { useLanguageStore } from '../src/store/useLanguageStore'
import { MachineManagementButton } from '../src/components/MachineManagement'
import { AgentServerRequestTimeoutError, ServerError } from '../src/api/AgentServerClient'
import { readHardware, readInventory, readManager, readHandoff } from '../src/lib/machine-management'

const common = { version: 1, read_only: true, generated_at: '2027-01-01T01:02:03.342156Z' }
const data = (name: string) => readInventory({
  ...common, scan: { truncated: true }, machine: { hostname: name },
  projects: [
    { name: 'alpha', path: '/sample/Alpha', dirty: true, git_branch: 'dev', markers: ['pyproject.toml'] },
    { name: 'beta', path: '/other/Beta', dirty: null },
  ],
})
const hardware = readHardware({
  ...common, gpus: [], memory: { used_percent: 36.111 }, cpu: { load1: 1.28 }, summary: { training_process_count: 0 },
  processes: [{ pid: 123, command: '/bin/python --private', status: 'blocked' }],
  reason: 'NVIDIA GPU 采集被阻塞：驱动与 NVML 库版本不匹配',
})
let tree: ReturnType<typeof create> | null
const ui = (id = 'a', allowed = true) =>
  <MachineManagementButton key={id} title={id} canOpen={() => allowed} dismissKeyboard={() => {}} />
const find = (testID: string) => tree!.root.findAll(node => typeof node.type === 'string' && node.props.testID === testID)[0]
const text = () => tree!.root.findAllByType('Text').flatMap(node => node.children).join(' ')
const button = (id: string) => act(async () => { find(id).props.onPress() })
const open = () => button('sidebar-machine-management')
const render = async (allowed = true) => { await act(async () => { tree = create(ui('a', allowed)) }) }

beforeEach(() => {
  resetComponentStore()
  useAppearanceStore.setState({ preference: 'system' })
  useLanguageStore.setState({ locale: 'zh-CN' })
})
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount())
  tree = null
})

test('profile guard blocks a stale tap and opening is the first network action', async () => {
  let calls = 0
  setTestClient({ managementInventory: async () => { calls++; return data('host') }, managementHardware: async () => { calls++; return hardware } })
  await render(false)
  await open()
  assert.equal(calls, 0)
  assert.equal(find('machine-close'), undefined)
})

test('search, changed filter and details are local, refresh is scoped to the visible tab', async () => {
  let scans = 0
  let samples = 0
  setTestClient({ managementInventory: async () => { scans++; return data('host') }, managementHardware: async () => { samples++; return hardware } })
  await render()
  assert.equal(scans, 0)
  await open()
  assert.match(text(), /扫描已截断/)
  assert.match(text(), /Git 未知/)
  await act(async () => { find('machine-search').props.onChangeText('PYPROJECT') })
  assert.doesNotMatch(text(), /beta/)
  const row = tree!.root.findAll(node => node.type === 'Pressable' && node.props.accessibilityState?.expanded === false)[0]
  await act(async () => row.props.onPress())
  assert.match(text(), /pyproject.toml/)
  await act(async () => { find('machine-search').props.onChangeText('') })
  await button('machine-changed')
  assert.match(text(), /alpha/)
  assert.doesNotMatch(text(), /beta/)
  assert.deepEqual([scans, samples], [1, 1])
  await button('machine-hardware')
  assert.match(text(), /训练状态未知/)
  assert.match(text(), /NVML/)
  assert.match(text(), /python/)
  assert.doesNotMatch(text(), /private|疑似训练/)
  await button('machine-refresh')
  assert.deepEqual([scans, samples], [1, 2])
  await button('machine-projects')
  await button('machine-refresh')
  assert.deepEqual([scans, samples], [2, 2])
  await button('machine-close')
  assert.doesNotMatch(text(), /alpha|host/)
})

test('profile remount aborts both requests and rejects a late result from the old connection', async () => {
  const signals: AbortSignal[] = []
  let complete!: (value: ReturnType<typeof readInventory>) => void
  setTestClient({
    managementInventory: signal => { signals.push(signal!); return new Promise(resolve => { complete = resolve }) },
    managementHardware: signal => { signals.push(signal!); return new Promise(() => {}) },
  })
  await render()
  await open()
  assert.equal(signals.length, 2)
  setTestClient({ managementInventory: async () => data('new-host'), managementHardware: async () => hardware })
  await act(async () => tree!.update(ui('b')))
  assert.ok(signals.every(signal => signal.aborted))
  assert.equal(find('machine-close'), undefined)
  await open()
  await act(async () => complete(data('old-host')))
  assert.match(text(), /new-host/)
  assert.doesNotMatch(text(), /old-host/)
})

test('a missing hardware API leaves inventory usable, retry hides untrusted server detail', async () => {
  let status = 404
  setTestClient({
    managementInventory: async () => data('host'),
    managementHardware: async () => { throw status ? new ServerError(status, 'private detail') : new AgentServerRequestTimeoutError() },
  })
  await render()
  await open()
  assert.match(text(), /alpha/)
  await button('machine-hardware')
  assert.match(text(), /升级服务端/)
  for (const [code, expected] of [[403, /查看权限/], [401, /登录已失效/], [0, /读取超时/]] as const) {
    status = code
    await button('machine-refresh')
    assert.match(text(), expected)
    assert.doesNotMatch(text(), /private detail/)
  }
})

test('progress tab is discoverable from a validated profile without loading reports on open', async () => {
  let reports = 0
  setTestClient({
    managementInventory: async () => data('host'), managementHardware: async () => hardware,
    managementManager: async () => { reports++; throw new ServerError(404, 'private detail') },
  })
  await render()
  await open()
  assert.equal(reports, 0)
  assert.match(text(), /管家进展/)
  await button('machine-manager')
  assert.equal(reports, 1)
  assert.match(text(), /升级服务端/)
  assert.doesNotMatch(text(), /private detail/)
  await button('machine-projects')
  assert.match(text(), /alpha/)
  await button('machine-hardware')
  assert.match(text(), /训练状态未知/)
})

const listed = (relative_path: string) => ({ relative_path, path: '/hidden/' + relative_path, modified_at: common.generated_at, size_bytes: 31 })
const progress = () => readManager({ ...common, manager: {
  configured: true, current_phase: '阶段 2', next_action: '下一步 核对依赖', evidence_count: 6, history_count: 1,
  files: [listed('03-handoff.md'), listed('evidence/private.json'), listed('02-active-plan.md')],
} })

test('manager documents load only on demand, mask sensitive lines and cancel collapsed or replaced previews', async () => {
  let reports = 0
  let scans = 0
  const requests: [string, AbortSignal][] = []
  let finish!: (v: { text: string; truncated: boolean }) => void
  setTestClient({
    managementInventory: async () => { scans++; return data('host') },
    managementHardware: async () => hardware,
    managementManager: async () => { reports++; return progress() },
    managementHandoff: async (doc, signal) => {
      requests.push([doc.path, signal!])
      if (doc.path === '03-handoff.md') return new Promise(resolve => { finish = resolve })
      return readHandoff({ ...common, ...listed(doc.path), truncated: true, content: '目标清单\nAPI_KEY=test-canary\n核对条目' }, doc)
    },
  })
  await render()
  await open()
  await button('machine-manager')
  assert.match(text(), /阶段 2.*下一步 核对依赖.*证据文件.*6.*历史文件.*1/)
  assert.match(text(), /审批结果请在 Mac 复核台账查看/)
  assert.doesNotMatch(text(), /hidden|private|目标清单/)
  assert.equal(requests.length, 0)
  await button('machine-doc-03-handoff.md')
  assert.match(text(), /正在读取文档/)
  await button('machine-doc-02-active-plan.md')
  assert.equal(requests[0][1].aborted, true)
  await act(async () => finish({ text: 'old-document', truncated: false }))
  assert.match(text(), /目标清单\n•••\n核对条目/)
  assert.match(text(), /仅显示开头部分/)
  assert.doesNotMatch(text(), /old-document|test-canary|API_KEY/)
  await button('machine-doc-02-active-plan.md')
  assert.doesNotMatch(text(), /目标清单/)
  assert.deepEqual(requests.map(([path]) => path), ['03-handoff.md', '02-active-plan.md'])
  await button('machine-doc-03-handoff.md')
  await button('machine-refresh')
  assert.equal(requests[2][1].aborted, true)
  assert.deepEqual([scans, reports], [1, 2])
  assert.equal(requests.length, 3)
  assert.doesNotMatch(text(), /正在读取文档/)
})

test('manager can load independently of failed scans, close on profile change and ignore late handoffs', async () => {
  let finish!: (v: { text: string; truncated: boolean }) => void
  let request!: AbortSignal
  setTestClient({
    managementInventory: async () => { throw new AgentServerRequestTimeoutError() },
    managementHardware: async () => hardware, managementManager: async () => progress(),
    managementHandoff: async (_, signal) => { request = signal!; return new Promise(resolve => { finish = resolve }) },
  })
  await render()
  await open()
  assert.match(text(), /读取超时/)
  await button('machine-manager')
  await button('machine-doc-03-handoff.md')
  setTestClient({
    managementInventory: async () => data('new-host'), managementHardware: async () => hardware,
    managementManager: async () => readManager({ ...common, manager: { configured: false } }),
  })
  await act(async () => tree!.update(ui('b')))
  assert.equal(request.aborted, true)
  assert.equal(find('machine-close'), undefined)
  await open()
  await button('machine-manager')
  await act(async () => finish({ text: 'old-handoff', truncated: false }))
  assert.match(text(), /管家待接入/)
  assert.doesNotMatch(text(), /old-handoff|核对依赖|交接|阶段 2/)
})

test('English light theme can recover from a changed document; switching tabs clears the document', async () => {
  useAppearanceStore.setState({ preference: 'light' })
  useLanguageStore.setState({ locale: 'en' })
  let reads = 0
  setTestClient({
    managementInventory: async () => data('host'), managementHardware: async () => hardware,
    managementManager: async () => progress(),
    managementHandoff: async () => {
      if (!reads++) throw new ServerError(404, 'private detail')
      return { text: 'Current plan', truncated: false }
    },
  })
  await render()
  await open()
  await button('machine-manager')
  assert.match(text(), /Manager report.*Active plan.*Handoff/)
  await button('machine-doc-02-active-plan.md')
  assert.match(text(), /Document changed or unavailable/)
  assert.doesNotMatch(text(), /private detail/)
  await button('machine-refresh')
  await button('machine-doc-02-active-plan.md')
  assert.match(text(), /Current plan/)
  await button('machine-hardware')
  await button('machine-manager')
  assert.doesNotMatch(text(), /Current plan/)
  assert.equal(reads, 2)
})
