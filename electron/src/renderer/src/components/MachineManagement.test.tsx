import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentsDockAPI } from '@shared/ipc'
import type { ManagementHardwareSnapshot, ManagementInventory, ManagementManager, ManagementManagerFileContent, WorkspaceProfileScope } from '@shared/types'
import { MachineManagement } from './MachineManagement'

const scope: WorkspaceProfileScope = { profileId: 'profile-a', profileGeneration: 1, serverIdentity: 'server-a' }
const inventory: ManagementInventory = {
  version: 1,
  generated_at: '2026-12-31T00:00:00Z',
  read_only: true,
  machine: { hostname: 'lab-gpu', os: 'Linux', arch: 'x86_64', agentdock_version: 'test', server_name: '3090', service: 'running' },
  manager: { configured: false, status: 'planned', name: 'Machine Manager', memory_layout_version: 1 },
  projects: [{ path: '/home/tester/projects/demo', name: 'demo', kind: 'git', markers: ['.git'], git_branch: 'main', dirty: false, modified_at: null }],
  environment: { python: 'Python 3.12', node: 'v22', cuda: null, gpu: 'RTX 3090', necessary_files: [{ path: '/home/tester/projects/necessaryv2.yaml', name: 'necessaryv2.yaml', size_bytes: 12, modified_at: null }] },
  scan: { roots: ['/home/tester/projects'], max_depth: 4, max_projects: 200, truncated: false, excluded_directory_count: 14 }
}
const manager: ManagementManager = { version: 1, read_only: true, manager: inventory.manager }
const hardware: ManagementHardwareSnapshot = {
  version: 1,
  generated_at: '2026-12-31T00:01:00Z',
  read_only: true,
  sampling_ms: 42,
  available: true,
  reason: null,
  summary: { training_process_count: 1, idle_gpu_process_count: 0, dead_process_count: 0, blocked_process_count: 0, gpu_count: 1 },
  cpu: { logical_cores: 20, load1: 2.4, load5: 2.1, load15: 1.9, load_percent: 12 },
  memory: { total_bytes: 32 * 1024 ** 3, used_bytes: 8 * 1024 ** 3, available_bytes: 24 * 1024 ** 3, used_percent: 25 },
  gpus: [{ index: 0, name: 'NVIDIA GeForce RTX 3090', driver_version: '580.196.07', utilization_percent: 86, memory_utilization_percent: 60, memory_used_mib: 14700, memory_total_mib: 24576, temperature_c: 67, power_draw_w: 280, power_limit_w: 350, status: 'training', processes: [{ pid: 1234, ppid: 1, user: 'tester', command: 'python', cpu_percent: 96, memory_percent: 8, state: 'R', elapsed: '01:23:45', gpu_index: 0, gpu_memory_mib: 14000, gpu_utilization_percent: 86, status: 'training', reason: 'GPU is actively utilized' }] }],
  processes: [{ pid: 1234, ppid: 1, user: 'tester', command: 'python', cpu_percent: 96, memory_percent: 8, state: 'R', elapsed: '01:23:45', gpu_index: 0, gpu_memory_mib: 14000, gpu_utilization_percent: 86, status: 'training', reason: 'GPU is actively utilized' }],
  alerts: []
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(finish => { resolve = finish })
  return { promise, resolve }
}

const scopeB = { profileId: 'profile-b', profileGeneration: 2, serverIdentity: 'server-b' }
const panel = (selected = scope) => <MachineManagement scope={selected} onSwitch={vi.fn()} onClose={vi.fn()} />

