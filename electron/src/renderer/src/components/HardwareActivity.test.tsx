import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ManagementHardwareSnapshot } from '@shared/types'
import { hardwareActivity, recordHardware } from './HardwareActivity'
import { MachineManagement } from './MachineManagement'

const boot = '0123456789abcdef'
const profile = { profileId: 'a', profileGeneration: 1, serverIdentity: 'lab' }
const panel = (scope = profile) => <MachineManagement scope={scope} onClose={vi.fn()} onSwitch={vi.fn()} />
const refresh = () => fireEvent.click(screen.getByRole('button', { name: '刷新状态' }))
function sample(t = 0): ManagementHardwareSnapshot {
  return {
    version: 1, generated_at: new Date(1700000000000 + t * 1000).toISOString(),
    read_only: true, sampling_ms: 50, available: true, reason: 'No NVML',
    cpu: { logical_cores: 8, load1: 1, load5: 0, load15: 0, load_percent: 12.5 },
    memory: { total_bytes: null, used_bytes: null, available_bytes: null, used_percent: null },
    gpus: [], alerts: [],
    summary: { training_process_count: 0, idle_gpu_process_count: 0, dead_process_count: 0, blocked_process_count: 0, gpu_count: 0 },
    activity: { source: 'procfs', examined: 4, inaccessible: 0, limited: false, device_pids: [24], boot_id: boot },
    processes: [{
      pid: 24, ppid: 1, user: '1000', command: 'python', state: 'S', elapsed: '12:10:59',
      cpu_percent: 8, memory_percent: null, gpu_index: null, gpu_memory_mib: null, gpu_utilization_percent: null,
      status: 'unknown',
      activity: { start_ticks: 10, cpu_ticks: 100 + 3 * t, read_bytes: 50 + t * 1024, write_bytes: 100 + t * 10, gpu_device: true }
    }]
  }
}

function compare(second: ManagementHardwareSnapshot, first = sample()) {
  return hardwareActivity(recordHardware(recordHardware(null, first), second))
}

describe('hardware samples', () => {
  it('deduplicates a process on several cards and rejects conflicting duplicate rows', () => {
    const first = sample(), second = sample(2)
    second.processes.push({ ...second.processes[0], gpu_index: 2 })
    first.processes.push({ ...first.processes[0], gpu_index: 2 })
    expect(compare(second, first)).toMatchObject({ compared: 1, increased: 1, deviceChanges: 1, devices: [24] })
    second.processes[1].activity = { ...second.processes[0].activity!, start_ticks: 33 }
    expect(compare(second, first)).toMatchObject({ compared: 0, devices: [] })
  })

  it('rejects PID reuse, missing counters and decreasing CPU time', () => {
    for (const change of [{ start_ticks: 99 }, { start_ticks: -1 }, { cpu_ticks: 2 }, { cpu_ticks: Number.MAX_SAFE_INTEGER + 1 }]) {
      const second = sample(2)
      Object.assign(second.processes[0].activity!, change)
      expect(compare(second)?.rows.get(24)?.change).toBeUndefined()
    }
    const second = sample(1)
    delete second.processes[0].activity
    expect(compare(second)?.rows.get(24)).toEqual({ device: null, reason: '计数未知' })
  })

  it('distinguishes zero I/O, unreadable counters and counter reversal', () => {
    const second = sample(2)
    Object.assign(second.processes[0].activity!, { cpu_ticks: 100, read_bytes: 50, write_bytes: 100 })
    expect(compare(second)?.rows.get(24)?.change).toEqual({ cpu: 0, read: 0, write: 0, increased: false, complete: true })
    Object.assign(second.processes[0].activity!, { read_bytes: null, write_bytes: 15, gpu_device: false })
    expect(compare(second)?.rows.get(24)).toMatchObject({ device: null, change: { cpu: 0, read: null, write: null, complete: false } })
  })

  it('never compares across boots, unavailable or malformed samples, duplicate time or clock regression', () => {
    const second = sample(2)
    second.activity!.boot_id = '123456789abcdef0'
    expect(compare(second)).toMatchObject({ restarted: true, compared: 0 })
    second.activity!.boot_id = ''
    expect(compare(second)).toBeNull()
    expect(compare({ ...sample(), generated_at: 'unknown' })).toBeNull()
    expect(compare({ ...sample(2), available: false })?.compared).toBe(0)
    expect(compare(sample(0))).toMatchObject({ stale: true, compared: 0 })
    expect(compare(sample(-2))).toMatchObject({ stale: true, compared: 0 })
    expect(compare({ ...sample(3), activity: undefined })).toBeNull()
  })
})

