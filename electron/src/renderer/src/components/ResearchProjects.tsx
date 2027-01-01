import { Copy, FolderGit2, Search, Star } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { ManagementInventory, ManagementManagerFile, ManagementProject, WorkspaceProfileScope } from '@shared/types'
import { checkedText, diffDraft, parseDraft, revisionFile, revisionOrder, topicNotes, type Draft, type DraftEntry } from './management-draft'

import type { MaintenanceChoice } from './caretaker-maintenance'
import type { CheckedReview } from './LocalReview'
import { parsePreview, previewPath, type Preview } from './management-preview'
import { EnvironmentDetails, EvidenceDetail, TopicEvidence } from './ProjectEvidence'

type ProjectsProps = {
  scope: WorkspaceProfileScope
  inventory: ManagementInventory | null
  files: ManagementManagerFile[]
  local?: CheckedReview | null
  blocked?: boolean
  assignment?: MaintenanceChoice['assignment']
}
const preference = 'starwharf.followedPaths.v1'
const dirty = (item: DraftEntry) => item.git.dirty?.startsWith('dirty')
const leaf = (path: string) => path.split('/').at(-1) || path
const time = (s: string) => new Date(s).toLocaleString()
const notice = (error: unknown) => error instanceof Error && /^[\u4e00-\u9fff]/.test(error.message) ? error.message : '提交不可用，请重试或核对文件格式。'
const noteFile = /^evidence\/phase-\d+-project-classification-v\d+\.md$/

// Show only enough of the parent path to distinguish same-named repositories.
function summaryNames(entries: DraftEntry[]) {
  return entries.slice(0, 4).map(({ path }) => {
    const parts = path.split('/')
    let name = leaf(path)
    for (let i = parts.length - 2; i >= 0 && entries.some(e => e.path !== path && e.path.endsWith('/' + name)); i--) {
      name = parts[i] + '/' + name
    }
    return name
  })
}

export function ResearchProjects(props: ProjectsProps) {
  if (props.inventory) return <ProjectView {...props} host={props.inventory.machine.hostname} />
  const { local, scope } = props
  if (props.blocked || !local?.review.active || !local.index?.preview.effective) return null
  // Remount at the connectivity boundary so a remote draft, pending file read,
  // or previous profile's filters can never populate the offline snapshot.
  const key = JSON.stringify([scope.profileId, scope.serverIdentity, scope.profileGeneration, local.review.host, local.review.active])
  return <ProjectView key={key} {...props} host={local.review.host} files={[]} />
}