describe('MachineManagement', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  beforeEach(() => {
    Object.defineProperty(window, 'agentsDock', {
      configurable: true,
      value: {
        management: {
          inventory: vi.fn().mockResolvedValue(inventory),
          scan: vi.fn().mockResolvedValue(inventory),
          manager: vi.fn().mockResolvedValue(manager),
          hardware: vi.fn().mockResolvedValue(hardware)
        },
        native: { writeClipboard: vi.fn().mockResolvedValue(undefined) },
        preferences: { getScoped: vi.fn().mockResolvedValue([]), setScoped: vi.fn().mockResolvedValue(undefined) },
        servers: {
          list: vi.fn().mockResolvedValue([]),
          switch: vi.fn()
        }
      } as unknown as AgentsDockAPI
    })
  })

  it('loads a read-only inventory and repeats a bounded scan', async () => {
    const scan = window.agentsDock.management.scan as ReturnType<typeof vi.fn>
    render(<MachineManagement scope={scope} onSwitch={vi.fn()} onClose={vi.fn()} />)
    expect(await screen.findByText('lab-gpu')).toBeInTheDocument()
    expect(screen.getByTitle('/home/tester/projects/demo')).toBeInTheDocument()
    expect(screen.getByText('/home/tester/projects/necessaryv2.yaml')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重新扫描' }))
    await waitFor(() => expect(scan).toHaveBeenCalledOnce())
    await waitFor(() => expect(screen.getByRole('button', { name: '重新扫描' })).toBeEnabled())
    fireEvent.click(screen.getByText('系统环境与扫描范围'))
    fireEvent.click(screen.getByRole('button', { name: /扩展扫描/ }))
    await waitFor(() => expect(scan).toHaveBeenLastCalledWith(scope, 6, 500))
  })

  it('does not expose management data when the server rejects the capability', async () => {
    Object.assign(window.agentsDock.management, { inventory: vi.fn().mockRejectedValue(new Error('HTTP 404 Not Found')) })
    render(<MachineManagement scope={scope} onSwitch={vi.fn()} onClose={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('当前服务端版本不支持管理功能')
  })

  it('shows a hardware snapshot and refreshes it without rescanning projects', async () => {
    const hardwareLoader = window.agentsDock.management.hardware as ReturnType<typeof vi.fn>
    render(<MachineManagement scope={scope} onSwitch={vi.fn()} onClose={vi.fn()} />)
    expect(await screen.findByText('硬件监控')).toBeInTheDocument()
    expect(screen.getAllByText('训练候选').length).toBeGreaterThan(0)
    expect(screen.getByText(/python · PID 1234/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '刷新状态' }))
    await waitFor(() => expect(hardwareLoader).toHaveBeenCalledTimes(2))
  })

  it('labels GPU telemetry as unavailable when the server reports an NVML blocker', async () => {
    const blockedHardware: ManagementHardwareSnapshot = {
      ...hardware,
      available: true,
      reason: 'NVIDIA GPU 采集被阻塞：驱动与 NVML 库版本不匹配',
      summary: { ...hardware.summary, gpu_count: 0 },
      gpus: [],
      alerts: [{
        level: 'warning',
        code: 'gpu_telemetry_unavailable',
        message: 'NVIDIA GPU 采集被阻塞：驱动与 NVML 库版本不匹配',
        pids: [],
      }],
    }
    ;(window.agentsDock.management.hardware as ReturnType<typeof vi.fn>).mockResolvedValue(blockedHardware)
    render(<MachineManagement scope={scope} onSwitch={vi.fn()} onClose={vi.fn()} />)
    expect(await screen.findByText('训练状态未知，仍可查看 CPU、内存和进程。')).toBeInTheDocument()
    expect(screen.getByText('NVIDIA GPU 采集被阻塞：驱动与 NVML 库版本不匹配')).toBeInTheDocument()
  })

  it('renders a selected caretaker evidence file and gives truthful missing-file guidance', async () => {
    const file: ManagementManagerFileContent = {
      version: 1,
      relative_path: '00-index.md',
      content: '# 管家索引\n\n当前阶段：试用复核\n',
      size_bytes: 35,
      modified_at: '2026-12-31T00:02:00Z',
      truncated: false,
      read_only: true
    }
    const managerFile = vi.fn().mockResolvedValue(file)
    Object.assign(window.agentsDock.management, {
      manager: vi.fn().mockResolvedValue({
        ...manager,
        manager: { ...inventory.manager, evidence_count: 1, history_count: 0, files: [{ relative_path: '00-index.md', size_bytes: 35, modified_at: file.modified_at }] }
      }),
      managerFile
    })
    render(<MachineManagement scope={scope} onSwitch={vi.fn()} onClose={vi.fn()} />)
    expect(await screen.findByText('00-index.md')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /00-index\.md/ }))
    await waitFor(() => expect(managerFile).toHaveBeenCalledWith(scope, '00-index.md'))
    expect(await screen.findByText(/管家索引/)).toBeInTheDocument()

    managerFile.mockRejectedValueOnce(new Error('HTTP 404 Not Found'))
    fireEvent.click(screen.getByRole('button', { name: /00-index\.md/ }))
    expect(await screen.findByText('当前服务端没有提供这份管家成果。')).toBeInTheDocument()
  })

  it('refreshes a scoped desk without scanning and jumps to exact listed evidence in the existing viewer', async () => {
    const docs = new Map([
      ['00-index.md', '# Test (`lab-gpu`) 机器大管家记忆索引\n管家  lab-agent'],
      ['01-current-state.md', '摘要：核对两个虚拟环境'],
      ['03-handoff.md', '下一步：复核版本\n证据：evidence/baseline.md'],
      ['evidence/baseline.md', 'evidence document fixture']
    ])
    const files = () => [...docs].map(([name, content]) => ({ path: '/lab/' + name, relative_path: name,
      size_bytes: Buffer.byteLength(content), modified_at: null }))
    const api = window.agentsDock.management
    vi.mocked(api.manager).mockImplementation(async () => ({
      ...manager, manager: { ...inventory.manager, configured: true, files: files() }
    }))
    const managerFile = vi.fn(async (_scope, name) => ({ ...files().find(f => f.relative_path === name),
      read_only: true, version: 1, truncated: false, content: docs.get(name) }))
    Object.assign(api, { managerFile })
    const view = render(panel())
    const desk = await screen.findByLabelText('管家工作台')
    expect(desk).toHaveTextContent('核对两个虚拟环境')
    expect(managerFile).toHaveBeenCalledTimes(3)
    fireEvent.click(screen.getByText('管家工作台'))
    fireEvent.click(screen.getByRole('button', { name: '证据 · baseline' }))
    expect(await screen.findByText('evidence document fixture')).toBeVisible()
    expect(managerFile).toHaveBeenLastCalledWith(scope, 'evidence/baseline.md')
    docs.set('evidence/baseline.md', 'changed after the summary was loaded')
    fireEvent.click(screen.getByRole('button', { name: '证据 · baseline' }))
    expect(await screen.findByText('原文与清单不一致，请刷新管家提交后再打开。')).toBeVisible()
    expect(screen.queryByText('changed after the summary was loaded')).toBeNull()
    docs.set('01-current-state.md', '摘要：比对已完成')
    fireEvent.click(screen.getByRole('button', { name: '刷新管家提交' }))
    await waitFor(() => expect(screen.getByLabelText('管家工作台')).toHaveTextContent('比对已完成'))
    expect(screen.queryByText('evidence document fixture')).toBeNull()
    expect(managerFile).toHaveBeenCalledTimes(8)
    expect(api.inventory).toHaveBeenCalledOnce()
    expect(api.hardware).toHaveBeenCalledOnce()
    expect(api.scan).not.toHaveBeenCalled()
    vi.mocked(api.manager).mockResolvedValueOnce(manager)
    view.rerender(panel(scopeB))
    expect(screen.queryByLabelText('管家工作台')).toBeNull()
    expect(await screen.findByText(/管家待接入，可先查看原始扫描/)).toBeVisible()
    expect(managerFile).toHaveBeenCalledTimes(8)
  })

  it('re-enables machine choices after a successful switch', async () => {
    const switchServer = vi.fn().mockResolvedValue(true)
    const profiles = [
      { id: 'profile-a', name: '3090', connectionState: 'online' },
      { id: 'profile-b', name: 'WSL2', connectionState: 'online' }
    ]
    ;(window.agentsDock.servers.list as ReturnType<typeof vi.fn>).mockResolvedValue(profiles)
    render(<MachineManagement scope={scope} onSwitch={switchServer} onClose={vi.fn()} />)
    expect(await screen.findByText('lab-gpu')).toBeInTheDocument()
    const target = screen.getByRole('button', { name: /WSL2/ })
    fireEvent.click(target)
    await waitFor(() => expect(switchServer).toHaveBeenCalledWith('profile-b'))
    await waitFor(() => expect(target).not.toBeDisabled())
    expect(screen.queryByText('正在切换机器并重新读取状态')).not.toBeInTheDocument()
  })
  it('keeps the inventory and flags unavailable telemetry when the manager times out', async () => {
    const api = window.agentsDock.management
    vi.mocked(api.manager).mockRejectedValue(new Error('timeout'))
    vi.mocked(api.inventory).mockResolvedValue({ ...inventory, scan: { ...inventory.scan, truncated: true } })
    vi.mocked(api.hardware).mockResolvedValue({ ...hardware, alerts: [], gpus: [], processes: [] })
    render(panel())
    expect(await screen.findByText(/管家读取失败。请求超时/)).toBeVisible()
    expect(screen.getByText(/结果不完整/)).toBeVisible()
    expect(screen.getByText(/训练状态未知/)).toBeVisible()
    expect(screen.getByTitle(inventory.projects[0].path)).toBeVisible()
  })

  it('keeps the independent hardware result on an inventory permission error', async () => {
    vi.mocked(window.agentsDock.management.inventory).mockRejectedValue(new Error('HTTP 403'))
    render(panel())
    expect(await screen.findByRole('alert')).toHaveTextContent('没有管理权限')
    expect(screen.getAllByText('86.0%')[0]).toBeVisible()
    expect(screen.queryByText('我的科研项目')).toBeNull()
  })

  it('discards late inventory, hardware and manager data across a profile switch', async () => {
    const slow = deferred<ManagementInventory>()
    const delayed = deferred<ManagementHardwareSnapshot>()
    const pending = deferred<ManagementManager>()
    const api = window.agentsDock.management
    vi.mocked(api.inventory).mockReturnValueOnce(slow.promise).mockResolvedValue({
      ...inventory, machine: { ...inventory.machine, hostname: 'machine-b' }, projects: []
    })
    vi.mocked(api.hardware).mockReturnValueOnce(delayed.promise).mockRejectedValue(new Error('404'))
    vi.mocked(api.manager).mockReturnValueOnce(pending.promise)
    const view = render(panel())
    view.rerender(panel(scopeB))
    expect(await screen.findByText('machine-b')).toBeVisible()
    await act(async () => {
      slow.resolve(inventory)
      delayed.resolve(hardware)
      pending.resolve({ ...manager, manager: { ...manager.manager, configured: true } })
    })
    expect(screen.queryByTitle(inventory.projects[0].path)).toBeNull()
    expect(screen.getByText(/当前服务端未提供硬件监控/)).toBeVisible()
    expect(screen.queryByText('86.0%')).toBeNull()
    expect(screen.getByText(/管家待接入，可先查看原始扫描/)).toBeVisible()
    expect(api.inventory).toHaveBeenLastCalledWith(scopeB)
  })

  it('copies an exact path and keeps stars local to the server even for identical paths', async () => {
    const { preferences, native, management } = window.agentsDock
    const path = inventory.projects[0].path
    const view = render(panel())
    fireEvent.click(await screen.findByRole('button', { name: '复制路径 ' + path }))
    expect(await screen.findByRole('status')).toHaveTextContent('已复制路径')
    expect(native.writeClipboard).toHaveBeenCalledWith(path)
    fireEvent.click(screen.getByRole('button', { name: '关注 ' + path }))
    expect(await screen.findByRole('button', { name: '取消关注 ' + path })).toBeEnabled()
    expect(preferences.setScoped).toHaveBeenCalledWith(scope, 'starwharf.followedPaths.v1', [path])
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'NO-MATCH' } })
    fireEvent.click(screen.getByRole('button', { name: '清空筛选' }))
    expect(management.inventory).toHaveBeenCalledOnce()
    expect(management.scan).not.toHaveBeenCalled()
    view.rerender(panel(scopeB))
    await waitFor(() => expect(screen.getByRole('button', { name: '关注 ' + path })).toBeEnabled())
    expect(preferences.getScoped).toHaveBeenLastCalledWith(scopeB, 'starwharf.followedPaths.v1', [])
    expect(screen.queryByText(/已复制路径/)).toBeNull()
    vi.mocked(preferences.getScoped).mockResolvedValueOnce([path])
    view.rerender(panel())
    fireEvent.click(await screen.findByRole('button', { name: '取消关注 ' + path }))
    await waitFor(() => expect(preferences.setScoped).toHaveBeenLastCalledWith(scope, 'starwharf.followedPaths.v1', []))
  })

  it('keeps a typed search on scan results when a caretaker revision arrives late', async () => {
    const pending = deferred<ManagementManager>()
    const path = 'evidence/phase-3-reconciliation-v2.json'
    const content = JSON.stringify({
      schema_version: 'starwharf.reconciliation.v2', revision: 'phase-3-v2', host: inventory.machine.hostname,
      task_id: 'trial', caretaker_id: 'agent', evidence_collected_at: inventory.generated_at,
      snapshot_scope: { items_checked: 2 }, summary: {
        total_items: 2, classified_non_pending_count: 2, pending_confirmation_count: 0,
        major_candidate_topics_count: 1, major_candidate_topics: ['T1'], primary_category_counts: { source: 2 },
        role_counts: { repo: 2 }, evidence_level_counts: { inferred: 2 }
      },
      items: ['alpha', 'beta'].map(id => ({
        id, path: '/work/' + id + '/src/demo', primary_category: 'source', candidate_topic: 'T1',
        shared_references: [], role: 'repo', evidence_level: 'inferred', evidence_sources: ['Git'],
        pending_confirmation: false, pending_reason: null, unknowns: [], deletable: false,
        git: { branch: 'main', dirty: null }
      }))
    })
    vi.mocked(window.agentsDock.management.manager).mockReturnValueOnce(pending.promise)
    const file = { path, relative_path: path, size_bytes: content.length, modified_at: null }
    const managerFile = vi.fn().mockResolvedValue({ ...file, version: 1, read_only: true, truncated: false, content })
    Object.assign(window.agentsDock.management, { managerFile })
    render(panel())
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'demo' } })
    await act(async () => pending.resolve({ ...manager, manager: { ...manager.manager, configured: true, files: [file] } }))
    const topics = await screen.findByRole('button', { name: '候选课题 1' })
    expect(topics).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('searchbox')).toHaveValue('demo')
    expect(screen.getByTitle(inventory.projects[0].path)).toBeVisible()
    fireEvent.click(topics)
    expect(screen.getByText(/alpha\/src\/demo · beta\/src\/demo/)).toBeVisible()
    expect(managerFile).toHaveBeenCalledOnce()
  })
})
