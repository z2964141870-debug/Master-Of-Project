import { useState } from 'react'
import type { ManagementInventory } from '@shared/types'
import { evidenceLabel, type Preview, type ReviewedRow } from './management-preview'

export function EvidenceDetail({ item }: { item: ReviewedRow }) {
  const g = item.group
  return <>
    <div>#{item.number}　{g.primary_category} · {item.markers.join('、')} · {item.git_branch ?? '分支未知'} · {item.dirty === null ? 'Git 状态未知' : item.dirty ? '有改动' : '干净'}</div>
    <div>角色　{g.role}（{evidenceLabel[g.role_status]}）　课题　{g.topic}（{evidenceLabel[g.topic_status]}）</div>
    <div>依据　{g.basis}</div>
    <div>待查　{g.uncertainty}</div>
    {g.refs.length > 0 && <div>相关登记　{g.refs.join('、')}</div>}
  </>
}

type Inventory = Pick<ManagementInventory, 'environment' | 'generated_at' | 'machine'> | null
type EnvironmentProps = { inventory: Inventory; preview?: Preview } & (
  { path: string; topic?: never } | { topic: string; path?: never }
)

const time = (value: string) => new Date(value).toLocaleString()

// A probe may only have returned a tool banner. Never print arbitrary command
// output here or treat the service's Python/CUDA as the project's runtime.
function toolVersion(value: string | null, prefix: RegExp) {
  if (!value?.trim()) return '未报告'
  return prefix.exec(value.trim())?.[1] ?? '版本待确认'
}

export function EnvironmentDetails({ inventory, preview, path, topic }: EnvironmentProps) {
  const [open, setOpen] = useState(false)
  const card = topic ? preview?.cards.get(topic) : undefined
  const links = (path ? preview?.projectLinks.get(path) : card?.links) ?? []
  const clues = [...new Set(links.map(e => e.env + '（' + evidenceLabel[e.status] + '）'))]
  const title = card ? '核对环境与依据 · ' + links.length + ' 条相关原表记录'
    : '环境档案 · ' + (links.length ? links.length + ' 条项目证据' : '尚未关联')
  return <details className="sw-environment" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{title}</summary>
    {open && <>
      <dl>
        <dt>安装与约定</dt>
        <dd>{clues.length ? '管家线索 · ' + clues.join('、') : '尚未关联，需核对项目依赖或启动配置。'}</dd>
        <dt>当前运行</dt>
        <dd>待确认，缺少同一项目的进程、解释器或容器记录。</dd>
        <dt>上次成功</dt>
        <dd>待确认，缺少成功时间、代码版本和当次依赖快照。</dd>
        <dt>版本差异</dt>
        <dd>暂无法比较当前运行环境与上次成功环境。请按项目实际依赖核对 Conda 或 venv、容器镜像、CUDA 运行时和 ROS 版本。</dd>
      </dl>
      {inventory && <div className="sw-probe">
        <strong>{inventory.machine.hostname} · {/microsoft|wsl/i.test(inventory.machine.os) ? 'WSL2 子系统工具' : '服务端工具'}</strong>
        <time dateTime={inventory.generated_at}>{time(inventory.generated_at)}</time>
        <div>Python {toolVersion(inventory.environment.python, /^(?:Python\s+)?(\d+\.\d+(?:\.\d+)?)\b/i)}
          {' · '}Node {toolVersion(inventory.environment.node, /^v?(\d+\.\d+(?:\.\d+)?)\b/i)}
          {' · '}CUDA 工具链 {toolVersion(inventory.environment.cuda, /^(?:CUDA(?: compilation tools, release)?\s+)?(\d+\.\d+(?:\.\d+)?)\b/i)}</div>
        <small>机器上的工具版本不能证明项目正在使用它们。</small>
      </div>}
      {card && <div>{card.basis}</div>}
      {!!card?.unresolved && <div>同一原表另有 {card.unresolved} 条目标归属待核，未计入本课题。</div>}
      {links.length > 0 && preview && <>
        <small>管家补证 · {preview.revision} · 取样 {time(preview.sampled)} · {preview.effective ? '已收录，运行待核' : '待复核'}</small>
        <small>{card ? '按目标中的课题或登记编号筛选。' : '仅展示目标明确引用本项目登记编号的记录。'}安装和文档约定不能证明实际运行。</small>
      </>}
      {links.map((e, index) => <div className="sw-link" key={index}>
        <strong>#{e.row} · {e.env}　{evidenceLabel[e.status]}</strong>
        <div>关联目标　{e.target}</div><div>{e.scope} · {e.basis}</div>
      </div>)}
    </>}
  </details>
}

export function TopicEvidence({ preview, id, inventory }: { preview: Preview; id: string; inventory: Inventory }) {
  const card = preview.cards.get(id)
  if (!card) return null
  return <section className="sw-topic-evidence">
    <strong>管家补证 · {preview.revision} · {preview.effective ? '已收录，运行待核' : '待复核'}</strong>
    <div>入口　<code>{card.entry}</code></div>
    <div>进度　{card.progress}</div>
    <div>下一步　{card.next}</div>
    <EnvironmentDetails inventory={inventory} preview={preview} topic={id} />
  </section>
}
