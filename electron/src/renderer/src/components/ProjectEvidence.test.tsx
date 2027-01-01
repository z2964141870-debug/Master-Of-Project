import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ManagementManagerFileContent, WorkspaceProfileScope } from '@shared/types'
import { localReviewSchema, type LocalReview } from '@shared/management-review'
import { MachineManagement } from './MachineManagement'
import { type Draft } from './management-draft'
import { parsePreview } from './management-preview'
import { checkedReview } from './LocalReview'
import { ResearchProjects } from './ResearchProjects'
import { EnvironmentDetails, EvidenceDetail, TopicEvidence } from './ProjectEvidence'

const dir = 'evidence/trial-8-v2/'
const path = dir + 'preview.json'
const identity = { host: 'alpha', task_id: 'trial-8', revision: 'phase-9-v2', caretaker_id: 'agent' }
const digest = 'a'.repeat(64)
const source_time = '2026-10-01T08:00:00Z'
const inventory = {
  generated_at: source_time,
  machine: { hostname: 'alpha', os: 'Linux', arch: 'x86_64', agentdock_version: 'test', server_name: 'test', service: 'running' },
  environment: { python: 'Python 3.12.2', node: 'v22.15.0', cuda: 'nvcc: NVIDIA (R) Cuda compiler driver', gpu: null, necessary_files: [] }
}
const scope = { roots: ['/work'], max_depth: 2, max_projects: 20, excluded_directory_count: 1, truncated: false }
const task = { ...identity, source_time, scope, parent: 'phase-9-v1', row_count: 3, issued_at: '2026-10-01T09:00:00Z', request: 'test' }
const receipt = { ...identity, rc: 0, status: 'SUCCESS', size: 30, response_sha256: digest, finished_at: '2026-10-01T10:00:00Z' }
const topics = ['LAB-1', 'LAB-10']
const draft: Draft = {
  ...identity, revision: 'phase-7-v1', task_id: 'previous', evidence_collected_at: source_time,
  schema_version: 'starwharf.reconciliation.v2', snapshot_scope: { items_checked: 2 },
  summary: { total_items: 2, classified_non_pending_count: 2, pending_confirmation_count: 0,
    major_candidate_topics_count: 2, major_candidate_topics: topics, primary_category_counts: { source: 2 },
    role_counts: { repository: 2 }, evidence_level_counts: { inferred: 2 } },
  items: topics.map((id, n) => ({
    id: 'REF-' + n, path: '/work/' + id + '/demo', primary_category: 'source', candidate_topic: id,
    shared_references: [topics[1-n]], role: 'repository', evidence_level: 'inferred', evidence_sources: ['Git'],
    pending_confirmation: false, pending_reason: null, unknowns: [], deletable: false, git: { branch: 'main', dirty: null }
  }))
}
function source() {
  const groups = draft.items.map((i, n) => ({
    rows: n === 0 ? '1' : '2-3', refs: [i.id], topic: i.candidate_topic, role: '仓库', primary_category: '源码',
    basis: '依赖清单', uncertainty: '用途不明', role_status: 'verified', topic_status: 'assumption'
  }))
  const rows = [...draft.items.map(i => i.path), '/work/spare'].map((path, i) => ({
    path, markers: ['.git'], git_branch: i === 0 ? 'topic' : null, dirty: i === 2 ? null : i === 0
  }))
  const topic_cards = draft.items.map(i => ({
    id: i.candidate_topic, name: '测试', entry: i.path, refs: [i.id], env_rows: [3],
    progress: '待核', next: '检查依赖', basis: '项目标记'
  }))
  const environment = [
    'LAB-1: 主仓库 (REF-0)', 'LAB-10：其他仓库 (REF-1)', '无课题标记 (REF-1)',
    '多方候选（LAB-1/LAB-10）', 'LAB-100: 归属不明', 'LAB-1: 未收录行'
  ].map((target, i) => ({ row: i === 5 ? 4 : 3, target, env: 'env-' + i, status: i === 3 ? 'unknown' : 'verified',
    scope: '安装关系', basis: '仅安装检查' }))
  return {
    ...identity, schema_version: 'starwharf.preview.v1', registry_revision: draft.revision, response_sha256: digest,
    scan_source: { generated_at: source_time, scope: { ...scope } }, rows, groups, topic_cards, environment
  }
}
const file = (name: string, value: unknown): ManagementManagerFileContent => ({
  relative_path: dir + name + '.json', content: JSON.stringify(value), read_only: true,
  version: 1, size_bytes: 100, modified_at: null, truncated: false
})
const files = (data = source(), request = {}, ack = {}) => [
  file('preview', data), file('task', { ...task, ...request }), file('receipt', { ...receipt, ...ack })
]
const parse = (input = files()) => parsePreview(path, input, draft)

