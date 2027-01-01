import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowLeftRight, BookOpenCheck, ChevronDown, MessagesSquare, RefreshCw, Undo2 } from 'lucide-react'
import type { CreateSessionInput, Session, WorkspaceProfileScope } from '@shared/types'
import type { LocalReview } from '@shared/management-review'
import {
  chatBackendChoice,
  chatBackendSelection,
  cursorBackendAvailable,
  opencodeBackendAvailable,
  runtimeCatalogOptions,
  selectableChatBackendChoices,
  type ChatBackendChoice
} from '@shared/runtime-catalog'
import { flushActiveWorkspace, useAppStore } from '../store/app-store'
import { captureWorkspaceScope } from '../lib/workspace-preferences'
import { openSessionHistoryResult } from '../lib/session-history-search'
import { appendComposerDraft } from '../lib/composer-draft-append'
import { backendLabel } from '../lib/format'
import { approvedChat, findChat, recoverChat, sameChat, type ChatBinding, type ChatMemory } from './caretaker-chat'
import { buildContinuationDraft, readContinuationLink, saveContinuationLink } from './caretaker-continuation'

export const CARETAKER_CONTINUATION_EVENT = 'starwharf:open-caretaker-continuation'

type Link = { scope: WorkspaceProfileScope; binding: ChatBinding; session: string }
const Chat = createContext<Link | null>(null)
const Review = createContext<((scope: WorkspaceProfileScope, review: LocalReview | null) => void) | null>(null)
export const useCaretakerReview = () => useContext(Review)
export const useCaretakerSessionId = () => useContext(Chat)?.session ?? null

function matches(a: WorkspaceProfileScope, b: WorkspaceProfileScope | null) {
  return !!a.serverIdentity && a.profileId === b?.profileId && a.profileGeneration === b.profileGeneration && a.serverIdentity === b.serverIdentity
}
function current({ scope, binding, session }: Link) {
  const state = useAppStore.getState()
  return state.connected && !state.switchingProfileId && matches(scope, captureWorkspaceScope(state))
    && findChat(binding, state.sessions) === session
}
async function verify(link: Link) {
  if (!current(link)) return false
  const fresh = await window.agentsDock.management.review?.(link.scope) ?? null
  return current(link) && sameChat(link.binding, approvedChat(fresh))
}

function useActiveServerScope(): WorkspaceProfileScope | null {
  const profileId = useAppStore(s => s.activeProfileId)
  const serverIdentity = useAppStore(s => s.profiles.find(p => p.id === s.activeProfileId)?.serverIdentity)
  const profileGeneration = useAppStore(s => s.profileGeneration)
  const ready = useAppStore(s => s.initialized && s.connected && !s.switchingProfileId)
  return useMemo(() => ready && profileId && serverIdentity
    ? { profileId, serverIdentity, profileGeneration } : null, [ready, profileId, serverIdentity, profileGeneration])
}

// Scope the link, not the entire workspace. A profile change must not remount
// any editor or retain a result from a previous visit to the same server.
export function CaretakerChatProvider({ children }: { children: ReactNode }) {
  const scope = useActiveServerScope()
  const [record, setRecord] = useState<{ scope: WorkspaceProfileScope; binding: ChatBinding } | null>(null)
  const serial = useRef(0)
  const publish = useCallback((source: WorkspaceProfileScope, review: LocalReview | null) => {
    if (!scope || !matches(source, scope) || !matches(scope, captureWorkspaceScope(useAppStore.getState()))) return
    serial.current++
    let binding: ChatBinding | null = null
    try { binding = approvedChat(review) } catch { /* fail closed */ }
    setRecord(old => binding ? old?.scope === scope && sameChat(old.binding, binding) ? old : { scope, binding } : null)
  }, [scope])
  useEffect(() => {
    const read = window.agentsDock?.management?.reviewArchive
    if (!scope || !read) return
    const ticket = ++serial.current
    void read(scope).then(view => { if (ticket === serial.current) publish(scope, view) })
      .catch(() => { if (ticket === serial.current) setRecord(null) })
    return () => { serial.current++ }
  }, [scope, publish])
  const binding = record?.scope === scope ? record.binding : null
  const session = useAppStore(s => binding ? findChat(binding, s.sessions) : null)
  const link = useMemo(() => scope && binding && session ? { scope, binding, session } : null, [scope, binding, session])
  return <Review.Provider value={publish}><Chat.Provider value={link}>{children}</Chat.Provider></Review.Provider>
}

