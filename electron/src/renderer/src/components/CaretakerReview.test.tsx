import { createHash } from 'node:crypto'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceProfileScope } from '@shared/types'
import { CaretakerReview } from './CaretakerReview'

const scope: WorkspaceProfileScope = { profileId: 'alpha', serverIdentity: 'node-a', profileGeneration: 1 }
const dir = 'evidence/trial-10-v1/'
const task = {
  host: 'alpha', caretaker_id: 'agent-a', task_id: 'task-10', revision: 'phase-11-v1', parent: 'phase-10-v1',
  issued_at: '2026-10-01T10:00:00Z', source_time: '2026-10-01T09:00:00Z', row_count: 123,
  scope: { roots: ['/private/path'], max_depth: 4, max_projects: 200, excluded_directory_count: 8, truncated: true },
  request: 'privatePrompt\n1. 清单对账。privatePath\n2. privateInstruction', source_session: 'privateSession', input_sha256: 'privateDigest'
}
const receipt = {
  finished_at: '2026-10-01T10:01:00Z', rc: 0, size: 15, status: 'success',
  conversation_id: 'privateConversation', usage: { tokens: 'privateUsage' }
}
const meta = (name: string) => ({ path: name, relative_path: name, size_bytes: 123, modified_at: null })
const files = [meta('evidence/trial-2-v1/task.json'), meta(dir + 'task.json'), meta(dir + 'receipt.json')]
const file = (name: string, value: unknown) => ({ ...meta(dir + name), read_only: true, version: 1, truncated: false, content: JSON.stringify(value) })
const identity = { host: task.host, caretaker_id: task.caretaker_id, task_id: task.task_id, revision: task.revision }
const reply = {
  ...identity, groups: [{ rows: '1-3,5' }, { rows: '3,6-123' }], pending_review: [{}],
  environment: [{ status: 'verified' }, { status: 'unknown' }, { status: 'assumption' }],
  inferred_parents: [], extra_items: [], handoff: 'privateReply 🙌'
}
function artifacts(body: unknown, changes = {}) {
  const response = JSON.stringify(body)
  const response_sha256 = createHash('sha256').update(response).digest('hex')
  return { result: { response }, ack: { ...receipt, response_sha256, size: [...response].length, ...changes } }
}
const read = vi.fn()
const open = () => fireEvent.click(screen.getByText(/返工记录/))

