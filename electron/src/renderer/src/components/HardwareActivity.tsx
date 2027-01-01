import type { ManagementHardwareProcess, ManagementHardwareSnapshot } from '@shared/types'

type Sample = ManagementHardwareSnapshot
type Counters = NonNullable<ManagementHardwareProcess['activity']>
export type HardwareHistory = { current: Sample; previous?: Sample; stale?: boolean }
const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const validPid = (n: number) => count(n) && n > 0

function sampleActivity(sample?: Sample) {
  const a = sample?.activity
  if (!sample || sample.read_only !== true || !Number.isFinite(Date.parse(sample.generated_at)) ||
      !a || a.source !== 'procfs' || typeof a.boot_id !== 'string' || !/^[0-9a-f]{16}$/.test(a.boot_id) ||
      !count(a.examined) || !count(a.inaccessible) || a.inaccessible > a.examined || typeof a.limited !== 'boolean' ||
      !Array.isArray(a.device_pids) || !a.device_pids.every(validPid)) return
  return a
}

// The owning MachinePanel remounts on every profile, server identity or generation change.
// Hold just two successful responses in memory. Never compare across a restart or a stale response.
export function recordHardware(history: HardwareHistory | null, current: Sample): HardwareHistory {
  const previous = history?.current
  const before = sampleActivity(previous)
  const after = sampleActivity(current)
  if (previous && before && after && before.boot_id === after.boot_id &&
      Date.parse(current.generated_at) <= Date.parse(previous.generated_at)) {
    return { current: previous, stale: true }
  }
  return { current, previous: before && after ? previous : undefined }
}

function byPid(sample?: Sample) {
  const map = new Map<number, Counters | undefined>()
  for (const { pid, activity: a } of sample?.processes ?? []) {
    if (!validPid(pid)) continue
    const old = map.get(pid)
    // Multiple cards can report the same PID. Count it once and reject conflicting identities.
    if (!a || !count(a.start_ticks) || !count(a.cpu_ticks) ||
        (map.has(pid) && (!old || old.start_ticks !== a.start_ticks || old.cpu_ticks !== a.cpu_ticks ||
          old.read_bytes !== a.read_bytes || old.write_bytes !== a.write_bytes || old.gpu_device !== a.gpu_device))) {
      map.set(pid, undefined)
    } else map.set(pid, a)
  }
  return map
}

function difference(now: number | null, then: number | null) {
  return count(now) && count(then) && now >= then ? now - then : null
}

function delta(now: Counters, then: Counters) {
  const cpu = difference(now.cpu_ticks, then.cpu_ticks)
  const read = difference(now.read_bytes, then.read_bytes)
  const write = difference(now.write_bytes, then.write_bytes)
  const increased = [cpu, read, write].some(n => n !== null && n > 0)
  const complete = cpu !== null && read !== null && write !== null
  return { cpu, read, write, increased, complete }
}

type Row = { device: boolean | null; reason?: string; change?: ReturnType<typeof delta> }

export function hardwareActivity(history: HardwareHistory | null) {
  if (!history) return null
  const { current, previous, stale } = history
  const sample = sampleActivity(current)
  if (!sample) return null
  const before = sampleActivity(previous)
  const restarted = before && sample.boot_id !== before.boot_id
  const elapsed = before && previous?.available && current.available && !restarted
    ? Date.parse(current.generated_at) - Date.parse(previous.generated_at) : 0
  const interval = elapsed > 0 ? elapsed : null
  const then = byPid(previous)
  const reported = new Set(sample.device_pids)
  const rows = new Map<number, Row>()
  for (const [pid, now] of byPid(current)) {
    const old = then.get(pid)
    const device = now && typeof now.gpu_device === 'boolean' && now.gpu_device === reported.has(pid) ? now.gpu_device : null
    if (!now) rows.set(pid, { device, reason: '计数未知' })
    else if (!interval) rows.set(pid, { device })
    else if (!old) rows.set(pid, { device, reason: '上次无可比记录' })
    else if (now.start_ticks !== old.start_ticks) rows.set(pid, { device, reason: 'PID 已复用' })
    else if (now.cpu_ticks < old.cpu_ticks) rows.set(pid, { device, reason: 'CPU 计数回退' })
    else rows.set(pid, { device, change: delta(now, old) })
  }
  const compared = [...rows.values()].filter(r => r.change)
  const increased = compared.filter(r => r.change?.increased).length
  const incomplete = compared.filter(r => !r.change?.complete).length
  const devices = [...rows].filter(([, r]) => r.device).map(([pid]) => pid)
  const deviceChanges = devices.filter(pid => rows.get(pid)?.change?.increased).length
  const coverage = sample.limited || !!(interval && before?.limited)
  return { rows, devices, deviceChanges, examined: sample.examined, inaccessible: sample.inaccessible,
    previousInaccessible: interval ? before?.inaccessible : 0, coverage,
    interval, restarted, stale, compared: compared.length, increased, incomplete }
}

type Activity = NonNullable<ReturnType<typeof hardwareActivity>>

function intervalLabel(ms: number) {
  if (ms < 1000) return ms + ' 毫秒'
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' 秒'
  return (ms / 60000).toFixed(1) + ' 分钟'
}

export function ActivitySummary({ activity: a }: { activity: Activity }) {
  const prompt = a.stale ? '采样时间未更新，仍显示上次记录' : a.restarted ? '系统启动标识已变化，已重新取样'
    : !a.rows.size ? '本次没有可比较的进程' : '再次刷新可比较进程活动'
  return <div className="sw-activity" aria-live="polite">
    <div>
      <strong>{a.interval ? '间隔 ' + intervalLabel(a.interval) + ' · ' + a.compared + ' 个进程可比，' + a.increased + ' 个计数增长' : prompt}</strong>
      <span>{a.devices.length ? '打开 GPU 设备 · ' + a.devices.length + ' 个进程' : '本次未确认 GPU 设备占用'}
        {a.interval && a.devices.length > 0 && '，其中 ' + a.deviceChanges + ' 个观察到计数增长'}</span>
    </div>
    <small>检查本用户 {a.examined} 个进程
      {a.coverage && <em> · 采样已截断</em>}
      {a.inaccessible > 0 && <em> · {a.inaccessible} 个读取不全（权限、退出等）</em>}
      {!!a.previousInaccessible && <em> · 上次 {a.previousInaccessible} 个读取不全</em>}
      {a.incomplete > 0 && <em> · {a.incomplete} 个读写增量不完整</em>}
      {' · '}设备打开或计数变化无法说明训练成败。</small>
  </div>
}

function bytes(n: number | null) {
  if (n === null) return '未知'
  if (n < 1024) return '+' + n + ' B'
  const power = Math.min(4, Math.floor(Math.log2(n) / 10))
  return '+' + (n / 1024 ** power).toFixed(1) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][power]
}

export function ProcessActivity({ row }: { row: Row }) {
  const d = row.change
  return <div className="sw-process-activity">
    <span className={row.device ? 'sw-observed' : undefined}>{row.device === null ? 'GPU 设备未知' : row.device ? 'GPU 设备已打开' : '未见 GPU 设备'}</span>
    {row.reason && <span>{row.reason}</span>}
    {d && <>
      <span className={d.cpu ? 'sw-observed' : undefined}>CPU +{d.cpu} ticks</span>
      <span className={d.read ? 'sw-observed' : undefined}>读 {bytes(d.read)}</span>
      <span className={d.write ? 'sw-observed' : undefined}>写 {bytes(d.write)}</span>
    </>}
  </div>
}
