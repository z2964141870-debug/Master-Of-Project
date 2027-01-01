import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkedReview } from './LocalReview'
import { ResearchProjects } from './ResearchProjects'

const profile = { profileId: 'sample', profileGeneration: 1, serverIdentity: 'local-test' }
const active = 'review_' + 'a'.repeat(32)
const pending = 'review_' + 'b'.repeat(32)
const source_time = '2026-10-01T08:00:00Z'
const files = [{ path: '/remote', relative_path: 'evidence/phase-3-reconciliation-v2.json', size_bytes: 10, modified_at: null }]

// Synthetic data goes through the same registry, task and receipt validators as a pinned review.
function snapshot() {
  const identity = { host: 'alpha', task_id: 'trial-2', revision: 'phase-2-v1', caretaker_id: 'agent' }
  const scope = { roots: ['/lab'], max_depth: 2, max_projects: 500, excluded_directory_count: 0, truncated: false }
  const rows = Array.from({ length: 220 }, (_, i) => ({
    path: '/lab/repo-' + (i + 1), markers: ['.git'], git_branch: null, dirty: null
  }))
  const digest = 'c'.repeat(64)
  const registry = {
    ...identity, revision: 'phase-1-v1', schema_version: 'starwharf.reconciliation.v2', evidence_collected_at: source_time,
    snapshot_scope: { items_checked: 1 },
    summary: { total_items: 1, classified_non_pending_count: 1, pending_confirmation_count: 0, major_candidate_topics_count: 1,
      major_candidate_topics: ['LAB'], primary_category_counts: { source: 1 }, role_counts: { repo: 1 }, evidence_level_counts: { inferred: 1 } },
    items: [{ id: 'REF-1', path: rows[0].path, primary_category: 'source', candidate_topic: 'LAB', shared_references: [],
      role: 'repo', evidence_level: 'inferred', evidence_sources: ['Git'], pending_confirmation: false, pending_reason: null,
      unknowns: [], deletable: false, git: { branch: null, dirty: null } }]
  }
  const preview = {
    ...identity, schema_version: 'starwharf.preview.v1', registry_revision: registry.revision, response_sha256: digest, rows,
    scan_source: { generated_at: source_time, scope },
    groups: [{ rows: '1-220', primary_category: 'source', role: 'repo', topic: 'LAB', basis: '依赖目录', uncertainty: '用途待核',
      refs: ['REF-1'], role_status: 'verified', topic_status: 'assumption' }],
    topic_cards: [{ id: 'LAB', name: '样例课题', entry: rows[0].path, refs: ['REF-1'], env_rows: [1],
      progress: '待核', next: '查依赖', basis: '项目标记' }],
    environment: [{ row: 1, env: 'lab-env', target: 'LAB: REF-1', scope: '安装', basis: '安装记录', status: 'verified' }]
  }
  const task = { ...identity, source_time, scope, parent: 'phase-1-v1', row_count: rows.length, issued_at: source_time, request: '验收' }
  const receipt = { ...identity, rc: 0, status: 'SUCCESS', size: 1, response_sha256: digest, finished_at: source_time }
  return checkedReview({
    host: identity.host, caretaker: identity.caretaker_id, head: pending, active, pending,
    target: null, canWithdraw: false, decisions: [], changes: null,
    snapshot: { version: identity.revision, registryPath: 'evidence/phase-1-reconciliation-v1.json',
      previewPath: 'evidence/trial-2-v1/preview.json', registry: JSON.stringify(registry),
      preview: JSON.stringify(preview), task: JSON.stringify(task), receipt: JSON.stringify(receipt) }
  }, identity.host)
}

describe('offline project snapshot', () => {
  const original = Object.getOwnPropertyDescriptor(window, 'agentsDock')
  const forbidden = vi.fn(async () => [])
  const writeClipboard = vi.fn(async () => {})
  beforeEach(() => {
    vi.clearAllMocks()
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: {
      management: { managerFile: forbidden, inventory: forbidden, scan: forbidden },
      preferences: { getScoped: forbidden, setScoped: forbidden }, native: { writeClipboard }
    } })
  })
  afterEach(() => {
    cleanup()
    if (original) Object.defineProperty(window, 'agentsDock', original)
    else Reflect.deleteProperty(window, 'agentsDock')
    expect(forbidden).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('shows only approved topics, registry and sampled paths without using remote files, preferences or live probes', async () => {
    render(<ResearchProjects scope={profile} inventory={null} local={snapshot()} files={files} />)
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
    const search = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } })
    expect(screen.getByText('样例课题')).toBeVisible()
    fireEvent.click(screen.getByText('样例课题'))
    fireEvent.click(screen.getByText(/核对环境与依据/))
    expect(await screen.findByText(/lab-env（有依据）/)).toBeVisible()
    expect(document.body.textContent).not.toMatch(/服务端工具|CUDA 工具链|扫描命中目录|关注|远端|草稿|版本差异　/)
    click('全部登记 1')
    expect(screen.getByTitle('/lab/repo-1')).toBeVisible()
    search('REPO-220')
    click('查看补证中匹配的 1 个目录')
    expect(screen.getByRole('button', { name: '管家补证 220' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTitle('/lab/repo-1')).toBeNull()
    expect(screen.getByTitle('/lab/repo-220')).toBeVisible()
    expect(document.body.textContent).not.toMatch(/扫描命中目录|实时扫描|草稿|关注/)
    search('#22')
    click('复制路径 /lab/repo-22')
    expect(await screen.findByRole('status')).toHaveTextContent('已复制路径')
    expect(writeClipboard).toHaveBeenCalledExactlyOnceWith('/lab/repo-22')
    click('清空')
    expect(document.querySelectorAll('.sw-entry')).toHaveLength(220)
  })

  it('clears a withdrawn, unverified or pending-only snapshot immediately', () => {
    const approved = snapshot()
    const view = render(<ResearchProjects inventory={null} files={[]} scope={profile} local={approved} />)
    expect(screen.getByText('样例课题')).toBeVisible()
    const pendingOnly = checkedReview({ ...approved.review, active: null }, approved.review.host)
    for (const local of [pendingOnly, null, { ...approved, index: null }]) {
      view.rerender(<ResearchProjects inventory={null} files={files} scope={profile} local={local} />)
      expect(view.container).toBeEmptyDOMElement()
    }
    view.rerender(<ResearchProjects inventory={null} files={[]} scope={profile} local={approved} blocked />)
    expect(view.container).toBeEmptyDOMElement()
  })
})