describe('CaretakerReview', () => {
  beforeEach(() => {
    read.mockReset()
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { management: { managerFile: read } } })
  })
  afterEach(cleanup)

  it('stays hidden for unrelated paths and only loads the selected directory on demand', async () => {
    const view = render(<CaretakerReview scope={scope} host="alpha" files={[meta('../' + dir + 'task.json')]} />)
    expect(screen.queryByText(/返工记录/)).toBeNull()
    read.mockResolvedValueOnce(file('task.json', task)).mockResolvedValueOnce(file('receipt.json', receipt))
    view.rerender(<CaretakerReview scope={scope} host="alpha" files={files} />)
    expect(read).not.toHaveBeenCalled()
    open()
    expect(await screen.findByText(/已收到回执.*审批见本机台账/)).toBeVisible()
    expect(read.mock.calls).toEqual([[scope, dir + 'task.json'], [scope, dir + 'receipt.json']])
    expect(screen.getByText('task-10')).toBeVisible()
    expect(screen.getByText(/agent-a/)).toBeVisible()
    expect(screen.getByText(/phase-10-v1 → 目标 phase-11-v1/)).toBeVisible()
    expect(screen.getByText(/123 条.*已截断/)).toBeVisible()
    expect(screen.getByText(/逐项核对扫描编号/)).toBeVisible()
    expect(document.body.textContent).not.toMatch(/private|批准转正/)
  })

  it('keeps an unverified state if the receipt has not arrived and hides sensitive requests', async () => {
    read.mockResolvedValueOnce(file('task.json', { ...task, request: 'token=secretValue' }))
    render(<CaretakerReview scope={scope} host="alpha" files={files.slice(0, 2)} />)
    open()
    expect(await screen.findByText(/尚无回执，执行状态未核验/)).toBeVisible()
    expect(read).toHaveBeenCalledOnce()
    expect(document.body.textContent).not.toContain('secretValue')
  })

  it.each([
    { ...file('task.json', task), truncated: true }, file('task.json', { ...task, host: 'other' }), file('reply.json', task)
  ])('rejects a truncated, wrong-machine or mismatched artifact', async record => {
    read.mockResolvedValueOnce(record)
    render(<CaretakerReview scope={scope} host="alpha" files={files} />)
    open()
    expect(await screen.findByText(/已拒绝载入/)).toBeVisible()
    expect(read).toHaveBeenCalledOnce()
    expect(screen.queryByText(/逐项核对扫描编号/)).toBeNull()
  })

  it.each([
    { ...receipt, host: 'other' }, { ...receipt, task_id: 'task-9' }, { ...receipt, finished_at: task.source_time }
  ])('keeps the valid request when the receipt fails consistency checks', async data => {
    read.mockResolvedValueOnce(file('task.json', task)).mockResolvedValueOnce(file('receipt.json', data))
    render(<CaretakerReview scope={scope} host="alpha" files={files} />)
    open()
    expect(await screen.findByText(/回执不完整/)).toBeVisible()
    expect(screen.getByText(/逐项核对扫描编号/)).toBeVisible()
  })

  it('drops late results on a machine switch and refuses to infer success from a nonzero exit', async () => {
    let finish!: (record: unknown) => void
    read.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce(file('task.json', { ...task, host: 'beta', task_id: 'new' }))
      .mockResolvedValueOnce(file('receipt.json', { ...receipt, rc: 1 }))
    const view = render(<CaretakerReview scope={scope} host="alpha" files={files} />)
    open()
    await screen.findByText(/正在读取返工任务/)
    view.rerender(<CaretakerReview scope={{ ...scope, profileId: 'beta' }} host="beta" files={files} />)
    expect(await screen.findByText(/执行未成功/)).toBeVisible()
    await act(async () => finish(file('task.json', task)))
    expect(screen.queryByText('task-10')).toBeNull()
    expect(screen.getByText('new')).toBeVisible()
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('checks Unicode size, digest and row coverage without exposing raw prompts or replies', async () => {
    const { result, ack } = artifacts(reply)
    read.mockResolvedValueOnce(file('task.json', task)).mockResolvedValueOnce(file('receipt.json', ack))
      .mockResolvedValueOnce(file('reply.json', result))
    render(<CaretakerReview scope={scope} host="alpha" files={[...files, meta(dir + 'reply.json')]} />)
    open()
    expect(await screen.findByText(/编号覆盖 122\/123.*缺 1 条.*存在重复/)).toBeVisible()
    expect(screen.getByText(/旧回执未完整/)).toBeVisible()
    expect(screen.getByText(/回执摘要/)).toBeVisible()
    expect(screen.getByText(/环境关系 3 条.*有依据 1.*推断 1.*未知 1/)).toBeVisible()
    expect(document.body.textContent).not.toMatch(/private|批准转正/)
    expect(document.body.textContent).not.toContain(ack.response_sha256)
  })

  it.each([
    [{ ...reply, host: 'wrong' }, {}],
    [{ ...reply, revision: 'stale' }, {}],
    [{ ...reply, task_id: 'wrong' }, {}],
    [{ ...reply, caretaker_id: 'wrong' }, {}],
    [{ ...reply, groups: [{ rows: '1-999999999999999' }] }, {}],
    [reply, { size: 1 }],
    [reply, { response_sha256: '0'.repeat(64) }]
  ])('preserves a valid receipt if the reply fails its independent checks', async (body, overrides) => {
    const { result, ack } = artifacts(body, overrides)
    read.mockResolvedValueOnce(file('task.json', task)).mockResolvedValueOnce(file('receipt.json', ack))
      .mockResolvedValueOnce(file('reply.json', result))
    render(<CaretakerReview scope={scope} host="alpha" files={[...files, meta(dir + 'reply.json')]} />)
    open()
    expect(await screen.findByText(/未展示统计/)).toBeVisible()
    expect(screen.getByText(/已收到回执/)).toBeVisible()
    expect(screen.queryByText(/编号覆盖/)).toBeNull()
  })

  it('shows a bounded correction without treating the scan request as an execution', async () => {
    const { result, ack } = artifacts({
      ...identity, parent: task.parent, group_updates: [{ rows: '1-2' }], changes: 'private', handoff: 'private',
      scan_request: { operation: 'inventory', purpose: 'private' }
    }, identity)
    read.mockResolvedValueOnce(file('task.json', task)).mockResolvedValueOnce(file('receipt.json', ack))
      .mockResolvedValueOnce(file('reply.json', result))
    render(<CaretakerReview scope={scope} host="alpha" files={[...files, meta(dir + 'reply.json')]} />)
    open()
    expect(await screen.findByText(/证据更正.*修订 1 组/)).toBeVisible()
    expect(screen.getByText(/更正涉及 2\/123/)).toBeVisible()
    expect(screen.getByText(/提出重扫请求/)).toBeVisible()
    expect(document.body.textContent).not.toContain('private')
    expect(read).toHaveBeenCalledTimes(3)
  })

  it.each([true, false])('shows incremental evidence separately and links only a matching parent (%s)', async matches => {
    const dir2 = dir.replace('v1', 'v2')
    const current = { ...identity, revision: 'phase-11-v2' }
    const t = { ...task, ...current, parent: task.revision }
    const { result, ack } = artifacts({
      ...current, parent: task.revision, group_updates: [{ rows: '5' }], environment: reply.environment,
      levels: { role_status: ['V', 'A'], topic_status: ['A', 'U'] }, topic_cards: [{}]
    }, current)
    const records = new Map<string, unknown>([
      [dir2 + 'task.json', t], [dir2 + 'receipt.json', ack], [dir2 + 'reply.json', result],
      [dir + 'task.json', matches ? task : { ...task, task_id: 'other' }], [dir + 'receipt.json', receipt]
    ])
    read.mockImplementation(async (_, name) => ({ ...file('task.json', records.get(name)), ...meta(name) }))
    render(<CaretakerReview scope={scope} host="alpha" files={Array.from(records.keys(), meta)} />)
    open()
    expect(await screen.findByText(/增量补证.*修订 1 组.*课题档案 1 份.*不替代已登记清单/)).toBeVisible()
    expect(screen.getByText(/课题 · 有依据 0.*推断 1.*未知 1/)).toBeVisible()
    expect(screen.queryByText(/编号覆盖|旧回执未完整/)).toBeNull()
    if (matches) {
      fireEvent.click(await screen.findByRole('button', { name: '查看上轮任务' }))
      expect(await screen.findByText(/目标 phase-11-v1/)).toBeVisible()
      expect(screen.queryByText(/增量补证/)).toBeNull()
    } else {
      expect(await screen.findByText(/未关联上轮/)).toBeVisible()
      expect(screen.queryByText(/查看上轮任务/)).toBeNull()
    }
  })
})