export function CaretakerLink({ review, sidebar = false }: { review?: LocalReview; sidebar?: boolean }) {
  const link = useContext(Chat)
  const [busy, setBusy] = useState(false)
  const serial = useRef(0)
  useEffect(() => {
    setBusy(false)
    return () => { serial.current++ }
  }, [link])
  if (!link || (!sidebar && (!review || review.active !== link.binding.active || review.host !== link.binding.host
    || review.caretaker !== link.binding.owner || review.pending))) return null
  const open = async () => {
    if (busy || !current(link)) return
    const ticket = ++serial.current
    const before = useAppStore.getState()
    const cancel = () => { serial.current++; setBusy(false) }
    const unchanged = () => {
      const s = useAppStore.getState()
      return ticket === serial.current && current(link) && s.selectedSessionId === before.selectedSessionId
        && s.activeChatWorkspaceId === before.activeChatWorkspaceId && s.focusedChatPane === before.focusedChatPane
    }
    setBusy(true)
    window.addEventListener('input', cancel, true)
    window.addEventListener('agentsdock:close-management', cancel)
    window.addEventListener('agentsdock:open-management', cancel)
    try {
      if (!await verify(link)) throw new Error()
      if (!unchanged()) return
      await flushActiveWorkspace()
      if (!unchanged()) return
      if (before.selectedSessionId === link.session) window.dispatchEvent(new Event('agentsdock:close-teamspace'))
      else if (!await openSessionHistoryResult(link.session)) throw new Error()
    } catch {
      if (unchanged()) before.setError('未能核实管家会话或保存工作区。请在机器管理里刷新管家提交后再试。')
    } finally {
      window.removeEventListener('input', cancel, true)
      window.removeEventListener('agentsdock:close-management', cancel)
      window.removeEventListener('agentsdock:open-management', cancel)
      if (ticket === serial.current) setBusy(false)
    }
  }
  return <button type="button" className={sidebar ? 'sw-chat-link sidebar-settings-button' : 'sw-chat-link quiet-button'}
    aria-label="与大管家对话" title={'回到 ' + link.binding.host + ' 的管家会话'} disabled={busy} onClick={open}>
    <MessagesSquare size={15} /><span>{busy ? '正在核对会话…' : sidebar ? '大管家' : '与大管家对话'}</span>
    {sidebar && !busy && <small>直接对话</small>}
  </button>
}

export function CaretakerMemory({ sessionId }: { sessionId: string }) {
  const link = useContext(Chat)
  const scope = useActiveServerScope()
  if (link?.session === sessionId) {
    return <MemoryCard key={JSON.stringify([link.scope, link.binding])} link={link} />
  }
  return <CaretakerReturnBar scope={scope} sessionId={sessionId} />
}

function CaretakerReturnBar({ scope, sessionId }: { scope: WorkspaceProfileScope | null; sessionId: string }) {
  const link = useMemo(() => readContinuationLink(scope, sessionId), [scope, sessionId])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  if (!link || !scope) return null
  const goBack = async () => {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      const state = useAppStore.getState()
      if (!matches(scope, captureWorkspaceScope(state))) return
      const target = state.sessions.find(s => s.id === link.originalSessionId)
      if (!target) {
        setNotice('原大管家聊天已不在当前服务器会话列表中。')
        return
      }
      await flushActiveWorkspace()
      if (!await openSessionHistoryResult(link.originalSessionId)) {
        setNotice('未能打开原聊天，请从侧栏「大管家」进入。')
      }
    } catch {
      setNotice('切换回原聊天失败，请稍后重试。')
    } finally {
      setBusy(false)
    }
  }
  return <section className="sw-memory sw-continuation-banner" aria-label="接续来源">
    <div className="sw-memory-head">
      <ArrowLeftRight size={15} />
      <strong>接续自大管家原聊天</strong>
      <span>{link.host} · {link.version}</span>
      <button type="button" className="quiet-button" disabled={busy} onClick={() => void goBack()}>
        <Undo2 size={13} />{busy ? '正在返回…' : '回到原聊天'}
      </button>
    </div>
    <div className="sw-memory-actions">
      <small>仅带入交接摘要 · 未迁移完整原生记录 · 原聊天与后台管家身份保持不变</small>
      {notice && <span role="alert" style={{ color: 'var(--danger, #e5484d)', fontSize: 'var(--text-size-meta)' }}>{notice}</span>}
    </div>
  </section>
}

