import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ManagementManagerFile, ManagementManagerFileContent, WorkspaceProfileScope } from '@shared/types'
import { CaretakerDesk } from './CaretakerDesk'
import { deskDocuments, loadDesk } from './caretaker-desk'

const a = { profileId: 'workspace-a', profileGeneration: 1, serverIdentity: 'server-a' }
const stamp = '2026-01-01T00:00:00Z'
const original = Object.getOwnPropertyDescriptor(window, 'agentsDock')
afterEach(() => {
  cleanup()
  if (original) Object.defineProperty(window, 'agentsDock', original)
  else Reflect.deleteProperty(window, 'agentsDock')
})
function fixture(plain = false) {
  const docs = new Map<string, string>([
    ['00-index.md', plain
      ? '# Lab (`lab`) 机器大管家记忆索引\n管家    lab-agent\n下一步 · 核对目录\nevidence/核对.md  说明'
      : '# Lab (`lab`) 机器大管家记忆索引\n- 身份：lab-agent（自称已批准），revision=round-3-v2\n- 唯一下一步：等候复核'],
    ['01-current-state.md', plain
      ? '机器 / 试用    trial-v7\n管家    lab-agent\n来源    private-data\n目录核对通过    2 条  /  1 个标记\n仍待复核\n\n登记关系未知。'
      : '# 现状（round-3-v2）\n- 已确认基线：保留当前环境\n- 当前与上次成功：缺少日志'],
    ['02-active-plan.md', 'not read'],
    ['03-handoff.md', plain
      ? '交接\n身份  lab-agent\n最新    trial-v7  ·  试用\n禁止重复提交。'
      : '# 交接（round-3-v2）\n- 回执：局部核对 evidence/step/receipt.json。\n- 约束：禁止修改环境。\n- 唯一下一步：审定样本。'],
    ['evidence/step/receipt.json', '{}'], ['evidence/核对.md', 'sample']
  ])
  const list = (): ManagementManagerFile[] => [...docs].map(([name, content]) =>
    ({ relative_path: name, path: '/untrusted/' + name, size_bytes: Buffer.byteLength(content), modified_at: stamp }))
  const read = vi.fn(async (_scope: WorkspaceProfileScope, name: string): Promise<ManagementManagerFileContent> =>
    ({ ...list().find(f => f.relative_path === name)!, version: 1, read_only: true, truncated: false, content: docs.get(name)! }))
  Object.defineProperty(window, 'agentsDock', { configurable: true, value: { management: { managerFile: read } } })
  const load = () => loadDesk(a, 'lab', 'lab-agent', list())
  const props = { scope: a, host: 'lab', files: list(), open: vi.fn() }
  return { load, docs, read, list, props }
}