describe('manual hardware refresh', () => {
  const original = Object.getOwnPropertyDescriptor(window, 'agentsDock')
  afterEach(() => {
    cleanup()
    if (original) Object.defineProperty(window, 'agentsDock', original)
    else Reflect.deleteProperty(window, 'agentsDock')
  })
  function setup() {
    const api = {
      hardware: vi.fn(async () => sample()),
      inventory: vi.fn(async () => { throw Error('timeout') }),
      manager: vi.fn(async () => { throw Error('timeout') }),
      scan: vi.fn()
    }
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { management: api, servers: { list: async () => [] } } })
    return api
  }

  it('shows CPU and disk deltas with no NVML, without a rescan or automatic requests', async () => {
    const api = setup()
    const next = sample(2)
    next.activity!.limited = true
    next.activity!.inaccessible = 1
    api.hardware.mockResolvedValueOnce(sample()).mockResolvedValueOnce(next)
    render(panel())
    expect(await screen.findByText('再次刷新可比较进程活动')).toBeVisible()
    fireEvent.click(screen.getByText(/查看进程与显卡详情/))
    expect(screen.getByText('GPU 设备已打开')).toBeVisible()
    expect(screen.getByText(/训练状态未知/)).toBeVisible()
    expect(api.hardware).toHaveBeenCalledOnce()
    refresh()
    expect(await screen.findByText('CPU +6 ticks')).toBeVisible()
    expect(screen.getByText('读 +2.0 KiB')).toBeVisible()
    expect(screen.getByText('写 +20 B')).toBeVisible()
    expect(screen.getByText(/间隔 2.0 秒 · 1 个进程可比，1 个计数增长/)).toBeVisible()
    expect(screen.getByText(/采样已截断/)).toBeVisible()
    expect(screen.getByText(/1 个读取不全/)).toBeVisible()
    expect(document.body.textContent).not.toMatch(/训练成功|训练完成|训练停滞|正在训练|0123456789abcdef/)
    expect(api.hardware).toHaveBeenCalledTimes(2)
    expect(api.inventory).toHaveBeenCalledOnce()
    expect(api.scan).not.toHaveBeenCalled()
  })

  it('filters distinct PIDs locally and keeps the chosen filter during refresh', async () => {
    const api = setup()
    const pairs = [sample(), sample(3)]
    for (const s of pairs) {
      s.processes.push({ ...s.processes[0], pid: 33, status: 'dead', command: 'rsync',
        activity: { ...s.processes[0].activity!, gpu_device: false, cpu_ticks: 10, read_bytes: 0, write_bytes: 0 } })
    }
    api.hardware.mockResolvedValueOnce(pairs[0]).mockResolvedValueOnce(pairs[1])
    render(panel())
    fireEvent.click(await screen.findByText(/查看进程与显卡详情/))
    fireEvent.click(screen.getByRole('button', { name: '需关注 1' }))
    expect(screen.getByText('PID 33')).toBeVisible()
    expect(screen.queryByText('PID 24')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'GPU 占用 1' }))
    expect(screen.getByText('PID 24')).toBeVisible()
    expect(screen.queryByText('PID 33')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '计数增长 —' }))
    expect(screen.getByText(/需要同一台机器/)).toBeVisible()
    refresh()
    expect(await screen.findByText('PID 24')).toBeVisible()
    expect(screen.queryByText('PID 33')).toBeNull()
    expect(screen.getByRole('button', { name: '计数增长 1' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: '全部 2' }))
    expect(screen.getByText('PID 33')).toBeVisible()
    expect(api.hardware).toHaveBeenCalledTimes(2)
    expect(api.scan).not.toHaveBeenCalled()
  })

  it('does not turn unavailable counters into zero or old responses into live activity', async () => {
    const api = setup()
    const partial = sample(5)
    partial.processes[0].activity!.read_bytes = null
    partial.processes[0].activity!.gpu_device = null
    partial.activity!.device_pids = []
    api.hardware.mockResolvedValueOnce(sample()).mockResolvedValueOnce(partial)
      .mockResolvedValueOnce(sample(2)).mockResolvedValueOnce({ ...sample(9), activity: undefined })
    render(panel())
    await screen.findByText('再次刷新可比较进程活动')
    fireEvent.click(screen.getByText(/查看进程与显卡详情/))
    refresh()
    expect(await screen.findByText('读 未知')).toBeVisible()
    expect(screen.getByText('GPU 设备未知')).toBeVisible()
    expect(screen.getByText('CPU +15 ticks')).toBeVisible()
    refresh()
    expect(await screen.findByText(/采样时间未更新/)).toBeVisible()
    expect(screen.queryByText(/CPU \+/)).toBeNull()
    refresh()
    expect(await screen.findByText(/服务端未提供进程计数/)).toBeVisible()
    expect(screen.queryByText(/GPU 设备未知/)).toBeNull()
    expect(screen.getByText('PID 24')).toBeVisible()
  })

  it('uses the last successful sample after a transient error and clears it on access denial', async () => {
    const api = setup()
    api.hardware.mockResolvedValueOnce(sample()).mockRejectedValueOnce(Error('timeout'))
      .mockResolvedValueOnce(sample(7)).mockRejectedValueOnce(Error('HTTP 403'))
    render(panel())
    await screen.findByText('再次刷新可比较进程活动')
    refresh()
    expect(await screen.findByText(/当前为上次成功的采样/)).toBeVisible()
    refresh()
    expect(await screen.findByText(/间隔 7.0 秒/)).toBeVisible()
    refresh()
    expect(await screen.findByText(/当前服务端没有管理权限/)).toBeVisible()
    expect(screen.queryByText(/进程可比/)).toBeNull()
    expect(screen.queryByText(/PID 24/)).toBeNull()
  })

  it('clears the comparison and rejects old responses when a profile reconnects to the same boot', async () => {
    let finish!: (sample: ManagementHardwareSnapshot) => void
    const delayed = new Promise<ManagementHardwareSnapshot>(resolve => { finish = resolve })
    const api = setup()
    api.hardware.mockResolvedValueOnce(sample()).mockReturnValueOnce(delayed).mockResolvedValueOnce(sample(2))
    const view = render(panel())
    await screen.findByText('再次刷新可比较进程活动')
    refresh()
    await waitFor(() => expect(api.hardware).toHaveBeenCalledTimes(2))
    view.rerender(panel({ ...profile, profileGeneration: 2 }))
    await screen.findByText('再次刷新可比较进程活动')
    await act(async () => finish(sample(10)))
    expect(screen.queryByText(/进程可比/)).toBeNull()
    expect(api.hardware).toHaveBeenCalledTimes(3)
  })
})
