import { CaretakerLink, useCaretakerReview } from './CaretakerChat'
import { Activity, AlertTriangle, Cpu, Gauge, HardDrive, RefreshCw, ShieldCheck, Thermometer, X, Zap } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ManagementHardwareProcess, ManagementInventory, ManagementManager, ManagementManagerFile, ManagementManagerFileContent, PublicServerProfile, WorkspaceProfileScope } from '@shared/types'
import { ActivitySummary, ProcessActivity, hardwareActivity, recordHardware, type HardwareHistory } from './HardwareActivity'
import { MaintenancePanel, useMaintenance } from './MaintenanceReport'
import { latestMaintenance } from './caretaker-maintenance'
import { CaretakerReview } from './CaretakerReview'
import { CaretakerDesk } from './CaretakerDesk'
import { checkedReview, LocalReviewDetails, type CheckedReview } from './LocalReview'
import { ResearchProjects } from './ResearchProjects'
import { recommendMachine, type MachineSummary, type TaskWorkload } from '@shared/machine-recommendation'

interface MachineManagementProps {
  scope: WorkspaceProfileScope
  onClose: () => void
  onSwitch: (id: string) => Promise<boolean>
}

const denied = '当前服务端没有管理权限。'
const unsupported = '当前服务端版本不支持管理功能，请先升级服务端。'

function managementErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/\b401\b|\b403\b|unauthori[sz]ed|forbidden/i.test(message)) return denied
  if (/\b404\b|\b405\b|not found|invalid.*route|management.*support/i.test(message)) return unsupported
  return /timeout|timed out|超时/i.test(message) ? '请求超时，请检查网络后重试。' : '管理数据读取失败，请检查连接后重试。'
}

