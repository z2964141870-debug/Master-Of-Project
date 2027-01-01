import { useEffect, useState } from 'react'
import type { LocalReview } from '@shared/management-review'
import type { ManagementManagerFile, WorkspaceProfileScope } from '@shared/types'
import { loadMaintenance, type Maintenance, type MaintenanceChoice } from './caretaker-maintenance'

type Props = {
  scope: WorkspaceProfileScope
  files: ManagementManagerFile[]
  approved: LocalReview
  cards: ReadonlyMap<string, { name: string }>
}

const time = (value: string) => <time dateTime={value}>{new Date(value).toLocaleString()}</time>

function VersionTable({ report }: { report: Maintenance }) {
  const columns = report.rows.flatMap(row => row.layouts.map(layout => ({ ...layout, path: row.path, id: row.id })))
  const plan = report.choice?.selection
  return <div className="sw-comparison" tabIndex={0} role="region" aria-label="虚拟环境目录对照">
    <table style={{ minWidth: (9 + columns.length * 11) + 'em' }}>
      <thead><tr><th scope="col">包名</th>{columns.map(c =>
        <th scope="col" key={c.id + c.python_layout}>
          <code>{c.path.split('/').slice(-2).join('/')}</code>
          <small>环境 #{c.id} · {c.python_layout}</small>
          {plan && <small className={plan.primary_row === c.id ? 'sw-version-diff' : undefined}>
            {plan.primary_row === c.id ? '主研发路线' : plan.retire_row === c.id ? '拟退出日常使用' : '不在本次选择内'}
          </small>}
        </th>
      )}</tr></thead>
      <tbody>{report.allowlist.map(name => {
        const values = columns.map(c => c.distributions.filter(d => d.name === name))
        const differs = new Set(values.flat().map(d => d.version)).size > 1
        return <tr key={name}>
          <th scope="row"><code>{name}</code></th>
          {values.map((cell, i) => <td key={i} className={differs && cell.length ? 'sw-version-diff' : undefined}>
            {cell.length ? cell.map(d => <div key={d.version}>{d.version}{d.editable_marker && <small>可编辑</small>}</div>)
              : <span aria-label="未命中">—</span>}
          </td>)}
        </tr>
      })}</tbody>
    </table>
  </div>
}

function Direction({ choice, rows, cards }: { choice: MaintenanceChoice; rows: Maintenance['rows']; cards: Props['cards'] }) {
  const { selection, assignment } = choice
  const environment = (id: number) => <code>#{id} {rows.find(r => r.id === id)?.path.split('/').at(-1)}</code>
  return <section className="sw-direction" aria-label="管家提交的维护决定">
    <div className="sw-heading"><strong>管家提交 · 仍未执行</strong>
      <small>{choice.revision} · {time(choice.finishedAt)}</small>
    </div>
    <dl>
      <dt>环境选择</dt><dd>{environment(selection.primary_row)} 作为主研发环境，{environment(selection.retire_row)} 拟退出日常使用。</dd>
      <dt>用户指定</dt><dd>仅将 <code>{assignment.item}</code> 归入 {assignment.topic} · {cards.get(assignment.topic)?.name}。</dd>
    </dl>
    <small>仅展示管家记录，未改默认入口、删除环境或移动目录。执行需另行审批。</small>
    <details className="sw-link">
      <summary>选择依据与后续核对</summary>
      <dl>
        <dt>选择依据</dt><dd>{selection.reason}</dd>
        <dt>默认入口</dt><dd>{selection.entrypoint}</dd>
        <dt>运行证据</dt><dd>{selection.runtime}</dd>
        <dt>单条归属</dt><dd><code>{assignment.path}</code></dd>
        <dt>归属依据</dt><dd>{assignment.basis}</dd>
        <dt>只读核对</dt><dd>{selection.next_check}</dd>
        <dt>停止条件</dt><dd>{selection.stop}</dd>
        <dt>恢复预案</dt><dd>{selection.recovery}</dd>
      </dl>
    </details>
  </section>
}