function formatHandoffPreview(memory: ChatMemory) {
  return ['请按这份交接继续讨论。只作参考，不执行旧任务，不改文件、环境或训练。如有冲突请先指出。',
    '管家交接 · ' + memory.host + ' · ' + memory.version, '现状　' + memory.summary,
    '下一步　' + memory.next, ...(memory.unknown ? ['待核实　' + memory.unknown] : [])].join('\n')
}

function MemoryCard({ link }: { link: Link }) {
  const [memory, setMemory] = useState<ChatMemory | null>(null)
  const [busy, setBusy] = useState(true)
  const [notice, setNotice] = useState('')
  const [folded, setFolded] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [switchOpen, setSwitchOpen] = useState(false)
  const serial = useRef(0)
  const text = memory && formatHandoffPreview(memory)
  const added = useAppStore(s => !!text && !!s.drafts[link.session]?.includes(text))
  const load = useCallback(async (append?: { source: HTMLElement; shown: ChatMemory }) => {
    const ticket = ++serial.current
    const live = () => serial.current === ticket && current(link)
    setBusy(true)
    setNotice('')
    try {
      if (!await verify(link)) throw new Error()
      if (!live()) return
      const value = await recoverChat(link.scope, link.binding, link.session)
      if (!live()) return
      setMemory(value)
      if (append) {
        if (JSON.stringify(value) !== JSON.stringify(append.shown)) {
          setFolded(false)
          setNotice('交接刚有更新，请先查看新内容。')
          return
        }
        if (!appendComposerDraft(append.source, link.scope, link.session, formatHandoffPreview(value), true))
          setNotice('草稿暂时无法编辑，请稍后再试。')
      }
    } catch {
      if (live()) {
        setMemory(null)
        setNotice('暂时无法核对交接，请重试或在机器管理中查看原文。')
      }
    } finally {
      if (serial.current === ticket) setBusy(false)
    }
  }, [link])
  useEffect(() => {
    void load()
    return () => { serial.current++ }
  }, [load])
  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string }>).detail
      if (!detail?.sessionId || detail.sessionId === link.session) {
        setSwitchOpen(true)
      }
    }
    window.addEventListener(CARETAKER_CONTINUATION_EVENT, onOpen)
    return () => window.removeEventListener(CARETAKER_CONTINUATION_EVENT, onOpen)
  }, [link.session])
  return <section className="sw-memory" aria-label="大管家交接" aria-busy={busy}>
    <div className="sw-memory-head">
      <BookOpenCheck size={15} /><strong>大管家交接</strong>
      {memory && <><span>第 {memory.round} 轮</span><time dateTime={memory.at} title={memory.version}>
        {new Date(memory.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}</time></>}
      <button type="button" className="quiet-button" aria-label="刷新交接" title="刷新交接" disabled={busy} onClick={() => void load()}>
        <RefreshCw className={busy ? 'spin' : ''} size={13} /></button>
      {memory && <button type="button" className="quiet-button" aria-expanded={!folded} aria-label={folded ? '展开交接卡' : '折叠交接卡'}
        title={folded ? '展开交接卡' : '折叠交接卡'} onClick={() => setFolded(v => !v)}><ChevronDown size={15} /></button>}
    </div>
    {!folded && memory && <div className="sw-memory-body">
      <span>现状</span><div>{memory.summary}</div>
      <span>下一步</span><div>{memory.next}</div>
    </div>}
    {!folded && expanded && text && <pre className="sw-memory-preview">{text}</pre>}
    <div role="status">{notice || (busy ? '正在核对管理记录…' : '')}</div>
    {!folded && memory && <div className="sw-memory-actions">
      <small>仅本机显示 · 手动发送后模型可见 · 沿用原会话权限</small>
      <button type="button" className="quiet-button" onClick={() => setSwitchOpen(true)}>
        <ArrowLeftRight size={13} />更换 Agent
      </button>
      <button type="button" className="quiet-button" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
        {expanded ? '收起' : '预览交接'}<ChevronDown size={13} /></button>
      <button type="button" className="quiet-button" disabled={busy || added}
        onClick={event => void load({ source: event.currentTarget, shown: memory })}>{added ? '已加入草稿' : '加入草稿'}</button>
    </div>}
    <CaretakerContinuationDialog open={switchOpen} onOpenChange={setSwitchOpen} link={link} initialMemory={memory} />
  </section>
}