const folder = 'evidence/audit-8-v2/'
const auditID = { ...identity, revision: 'audit-8-v2' }
const parentHash = 'a'.repeat(64)
const walk = { visited: 12, depth_boundary_visits: 3, permission_errors: 1, other_errors: 0 }
const auditTask = {
  ...task, ...auditID, parent_response_sha256: parentHash, row_count: 3, scope: { ...task.scope, necessary_walk: walk }
}
const sample = {
  ...auditID, parent: task.parent,
  audit: {
    previous_count: 3, current_count: 3, added: ['/private/path/new'], missing: [{ path: '/private/path/missing' }],
    changed: ['/private/path/change'], dirty_old_row_ids: [2, 3], need_reclassify: true, corrections: ['privateNotice'],
    scan_receipt: { ...task.scope, old_generated_at: '2026-10-01T07:00:00Z', new_started: '2026-10-01T08:59:00Z',
      new_generated_at: task.source_time, requested_by: parentHash, scanner_sha256: 'b'.repeat(64) },
    necessary_files: { matches: [{ path: '/private/file' }], walk_stats: walk }
  },
  fixture: {
    isolated: true, undo: { target: 'prior_corrected' },
    items: [{ path: '/private/demo', topic: 'locked', candidate_topic: 'locked' }, { path: '/private/new', topic: 'trial', candidate_topic: 'trial' }],
    conflicts: [{ path: '/private/demo', human_locked_topic: 'locked' }]
  },
  handoff: 'private 🔗'
}
function audits(overrides: { task?: object; ack?: object; body?: object; proof?: object } = {}) {
  const { result, ack } = artifacts({ ...sample, ...overrides.body }, { ...auditID, status: 'SUCCESS', ...overrides.ack })
  const replay = {
    ...auditID, parent: task.parent, kind: 'isolated-replay', version: 1, response_sha256: ack.response_sha256,
    scan_sha256: 'd'.repeat(64), stable_rows: 'c'.repeat(64), real_activation: false, restored_topic: 'locked',
    runs: 2, restored_count: 1, trial_count: 2, events: ['submit','approve','correct','approve','submit','approve','rollback'],
    ...overrides.proof
  }
  const records = new Map<string, unknown>([
    [folder + 'task.json', { ...auditTask, ...overrides.task }], [folder + 'receipt.json', ack],
    [folder + 'reply.json', result], [folder + 'fixture-receipt.json', replay],
    [dir + 'task.json', task], [dir + 'receipt.json', receipt]
  ])
  read.mockImplementation(async (_, name) => ({ ...file('task.json', records.get(name)), ...meta(name) }))
  return Array.from(records.keys(), meta)
}
const openAudit = () => fireEvent.click(screen.getByText(/重扫对账/))

