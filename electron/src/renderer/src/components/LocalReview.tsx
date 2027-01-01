import type { LocalReview } from '@shared/management-review'
import type { ManagementManagerFileContent } from '@shared/types'
import { parseDraft } from './management-draft'
import { parsePreview } from './management-preview'

const actions = { approve: '批准索引', return: '退回', rollback: '恢复', withdraw: '撤回' }
const fields: Record<string, string> = {
  topic: '课题', candidate_topic: '候选关系', topic_status: '课题证据', role_status: '角色证据',
  basis: '依据', uncertainty: '不确定性', primary_category: '主分类', role: '角色', refs: '引用'
}

// Reuse the remote format validators, but only consume pinned local bytes here.
export function checkedReview(r: LocalReview, host: string) {
  if (r.host !== host || (!!(r.active || r.pending) !== !!r.snapshot)) throw new Error()
  if (!r.snapshot) return { review: r, index: null }
  const { registry, registryPath, previewPath, task, receipt, version } = r.snapshot
  const file = (relative_path: string, content: string): ManagementManagerFileContent =>
    ({ version: 1, read_only: true, modified_at: null, truncated: false, relative_path, size_bytes: new TextEncoder().encode(content).length, content })
  const draft = parseDraft(file(registryPath, registry), registryPath, host, r.caretaker)
  const parts = [file(previewPath, r.snapshot.preview), file(previewPath.replace('preview.json', 'task.json'), task),
    file(previewPath.replace('preview.json', 'receipt.json'), receipt)]
  const preview = parsePreview(previewPath, parts, draft)
  if (preview.revision !== version) throw new Error()
  return { review: r, index: { draft, preview: { ...preview, effective: !!r.active } } }
}

export type CheckedReview = ReturnType<typeof checkedReview>
export function LocalReviewDetails({ review: r, busy, undo }: { review: LocalReview; busy: boolean; undo?: () => void }) {
  const changes = r.changes
  return <section className="management-card sw-local-review">
    <div className="sw-heading"><strong>本机复核台账</strong><small>{r.host} · {r.caretaker}</small></div>
    <div className="sw-detail">
      <div>{r.active ? '已生效 · ' + r.snapshot?.version : '尚无生效版'}{r.pending && (r.active ? ' · 另有新稿待审' : ' · 待审 ' + r.snapshot?.version)}</div>
      <div>范围仅限目录索引和证据。课题意图、历史登记及运行环境需分别核对。</div>
      {(r.active || r.pending) && <code>{r.active || r.pending}</code>}
    </div>
    {changes && <details className="sw-diff" open>
      <summary>对比上一稿　新增 {changes.added}　移出 {changes.removed}　修订 {changes.changed}　未变 {changes.unchanged}</summary>
      <div className="sw-review-changes">{changes.rows.map(row => <details key={row.path}>
        <summary><code>{row.path}</code><small>{row.fields.map(k => fields[k] ?? k).join(' · ')}</small></summary>
        <div>原依据　{row.before}</div><div>修订后　{row.after}</div>
      </details>)}</div>
    </details>}
    <strong>主线程决定</strong>
    {r.decisions.slice().reverse().map(d => <details className="sw-diff" key={d.revision + d.at}>
      <summary>{actions[d.action]} · {d.version}　{new Date(d.at).toLocaleString()}</summary>
      <div className="sw-reason">{d.reason}</div>
    </details>)}
    {!undo ? <small>本机快照仅供查看，联网核验身份后才能撤销。</small> : <>
    <div className="sw-detail">批准和退回由独立复核人从本机提交。撤销会追加记录，保留已有项目和人工纠正。</div>
    {r.pending ? <small>处理待审稿后才可撤销。</small> : r.active && (r.canWithdraw || r.target) ?
      <button className="quiet-button" type="button" disabled={busy} onClick={undo}>{r.canWithdraw ? '撤回首次批准…' : '恢复上一批准版…'}</button>
      : <small>当前没有可以撤销的生效版本。</small>}
    </>}
  </section>
}
