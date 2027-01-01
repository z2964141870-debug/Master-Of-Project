import { useEffect, useState } from 'react'
import type { ManagementManagerFile, WorkspaceProfileScope } from '@shared/types'
import { checkedText, revisionOrder } from './management-draft'
import { auditSummary, isParentTask, readReceipt, replySummary, requestSummary, taskSchema, type Task, type Receipt } from './caretaker-review'

type Props = { scope: WorkspaceProfileScope; host: string; files: ManagementManagerFile[] }
const auditPath = /^evidence\/(audit-\d+-v)(\d+)\/task\.json$/
const taskPath = /^evidence\/(trial-\d+-v)(\d+)\/task\.json$/
const time = (s: string) => new Date(s).toLocaleString()
const displayLabel = (s: string) => s.length > 32 ? s.slice(0, 14) + '…' + s.slice(-6) : s

function receiptStatus(r: Receipt) {
  if (r.rc !== 0 || /^(failed|error|failure|cancelled|canceled|timeout)$/i.test(r.status ?? '')) return '执行未成功'
  if (!r.size) return '未返回正文'
  return /^(success|ok|completed|done)$/i.test(r.status ?? '') ? '执行完成，审批见本机台账' : '执行状态未核验'
}

type DetailProps = Pick<Props, 'scope' | 'host'> & {
  path: string; receiptPath?: string; replyPath?: string; previous?: string; select: (path: string) => void
}

async function readFile(scope: WorkspaceProfileScope, name: string) {
  const file = await window.agentsDock.management.managerFile(scope, name)
  return JSON.parse(checkedText(file, name))
}

function RecordDetail({ scope, host, path, receiptPath, replyPath, previous, select }: DetailProps) {
  const [task, setTask] = useState<Task>()
  const [receipt, setReceipt] = useState<ReturnType<typeof readReceipt>>()
  const [error, setError] = useState('')
  const [linked, setLinked] = useState<boolean>()
  const [stats, setStats] = useState<string[]>()
  useEffect(() => {
    let live = true
    const read = (name: string) => readFile(scope, name)
    async function load() {
      const t = taskSchema.parse(await read(path))
      if (!live) return
      if (t.host !== host) throw new Error()
      setTask(t)
      if (previous) {
        void read(previous).then(value => isParentTask(value, t)).catch(() => false)
          .then(matches => { if (live) setLinked(matches) })
      }
      if (!receiptPath) return
      let r
      try {
        r = readReceipt(await read(receiptPath), t)
        if (!live) return
        setReceipt(r)
      } catch {
        if (live) setError('回执不完整、无法读取或与任务不符，执行状态未核验。')
        return
      }
      if (!replyPath || r.rc !== 0 || !r.size) return
      try {
        const value = await read(replyPath)
        if (live) setStats(replySummary(value, t, r))
      } catch {
        if (live) setStats(['回复不完整、格式不支持或与任务及回执不符，未展示统计。'])
      }
    }
    void load().catch(() => { if (live) setError('任务不完整、无法读取或机器不符，已拒绝载入。') })
    return () => { live = false }
  }, [scope, host, path, receiptPath, replyPath, previous])
  if (!task) return <div className="sw-detail">{error || '正在读取返工任务…'}</div>
  const scan = task.scope
  const requirements = requestSummary(task.request)
  return <div className="sw-detail">
    <div><strong>{displayLabel(task.task_id)}</strong>　{displayLabel(task.caretaker_id)} · {displayLabel(task.host)}</div>
    <div>下达于 {time(task.issued_at)}　前版 {displayLabel(task.parent)} → 目标 {displayLabel(task.revision)}</div>
    {linked && previous && <div className="sw-tools"><button type="button" onClick={() => select(previous)}>查看上轮任务</button></div>}
    {linked === false && <div>前版任务身份或版本不符，未关联上轮。</div>}
    <div>取样于 {time(task.source_time)}　共 {task.row_count} 条 · {scan.roots.length} 个扫描根 · 深度 {scan.max_depth} · 上限 {scan.max_projects} · 排除规则 {scan.excluded_directory_count} 项 · {scan.truncated ? '已截断' : '未报告截断'}</div>
    <strong>返工要求</strong>
    {requirements.length ? requirements.map((line, i) => <div key={i}>{line}</div>) : <div>未提取到编号要求，请核对任务原文。</div>}
    <div role="status">{error || (receipt ? '已收到回执 · ' + time(receipt.finished_at) + ' · ' + receiptStatus(receipt)
      : receiptPath ? '正在核对回执…' : '尚无回执，执行状态未核验。')}</div>
    {receipt && !receipt.completeIdentity && <small>旧回执未完整标注机器、管家、任务与版本。</small>}
    {stats && <><strong>管家回复统计 · 回执摘要</strong>{stats.map(line => <div key={line}>{line}</div>)}</>}
    <small>回执只记录执行情况，证据等级由管家标注。可在「管家成果与交接」查看同目录原文。</small>
  </div>
}

