import { ChevronDown, NotebookText } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ManagementManagerFile, WorkspaceProfileScope } from '@shared/types'
import { deskDocuments, loadDesk, type DeskReport } from './caretaker-desk'

interface Props {
  scope: WorkspaceProfileScope
  host: string
  caretaker?: string
  files: ManagementManagerFile[]
  open: (file: ManagementManagerFile) => void
}

export function CaretakerDesk(props: Props) {
  if (!props.files.some(f => f.relative_path === deskDocuments[0])) return null
  const key = JSON.stringify([props.scope, props.host, props.caretaker])
  return <Report key={key} {...props} />
}

function evidenceLabel(file: ManagementManagerFile, files: ManagementManagerFile[]) {
  const path = file.relative_path.slice('evidence/'.length)
  const name = path.split('/').at(-1)!
  if (files.filter(f => f.relative_path.endsWith('/' + name)).length !== 1) return path
  if (name === 'receipt.json') return '任务回执'
  if (name === 'snapshot.json') return '隔离检查'
  if (name === 'dependencies.json') return '直接依赖'
  if (name === 'origin.json') return '安装来源核对'
  if (name === 'bases.json') return '路径核验'
  return name.replace(/\.(md|txt)$/i, '')
}

function Report({ scope, host, caretaker, files, open }: Props) {
  const [report, setReport] = useState<DeskReport | null>()
  useEffect(() => {
    let live = true
    setReport(undefined)
    void loadDesk(scope, host, caretaker, files).then(
      data => { if (live) setReport(data) },
      () => { if (live) setReport(null) }
    )
    return () => { live = false }
  }, [scope, host, caretaker, files])
  if (!report) return <div className="sw-desk-message" role="status">
    {report === null ? '管家工作台暂缺可核实的文档，请刷新管家提交。' : '正在读取管家交接…'}
  </div>
  const stamp = report.state.modified_at && new Date(report.state.modified_at)
  const plan = report.plan
  return <details className="sw-caretaker-desk" aria-label="管家工作台">
    <summary>
      <span className="sw-desk-title"><NotebookText size={15} aria-hidden="true" />管家工作台</span>
      <span className="sw-desk-lines">
        <span><b>现状</b>{report.summary ?? '现状未提供简短摘要，请查看原文。'}</span>
        <span><b>下一步</b>{report.next ?? '交接未列出下一步。'}</span>
      </span>
      <ChevronDown size={15} aria-hidden="true" />
    </summary>
    <div className="sw-detail sw-environment">
      <dl>
        <dt>文档来源</dt><dd>{report.identity}{report.revision && ' · ' + report.revision}
          {stamp && Number.isFinite(stamp.getTime()) && <> · 现状更新于 <time dateTime={stamp.toISOString()}>{stamp.toLocaleString()}</time></>}</dd>
        <dt>待核实</dt><dd>{report.unknown ?? '未单列，请核对现状原文。'}</dd>
        <dt>复核边界</dt><dd>{report.limit ?? '未单列，请核对交接原文。'}</dd>
      </dl>
      <div className="sw-tools">
        <button type="button" onClick={() => open(report.state)}>现状原文</button>
        {plan && <button type="button" onClick={() => open(plan)}>计划原文</button>}
        <button type="button" onClick={() => open(report.handoff)}>交接原文</button>
        {report.evidence.map(file => <button key={file.relative_path} type="button" title={file.relative_path} onClick={() => open(file)}>
          证据 · {evidenceLabel(file, report.evidence)}
        </button>)}
      </div>
      <small>以上为管家文档摘录。审批以本机复核台账为准，查看原文不会执行任务。</small>
    </div>
  </details>
}