function ProjectView({ scope, inventory, files, local, blocked, host, assignment }: ProjectsProps & { host: string }) {
  const offline = inventory === null
  const revisions = useMemo(() => files.map(f => f.relative_path).filter(f => revisionFile.test(f)).sort(revisionOrder), [files])
  const [remote, setRemote] = useState(false)
  const pinned = remote ? null : local?.index
  const active = !!pinned?.preview.effective
  const report = files.map(f => f.relative_path).filter(f => noteFile.test(f)).sort(revisionOrder)[0]
  const [loadedPreview, setPreview] = useState<Preview>()
  const preview = offline ? pinned?.preview : loadedPreview
  const [previewError, setPreviewError] = useState('')
  const [loadedDraft, setDraft] = useState<Draft>()
  const draft = offline ? pinned?.draft : loadedDraft
  const [notes, setNotes] = useState<ReturnType<typeof topicNotes>>(new Map())
  const [warning, setWarning] = useState('')
  const [loading, setLoading] = useState(false)
  const [tab, setTab] = useState('auto')
  const [filter, setFilter] = useState('')
  const [bucket, setBucket] = useState<'all' | 'work' | 'cache' | 'assigned'>('all')
  const [onlyDirty, setOnlyDirty] = useState(false)
  const [onlyStars, setOnlyStars] = useState(false)
  const [stars, setStars] = useState<string[]>([])
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const [baseline, setBaseline] = useState('')
  const [previous, setPrevious] = useState<Draft>()
  const [diffError, setDiffError] = useState('')
  const [retry, setRetry] = useState(0)
  const view = !draft ? 'raw' : tab === 'auto' || (tab === 'evidence' && !preview) || (tab === 'diff' && revisions.length < 2) ? 'topics' : tab
  const pinView = () => setTab(view)

  useEffect(() => {
    if (offline) return
    let live = true
    const load = async () => {
      setDraft(undefined)
      setWarning('')
      setPreview(undefined)
      setPreviewError('')
      setNotes(new Map())
      setBaseline('')
      setPrevious(undefined)
      setDiffError('')
      if (pinned) {
        setDraft(pinned.draft)
        setPreview(pinned.preview)
        setLoading(false)
        return
      }
      if ((!remote && (local || blocked)) || !revisions.length) { setLoading(false); return }
      setLoading(true)
      try {
        const file = await window.agentsDock.management.managerFile(scope, revisions[0])
        if (!live) return
        const next = parseDraft(file, revisions[0], host)
        setDraft(next)
        setLoading(false)
        const path = files.map(f => f.relative_path).filter(s => previewPath.test(s)).sort(revisionOrder)[0]
        if (path) {
          void Promise.all(['preview', 'task', 'receipt'].map(name =>
            window.agentsDock.management.managerFile(scope, path.replace(/preview\.json$/, name + '.json'))
          )).then(parts => {
            if (live) setPreview(parsePreview(path, parts, next))
          }).catch(() => { if (live) setPreviewError('无法核对补证版本，仅显示原登记与扫描。') })
        }
        if (!report) return
        try {
          const doc = await window.agentsDock.management.managerFile(scope, report)
          if (live) setNotes(topicNotes(checkedText(doc, report), next))
        } catch { if (live) setWarning('课题说明读取失败，仍可核对登记表。') }
      } catch (err) { if (live) setWarning(notice(err)) }
      finally { if (live) setLoading(false) }
    }
    void load()
    return () => { live = false }
  }, [offline, host, files, revisions, scope, report, retry, local, remote, blocked, pinned])

  useEffect(() => {
    if (offline) return
    let live = true
    setSaved(false)
    setStars([])
    if (window.agentsDock.preferences) void window.agentsDock.preferences.getScoped<string[]>(scope, preference, []).then(next => {
      if (!live) return
      if (Array.isArray(next)) setStars(next.filter(s => typeof s === 'string'))
      setSaved(true)
    }).catch(() => { if (live) setSaveError('无法读取关注列表。') })
    return () => { live = false }
  }, [offline, scope])

  const historical = pinned ? revisions.filter(r => r !== local?.review.snapshot?.registryPath && revisionOrder(r, local!.review.snapshot!.registryPath) > 0) : revisions.slice(1)
  const compare = baseline || historical[0]
  useEffect(() => {
    if (offline || !draft || !compare || view !== 'diff') return
    let live = true
    setPrevious(undefined)
    setDiffError('')
    void window.agentsDock.management.managerFile(scope, compare).then(file => {
      if (live) setPrevious(parseDraft(file, compare, host, draft.caretaker_id))
    }).catch(err => { if (live) setDiffError(notice(err)) })
    return () => { live = false }
  }, [offline, compare, draft, host, scope, view, retry])

  const toggle = async (path: string) => {
    const next = stars.includes(path) ? stars.filter(s => s !== path) : [...stars, path]
    setSaved(false)
    try {
      await window.agentsDock.preferences.setScoped(scope, preference, next)
      setStars(next)
      setSaveError('')
    } catch { setSaveError('未能保存关注，请重试。') }
    finally { setSaved(true) }
  }
  const copy = async (path: string) => {
    try { await window.agentsDock.native.writeClipboard(path); setCopyStatus('已复制路径　' + leaf(path)) }
    catch { setCopyStatus('复制失败，请选中完整路径后手动复制。') }
  }
  const actions = (path: string) => <div className="sw-actions">
    <button className="icon-button" title="复制完整路径" aria-label={'复制路径 ' + path} onClick={() => void copy(path)}><Copy size={14} /></button>
    {!offline && <button className="icon-button" disabled={!saved} title={stars.includes(path) ? '取消关注' : '关注'} aria-label={(stars.includes(path) ? '取消关注 ' : '关注 ') + path}
      aria-pressed={stars.includes(path)} onClick={() => void toggle(path)}><Star size={15} fill={stars.includes(path) ? 'currentColor' : 'none'} /></button>}
  </div>
  const query = filter.toLowerCase().trim()
  const exactNumber = /^#\d+$/.test(query)
  const matches = (path: string, changed: boolean, ...data: string[]) =>
    (!onlyStars || stars.includes(path)) && (!onlyDirty || changed) && [path,...data].join(' ').toLowerCase().includes(query)
  const reset = () => { setFilter(''); setOnlyDirty(false); setOnlyStars(false); setBucket('all') }
  const topics = draft?.summary.major_candidate_topics ?? []
  const items = draft?.items ?? []
  const byPath = new Map(items.map(i => [i.path, i]))
  // The maintenance record is a display annotation on one original row.
  // Never rewrite the approval, join by basename, or apply it to a remote draft.
  const exact = active && !offline && !blocked && pinned?.preview === preview && pinned.draft === draft &&
    assignment && byPath.get(assignment.path)?.id === assignment.item && preview.cards.has(assignment.topic) &&
    preview.paths.get(assignment.path)?.group.refs.includes(assignment.item) ? assignment : undefined
  const annotation = (path: string) => exact?.path === path ? exact : undefined
  const openRows = preview?.rows.filter(r => r.group.topic === 'PENDING-CONFIRM' && !annotation(r.path)) ?? []
  const work = openRows.filter(r => r.group.role !== '缓存')
  const cache = openRows.filter(r => r.group.role === '缓存')
  const subset = bucket === 'assigned' && !exact ? 'all' : bucket
  const pool = subset === 'work' ? work : subset === 'cache' ? cache
    : subset === 'assigned' ? preview?.rows.filter(r => annotation(r.path)) : preview?.rows
  const changeList = useMemo(() => draft && previous ? diffDraft(previous, draft) : [], [draft, previous])
  const environments = (path: string) => preview?.projectLinks.get(path)?.map(e => e.env) ?? []
  const fields = (i: DraftEntry) => [i.id, i.role, i.primary_category, i.candidate_topic, i.shared_references.join(' '), preview?.cards.get(i.candidate_topic)?.name ?? notes.get(i.candidate_topic)?.name ?? '', ...environments(i.path)]
  const filtered = items.filter(i => matches(i.path, !!dirty(i), ...fields(i)))
  const raw = inventory?.projects.filter(p => matches(p.path, p.dirty === true, p.name, p.kind, p.markers.join(' '), ...environments(p.path)))
  const evidence = pool?.filter(p => (!exactNumber || '#' + p.number === query) && matches(p.path, p.dirty === true, '#' + p.number,
    p.group.role, annotation(p.path)?.topic ?? p.group.topic, p.group.basis, p.group.primary_category, ...p.group.refs, ...environments(p.path))) ?? []
  const selected = view === 'pending' ? filtered.filter(i => i.pending_confirmation) : filtered
  const groups = topics.map(id => {
    const note = notes.get(id)
    const primary = selected.filter(i => i.candidate_topic === id)
    const shared = selected.filter(i => i.shared_references.includes(id) && i.candidate_topic !== id)
    return { id, note, primary, shared, names: summaryNames(primary) }
  }).filter(g => g.primary.length || g.shared.length || (!onlyStars && !onlyDirty && !query))

  const filteredChanges = changeList.filter(({ item }) => matches(item.path, !!dirty(item), ...fields(item)))
  const dirtyCount = view === 'evidence' ? pool?.filter(p => p.dirty).length ?? 0
    : view === 'raw' && inventory ? inventory.projects.filter(p => p.dirty).length
    : view === 'diff' ? changeList.filter(({ item }) => dirty(item)).length
    : items.filter(i => dirty(i) && (view !== 'pending' || i.pending_confirmation)).length

  const entry = (item: DraftEntry, prefix?: string) => <div className="sw-entry" key={item.path}>
    <details>
      <summary><div><strong>{leaf(item.path)}</strong><code title={item.path}>{item.path}</code></div>
        <span>{item.role} · {item.candidate_topic}</span>
        {dirty(item) && <em>有改动</em>}{item.pending_confirmation && <em>待确认</em>}
      </summary>
      <div className="sw-detail">
        <code>{item.path}</code>
        <div>登记于 {time(draft!.evidence_collected_at)} · {item.id} · {item.primary_category} · {item.git.branch ?? '分支未知'} · {item.git.dirty ?? 'Git 状态未知'}</div>
        {item.shared_references.length > 0 && <div>共享引用　{item.shared_references.join(' / ')}</div>}
        {!offline && <div>课题环境线索　{notes.get(item.candidate_topic)?.environment ?? '尚未关联'}</div>}
        {!prefix && <EnvironmentDetails inventory={inventory} preview={preview} path={item.path} />}
        {pinned && <div>这是旧登记中的关联，审批范围仅限补证索引。</div>}
        <div>管家依据　{item.evidence_level} · {item.evidence_sources.join('、') || '未提供'}</div>
        {preview?.paths.has(item.path) && <details><summary>查看同路径补证 · {preview.revision}</summary>
          <EvidenceDetail item={preview.paths.get(item.path)!} />
        </details>}
        {item.pending_reason && <div>{item.pending_reason}</div>}
        {item.unknowns.length > 0 && <div>仍待查　{item.unknowns.join('、')}</div>}
      </div>
    </details>
    {actions(item.path)}
    {!prefix && annotation(item.path) && <div className="sw-assigned">用户指定 · {exact?.topic}　仅限本目录，原始补证保留</div>}
    {!prefix && !annotation(item.path) && preview?.paths.has(item.path) && preview.paths.get(item.path)?.group.topic !== item.candidate_topic &&
      <div className="sw-change">归属有分歧　原登记 {item.candidate_topic} → 补证 {preview.paths.get(item.path)?.group.topic}，请展开核对</div>}
    {prefix && <div className="sw-change">{prefix}</div>}
  </div>

  const scanEntry = (project: ManagementProject) => {
    if (!inventory) return null
    const record = byPath.get(project.path)
    const parent = record ? undefined : items.filter(i => project.path.startsWith(i.path + '/')).sort((a,b) => b.path.length - a.path.length)[0]
    return <div className="sw-entry" key={project.path}>
      <details><summary><div><strong>{project.name}</strong><code title={project.path}>{project.path}</code></div>
        <span>{project.git_branch ?? (project.kind === 'unknown' ? '类型未知' : project.kind)}</span>
        {project.dirty === true && <em>有改动</em>}
        {project.dirty === false && <span>干净</span>}
      </summary><div className="sw-detail">
        <code>{project.path}</code>
        <div>{project.kind} · {project.markers.join('、')} · {project.git_branch ?? '分支未知'} · {project.dirty == null ? 'Git 状态未知' : project.dirty ? '有未提交变更' : '工作区干净'}</div>
        {project.category_reason && <div>扫描依据　{project.category_reason}</div>}
        <div>{record ? '同路径登记　' + record.id + ' · ' + record.primary_category + ' · ' + record.candidate_topic
          : parent ? '仅上级已登记　' + parent.id + ' · ' + parent.path + '　此目录归属未核实' : '尚无同路径登记'}</div>
        <div>课题环境线索　{record && notes.get(record.candidate_topic)?.environment || '尚未关联'}</div>
        <EnvironmentDetails inventory={inventory} preview={preview} path={project.path} />
        {preview?.paths.has(project.path) && <details><summary>对照历史补证 · {time(preview.sampled)}</summary>
          <EvidenceDetail item={preview.paths.get(project.path)!} />
        </details>}
        <div>扫描于 {time(inventory.generated_at)}</div>
      </div></details>
      {actions(project.path)}
    </div>
  }
  const tabs = [
    ...(draft ? [['topics', '候选课题 ' + topics.length], ['items', '全部登记 ' + items.length],
      ['pending', '登记待确认 ' + draft.summary.pending_confirmation_count]] : []),
    ...(preview && draft ? [['evidence', '管家补证 ' + preview.rows.length]] : []),
    ...(inventory ? [['raw', '扫描命中目录 ' + inventory.projects.length]] : []),
    ...(draft && historical.length > 0 ? [['diff','版本差异']] : [])
  ]
  const nothing = <div className="management-empty">没有匹配项。<button type="button" className="quiet-button" onClick={reset}>清空筛选</button></div>
  return <section className="management-card sw-projects">
    <div className="sw-heading"><FolderGit2 size={17} /><strong>我的科研项目</strong>
      <small>{loading ? '核对管家草稿…' : draft ? pinned ? '索引 ' + pinned.preview.revision + (active ? ' · 已生效' : ' · 待审') + '　旧登记仅供参考' : view === 'evidence' && preview ? preview.revision + ' · 补证未生效'
          : '登记 ' + draft.revision + (preview ? ' · 补证 ' + preview.revision : '') + ' · 草稿未生效' : '尚无可预览的课题草稿'}</small>
      {!offline && (local || blocked) && revisions.length > 0 && <div className="sw-tools sw-switch-source">
      <button type="button" aria-pressed={remote} onClick={() => {
        setDraft(undefined); setPreview(undefined); setNotes(new Map()); setCopyStatus('')
        setRemote(!remote); setTab('auto'); reset()
      }}>
        {remote ? (local?.index ? '返回本机复核版' : '返回实时扫描') : '预览远端提交'}
      </button>
      </div>}
    </div>
    {remote && <small>远端草稿仅预览，不会替换本机索引。</small>}
    {(warning || diffError && view === 'diff') && <div className="management-hardware-notice">{warning || diffError}<button className="quiet-button" onClick={() => setRetry(n => n + 1)}>重读提交</button></div>}
    {previewError && <div className="management-hardware-notice">{previewError}<button className="quiet-button" onClick={() => setRetry(n => n + 1)}>重读提交</button></div>}
    <nav aria-label="项目视图">{tabs.map(([key,title]) => <button key={key} aria-pressed={key === view} onClick={() => { setTab(key); reset(); setCopyStatus('') }}>{title}</button>)}</nav>
    {preview && !!draft && (openRows.length > 0 || exact) && (view === 'topics' || view === 'evidence') &&
      <div className="sw-tools sw-progress" role="group" aria-label="补证目录归属">
        <span>{exact ? '计入管家记录的单条指定' : '原始补证'} · {openRows.length} 条待核</span>
        {([['work', '目录待核', work.length], ['cache', '缓存待核', cache.length],
          ['assigned', '用户指定', exact ? 1 : 0]] as const).map(([key, label, count]) => count > 0 &&
          <button key={key} type="button" aria-pressed={view === 'evidence' && subset === key}
            onClick={() => { reset(); setCopyStatus(''); setTab('evidence'); setBucket(view === 'evidence' && subset === key ? 'all' : key) }}>
            {label} {count}
          </button>)}
      </div>}
    {view === 'pending' && <small>仅统计登记中标为待确认的条目，补证目录另计。</small>}
    <div className="sw-tools">
      <label><Search size={15} /><input type="search" aria-label="搜索名称或路径" placeholder="名称、路径、编号或环境" value={filter} onChange={e => { pinView(); setFilter(e.currentTarget.value) }} /></label>
      <button aria-pressed={onlyDirty} onClick={() => { pinView(); setOnlyDirty(!onlyDirty) }}>有改动 {dirtyCount}</button>
      {!offline && <button aria-pressed={onlyStars} onClick={() => { pinView(); setOnlyStars(!onlyStars) }}><Star size={13} />已关注</button>}
      {(filter || onlyDirty || onlyStars || subset !== 'all') && <button onClick={reset}>清空</button>}
    </div>
    {saveError && <small role="alert">{saveError}</small>}
    {copyStatus && <small role="status">{copyStatus}</small>}
    {offline && query && view !== 'evidence' && evidence.length > 0 &&
      <button type="button" className="quiet-button" onClick={() => { setTab('evidence'); setCopyStatus('') }}>
        查看补证中匹配的 {evidence.length} 个目录
      </button>}
    {view === 'topics' && <>{groups.length === 0 && nothing}{groups.map(({ id, note, primary, shared, names }) =>
      <details className="sw-topic" key={id}>
        <summary><b>{id}</b><div><strong>{preview?.cards.get(id)?.name || note?.name || '候选课题'}</strong>
          <small>{names.join('  ·  ') || '查看共享项'}</small></div>
          <span>{primary.length} 主关联 · {shared.length} 共享</span>{(primary.some(dirty) || shared.some(dirty)) && <em>有改动</em>}</summary>
        <div className="sw-detail">
          {preview ? <TopicEvidence preview={preview} id={id} inventory={inventory} />
            : <EnvironmentDetails inventory={inventory} topic={id} />}
          {!pinned && <div>{preview ? '原登记环境线索' : '课题环境线索'}　{note?.environment ?? '尚未关联'}</div>}
          {note && <><div>管家说明　{note.links}</div><small>说明来源　{report} · 请在管家成果中核对版本</small></>}
          {pinned && <div>原登记的主关联与共享引用 · 研究意图待核</div>}
          {primary.map(i => entry(i))}
          {shared.length > 0 && <details><summary>查看共享引用 {shared.length} 项</summary>{shared.map(i => entry(i))}</details>}
        </div>
      </details>)}</>}
    {(view === 'items' || view === 'pending') && (selected.length ? selected.map(i => entry(i)) : nothing)}
    {view === 'evidence' && preview && <>
      <div className="sw-scan">{preview.revision} · {active ? '已生效的目录索引' : '补证草稿未生效'} · 取样 {time(preview.sampled)} · 交回 {time(preview.finished)}
        {preview.truncated && <em> 已达上限，结果不完整</em>}<br />保留取样时的路径与改动。{!offline && '当前状态请查看「扫描命中目录」。'}</div>
      {evidence.length ? evidence.map(item => <div className="sw-entry" key={item.path}>
        <details><summary><div><strong>#{item.number}　{leaf(item.path)}</strong><code title={item.path}>{item.path}</code></div>
          <span>{item.group.role} · {annotation(item.path) ? '用户指定 · ' + exact?.topic
            : item.group.topic === 'PENDING-CONFIRM' ? '归属待核' : item.group.topic}</span>
          {item.dirty && <em>有改动</em>}
        </summary><div className="sw-detail"><code>{item.path}</code>
          {annotation(item.path) && <div className="sw-assigned">管家记录 · {exact?.item} 归入 {exact?.topic}，仅限本目录。下方保留原始补证。</div>}
          {!annotation(item.path) && byPath.has(item.path) && byPath.get(item.path)?.candidate_topic !== item.group.topic &&
            <div className="sw-change">原登记 {byPath.get(item.path)?.candidate_topic}，与本版补证存在分歧</div>}
          <EvidenceDetail item={item} />
          <EnvironmentDetails inventory={inventory} preview={preview} path={item.path} /></div></details>
        {actions(item.path)}
      </div>) : nothing}
    </>}
    {view === 'raw' && inventory && <>
      <div className="sw-scan">深度 {inventory.scan.max_depth} · 上限 {inventory.scan.max_projects} · 排除规则 {inventory.scan.excluded_directory_count} 项 · {time(inventory.generated_at)}
        {inventory.scan.truncated && <em> 已达上限，结果不完整</em>}<br />扫描根　{inventory.scan.roots.join('　')}</div>
      {inventory.projects.length === 0 ? <div className="management-empty">本次扫描范围内没有发现带标记的目录。</div> : raw?.length ? raw.map(scanEntry) : nothing}
    </>}
    {view === 'diff' && draft && <div className="sw-diff">
      <label>对比基线　<select aria-label="对比基线" value={compare} onChange={e => { setPrevious(undefined); setBaseline(e.target.value) }}>
        {historical.map(path => <option key={path} value={path}>{path.replace(revisionFile,'phase-$1-v$2')}</option>)}
      </select>　→　{draft.revision}</label>
      <p>{draft.caretaker_id} · {draft.task_id} · 仅核对管家登记，未变更磁盘或生效版本</p>
      {previous ? <>
        <strong>{previous.items.length} → {items.length} 条登记　·　{changeList.length} 条差异　·　待确认 {previous.summary.pending_confirmation_count} → {draft.summary.pending_confirmation_count}</strong>
        {changeList.length === 0 && <p>登记内容一致。环境报告与机器状态需单独核对。</p>}
        {changeList.length > 0 && filteredChanges.length === 0 && nothing}
        {filteredChanges.map(({ item, reason }) => entry(item, reason))}
      </> : !diffError && '正在读取基线…'}
    </div>}
  </section>
}