function formatDate(value: string | null | undefined): string {
  if (!value) return '未知'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function valueOrUnknown(value: string | null | undefined): string {
  return value && value.trim() ? value : '未检测到'
}

function formatBytes(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '未知'
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GiB`
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(0)} MiB`
  return `${Math.round(value / 1024)} KiB`
}

function formatPercent(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? '—' : `${value.toFixed(1)}%`
}

function formatNumber(value: number | null | undefined, suffix = ''): string {
  return value === null || value === undefined || !Number.isFinite(value) ? '—' : `${value.toFixed(1)}${suffix}`
}

function statusLabel(status: string): string {
  return ({
    training: '训练候选', active: '活跃', idle: '低利用率', blocked: '阻塞', dead: '疑似死进程',
    stopped: '已停止', free: '当前低占用', unknown: '未知'
  } as Record<string, string>)[status] ?? status
}

function processSortScore(process: ManagementHardwareProcess): number {
  return (process.gpu_memory_mib ?? 0) * 1000 + (process.cpu_percent ?? 0)
}

export function MachineManagement({ scope, onClose, onSwitch }: MachineManagementProps) {
  return <MachinePanel key={JSON.stringify(scope)} scope={scope} onClose={onClose} onSwitch={onSwitch} />
}
function MachinePanel({ scope: initialScope, onClose, onSwitch }: MachineManagementProps) {
  const scope = useRef(initialScope).current
  const [managerError, setManagerError] = useState('')
  const [managerLoading, setManagerLoading] = useState(true)
  const managerSequence = useRef(0)
  const [cpuSort, setCpuSort] = useState(false)
  const [processFilter, setProcessFilter] = useState<'all' | 'device' | 'changed' | 'problem'>('all')
  const [workload, setWorkload] = useState<TaskWorkload>('cuda_training')
  const loadManager = async () => {
    const sequence = ++managerSequence.current
    setManagerLoading(true)
    try {
      const next = await window.agentsDock.management.manager(scope)
      if (sequence !== managerSequence.current) return
      setManager(next)
      setManagerError('')
      managerFileRequestSequence.current++
      setManagerFile(null)
      setManagerFileLoading(false)
      setManagerFileError(null)
    } catch (err) {
      if (sequence === managerSequence.current) setManagerError(managementErrorMessage(err))
    } finally {
      if (sequence === managerSequence.current) setManagerLoading(false)
    }
  }
  const [inventory, setInventory] = useState<ManagementInventory | null>(null)
  const [manager, setManager] = useState<ManagementManager | null>(null)
  const [managerFile, setManagerFile] = useState<ManagementManagerFileContent | null>(null)
  const [managerFileLoading, setManagerFileLoading] = useState(false)
  const [managerFileError, setManagerFileError] = useState<string | null>(null)
  const evidenceCard = useRef<HTMLDetailsElement>(null)
  const [hardwareHistory, setHardwareHistory] = useState<HardwareHistory | null>(null)
  const hardware = hardwareHistory?.current
  const activity = useMemo(() => hardwareActivity(hardwareHistory), [hardwareHistory])
  const [loading, setLoading] = useState(true)
  const [scanning, setScanning] = useState(false)
  const [hardwareLoading, setHardwareLoading] = useState(true)
  const [hardwareError, setHardwareError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [profiles, setProfiles] = useState<PublicServerProfile[]>([])
  const [switchingProfileId, setSwitchingProfileId] = useState<string | null>(null)
  const requestSequence = useRef(0)
  const hardwareRequestSequence = useRef(0)
  const managerFileRequestSequence = useRef(0)
  const [requestError, setRequestError] = useState('')
  const [switchError, setSwitchError] = useState('')
  const [waking, setWaking] = useState(false)
  const [wakeNotice, setWakeNotice] = useState<string>('')

  const load = async (scan: boolean, extended = false) => {
    const sequence = ++requestSequence.current
    setError(null)
    if (scan) setScanning(true)
    else setLoading(true)
    try {
      const nextInventory = extended
        ? await window.agentsDock.management.scan(scope, 6, 500)
        : scan ? await window.agentsDock.management.scan(scope) : await window.agentsDock.management.inventory(scope)
      if (sequence !== requestSequence.current) return
      setInventory(nextInventory)
    } catch (nextError) {
      if (sequence !== requestSequence.current) return
      setError(managementErrorMessage(nextError))
    } finally {
      if (sequence === requestSequence.current) {
        setLoading(false)
        setScanning(false)
      }
    }
  }

  const loadHardware = async () => {
    const sequence = ++hardwareRequestSequence.current
    setHardwareLoading(true)
    setHardwareError(null)
    const hardwareRequest = window.agentsDock.management.hardware
    if (typeof hardwareRequest !== 'function') {
      setHardwareError('当前客户端尚未包含硬件监控，请重启或升级Master Of Project客户端。')
      setHardwareLoading(false)
      return
    }
    try {
      const nextHardware = await hardwareRequest(scope)
      if (sequence !== hardwareRequestSequence.current) return
      setHardwareHistory(previous => recordHardware(previous, nextHardware))
    } catch (nextError) {
      if (sequence !== hardwareRequestSequence.current) return
      if (managementErrorMessage(nextError) === denied) setHardwareHistory(null)
      const message = nextError instanceof Error ? nextError.message : String(nextError)
      setHardwareError(/\b404\b|not found|management.*support/i.test(message)
        ? '当前服务端未提供硬件监控，请先升级服务端。'
        : managementErrorMessage(nextError))
    } finally {
      if (sequence === hardwareRequestSequence.current) setHardwareLoading(false)
    }
  }

  const loadProfiles = async () => {
    try {
      setProfiles(await window.agentsDock.servers.list())
    } catch {
      // The active machine remains usable if profile metadata is temporarily unavailable.
    }
  }

  const openManagerFile = async (file: ManagementManagerFile) => {
    const sequence = ++managerFileRequestSequence.current
    setManagerFileLoading(true)
    setManagerFileError(null)
    try {
      const nextFile = await window.agentsDock.management.managerFile(scope, file.relative_path)
      if (sequence !== managerFileRequestSequence.current) return
      if (nextFile.relative_path !== file.relative_path || nextFile.version !== 1 || nextFile.read_only !== true) {
        setManagerFileError('文件来源不匹配，请刷新管家提交。')
        return
      }
      if (nextFile.modified_at !== file.modified_at || nextFile.size_bytes !== file.size_bytes) {
        setManagerFile(null)
        setManagerFileError('原文与清单不一致，请刷新管家提交后再打开。')
        return
      }
      setManagerFile(nextFile)
    } catch (nextError) {
      if (sequence !== managerFileRequestSequence.current) return
      const message = nextError instanceof Error ? nextError.message : String(nextError)
      setManagerFileError(/\b404\b|not found/i.test(message) ? '当前服务端没有提供这份管家成果。' : managementErrorMessage(nextError))
    } finally {
      if (sequence === managerFileRequestSequence.current) setManagerFileLoading(false)
    }
  }

  const switchMachine = async (profileId: string) => {
    if (profileId === scope.profileId || switchingProfileId) return
    setSwitchingProfileId(profileId)
    setSwitchError('')
    try {
      if (!await onSwitch(profileId)) setSwitchError('未能切换机器，请检查连接后再次选择。')
    } catch {
      setSwitchError('切换失败，请检查未保存的草稿和连接后再次选择。')
    } finally {
      setSwitchingProfileId(null)
    }
  }

  const showDeskFile = (file: ManagementManagerFile) => {
    const card = evidenceCard.current
    if (!card || !managerFiles.includes(file)) return
    card.open = true
    card.querySelector('summary')?.focus({ preventScroll: true })
    card.scrollIntoView?.({ block: 'start' })
    void openManagerFile(file)
  }

  useEffect(() => {
    void load(false)
    void loadManager()
    void loadHardware()
    void loadProfiles()
    return () => {
      managerSequence.current += 1
      requestSequence.current += 1
      hardwareRequestSequence.current += 1
      managerFileRequestSequence.current += 1
    }
    // The parent remounts this panel for every new profile, identity or generation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const currentManager = manager?.manager ?? inventory?.manager ?? null
  const [local, setLocal] = useState<CheckedReview | null>(null)
  const publishReview = useCaretakerReview()
  const [reviewHost, setReviewHost] = useState<string>()
  const [reviewError, setReviewError] = useState('')
  const [reportOpen, setReportOpen] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [reviewBusy, setReviewBusy] = useState(false)
  const reviewSeq = useRef(0)
  const host = inventory?.machine.hostname
  // A local read is independent of the network. Never treat it as a fresh
  // inventory or mix a cached host with the current remote response.
  const [archive, setArchive] = useState<CheckedReview | null>(null)
  const [archiveError, setArchiveError] = useState(false)
  const canUseArchive = !inventory && ![error, managerError, hardwareError].includes(denied) && error !== unsupported
  const archived = canUseArchive && archive?.index ? archive : null
  useEffect(() => {
    const read = window.agentsDock.management.reviewArchive
    if (!canUseArchive || !scope.serverIdentity || !read) {
      setArchive(null)
      setArchiveError(false)
      return
    }
    let live = true
    const loadArchive = async () => {
      try {
        const value = await read(scope)
        if (!live) return
        if (!value?.active || value.pending || value.head || value.canWithdraw || value.target) return
        const snapshot = checkedReview(value, value.host)
        if (snapshot.index?.preview.effective) setArchive(snapshot)
      } catch {
        if (live) setArchiveError(true)
      }
    }
    // Fast live responses should not launch an extra local review process.
    const delay = window.setTimeout(() => { void loadArchive() }, 1200)
    return () => { live = false; window.clearTimeout(delay) }
  }, [scope, canUseArchive])
  const checking = !!host && !!window.agentsDock.management.review && reviewHost !== host
  const checked = !checking && local?.review.host === host ? local : null
  const review = checked?.review
  const approved = review?.active && review.decisions.some(d => d.revision === review.active &&
    d.version === review.snapshot?.version && d.action === 'approve' && d.reason.startsWith('主线程批准转正'))
  const readReview = async (undoHead?: string) => {
    if (!host || !window.agentsDock.management.review) return
    const id = ++reviewSeq.current
    setReviewBusy(true)
    try {
      const r = undoHead ? await window.agentsDock.management.undoReview!(scope, undoHead)
        : await window.agentsDock.management.review(scope)
      if (id !== reviewSeq.current) return
      setLocal(r ? checkedReview(r, host) : null)
      publishReview?.(scope, r)
      setReviewError('')
    } catch {
      if (id !== reviewSeq.current) return
      setLocal(null)
      publishReview?.(scope, null)
      setReviewError('本机台账未能核实，已暂停显示生效结果。请刷新管家提交。')
    } finally {
      if (id === reviewSeq.current) {
        setReviewHost(host)
        setReviewBusy(false)
      }
    }
  }
  useEffect(() => {
    void readReview()
    return () => { reviewSeq.current++ }
    // Never use a remote receipt to invalidate an independent local decision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, host])
  const managerFiles = useMemo(() => {
    const files = currentManager?.files ?? []
    const preferred = ['00-index.md', '01-current-state.md', '02-active-plan.md', '03-handoff.md']
    return [...files]
      .filter(file => /\.(md|json|tsv|txt|yaml|yml)$/i.test(file.relative_path))
      .sort((left, right) => {
        const leftIndex = preferred.indexOf(left.relative_path)
        const rightIndex = preferred.indexOf(right.relative_path)
        if (leftIndex >= 0 || rightIndex >= 0) return (leftIndex < 0 ? 99 : leftIndex) - (rightIndex < 0 ? 99 : rightIndex)
        return (right.modified_at ?? '').localeCompare(left.modified_at ?? '')
      })

  }, [currentManager?.files])
  const report = approved && checked?.index && !managerError ? latestMaintenance(managerFiles) : null
  const maintenance = useMaintenance(scope, managerFiles,
    report && checked?.index && !reviewBusy && !managerLoading && !reviewError
      && ![error, hardwareError].includes(denied) ? checked.review : undefined)
  const walk = inventory?.scan.necessary_walk
  const necessaryFiles = inventory?.environment.necessary_files ?? []
  const visibleProcesses = [...(hardware?.processes ?? [])]
    .sort((left, right) => cpuSort ? (right.cpu_percent ?? 0) - (left.cpu_percent ?? 0)
      : Number(!!activity?.rows.get(right.pid)?.device) - Number(!!activity?.rows.get(left.pid)?.device)
        || processSortScore(right) - processSortScore(left))
  const processGroups = {
    all: visibleProcesses,
    device: visibleProcesses.filter(p => p.gpu_index != null || activity?.rows.get(p.pid)?.device),
    changed: visibleProcesses.filter(p => activity?.rows.get(p.pid)?.change?.increased),
    problem: visibleProcesses.filter(p => ['dead', 'blocked', 'stopped'].includes(p.status))
  }
  const filters = [
    ['all', '全部'], ['device', 'GPU 占用'], ['changed', '计数增长'], ['problem', '需关注']
  ] as const
  const processCount = (rows: ManagementHardwareProcess[]) => new Set(rows.map(p => p.pid)).size
  const gpu = hardware?.gpus[0]
  const gpuAlert = !gpu && hardware?.alerts.find(a => a.code === 'gpu_telemetry_unavailable')
  const otherAlerts = hardware?.alerts.filter(a => !gpuAlert || a.code !== 'gpu_telemetry_unavailable') ?? []
  const mismatch = /driver\/library version mismatch/i.test(inventory?.environment.gpu ?? '')
  const isWSL = /microsoft|wsl/i.test(inventory?.machine.os ?? '')

  const retryUnavailable = () => {
    void load(false)
    if (managerError && !managerLoading) void loadManager()
    if (hardwareError && !hardwareLoading) void loadHardware()
    void loadProfiles()
  }
  return (
    <section className="management-workspace" aria-busy={loading || scanning}>
      <header className="management-header">
        <div className="management-title">
          <Gauge size={19} />
          <div><strong>机器管理</strong><span>Master Of Project · 只读</span></div>
        </div>
        <div className="management-header-actions">
          <button type="button" title="默认扫描 · 深度 4，最多 200 条" className="quiet-button" disabled={loading || scanning} onClick={() => void load(true)}>
            <RefreshCw size={14} className={scanning ? 'spin' : undefined} />{scanning ? '扫描中' : '重新扫描'}
          </button>
          <button type="button" className="icon-button" aria-label="关闭机器管理" title="关闭" onClick={onClose}><X size={17} /></button>
        </div>
      </header>

      <div className="management-scroll">
        <section className="management-machine-bar" aria-label="选择管理机器">
          <div className="management-machine-bar-title"><strong>{inventory?.machine.hostname ?? archived?.review.host ?? '当前机器'}</strong>
            {!inventory ? <span>{archived ? '本机档案 · 只读' : loading ? '正在连接' : '实时状态未知'}</span> :
            <span>{isWSL ? 'WSL2 子系统' : inventory?.machine.os.split('-')[0]} {inventory?.machine.arch} · 管家{checking ? '核对中' : reviewError ? '待核实' : approved ? '已转正 · 只读维护' : review?.active ? ' · 索引已生效' : currentManager?.configured ? '试用中' : currentManager ? '待接入' : '状态未知'}</span>}</div>
          <div className="management-machine-tabs">
            {(profiles.length > 0 ? profiles : [{ id: scope.profileId, name: inventory?.machine.server_name || '当前机器', connectionState: inventory ? 'online' : 'connecting' } as PublicServerProfile]).map(profile => <button
              key={profile.id}
              type="button"
              className={`management-machine-tab ${profile.id === scope.profileId ? 'active' : ''}`}
              disabled={Boolean(switchingProfileId)}
              onClick={() => void switchMachine(profile.id)}
              aria-pressed={profile.id === scope.profileId}
            ><span className={`management-machine-dot ${profile.connectionState}`} /><span>{profile.name}</span><small>{profile.id === scope.profileId ? '当前' : ({ online: '在线', degraded: '受限', connecting: '连接中', retrying: '重连中', offline: '离线', cached: '缓存' })[profile.connectionState]}</small></button>)}
            {(() => {
              const activeP = profiles.find(p => p.id === scope.profileId)
              if (!activeP?.wakeSshHost || !activeP?.wakeWslDistro || !window.agentsDock.servers.wake) return null
              return (
                <button
                  type="button"
                  className="primary-button"
                  disabled={waking}
                  onClick={() => {
                    setWaking(true); setWakeNotice('')
                    void window.agentsDock.servers.wake!(scope.profileId).then(res => {
                      setWakeNotice(res.message)
                      if (res.ok) { void load(false); void loadHardware(); void loadManager() }
                    }).catch(() => setWakeNotice('唤醒失败，请检查 SSH 连接。'))
                      .finally(() => setWaking(false))
                  }}
                >
                  <Zap size={14} />{waking ? '唤醒中…' : '复活 WSL2'}
                </button>
              )
            })()}
          </div>
          {switchingProfileId && <div className="management-machine-switching"><RefreshCw size={14} className="spin" />正在切换机器并重新读取状态…</div>}
        </section>
        {wakeNotice && <div role="status" className="management-hardware-notice">{wakeNotice}</div>}
        {switchError && <div role="alert" className="management-hardware-notice">{switchError}</div>}
        {(() => {
          const primaryGpu = hardware?.gpus?.[0]
          const gpuName = primaryGpu?.name ?? ''
          const gpuVendor: MachineSummary['gpuVendor'] = /nvidia|rtx|geforce|cuda/i.test(gpuName)
            ? 'nvidia'
            : /amd|radeon|rx\s*\d|rocm/i.test(gpuName)
              ? 'amd'
              : 'unknown'
          const gpuBlocked = Boolean(hardware?.alerts?.some(a => a.code === 'gpu_telemetry_unavailable'))
          const candidates: MachineSummary[] = (profiles.length > 0 ? profiles : [{ id: scope.profileId, name: inventory?.machine.hostname ?? '当前机器' } as PublicServerProfile]).map(p => {
            if (p.id === scope.profileId) {
              return {
                id: p.id,
                name: p.name || inventory?.machine.hostname || '当前机器',
                gpuVendor,
                vramGib: primaryGpu?.memory_total_mib ? Math.round(primaryGpu.memory_total_mib / 1024) : null,
                gpuTelemetryHealthy: Boolean(primaryGpu && !gpuBlocked),
                gpuUtilizationPct: primaryGpu?.utilization_percent ?? null,
                diskFreeGib: null
              }
            }
            const looks3090 = /3090|hp/i.test(p.name)
            const looksAmd = /9060|amd|wsl|rx/i.test(p.name)
            return {
              id: p.id,
              name: p.name,
              gpuVendor: looks3090 ? 'nvidia' : looksAmd ? 'amd' : 'unknown',
              vramGib: looks3090 ? 24 : looksAmd ? 16 : null,
              gpuTelemetryHealthy: p.connectionState === 'online' && (looks3090 || looksAmd),
              gpuUtilizationPct: null,
              diskFreeGib: looksAmd ? 900 : looks3090 ? 250 : null
            }
          })
          const rec = recommendMachine(candidates, workload)
          return (
            <section className="management-card" aria-label="跨机任务建议" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, padding: '10px 14px' }}>
              <div style={{ minWidth: 200 }}>
                <strong>{rec.headlineZh}</strong>
                <div style={{ fontSize: 12, opacity: 0.78 }}>{rec.reasonZh}</div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                {([['cuda_training', 'CUDA 训练'], ['simulation', '仿真'], ['light_dev', '日常/归档']] as const).map(([key, label]) => (
                  <button key={key} type="button" className={workload === key ? 'primary-button' : 'quiet-button'} onClick={() => setWorkload(key)}>{label}</button>
                ))}
              </div>
            </section>
          )
        })()}
        {error && <div className="management-error" role="alert"><AlertTriangle size={16} /><span>{error}{inventory && " 正在显示上次成功的扫描结果。"}</span>{(() => {
          const activeP = profiles.find(p => p.id === scope.profileId)
          if (!activeP?.wakeSshHost || !activeP?.wakeWslDistro || !window.agentsDock.servers.wake) return null
          return <button type="button" className="primary-button" disabled={waking} onClick={() => {
            setWaking(true); setWakeNotice('')
            void window.agentsDock.servers.wake!(scope.profileId).then(res => {
              setWakeNotice(res.message)
              if (res.ok) { void load(false); void loadHardware(); void loadManager() }
            }).catch(() => setWakeNotice('唤醒失败，请检查 SSH 连接。'))
              .finally(() => setWaking(false))
          }}>{waking ? '唤醒中…' : '复活 WSL2'}</button>
        })()}<button type="button" className="quiet-button" onClick={retryUnavailable}>重试</button></div>}
        {loading && !inventory && !archived && <div className="management-loading"><RefreshCw size={18} className="spin" />正在读取机器清单…</div>}
        {archived?.index && <>
          <div className="sw-review-line sw-archive">
            <span role="status"><strong>本机已批准快照</strong>　采样于 {formatDate(archived.index.preview.sampled)}　{loading ? '正在获取实时清单…' : '目录与改动为历史记录'}</span>
            <button className="quiet-button" aria-expanded={reviewOpen} onClick={() => setReviewOpen(!reviewOpen)}>复核记录</button>
          </div>
          {reviewOpen && <LocalReviewDetails review={archived.review} busy={false} />}
          <ResearchProjects inventory={null} scope={scope} files={[]} local={archived} />
        </>}
        {canUseArchive && archiveError && error && <div className="management-hardware-notice">无法核实本机档案。请检查当前服务器身份，联网后重试。</div>}
        <section className="management-card management-hardware-card">
          <div className="management-section-heading management-hardware-heading">
            <div><Activity size={17} /><div><strong>硬件监控</strong><span>{activity ? '手动采样 · 训练进度需查日志' : '单次采样 · 不能据此判断训练中断'}</span></div></div>
            <div className="management-hardware-actions">
              {hardware && <small>采样于 {formatDate(hardware.generated_at)}</small>}
              <button type="button" className="quiet-button" disabled={hardwareLoading} onClick={() => void loadHardware()}>
                <RefreshCw size={14} className={hardwareLoading ? 'spin' : undefined} />{hardwareLoading ? '读取中' : '刷新状态'}
              </button>
            </div>
          </div>
          {hardwareError && <div className="management-hardware-notice"><AlertTriangle size={15} /><span>{hardwareError}{hardware && " 当前为上次成功的采样。"}</span></div>}
          {hardwareLoading && !hardware && <div className="management-loading"><RefreshCw size={18} className="spin" />正在读取硬件和进程…</div>}
          {hardware && <>
            {otherAlerts.length > 0 && <div className="management-alert-list">{otherAlerts.slice(0, 6).map(alert => <div key={`${alert.code}:${alert.message}`} className={`management-alert ${alert.level}`}><AlertTriangle size={14} /><span>{alert.message}</span></div>)}</div>}
            <div className="management-hardware-summary sw-metrics">
              <div><span>GPU 利用率{hardware.gpus.length > 1 && ' · 首卡'}</span><strong>{formatPercent(gpu?.utilization_percent)}</strong></div>
              <div><span>显存 · MiB</span><strong>{gpu?.memory_used_mib != null && gpu.memory_total_mib != null ? gpu.memory_used_mib + ' / ' + gpu.memory_total_mib : '—'}</strong></div>
              <div><span>内存使用 · {formatPercent(hardware.memory.used_percent)}</span><strong>{formatBytes(hardware.memory.used_bytes)} / {formatBytes(hardware.memory.total_bytes)}</strong></div>
              <div><span>平均负载 · 1 分钟</span><strong>{formatNumber(hardware.cpu.load1)} · {hardware.cpu.logical_cores ?? '—'} 核</strong></div>
            </div>
            {!gpu && <div className="management-hardware-notice"><AlertTriangle size={14} /><span>{gpuAlert ? gpuAlert.message : mismatch ? '驱动与 NVML 库版本不匹配。' : 'NVIDIA GPU 遥测当前不可用。'}</span><span>训练状态未知，仍可查看 CPU、内存和进程。</span></div>}
            {activity ? <ActivitySummary activity={activity} /> :
              <small>{hardware.activity ? '进程采样信息不完整，无法比较。' : '服务端未提供进程计数，仅显示本次采样。'}</small>}
            <details className="sw-process"><summary>查看进程与显卡详情　·　{new Set(visibleProcesses.map(p => p.pid)).size} 个进程　·　疑似死进程 {hardware.summary.dead_process_count}　·　阻塞 {hardware.summary.blocked_process_count}</summary>
            {hardware.gpus.length > 0 && <div className="management-gpu-grid">{hardware.gpus.map(gpu => <article key={gpu.index} className={`management-gpu-card ${gpu.status}`}>
              <div className="management-gpu-heading"><div><Zap size={15} /><strong>GPU {gpu.index} · {gpu.name} · 驱动 {gpu.driver_version || "未知"}</strong></div><span className={`management-status-pill ${gpu.status}`}>{statusLabel(gpu.status)}</span></div>
              <div className="management-gpu-metrics"><span><Gauge size={13} />利用率 <b>{formatPercent(gpu.utilization_percent)}</b></span><span><HardDrive size={13} />显存 <b>{gpu.memory_used_mib === null || gpu.memory_total_mib === null ? '—' : `${gpu.memory_used_mib} / ${gpu.memory_total_mib} MiB`}</b></span><span><Thermometer size={13} />温度 <b>{formatNumber(gpu.temperature_c, '°C')}</b></span><span><Zap size={13} />功耗 <b>{gpu.power_draw_w === null ? '—' : formatNumber(gpu.power_draw_w, ' W')}</b></span></div>
              <div className="management-gpu-bar"><span style={{ width: `${Math.min(100, Math.max(0, gpu.memory_utilization_percent ?? (gpu.memory_used_mib && gpu.memory_total_mib ? gpu.memory_used_mib / gpu.memory_total_mib * 100 : 0)))}%` }} /></div>
              {gpu.processes.length > 0 && <div className="management-gpu-processes">{gpu.processes.map(process => <span key={`${gpu.index}:${process.pid}`} className={`management-process-chip ${process.status}`} title={process.reason ?? undefined}>{process.command} · PID {process.pid} · {statusLabel(process.status)}</span>)}</div>}
            </article>)}</div>}
            <div className="management-process-heading"><strong>进程概览</strong>
              <button type="button" className="quiet-button" onClick={() => setCpuSort(!cpuSort)}>
                {cpuSort ? activity?.devices.length ? '优先显示 GPU 设备占用' : '按显存排序' : '按 CPU 排序'}
              </button>
            </div>
            {activity && <small className="sw-activity-help">CPU 百分比是进程启动以来的平均值，ticks 为两次采样间的 CPU 时钟计数。磁盘读写未知时不计作零。计数不变也可能在等待。多卡进程按 PID 比较一次。</small>}
            <div role="group" aria-label="按进程状态筛选" className="sw-process-filters">
              {filters.map(([key, title]) => <button key={key} className="quiet-button"
                aria-pressed={processFilter === key} onClick={() => setProcessFilter(key)}>
                {title} {key === 'changed' && !activity?.interval ? '—' :
                  key === 'device' && !gpu && !activity?.devices.length ? '—' : processCount(processGroups[key])}
              </button>)}
            </div>
            {processGroups[processFilter].length === 0 ? <div className="management-empty" role="status">
              {!visibleProcesses.length ? '未读取到进程列表。'
                : processFilter === 'changed' && !activity?.interval ? '需要同一台机器的两次有效采样。'
                : processFilter === 'device' ? '本次采样未能确认进程占用 GPU。'
                : '本次返回的进程中没有匹配项。'}
            </div> :
              <div className="management-process-list">{processGroups[processFilter].map((process, index) => {
                const row = activity?.rows.get(process.pid)
                return <div key={[process.pid, process.gpu_index, index].join('-')}
                  className={'management-process-row ' + process.status} title={process.reason ?? undefined}>
                  <span className={'management-status-pill ' + process.status}>{statusLabel(process.status)}</span>
                  <code>{process.command}</code><span>PID {process.pid}</span>
                  <span>GPU{process.gpu_index != null ? ' ' + process.gpu_index : ''} {process.gpu_memory_mib === null ? '—' : process.gpu_memory_mib + ' MiB'}</span>
                  <span>CPU {formatPercent(process.cpu_percent)}</span><span>{process.elapsed}</span>
                  {row && <ProcessActivity row={row} />}
                </div>
              })}</div>}
            </details>
          </>}
        </section>


        <div className="sw-review-line">
          <span>{checking ? '正在核对本机审批…' : reviewError || (review ? (review.active ? '本机已生效 · ' + review.snapshot?.version + (review.pending ? ' · 新稿待审' : '')
            : review.pending ? '管家提交待审 · ' + review.snapshot?.version : '本机无生效版')
            : managerError && !currentManager ? '远端管家状态未知。' : currentManager?.configured ? '管家提交仅供预览，未核实本机审批。' : managerLoading ? '正在读取管家状态…' : '管家待接入，可先查看原始扫描。')}</span>
          {!checking && !reviewBusy && !reviewError && <CaretakerLink review={review} />}
          {report && <button className="quiet-button" aria-expanded={reportOpen} onClick={() => setReportOpen(!reportOpen)}>环境与整理</button>}
          {review && <button className="quiet-button" aria-expanded={reviewOpen} onClick={() => setReviewOpen(!reviewOpen)}>复核与撤销</button>}
          <button className="quiet-button" disabled={managerLoading || reviewBusy} onClick={() => { void loadManager(); void readReview() }}>刷新管家提交</button>
        </div>
        {managerError && <div className="management-hardware-notice">管家读取失败。{managerError}{currentManager?.configured && ' 显示上次提交。'}</div>}
        {host && manager?.manager.configured && manager.read_only && manager.version === 1 && !managerError && !managerLoading &&
          !checking && !reviewError && ![error, hardwareError].includes(denied) &&
          <CaretakerDesk scope={scope} host={host} caretaker={review?.caretaker} files={managerFiles} open={showDeskFile} />}
        {reportOpen && report && checked?.index && !reviewBusy && !managerLoading &&
          <MaintenancePanel result={maintenance} cards={checked.index.preview.cards} />}
        {review && reviewOpen && <LocalReviewDetails review={review} busy={reviewBusy} undo={() => {
          if (review.head && review.active) void readReview(review.head)
        }} />}
        {inventory && !checking && <ResearchProjects key={JSON.stringify([inventory.machine.hostname, review?.head, review?.active, !!reviewError])} inventory={inventory}
          files={managerFiles} scope={scope} local={checked} blocked={!!reviewError}
          assignment={maintenance && maintenance !== 'failed' ? maintenance.choice?.assignment : undefined} />}
        {inventory && <CaretakerReview scope={scope} host={inventory.machine.hostname} files={managerFiles} />}
        <details className="management-card management-manager-evidence-card" ref={evidenceCard}><summary>管家成果与交接 · {managerFiles.length} 份文件</summary><div className="management-section-heading"><div><ShieldCheck size={17} /><div><strong>管家阶段成果</strong><span>只读查看交接、阶段报告和复核证据</span></div></div><small>{currentManager?.evidence_count ?? 0} 份证据 · {currentManager?.history_count ?? 0} 份历史</small></div>
          {managerFiles.length === 0 ? <div className="management-empty">当前服务端没有可查看的管家成果文件。</div> : <div className="management-manager-evidence-layout"><div className="management-manager-file-list">{managerFiles.map(file => <button key={file.relative_path} type="button" className={`management-manager-file-button ${managerFile?.relative_path === file.relative_path ? 'active' : ''}`} onClick={() => void openManagerFile(file)}><strong>{file.relative_path}</strong><small>{formatBytes(file.size_bytes)} · {formatDate(file.modified_at)}</small></button>)}</div><div className="management-manager-file-preview" aria-live="polite">{managerFileLoading && <div className="management-loading"><RefreshCw size={16} className="spin" />正在读取成果…</div>}{managerFileError && <div className="management-hardware-notice"><AlertTriangle size={15} /><span>{managerFileError}</span></div>}{!managerFileLoading && !managerFileError && managerFile && <><div className="management-file-preview-heading"><strong>{managerFile.relative_path}</strong><small>{formatDate(managerFile.modified_at)}{managerFile.truncated ? ' · 已截断到 256 KiB' : ''}</small></div><pre>{managerFile.content}</pre></>}{!managerFileLoading && !managerFileError && !managerFile && <div className="management-empty">选择左侧文件查看阶段成果。</div>}</div></div>}
        </details>


        {inventory && <details className="management-card"><summary>系统环境与扫描范围</summary>
          <div className="sw-detail"><div><Cpu size={14} /> {inventory.machine.os} · AgentsServer {inventory.machine.agentdock_version}</div>
            <div>服务端环境　Python {valueOrUnknown(inventory.environment.python)} · Node {valueOrUnknown(inventory.environment.node)} · CUDA 工具链 {valueOrUnknown(inventory.environment.cuda)}</div>
            <div>仅反映服务进程可见的工具，项目解释器需单独核对。</div>
            <div>扫描根　{inventory.scan.roots.join('　')} · 深度 {inventory.scan.max_depth} · 上限 {inventory.scan.max_projects}</div>
            <div>{inventory.scan.excluded_directory_count} 项排除规则{inventory.scan.skips_hidden_and_linked_directories && ' · 跳过隐藏目录与目录链接'}</div>
            {Array.isArray(inventory.scan.excluded_directory_names) && <code>{inventory.scan.excluded_directory_names.join(' · ')}</code>}
            {walk ? <div>环境文件检查 · 访问目录 {walk.visited} 次 · 到达深度边界 {walk.depth_boundary_visits} 次 · 权限错误 {walk.permission_errors} 次 · 其他错误 {walk.other_errors} 次。重叠扫描根会重复计次。</div>
              : <div>当前服务未报告环境文件检查的深度边界和权限缺口。</div>}
            <div><button type="button" className="quiet-button" disabled={loading || scanning} onClick={() => void load(true, true)}>扩展扫描 · 深度 6，最多 500 条</button>　仅替换本次扫描结果，保留管家提交。</div>
          </div>
        <section className="management-card"><div className="management-section-heading"><div><ShieldCheck size={17} /><div><strong>环境控制文件</strong><span>只展示路径、大小和时间，不读取文件内容</span></div></div></div>
          {necessaryFiles.length === 0 ? <div className="management-empty">当前扫描范围未返回匹配文件，请核对拼写、深度与排除规则。</div> : <div className="management-file-list">{necessaryFiles.map(file => <div key={file.path} className="management-file-row"><code>{file.path}</code><span>{file.size_bytes.toLocaleString()} bytes · {formatDate(file.modified_at)}</span></div>)}</div>}
        </section>
        </details>}
      </div>
    </section>
  )
}