type AuditProps = Omit<DetailProps, 'previous' | 'select'> & { fixture?: string }
function AuditDetail({ scope, host, path, receiptPath, replyPath, fixture }: AuditProps) {
  const [data, setData] = useState<ReturnType<typeof auditSummary>>()
  const [error, setError] = useState('')
  const [replay, setReplay] = useState('')
  useEffect(() => {
    let live = true
    async function load() {
      if (!receiptPath || !replyPath) {
        setError('尚缺回执或回复，重扫结果待核对。')
        return
      }
      const [task, receipt, reply] = await Promise.all([path, receiptPath, replyPath].map(name => readFile(scope, name)))
      if (!live) return
      const record = auditSummary(path.split('/')[1], host, task, receipt, reply)
      setData(record)
      if (!fixture) return
      try {
        const value = await readFile(scope, fixture)
        if (live) setReplay(record.replay(value))
      } catch {
        if (live) setReplay('演练回执不完整或与任务不符，无法核实撤销结果。')
      }
    }
    void load().catch(() => { if (live) setError('重扫记录不完整或来源、时间、数量不符，未展示对账结果。') })
    return () => { live = false }
  }, [scope, host, path, receiptPath, replyPath, fixture])
  if (!data) return <div className="sw-detail" role="status">{error || '正在核对重扫回执…'}</div>
  const { task, receipt, audit, scan, stats } = data
  return <div className="sw-detail">
    <strong>管家重扫报告 · 回执摘要</strong>
    <div>{displayLabel(task.task_id)} · {displayLabel(task.caretaker_id)} · {displayLabel(task.host)}</div>
    <div>对比 {displayLabel(task.parent)} → {displayLabel(task.revision)} · 已收到回执 {time(receipt.finished_at)}</div>
    <div>取样 {time(scan.old_generated_at)} → {time(scan.new_generated_at)}</div>
    <div>按路径对账 {audit.previous_count} → {audit.current_count} 条 · 新增 {audit.added.length} · 减少 {audit.missing.length} · 变化 {audit.changed.length}</div>
    <div>本次重扫发现原有仓库中有未提交改动的共 {audit.dirty_old_row_ids.length} 个 · 管家{audit.need_reclassify ? '建议重新分类' : '未建议重新分类'} · 更正建议 {audit.corrections.length} 条</div>
    <small>变化只核对项目标记、分支与改动状态。减少表示本次未命中，是否删除尚未知。</small>
    <div>{scan.roots.length} 个扫描根 · 深度 {scan.max_depth} · 上限 {scan.max_projects} · 排除规则 {scan.excluded_directory_count} 项 · {scan.truncated ? '已截断，结果不完整' : '未报告截断'}</div>
    <div>环境文件命中 {audit.necessary_files.matches.length} 个 · 访问目录 {stats.visited} 次 · 到达深度边界 {stats.depth_boundary_visits} 次 · 权限错误 {stats.permission_errors} 次 · 其他错误 {stats.other_errors} 次</div>
    <strong>{replay || (fixture ? '正在核对演练回执…' : '尚无演练回执，撤销结果待核对。')}</strong>
    <small>合成样例仅供演练，不代表正式审批或真实索引生效。本页只核对关联回执。审批结论见本机台账。</small>
  </div>
}

function ReviewHistory({ scope, host, files, audit = false }: Props & { audit?: boolean }) {
  const [open, setOpen] = useState(false)
  const [choice, setChoice] = useState('')
  const pattern = audit ? auditPath : taskPath
  const paths = files.map(f => f.relative_path).filter(path => pattern.test(path)).sort(revisionOrder)
  if (!paths.length) return null
  const selected = paths.includes(choice) ? choice : paths[0]
  const [, trial, version] = pattern.exec(selected)!
  const previous = audit ? undefined : paths.find(path => path === 'evidence/' + trial + (Number(version) - 1) + '/task.json')
  const sibling = (name: string) => files.find(f => f.relative_path === selected.replace(/task\.json$/, name))?.relative_path
  const receiptPath = sibling('receipt.json')
  const replyPath = sibling('reply.json')
  const fixture = audit ? sibling('fixture-receipt.json') : undefined
  const versions = files.filter(f => [selected, receiptPath, replyPath, previous, fixture].includes(f.relative_path))
  const key = JSON.stringify([scope, host, versions.map(f => [f.relative_path, f.modified_at, f.size_bytes])])
  return <details className="management-card" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{audit ? '重扫对账' : '返工记录'} · {paths.length} 份任务</summary>
    {open && <div className="sw-diff">
      <label>{audit ? '对账目录' : '任务目录'}　<select value={selected} onChange={e => setChoice(e.target.value)}>
        {paths.map(path => <option key={path} value={path}>{path.split('/')[1]}</option>)}
      </select></label>
      <div className="sw-entry">
        {audit ? <AuditDetail key={key} scope={scope} host={host} path={selected} receiptPath={receiptPath}
          replyPath={replyPath} fixture={fixture} />
          : <RecordDetail key={key} scope={scope} host={host} path={selected} previous={previous}
            receiptPath={receiptPath} replyPath={replyPath} select={setChoice} />}
      </div>
    </div>}
  </details>
}

export function CaretakerReview(props: Props) {
  return <><ReviewHistory {...props} /><ReviewHistory {...props} audit /></>
}