afterEach(cleanup)

describe('project evidence', () => {
  it('separates targets in shared rows, keeping exact topic boundaries, shared candidates and entry IDs', async () => {
    const preview = parse()
    expect(preview.cards.get('LAB-1')?.links.map(e => e.env)).toEqual(['env-0', 'env-3'])
    expect(preview.cards.get('LAB-10')?.links.map(e => e.env)).toEqual(['env-1', 'env-2', 'env-3'])
    const view = render(<TopicEvidence inventory={inventory} preview={preview} id="LAB-1" />)
    fireEvent.click(screen.getByText(/核对环境与依据 · 2 条/))
    expect(await screen.findByText(/主仓库/)).toBeVisible()
    expect(screen.getByText(/多方候选/)).toBeVisible()
    expect(screen.getByText(/另有 1 条目标归属待核/)).toBeVisible()
    expect(screen.queryByText(/其他仓库|未收录行|无课题标记|归属不明/)).toBeNull()
    expect(view.container.querySelectorAll('.sw-topic-evidence .sw-link')).toHaveLength(2)
    view.rerender(<TopicEvidence inventory={inventory} preview={preview} id="absent" />)
    expect(view.container).toBeEmptyDOMElement()
  })

  it('separates the target topic from secondary references, including shared-only registrations', () => {
    const data = source()
    data.environment[0].target = 'LAB-10: 只属于另一课题（REF-0）'
    data.environment[1].target = 'REF-9: 待确认'
    const reference = { ...draft.items[0], id: 'REF-9', path: '/work/shared', candidate_topic: 'pending', shared_references: ['LAB-1'] }
    const preview = parsePreview(path, files(data), { ...draft, items: [...draft.items, reference] })
    expect(preview.cards.get('LAB-1')?.links.map(e => e.env)).toEqual(['env-1', 'env-3'])
  })

  it('keeps the historical order and separates role and topic evidence from Git state', () => {
    const preview = parse()
    expect(preview.rows.map(r => r.number)).toEqual([1, 2, 3])
    expect(preview.paths.get(draft.items[1].path)).toBe(preview.rows[1])
    const view = render(<EvidenceDetail item={preview.rows[0]} />)
    expect(screen.getByText(/topic.*有改动/)).toBeVisible()
    expect(screen.getByText(/角色.*有依据.*课题.*推断/)).toBeVisible()
    view.rerender(<EvidenceDetail item={preview.rows[2]} />)
    expect(screen.getByText(/分支未知.*Git 状态未知/)).toBeVisible()
  })

  it('checks extended scan diagnostics even if both sides have the original fields', () => {
    const extra = { ...scope, excluded_directory_names: ['vendor'], skips_hidden_and_linked_directories: true,
      necessary_walk: { visited: 4, depth_boundary_visits: 1, permission_errors: 0, other_errors: 0 } }
    const data = source()
    data.scan_source.scope = extra
    expect(parse(files(data, { scope: extra })).rows).toHaveLength(3)
    expect(() => parse(files(data))).toThrow()
    expect(() => parse(files(data, { scope: { ...extra, necessary_walk: { ...extra.necessary_walk, visited: 3 } } }))).toThrow()
    for (const path of ['/work/.hidden', '/work/vendor/module']) {
      data.rows[2].path = path
      expect(() => parse(files(data, { scope: extra }))).toThrow()
    }
  })

  it.each([
    { host: 'another' }, { caretaker_id: 'else' }, { task_id: 'other' }, { revision: 'old' },
    { rc: 1 }, { size: 0 }, { status: 'failure' }, { response_sha256: 'b'.repeat(64) }, { host: undefined }, { finished_at: source_time }
  ])('rejects unbound, failed or stale receipts %o', ack => {
    expect(() => parse(files(source(), {}, ack))).toThrow()
  })

  it.each([{ host: 'other' }, { source_time: task.issued_at }, { row_count: 2 }, { scope: { ...scope, truncated: true } }])(
    'rejects a conflicting task source %o', request => { expect(() => parse(files(source(), request))).toThrow() }
  )

  it.each(['/work/../test', '/work//repo', '/work/isolated-drill/a', '/work/test/', '/work/LAB-1/demo',
    '/work/./demo', '/workx/project', '/work/a/b/c', '/work/{a,b}', 'relative'])('rejects invalid or out-of-scope paths %s', path => {
    const data = source()
    data.rows[2].path = path
    expect(() => parse(files(data))).toThrow()
  })

  it('rejects incompatible sources, registration conflicts and change summaries', () => {
    for (const change of [
      (d: ReturnType<typeof source>) => { d.registry_revision = 'wrong' },
      (d: ReturnType<typeof source>) => { d.caretaker_id = 'other' },
      (d: ReturnType<typeof source>) => { d.topic_cards[0].refs = ['REF-99'] },
      (d: ReturnType<typeof source>) => { d.topic_cards[0].entry = d.topic_cards[1].entry },
      (d: ReturnType<typeof source>) => { d.topic_cards[0].env_rows = [10] },
      (d: ReturnType<typeof source>) => { d.topic_cards[0].env_rows = [3, 3] },
      (d: ReturnType<typeof source>) => { d.topic_cards[1].id = d.topic_cards[0].id },
      (d: ReturnType<typeof source>) => { d.groups[0].refs = ['REF-1'] },
      (d: ReturnType<typeof source>) => { d.groups[0].refs.push('REF-99') },
      (d: ReturnType<typeof source>) => { d.groups[1].rows = '2-3,3' },
      (d: ReturnType<typeof source>) => { d.groups[1].rows = '2-99999999' },
      (d: ReturnType<typeof source>) => { d.groups[1].rows = '2' },
      (d: ReturnType<typeof source>) => { d.rows[1].dirty = true },
      (d: ReturnType<typeof source>) => { Object.assign(d.rows[0], { isolated_test: true }) },
      (d: ReturnType<typeof source>) => { Object.assign(d, { approved: true }) }
    ]) {
      const data = source()
      change(data)
      expect(() => parse(files(data))).toThrow()
    }
  })

  it('rejects incomplete files and over-limit sources even with the same task metadata', () => {
    for (const change of [{ truncated: true }, { relative_path: 'wrong' }, { read_only: false }]) {
      const input = files()
      Object.assign(input[1], change)
      expect(() => parse(input)).toThrow()
    }
    const data = source()
    data.scan_source.scope.max_projects = 2
    expect(() => parse(files(data, { scope: data.scan_source.scope }))).toThrow()
  })
})