describe('rescan audits', () => {
  beforeEach(() => {
    read.mockReset()
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { management: { managerFile: read } } })
  })
  afterEach(cleanup)

  it('separates task selection and lazy loading, exposing counts but no source text or actions', async () => {
    const listing = audits()
    render(<CaretakerReview scope={scope} host="alpha" files={[...listing, meta('evidence/audit-2-v1/task.json')]} />)
    expect(screen.getByText(/返工记录 · 1 份任务/)).toBeVisible()
    expect(screen.getByText(/重扫对账 · 2 份任务/)).toBeVisible()
    expect(read).not.toHaveBeenCalled()
    openAudit()
    expect(await screen.findByText(/隔离撤销演练.*2 次.*2 条.*1 条/)).toBeVisible()
    expect(screen.getByText(/按路径对账 3 → 3 条.*新增 1.*减少 1.*变化 1/)).toBeVisible()
    expect(screen.getByText(/未提交改动.*2 个.*建议重新分类/)).toBeVisible()
    expect(screen.getByText(/深度 4.*已截断/)).toBeVisible()
    expect(screen.getByText(/到达深度边界 3 次.*权限错误 1 次/)).toBeVisible()
    expect(screen.getByText(/不代表正式审批/)).toBeVisible()
    expect(screen.queryByRole('button')).toBeNull()
    expect(document.body.textContent).not.toMatch(/private|locked|[a-z0-9]{64}/)
    expect(read.mock.calls.every(([selected, name]) => selected === scope && name.startsWith(folder))).toBe(true)
    open()
    expect(await screen.findByText(/逐项核对扫描编号/)).toBeVisible()
    expect(screen.getByLabelText(/任务目录/)).toHaveValue(dir + 'task.json')
    fireEvent.change(screen.getByLabelText(/对账目录/), { target: { value: 'evidence/audit-2-v1/task.json' } })
    expect(await screen.findByText(/尚缺回执或回复/)).toBeVisible()
    expect(screen.getByLabelText(/任务目录/)).toHaveValue(dir + 'task.json')
    expect(screen.queryByText(/隔离撤销演练/)).toBeNull()
  })

  it.each([
    { task: { host: 'another' } }, { task: { revision: 'audit-1-v1' } }, { task: { parent_response_sha256: 'f'.repeat(64) } },
    { ack: { caretaker_id: undefined } }, { ack: { task_id: 'wrong' } }, { ack: { rc: 1 } }, { ack: { status: 'FAILURE' } },
    { ack: { finished_at: task.source_time } }, { ack: { response_sha256: 'd'.repeat(64) } }, { ack: { response_sha256: undefined } },
    { body: { host: 'another' } }, { body: { parent: 'wrong' } }, { body: { caretaker_id: 'other' } },
    { body: { audit: { ...sample.audit, scan_receipt: { ...sample.audit.scan_receipt, new_started: task.issued_at } } } },
    { body: { audit: { ...sample.audit, scan_receipt: { ...sample.audit.scan_receipt, max_depth: 5 } } } },
    { body: { audit: { ...sample.audit, dirty_old_row_ids: [2, 2] } } },
    { body: { audit: { ...sample.audit, dirty_old_row_ids: [4] } } },
    { body: { audit: { ...sample.audit, current_count: 2 } } },
    { body: { audit: { ...sample.audit, changed: sample.audit.added } } }
  ])('rejects a mismatched or impossible report %#', async changes => {
    render(<CaretakerReview scope={scope} host="alpha" files={audits(changes)} />)
    openAudit()
    expect(await screen.findByText(/未展示对账结果/)).toBeVisible()
    expect(screen.queryByText(/按路径对账|隔离撤销演练/)).toBeNull()
    expect(read).toHaveBeenCalledTimes(3)
  })

  it.each([
    { real_activation: true }, { parent: 'wrong' }, { host: 'another' }, { revision: 'wrong' }, { task_id: 'other' },
    { response_sha256: 'c'.repeat(64) }, { scan_sha256: 'abc' }, { events: ['submit', 'rollback'] },
    { trial_count: 1 }, { restored_topic: 'different' }
  ])('rejects a mismatched replay while preserving the separately bound report %#', async proof => {
    render(<CaretakerReview scope={scope} host="alpha" files={audits({ proof })} />)
    openAudit()
    expect(await screen.findByText(/无法核实撤销结果/)).toBeVisible()
    expect(screen.getByText(/按路径对账/)).toBeVisible()
    expect(screen.queryByText(/回放 2 次/)).toBeNull()
  })


  it('drops a delayed replay after switching profiles and rejects a truncated scan', async () => {
    const all = audits()
    const resolver = read.getMockImplementation()!
    let resolve!: (value: unknown) => void
    const delayed = new Promise(done => { resolve = done })
    read.mockImplementation((active, name) => name.endsWith('fixture-receipt.json') ? delayed : resolver(active, name))
    const view = render(<CaretakerReview scope={scope} host="alpha" files={all} />)
    openAudit()
    expect(await screen.findByText(/正在核对演练回执/)).toBeVisible()
    read.mockImplementation(async (active, name) => ({ ...await resolver(active, name), truncated: name.endsWith('reply.json') }))
    view.rerender(<CaretakerReview scope={{ ...scope, profileGeneration: 2 }} host="alpha" files={all} />)
    expect(await screen.findByText(/未展示对账结果/)).toBeVisible()
    await act(async () => resolve(await resolver(scope, folder + 'fixture-receipt.json')))
    expect(screen.queryByText(/按路径对账|隔离撤销演练/)).toBeNull()
  })

  it('does not infer replay from an undo proposal and notices a newly added receipt', async () => {
    const all = audits()
    const view = render(<CaretakerReview scope={scope} host="alpha" files={all.filter(f => !f.relative_path.includes('fixture'))} />)
    openAudit()
    expect(await screen.findByText(/尚无演练回执/)).toBeVisible()
    expect(read).toHaveBeenCalledTimes(3)
    view.rerender(<CaretakerReview scope={scope} host="alpha" files={all} />)
    expect(await screen.findByText(/隔离撤销演练/)).toBeVisible()
  })
})