describe('caretaker desk', () => {
  it('resolves only a listed evidence file before a parenthesized explanation', async () => {
    const { docs, load } = fixture()
    docs.set('03-handoff.md', '# 交接（round-3-v2）\n证据  evidence/step/receipt.json（未运行）')
    expect((await load()).evidence.map(f => f.relative_path)).toEqual(['evidence/step/receipt.json'])
  })
  it('reads the three listed documents, distinguishes self-report from approval and reuses the evidence viewer', async () => {
    const { read, props } = fixture()
    render(<CaretakerDesk {...props} />)
    const desk = await screen.findByLabelText('管家工作台')
    expect(desk).not.toHaveAttribute('open')
    expect(desk).toHaveTextContent('保留当前环境')
    expect(desk).toHaveTextContent('审定样本。')
    expect(desk).not.toHaveTextContent('自称已批准')
    fireEvent.click(within(desk).getByText('管家工作台'))
    expect(desk).toHaveAttribute('open')
    expect(desk).toHaveTextContent('lab-agent · round-3-v2')
    expect(desk).toHaveTextContent('缺少日志')
    expect(desk).toHaveTextContent('禁止修改环境。')
    expect(desk).toHaveTextContent('审批以本机复核台账为准')
    for (const [label, name] of [['现状原文', deskDocuments[1]], ['计划原文', '02-active-plan.md'],
      ['交接原文', deskDocuments[2]], ['证据 · 任务回执', 'evidence/step/receipt.json']]) {
      fireEvent.click(within(desk).getByRole('button', { name: label }))
      expect(props.open).toHaveBeenLastCalledWith(props.files.find(f => f.relative_path === name))
    }
    expect(read.mock.calls).toEqual(deskDocuments.map(name => [a, name]))
  })

  it('supports aligned plain text without exposing the provider line', async () => {
    const result = await fixture(true).load()
    expect(result).toMatchObject({ revision: 'trial-v7', summary: '目录核对通过 · 2 条 / 1 个标记',
      next: '核对目录', unknown: '登记关系未知。', limit: '禁止重复提交。' })
    expect(result.evidence.map(f => f.relative_path)).toEqual(['evidence/核对.md'])
    expect(JSON.stringify(result)).not.toContain('private-data')
  })

  it('prefers explicit short fields, and accepts only safe exact evidence list entries', async () => {
    const { docs, load } = fixture()
    docs.set(deskDocuments[1], '摘要：观察一次\n待核实  名称\n来源  private-data')
    docs.set(deskDocuments[2], '下一步：核对标记\n边界  不执行\n证据：evidence/核对.md，evidence/../bad.md，evidence/absent.md')
    docs.set('evidence/../bad.md', 'bad')
    const result = await load()
    expect(result).toMatchObject({ summary: '观察一次', next: '核对标记', unknown: '名称', limit: '不执行' })
    expect(result.evidence.map(file => file.relative_path)).toEqual(['evidence/核对.md'])
  })

  it('omits URLs, secrets, markup, and direction controls from visible text', async () => {
    const { docs, load } = fixture()
    docs.set(deskDocuments[1], '摘要：<script>something</script>\n待核实  https://invalid.test')
    docs.set(deskDocuments[2], '下一步：token = sample\n复核边界：x\u202ey')
    const result = await load()
    for (const value of [result.summary, result.unknown, result.next, result.limit]) expect(value).toBeUndefined()
  })

  it('rejects wrong hosts, conflicting caretaker identities and mixed revisions', async () => {
    const { docs, load, list } = fixture()
    await expect(loadDesk(a, 'another', undefined, list())).rejects.toThrow()
    await expect(loadDesk(a, 'lab', 'other', list())).rejects.toThrow()
    docs.set(deskDocuments[1], '管家  another\n摘要  mismatch')
    await expect(load()).rejects.toThrow()
    docs.set(deskDocuments[1], '# 现状（round-4-v1）\n摘要  mismatch')
    await expect(load()).rejects.toThrow()
  })

  it('avoids requests with incomplete, duplicated or oversized metadata', async () => {
    const { list, read } = fixture()
    const files = list()
    for (const changed of [files.slice(1), [...files, files[0]], [{ ...files[0], size_bytes: 1_000_000 }, ...files.slice(1)]]) {
      await expect(loadDesk(a, 'lab', undefined, changed)).rejects.toThrow()
    }
    expect(read).not.toHaveBeenCalled()
  })

  it('requires matching path, file metadata, UTF-8 byte length and read-only flags', async () => {
    for (const update of [{ truncated: true }, { modified_at: null }, { content: 'mismatch' }, { relative_path: 'different' },
      { size_bytes: 1 }, { read_only: false }]) {
      const { read, load } = fixture()
      const get = read.getMockImplementation()!
      read.mockImplementationOnce(async (...args) => ({ ...await get(...args), ...update } as ManagementManagerFileContent))
      await expect(load()).rejects.toThrow()
    }
  })

  it('discards late responses on reconnection and hides private errors', async () => {
    const { props, read } = fixture()
    const get = read.getMockImplementation()!
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    read.mockImplementation(async (scope, path) => {
      if (scope.profileGeneration !== 1) throw Error('private-error')
      await gate
      return get(scope, path)
    })
    const view = render(<CaretakerDesk {...props} />)
    expect(screen.getByRole('status')).toHaveTextContent('正在读取管家交接')
    view.rerender(<CaretakerDesk {...props} scope={{ ...a, profileGeneration: 2 }} />)
    await screen.findByText(/暂缺可核实的文档/)
    await act(async () => release())
    expect(screen.queryByText(/private-error|保留当前环境/)).toBeNull()
  })
})