describe('environment archives', () => {
  it('searches bound environments across registered, scan and evidence views without extra file reads', async () => {
    const registry = { ...file('draft', draft), relative_path: 'evidence/phase-7-reconciliation-v1.json' }
    const records = [registry, ...files()]
    const managerFile = vi.fn(async (_, name) => records.find(r => r.relative_path === name))
    const original = Object.getOwnPropertyDescriptor(window, 'agentsDock')
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { management: { managerFile } } })
    try {
      render(<ResearchProjects files={records.map(r => ({ ...r, path: r.relative_path }))} scope={{ profileId: 'a', serverIdentity: 'server', profileGeneration: 1 }}
        inventory={{ ...inventory, version: 1, read_only: true, scan: scope,
          manager: { configured: true, status: 'trial', name: 'test', memory_layout_version: 1 },
          projects: draft.items.map(i => ({ path: i.path, name: 'demo', kind: 'git', markers: ['.git'],
            git_branch: 'main', dirty: false, modified_at: null })) }} />)
      await screen.findByRole('button', { name: '管家补证 3' })
      for (const name of ['全部登记 2', '扫描命中目录 2', '管家补证 3']) {
        fireEvent.click(screen.getByRole('button', { name }))
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ENV-0' } })
        expect(screen.queryByTitle(draft.items[1].path)).toBeNull()
        fireEvent.click(screen.getByTitle(draft.items[0].path))
        fireEvent.click(screen.getByText(/环境档案 · 1 条项目证据/))
        expect(await screen.findByText(/主仓库/)).toBeVisible()
      }
      expect(managerFile).toHaveBeenCalledTimes(records.length)
    } finally {
      if (original) Object.defineProperty(window, 'agentsDock', original)
      else Reflect.deleteProperty(window, 'agentsDock')
    }
  })

  it('requires a named registry target rather than inheriting the topic or parent path', async () => {
    const preview = parse()
    const path = draft.items[0].path
    expect(preview.projectLinks.get(path)?.map(e => e.env)).toEqual(['env-0'])
    expect(preview.projectLinks.get(draft.items[1].path)?.map(e => e.env)).toEqual(['env-1', 'env-2'])
    const view = render(<EnvironmentDetails inventory={inventory} preview={preview} path={path} />)
    expect(screen.queryByText(/成功时间/)).toBeNull()
    fireEvent.click(screen.getByText(/环境档案 · 1 条项目证据/))
    expect(await screen.findByText(/主仓库/)).toBeVisible()
    expect(screen.getByText(/env-0（有依据）/)).toBeVisible()
    expect(screen.queryByText(/其他仓库|多方候选|未收录行|归属不明/)).toBeNull()
    expect(screen.getByText('当前运行', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/待确认.*解释器/)
    expect(screen.getByText('上次成功', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/待确认.*当次依赖快照/)
    expect(screen.getByText('版本差异', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/暂无法比较当前运行环境与上次成功环境/)
    expect(screen.getByText(/alpha · 服务端工具/)).toBeVisible()
    expect(screen.getByText(/Python 3.12.2 · Node 22.15.0 · CUDA 工具链 版本待确认/)).toBeVisible()
    expect(view.container.querySelector('time')).toHaveAttribute('datetime', source_time)
    view.rerender(<EnvironmentDetails inventory={inventory} preview={preview} path={path + '/nested'} />)
    expect(screen.getByText(/环境档案 · 尚未关联/)).toBeVisible()
    expect(screen.queryByText(/主仓库|env-0/)).toBeNull()
  })

  it('shows missing and scoped probes without copying arbitrary command output', async () => {
    const subsystem = { ...inventory, machine: { ...inventory.machine, os: 'Linux-microsoft-WSL2' },
      environment: { ...inventory.environment, python: 'unexpected private-output', node: null, cuda: 'CUDA compilation tools, release 12.5, V12.5' } }
    render(<EnvironmentDetails inventory={subsystem} topic="LAB-1" />)
    fireEvent.click(screen.getByText(/环境档案 · 尚未关联/))
    expect(await screen.findByText(/WSL2 子系统工具/)).toBeVisible()
    expect(screen.getByText(/Python 版本待确认 · Node 未报告 · CUDA 工具链 12.5/)).toBeVisible()
    expect(document.body.textContent).not.toContain('private-output')
    expect(screen.getByText(/缺少同一项目/)).toBeVisible()
  })
})

describe('project evidence in the local review panel', () => {
  const profile = { profileId: 'one', serverIdentity: 'a', profileGeneration: 1 }
  const other = { profileId: 'two', serverIdentity: 'b', profileGeneration: 2 }
  const active = 'review_' + 'a'.repeat(32)
  const next = 'review_' + 'b'.repeat(32)
  const registryPath = 'evidence/phase-7-reconciliation-v1.json'
  const panel = (scope = profile) => <MachineManagement scope={scope} onSwitch={vi.fn()} onClose={vi.fn()} />
  const button = (name: string) => screen.getByRole('button', { name })
  const click = (name: string) => fireEvent.click(button(name))
  const openEvidence = async () => fireEvent.click(await screen.findByRole('button', { name: '管家补证 3' }))

  const original = Object.getOwnPropertyDescriptor(window, 'agentsDock')
  afterEach(() => {
    cleanup()
    if (original) Object.defineProperty(window, 'agentsDock', original)
    else Reflect.deleteProperty(window, 'agentsDock')
  })

  function review(overrides: Partial<LocalReview> = {}): LocalReview {
    const [preview, request, ack] = files()
    return localReviewSchema.parse({
      host: identity.host, caretaker: identity.caretaker_id,
      active, head: active, pending: null, target: null, canWithdraw: true,
      decisions: [], changes: null,
      snapshot: { version: identity.revision, registryPath, previewPath: path, registry: JSON.stringify(draft),
        preview: preview.content, task: request.content, receipt: ack.content },
      ...overrides
    })
  }

  // Remote data has the same registration and row count, but a later source
  // revision and a different last directory. Counts alone cannot detect a swap.
  function setup() {
    const data = source()
    data.revision = 'phase-9-v3'
    data.rows[2].path = '/work/remote-only'
    const revision = { revision: data.revision }
    const remote = [{ ...file('draft', draft), relative_path: registryPath },
      ...files(data, { ...revision, parent: identity.revision }, revision).map(record => ({
        ...record, relative_path: record.relative_path.replace('trial-8-v2', 'trial-8-v3')
      }))]
    const managerFile = vi.fn(async (_: WorkspaceProfileScope, name: string) => remote.find(r => r.relative_path === name))
    const management = {
      managerFile,
      inventory: vi.fn(async (s: WorkspaceProfileScope) => {
        const host = s.profileId === profile.profileId ? identity.host : 'beta'
        return { ...inventory, version: 1, read_only: true, scan: scope, machine: { ...inventory.machine, hostname: host },
          manager: { configured: false }, projects: [{ path: '/work/' + host, name: host + '-repo', kind: 'git', markers: ['.git'] }] }
      }),
      manager: vi.fn(async (s: WorkspaceProfileScope) => ({
        manager: { configured: true, files: s.profileId === profile.profileId ?
          remote.map(r => ({ path: r.relative_path, relative_path: r.relative_path, size_bytes: r.size_bytes, modified_at: null })) : [] }
      })),
      review: vi.fn(async (_: WorkspaceProfileScope): Promise<LocalReview | null> => review()),
      undoReview: vi.fn(async (_: WorkspaceProfileScope, _head: string): Promise<LocalReview | null> => review())
    }
    Object.defineProperty(window, 'agentsDock', {
      configurable: true, value: { management, servers: { list: async () => [] } }
    })
    return management
  }

  it('keeps original rows, filters unresolved components separately and scopes each direction by path and registry reference', async () => {
    setup()
    const data = source()
    data.groups[0].topic = data.groups[1].topic = 'PENDING-CONFIRM'
    data.groups[1].rows = '2'
    data.groups.push({ ...data.groups[1], rows: '3', role: '缓存' })
    const pinned = review()
    pinned.snapshot!.preview = JSON.stringify(data)
    const local = checkedReview(pinned, identity.host)
    const assignment = { item: 'REF-0', path: draft.items[0].path, topic: 'LAB-1', basis: '用户指定单项' }
    const props = { scope: profile, local, files: [], inventory: { ...inventory, scan: scope, projects: [],
      version: 1 as const, read_only: true as const, manager: { configured: true, status: 'trial', name: 'test', memory_layout_version: 1 } } }
    const view = render(<ResearchProjects {...props} assignment={assignment} />)
    await screen.findByRole('button', { name: '目录待核 1' })
    expect(button('登记待确认 0')).toBeVisible()
    click('目录待核 1')
    expect(screen.getByTitle(draft.items[1].path)).toBeVisible()
    expect(screen.queryByTitle(draft.items[0].path)).toBeNull()
    expect(screen.queryByTitle('/work/spare')).toBeNull()
    click('缓存待核 1')
    expect(screen.getByTitle('/work/spare')).toBeVisible()
    click('用户指定 1')
    fireEvent.click(screen.getByTitle(draft.items[0].path))
    expect(screen.getByText(/用户指定 · LAB-1/)).toBeVisible()
    expect(screen.getByText(/PENDING-CONFIRM（/)).toBeVisible()
    expect(screen.queryByText(/存在分歧/)).toBeNull()
    expect(local.index!.preview.rows[0].group.topic).toBe('PENDING-CONFIRM')
    for (const bad of [{ ...assignment, item: 'REF-1' }, { ...assignment, path: draft.items[1].path },
      { ...assignment, topic: 'LAB-100' }, undefined]) {
      view.rerender(<ResearchProjects {...props} assignment={bad} />)
      expect(screen.queryByRole('button', { name: '用户指定 1' })).toBeNull()
      click('目录待核 2')
      expect(screen.getByTitle(draft.items[0].path)).toBeVisible()
    }
  })

  function disconnected() {
    const api = setup()
    const read = vi.fn(async (_: WorkspaceProfileScope): Promise<LocalReview | null> =>
      review({ head: null, canWithdraw: false }))
    Object.assign(api, { reviewArchive: read })
    api.inventory.mockRejectedValueOnce(new Error('timeout'))
    api.manager.mockRejectedValueOnce(new Error('timeout'))
    return { api, read }
  }

  it('keeps the approved snapshot usable during an outage and returns to a checked live view on retry', async () => {
    const { api, read } = disconnected()
    render(panel())
    await screen.findByText('本机已批准快照', {}, { timeout: 4000 })
    expect(read).toHaveBeenCalledWith(profile)
    expect(screen.queryByText(/管家待接入/)).toBeNull()
    expect(api.review).not.toHaveBeenCalled()
    expect(api.managerFile).not.toHaveBeenCalled()
    click('复核记录')
    expect(screen.getByText(/联网核验身份后才能撤销/)).toBeVisible()
    expect(screen.queryByRole('button', { name: /撤销|撤回|预览远端|关注|扫描命中/ })).toBeNull()
    await openEvidence()
    expect(screen.getByTitle('/work/spare')).toBeVisible()
    click('重试')
    await screen.findByText(/本机已生效/)
    expect(screen.queryByText('本机已批准快照')).toBeNull()
    expect(api.review).toHaveBeenCalledWith(profile)
    expect(api.manager).toHaveBeenCalledTimes(2)
    expect(api.undoReview).not.toHaveBeenCalled()
  })

  it('never treats a failed authorization as an offline server', async () => {
    const { api, read } = disconnected()
    api.inventory.mockReset().mockRejectedValue(new Error('403'))
    render(panel())
    expect(await screen.findByRole('alert')).toHaveTextContent('没有管理权限')
    expect(read).not.toHaveBeenCalled()
    expect(screen.queryByText('本机已批准快照')).toBeNull()
  })

  it('drops a late archive when the replacement server has no archive', async () => {
    const { read, api } = disconnected()
    let finish!: (r: LocalReview) => void
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const view = render(panel())
    await waitFor(() => expect(read).toHaveBeenCalledWith(profile), { timeout: 4000 })
    api.review.mockResolvedValue(null)
    view.rerender(panel(other))
    await screen.findByTitle('/work/beta')
    await act(async () => finish(review({ head: null, canWithdraw: false })))
    expect(screen.queryByText('本机已批准快照')).toBeNull()
    expect(document.body.textContent).not.toMatch(/phase-9-v2|\/work\/alpha/)
  })

  it('keeps the active index when another version awaits review and previews a newer remote draft separately', async () => {
    const api = setup()
    api.review.mockResolvedValue(review({ pending: next, head: next, canWithdraw: false }))
    render(panel())
    expect(await screen.findByText(/本机已生效.*phase-9-v2.*新稿待审/)).toBeVisible()
    click('复核与撤销')
    expect(screen.getByText('处理待审稿后才可撤销。')).toBeVisible()
    expect(screen.queryByRole('button', { name: /撤回首次|恢复上一/ })).toBeNull()
    await openEvidence()
    expect(screen.getByText(/phase-9-v2.*已生效的目录索引/)).toBeVisible()
    expect(screen.getByTitle('/work/spare')).toBeVisible()
    click('刷新管家提交')
    await waitFor(() => expect(button('刷新管家提交')).toBeEnabled())
    expect(screen.getByTitle('/work/spare')).toBeVisible()
    expect(screen.queryByTitle('/work/remote-only')).toBeNull()
    click('预览远端提交')
    await openEvidence()
    expect(screen.getByText(/phase-9-v3.*补证草稿未生效/)).toBeVisible()
    expect(screen.getByTitle('/work/remote-only')).toBeVisible()
    expect(screen.queryByTitle('/work/spare')).toBeNull()
    expect(screen.getByText(/本机已生效.*phase-9-v2/)).toBeVisible()
    click('返回本机复核版')
    await openEvidence()
    expect(screen.getByTitle('/work/spare')).toBeVisible()
    expect(screen.queryByTitle('/work/remote-only')).toBeNull()
    expect(api.undoReview).not.toHaveBeenCalled()
  })

  it('only marks a pending index effective after a refresh and still treats runtime as unverified', async () => {
    const api = setup()
    api.review.mockResolvedValue(review({ active: null, pending: active, canWithdraw: false }))
    render(panel())
    expect(await screen.findByText(/索引 phase-9-v2.*待审/)).toBeVisible()
    expect(document.body.textContent).not.toMatch(/已生效|已收录/)
    api.review.mockResolvedValue(review())
    click('刷新管家提交')
    expect(await screen.findByText(/索引 phase-9-v2.*已生效/)).toBeVisible()
    await openEvidence()
    fireEvent.click(screen.getByTitle(draft.items[0].path))
    fireEvent.click(screen.getByText(/环境档案 · 1 条项目证据/))
    expect(await screen.findByText(/phase-9-v2.*已收录，运行待核/)).toBeVisible()
    expect(screen.getByText('当前运行').nextElementSibling).toHaveTextContent('待确认')
    expect(api.managerFile).not.toHaveBeenCalled()
  })

  it('undoes with the latest head and removes the effective badge, evidence and undo action after withdrawal', async () => {
    const api = setup()
    api.review.mockResolvedValue(review({ head: next }))
    api.undoReview.mockResolvedValue(review({
      head: 'review_' + 'c'.repeat(32), active: null, snapshot: null, canWithdraw: false
    }))
    render(panel())
    await screen.findByText(/本机已生效/)
    await openEvidence()
    expect(screen.getByTitle('/work/spare')).toBeVisible()
    click('复核与撤销')
    click('撤回首次批准…')
    expect(await screen.findByText('本机无生效版')).toBeVisible()
    expect(api.undoReview).toHaveBeenCalledExactlyOnceWith(profile, next)
    expect(screen.getByText('尚无生效版')).toBeVisible()
    expect(screen.queryByRole('button', { name: /撤回首次|恢复上一|管家补证/ })).toBeNull()
    expect(document.body.textContent).not.toMatch(/已生效|已收录|phase-9-v2/)
    expect(screen.getByTitle('/work/alpha')).toBeVisible()
    expect(screen.queryByTitle('/work/spare')).toBeNull()
    expect(screen.queryByTitle('/work/remote-only')).toBeNull()
  })

  it('waits for the first local result before automatically showing a remote draft', async () => {
    const api = setup()
    let finish!: (value: LocalReview) => void
    api.review.mockReturnValue(new Promise<LocalReview>(resolve => { finish = resolve }))
    render(panel())
    await waitFor(() => expect(api.review).toHaveBeenCalledWith(profile))
    expect(screen.getByText('正在核对本机审批…')).toBeVisible()
    expect(api.managerFile).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /管家补证/ })).toBeNull()
    expect(document.body.textContent).not.toContain('phase-9-v3')
    await act(async () => finish(review()))
    expect(await screen.findByText(/索引 phase-9-v2.*已生效/)).toBeVisible()
  })

  it('leaves the remote preview available on an unconfigured profile', async () => {
    const api = setup()
    api.review.mockResolvedValue(null)
    render(panel())
    await openEvidence()
    expect(screen.getByTitle('/work/remote-only')).toBeVisible()
    expect(screen.getByText(/phase-9-v3.*补证草稿未生效/)).toBeVisible()
    expect(screen.queryByText(/已生效|复核与撤销/)).toBeNull()
  })

  it('drops a late local response when switching to a different machine', async () => {
    const api = setup()
    let finish!: (value: LocalReview) => void
    const late = new Promise<LocalReview>(resolve => { finish = resolve })
    api.review.mockImplementation(s => s.profileId === profile.profileId ? late : Promise.resolve(null))
    const view = render(panel())
    await waitFor(() => expect(api.review).toHaveBeenCalledWith(profile))
    view.rerender(panel(other))
    expect(await screen.findByTitle('/work/beta')).toBeVisible()
    await act(async () => finish(review()))
    expect(api.review).toHaveBeenLastCalledWith(other)
    expect(screen.getByTitle('/work/beta')).toBeVisible()
    expect(document.body.textContent).not.toMatch(/phase-9-|\/work\/alpha|已生效|复核与撤销/)
  })

  it('resets open reviews even when the replacement connection reports the same hostname', async () => {
    const api = setup()
    const view = render(panel())
    await screen.findByText(/本机已生效/)
    click('复核与撤销')
    expect(screen.getByText(active)).toBeVisible()
    const replacement = { ...profile, serverIdentity: 'replacement', profileGeneration: 2 }
    api.review.mockResolvedValue(null)
    view.rerender(panel(replacement))
    expect(screen.queryByText(active)).toBeNull()
    expect(await screen.findByText(/补证 phase-9-v3.*草稿未生效/)).toBeVisible()
    expect(api.review).toHaveBeenLastCalledWith(replacement)
    expect(document.body.textContent).not.toMatch(/phase-9-v2|已生效|本机复核台账/)
  })

  it('clears pinned information if a refreshed local response belongs to another machine', async () => {
    const api = setup()
    render(panel())
    await screen.findByText(/本机已生效/)
    click('复核与撤销')
    api.review.mockResolvedValue(review({ host: 'beta' }))
    click('刷新管家提交')
    expect(await screen.findByText(/本机台账未能核实/)).toBeVisible()
    expect(screen.getByTitle('/work/alpha')).toBeVisible()
    expect(document.body.textContent).not.toMatch(/已生效|已收录|phase-9-|本机复核台账/)
    expect(api.undoReview).not.toHaveBeenCalled()
  })
})