export function CaretakerContinuationDialog({
  open,
  onOpenChange,
  link,
  initialMemory
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  link: Link
  initialMemory: ChatMemory | null
}) {
  const health = useAppStore(s => s.health)
  const catalog = useAppStore(s => s.runtimeCatalog)
  const originalSession = useAppStore(s => s.sessions.find(c => c.id === link.session) ?? null)
  const choices = useMemo(() => {
    const currentChoice = originalSession ? chatBackendChoice(originalSession) : null
    return selectableChatBackendChoices(health, catalog).filter(choice => {
      if (choice === currentChoice) return false
      const { backend, provider_connection } = chatBackendSelection(choice)
      if (backend === 'cursor' && provider_connection !== 'custom' && !cursorBackendAvailable(health, catalog)) return false
      if (backend === 'opencode' && provider_connection !== 'custom' && !opencodeBackendAvailable(health, catalog)) return false
      return true
    })
  }, [health, catalog, originalSession])

  const [selectedChoice, setSelectedChoice] = useState<ChatBackendChoice | ''>('')
  const [selectedModel, setSelectedModel] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const creatingRef = useRef(false)

  useEffect(() => {
    if (!open) return
    setError('')
    setSelectedChoice(prev => (prev && choices.includes(prev) ? prev : (choices[0] ?? '')))
    setSelectedModel('')
  }, [open, choices])

  const targetSelection = selectedChoice ? chatBackendSelection(selectedChoice) : null
  const modelOptions = useMemo(() => {
    if (!targetSelection) return []
    const customCatalog = targetSelection.provider_connection === 'custom'
      ? catalog?.backends[targetSelection.backend]?.custom_provider
      : undefined
    return runtimeCatalogOptions(
      catalog,
      targetSelection.backend,
      'models',
      selectedModel || null,
      targetSelection.backend === 'codex' ? targetSelection.codex_provider : targetSelection.provider_connection,
      customCatalog
    )
  }, [catalog, targetSelection, selectedModel])

  const handleConfirm = async () => {
    if (creatingRef.current || !targetSelection) return
    creatingRef.current = true
    setSubmitting(true)
    setError('')
    const startScope = link.scope
    const liveMatches = () => {
      const s = useAppStore.getState()
      return s.connected && !s.switchingProfileId && matches(startScope, captureWorkspaceScope(s))
    }
    try {
      if (!liveMatches()) {
        setError('服务器已切换，已取消创建接续聊天，避免跨机带入资料。')
        return
      }
      const liveOriginal: Session | undefined = useAppStore.getState().sessions.find(s => s.id === link.session)
      if (!liveOriginal || liveOriginal.archived) {
        setError('原大管家聊天已归档或不存在，无法创建接续聊天。')
        return
      }
      if (!await verify(link)) {
        setError('原大管家身份或审批版本无法核实，已取消创建。')
        return
      }
      if (!liveMatches()) {
        setError('服务器已切换，已取消创建接续聊天。')
        return
      }
      const freshMemory = await recoverChat(link.scope, link.binding, link.session).catch(() => null)
      if (!freshMemory) {
        setError('交接摘要校验失败或已过期，请刷新交接后重试。')
        return
      }
      if (!liveMatches()) {
        setError('服务器已切换，已取消创建接续聊天。')
        return
      }
      const targetLabel = backendLabel(
        targetSelection.backend,
        targetSelection.backend === 'codex' ? targetSelection.codex_provider : targetSelection.provider_connection
      )
      const createInput: CreateSessionInput = {
        title: `大管家接续 · ${freshMemory.host} · ${targetLabel}`,
        folder: liveOriginal.folder || 'General',
        cwd: liveOriginal.cwd || '',
        backend: targetSelection.backend,
        ...(targetSelection.codex_provider === 'custom' ? { codex_provider: 'custom' as const } : {}),
        ...(targetSelection.provider_connection === 'custom' ? { provider_connection: 'custom' as const } : {}),
        model: selectedModel || null,
        effort: null
      }
      const created = await window.agentsDock.sessions.create(createInput)
      if (!liveMatches()) {
        setError('服务器已切换，未向当前页面写入接续草稿。')
        return
      }
      const draft = buildContinuationDraft(freshMemory, liveOriginal.title)
      saveContinuationLink(startScope, created.id, {
        originalSessionId: liveOriginal.id,
        host: freshMemory.host,
        version: freshMemory.version
      })
      const store = useAppStore.getState()
      if (!store.sessions.some(s => s.id === created.id)) {
        useAppStore.setState(s => ({ sessions: [created, ...s.sessions] }))
      }
      store.setDraftForSession(created.id, draft)
      onOpenChange(false)
      await store.selectSession(created.id)
    } catch (cause) {
      if (liveMatches()) {
        const msg = cause instanceof Error ? cause.message : String(cause)
        setError(`创建接续聊天失败：${msg}。原聊天和草稿未受影响。`)
      }
    } finally {
      creatingRef.current = false
      setSubmitting(false)
    }
  }

  return <Dialog.Root open={open} onOpenChange={next => { if (!submitting) onOpenChange(next) }}>
    <Dialog.Portal>
      <Dialog.Overlay className="dialog-overlay" />
      <Dialog.Content className="form-dialog sw-continuation-dialog" aria-describedby="sw-continuation-desc">
        <header>
          <div>
            <Dialog.Title>更换 Agent（创建接续聊天）</Dialog.Title>
            <Dialog.Description id="sw-continuation-desc">
              确认后将新建一条接续聊天，并把已核实的大管家交接摘要填入新草稿，由你确认后手动发送。
            </Dialog.Description>
          </div>
        </header>
        <div className="form-dialog-body">
          <p className="sw-continuation-note">
            原生聊天记录不会完整迁移；新模型仅能看到你手动发送的交接摘要。原聊天、原草稿、项目档案、后台管家身份与审批结论均保持不变。
            {initialMemory ? `（当前交接：${initialMemory.host} · 第 ${initialMemory.round} 轮 · ${initialMemory.version}）` : ''}
          </p>
          {choices.length === 0 ? (
            <div role="alert" className="sw-continuation-error">当前服务器没有其他可用的目标 Agent，请先在设置中检查登录或来源配置。</div>
          ) : (
            <div className="dialog-form">
              <label>
                <span>目标 Agent</span>
                <select value={selectedChoice} disabled={submitting} onChange={e => { setSelectedChoice(e.target.value as ChatBackendChoice); setSelectedModel('') }}>
                  {choices.map(choice => {
                    const sel = chatBackendSelection(choice)
                    const label = backendLabel(sel.backend, sel.backend === 'codex' ? sel.codex_provider : sel.provider_connection)
                    return <option key={choice} value={choice}>{label}</option>
                  })}
                </select>
              </label>
              <label>
                <span>目标模型</span>
                <select value={selectedModel} disabled={submitting} onChange={e => setSelectedModel(e.target.value)}>
                  {modelOptions.map(opt => (
                    <option key={opt.value || 'default'} value={opt.value} disabled={opt.locked}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {error && <div role="alert" className="sw-continuation-error">{error}</div>}
        </div>
        <footer className="sw-continuation-footer">
          <Dialog.Close asChild>
            <button type="button" className="quiet-button" disabled={submitting}>取消</button>
          </Dialog.Close>
          <button
            type="button"
            className="primary-button"
            disabled={submitting || !selectedChoice || choices.length === 0}
            onClick={() => void handleConfirm()}
          >
            {submitting ? '正在校验并创建…' : '创建接续聊天'}
          </button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