function Report({ value, cards }: { value: Maintenance; cards: Props['cards'] }) {
  const { rows, preview, environment, questions } = value
  return <div className="sw-environment sw-detail">
    <div className="sw-heading"><strong>{value.topic} · {cards.get(value.topic)?.name}</strong>
      <small>只读采样　{time(value.sampledAt)}</small>
    </div>
    {value.choice && <Direction choice={value.choice} rows={rows} cards={cards} />}
    <VersionTable report={value} />
    <small>仅比较目录标记。加粗表示同一包有不同版本，横线表示未命中，无法据此判定未安装。</small>
    <div className="sw-probe"><strong>当前运行和上次成功均待核实</strong>　目录时间不能证明哪套环境跑通过。</div>
    <details className="sw-link">
      <summary>管家判断与采样依据 · {rows.length} 个目录</summary>
      <dl>
        {rows.map(row => <div className="sw-source-row" key={row.id}><dt>环境 #{row.id}</dt><dd><code>{row.path}</code></dd></div>)}
        <dt>版本线索</dt><dd>{environment.evidence}</dd>
        <dt>当前运行</dt><dd>{environment.current}</dd>
        <dt>上次成功</dt><dd>{environment.last_success}</dd>
        <dt>尚缺依据</dt><dd>{environment.gaps}</dd>
        <dt>采样摘要</dt><dd><code>{value.sampleDigest}</code></dd>
      </dl>
    </details>
    <details className="sw-link">
      <summary>原位整理预案 · 目录 #{value.sourceRow} · 未执行</summary>
      <dl>
        <dt>原路径</dt><dd><code>{preview.source}</code></dd>
        <dt>保留原位</dt><dd>{preview.rationale}</dd>
        <dt>引用</dt><dd>{preview.references}</dd>
        <dt>占用</dt><dd>{preview.processes}</dd>
        <dt>冲突</dt><dd>{preview.conflicts}</dd>
        <dt>快照</dt><dd>{preview.snapshot}</dd>
        <dt>回退</dt><dd>{preview.rollback}</dd>
        <dt>停止条件</dt><dd>{preview.stop}</dd>
      </dl>
    </details>
    {value.choice === null && <small role="status">后续提交尚未核实，保留上次报告。</small>}
    {!value.choice && questions.length > 0 && <div className="sw-link"><strong>待确认的研究方向</strong>
      <ol>{questions.map(q => <li key={q}>{q}</li>)}</ol>
    </div>}
    <small>{value.choice ? '前轮采样报告' : '管家提交'}　{value.revision} · {time(value.finishedAt)}　仅供复核，未变更项目或环境。</small>
  </div>
}

// Keep one checked response for both views. Invalidate synchronously when
// the file list, approval or server changes, including during a refresh.
export function useMaintenance(scope: WorkspaceProfileScope, files: ManagementManagerFile[], approved?: LocalReview) {
  const [loaded, setLoaded] = useState<{
    scope: WorkspaceProfileScope; files: ManagementManagerFile[]; approved: LocalReview; value: Maintenance | 'failed'
  }>()
  useEffect(() => {
    setLoaded(undefined)
    if (!approved) return
    let current = true
    const accept = (value: Maintenance | 'failed') => {
      if (current) setLoaded({ scope, files, approved, value })
    }
    void loadMaintenance(scope, approved.host, files, approved).then(accept, () => accept('failed'))
    return () => { current = false }
  }, [scope, files, approved])
  return loaded && loaded.scope === scope && loaded.files === files && loaded.approved === approved ? loaded.value : undefined
}

export function MaintenanceReport({ scope, files, approved, cards }: Props) {
  const result = useMaintenance(scope, files, approved)
  return <MaintenancePanel result={result} cards={cards} />
}

export function MaintenancePanel({ result, cards }: { result: ReturnType<typeof useMaintenance>; cards: Props['cards'] }) {
  return <section className="management-card sw-local-review sw-maintenance" aria-label="环境与整理">
    {!result ? <div role="status">正在核对管家回执与环境采样…</div>
      : result === 'failed' ? <div role="status">暂时无法核实本次维护报告。请刷新管家提交，已生效的项目索引仍可使用。</div>
      : <Report value={result} cards={cards} />}
  </section>
}
