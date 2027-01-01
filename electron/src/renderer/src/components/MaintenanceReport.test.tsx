import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LocalReview } from '@shared/management-review'
import { loadMaintenance, type Maintenance } from './caretaker-maintenance'
import { MaintenanceReport } from './MaintenanceReport'

vi.mock('./caretaker-maintenance', () => ({ loadMaintenance: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks() })
const props = (host: string) => ({
  scope: { profileId: host, profileGeneration: 1 }, files: [],
  approved: { host } as LocalReview, cards: new Map([['T', { name: host }]])
})
const stamp = '2026-12-01T00:00:00Z'
function report(label: string): Maintenance {
  return {
    revision: label, parent: 'previous', sampledAt: stamp, finishedAt: stamp, sampleDigest: 'e'.repeat(64),
    topic: 'T', sourceRow: 8, allowlist: ['lib', 'optional'], questions: [], choice: undefined,
    rows: [1, 2].map(id => ({ id, path: '/work/p' + id + '/.venv', layouts: [{
      python_layout: 'python3.11', distributions: [
        { name: 'lib', version: id + '.0', editable_marker: id === 1, directory_mtime: stamp }
      ]
    }] })),
    environment: { evidence: 'markers', current: 'unknown', last_success: 'unknown', gaps: 'no baseline' },
    preview: { source: '/work/test', destination: null, references: 'pending', processes: 'unknown',
      rationale: 'keep', conflicts: 'unknown', snapshot: 'none', rollback: 'none', stop: 'always' }
  }
}
it('distinguishes version differences from missing observations without offering a write action', async () => {
  vi.mocked(loadMaintenance).mockResolvedValue(report('draft'))
  render(<MaintenanceReport {...props('one')} />)
  const table = await screen.findByRole('table')
  expect(within(table).getByText('1.0')).toHaveTextContent('可编辑')
  expect(within(table).getByText('2.0').closest('td')).toHaveClass('sw-version-diff')
  expect(within(table).getAllByLabelText('未命中')).toHaveLength(2)
  expect(screen.getByText(/原位整理预案/)).toHaveTextContent('未执行')
  expect(screen.queryByRole('button')).toBeNull()
})
it('ignores late evidence from a different server', async () => {
  let resolve!: (result: Maintenance) => void
  vi.mocked(loadMaintenance).mockReturnValueOnce(new Promise(r => { resolve = r })).mockResolvedValueOnce(report('new-reply'))
  const view = render(<MaintenanceReport {...props('one')} />)
  expect(screen.getByRole('status')).toHaveTextContent('正在核对')
  view.rerender(<MaintenanceReport {...props('two')} />)
  await screen.findByText(/new-reply/)
  await act(async () => resolve(report('old-reply')))
  expect(screen.queryByText(/old-reply/)).toBeNull()
  expect(screen.getByText(/new-reply/)).toBeInTheDocument()
})
it('shows attributed single-item directions without implying execution or asking again', async () => {
  const value = report('previous')
  value.questions = ['Still needed?']
  value.rows[1].path = '/work/p1/.venv-selected'
  value.rows.push({ ...value.rows[0], id: 3, path: '/work/p3/.venv' })
  value.choice = {
    revision: 'decision', finishedAt: stamp,
    selection: { topic: 'T', primary_row: 2, retire_row: 1, reason: 'version match',
      entrypoint: 'old default', runtime: 'unknown', next_check: 'inspect', stop: 'on error', recovery: 'restore' },
    assignment: { item: 'R1', path: '/work/test', topic: 'T2', basis: '用户指定单项' }
  }
  vi.mocked(loadMaintenance).mockResolvedValue(value)
  const p = props('one')
  p.cards.set('T2', { name: 'other topic' })
  render(<MaintenanceReport {...p} />)
  const panel = await screen.findByRole('region', { name: '管家提交的维护决定' })
  expect(panel).toHaveTextContent('管家提交 · 仍未执行')
  expect(panel).toHaveTextContent('#2 .venv-selected')
  expect(panel).toHaveTextContent('用户指定仅将 R1 归入 T2 · other topic')
  expect(panel).toHaveTextContent('version match')
  expect(panel).not.toHaveTextContent(/已批准|已执行|已删除|主线程批准/)
  expect(screen.queryByText('Still needed?')).toBeNull()
  expect(screen.queryByText('待确认的研究方向')).toBeNull()
  expect(screen.getByText('主研发路线').closest('th')).toHaveTextContent('环境 #2')
  expect(screen.getByText('拟退出日常使用').closest('th')).toHaveTextContent('环境 #1')
  expect(screen.getByText('不在本次选择内').closest('th')).toHaveTextContent('环境 #3')
  expect(screen.queryByRole('button')).toBeNull()
})
it('keeps the previous questions visible when the next receipt cannot be verified', async () => {
  vi.mocked(loadMaintenance).mockResolvedValue({ ...report('previous'), questions: ['Still needed?'], choice: null })
  render(<MaintenanceReport {...props('one')} />)
  expect(await screen.findByText('Still needed?')).toBeInTheDocument()
  expect(screen.getByText('待确认的研究方向')).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('后续提交尚未核实')
  expect(screen.queryByText('用户指定')).toBeNull()
})
it('keeps parser and transport details out of the failure message', async () => {
  vi.mocked(loadMaintenance).mockRejectedValue(new Error('internal-file-name'))
  render(<MaintenanceReport {...props('one')} />)
  await screen.findByText(/暂时无法核实/)
  expect(screen.queryByText(/internal-file-name/)).toBeNull()
  expect(screen.queryByRole('table')).toBeNull()
})
