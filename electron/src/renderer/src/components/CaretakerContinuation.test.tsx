import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CaretakerContinuationDialog, CaretakerMemory } from './CaretakerChat'
import { buildContinuationDraft, readContinuationLink, saveContinuationLink } from './caretaker-continuation'
import * as caretakerChat from './caretaker-chat'
import { useAppStore } from '../store/app-store'
import type { ChatMemory } from './caretaker-chat'
import type { Health, RuntimeCatalog, Session, WorkspaceProfileScope } from '@shared/types'

const scopeA: WorkspaceProfileScope = { profileId: 'prof-hp', serverIdentity: 'srv-hp', profileGeneration: 1 }
const scopeB: WorkspaceProfileScope = { profileId: 'prof-wsl', serverIdentity: 'srv-wsl', profileGeneration: 2 }

const sampleMemory: ChatMemory = {
  host: 'gpu-box-1',
  round: 12,
  version: 'maintenance-12-v1',
  at: '2027-01-01T12:51:00.000Z',
  summary: '已核对四处目录表层统计，#209 已归入 Q1。',
  next: '待确认四处目录用途后继续整理。',
  unknown: '四处目录用途待确认'
}

const originalSession: Session = {
  id: 'sess_0123456789abcdef',
  title: 'HP 3090 大管家',
  folder: 'General',
  cwd: '/home/yu',
  backend: 'antigravity',
  model: 'auto',
  effort: null,
  archived: false,
  pinned: false,
  created_at: '2027-01-01T00:00:00Z',
  updated_at: '2027-01-01T12:00:00Z',
  backend_locked: true
} as unknown as Session

const healthFixture = {
  ok: true,
  capabilities: {
    antigravity_backend: { available: true, version: 1 }
  },
  runtimes: {
    claude: { status: 'ready', authenticated: true, installed: true, available: true },
    codex: { status: 'ready', authenticated: true, installed: true, available: true },
    antigravity: { status: 'ready', authenticated: true, installed: true, available: true }
  }
} as unknown as Health

const catalogFixture = {
  backends: {
    claude: {
      available: true,
      native_credentials_present: true,
      default_model: 'sonnet',
      models: [{ value: 'sonnet', label: 'Sonnet' }, { value: 'opus', label: 'Opus' }],
      efforts: []
    },
    codex: {
      available: true,
      native_credentials_present: true,
      default_model: 'gpt-5',
      models: [{ value: 'gpt-5', label: 'GPT-5' }],
      efforts: []
    },
    antigravity: {
      available: true,
      native_credentials_present: true,
      default_model: 'auto',
      models: [{ value: 'auto', label: 'Auto' }],
      efforts: []
    }
  }
} as unknown as RuntimeCatalog

const binding = {
  host: 'gpu-box-1',
  owner: 'hp3090-caretaker',
  active: 'rev-12',
  digest: '0'.repeat(64)
}

function resetStore(scope = scopeA, sessions: Session[] = [originalSession]) {
  window.localStorage.clear()
  useAppStore.setState({
    initialized: true,
    connected: true,
    switchingProfileId: null,
    activeProfileId: scope.profileId,
    profileGeneration: scope.profileGeneration,
    profiles: [{ id: scope.profileId, name: scope.profileId, serverUrl: 'http://127.0.0.1:7851', serverIdentity: scope.serverIdentity } as never],
    sessions,
    selectedSessionId: originalSession.id,
    drafts: { [originalSession.id]: '原始未发送草稿' },
    health: healthFixture,
    runtimeCatalog: catalogFixture,
    setDraftForSession: (sessionId: string, text: string) => {
      useAppStore.setState(s => ({ drafts: { ...s.drafts, [sessionId]: text } }))
    },
    selectSession: vi.fn(async (id: string) => {
      useAppStore.setState({ selectedSessionId: id })
    })
  })
}

describe('Caretaker cross-Agent continuation', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    resetStore()
    vi.spyOn(caretakerChat, 'approvedChat').mockReturnValue(binding)
    vi.spyOn(caretakerChat, 'findChat').mockImplementation((_b, sessions) =>
      sessions.some(s => s.id === originalSession.id && !s.archived) ? originalSession.id : null
    )
    vi.spyOn(caretakerChat, 'recoverChat').mockResolvedValue(sampleMemory)
    Object.defineProperty(window, 'agentsDock', {
      configurable: true,
      value: {
        management: {
          review: vi.fn().mockResolvedValue({ active: 'rev-12' }),
          reviewArchive: vi.fn().mockResolvedValue({ active: 'rev-12' })
        },
        sessions: {
          create: vi.fn()
        }
      }
    })
  })

  it('creates one continuation chat, populates verified draft without sending, preserves original draft, and saves scoped back-link', async () => {
    const created: Session = {
      ...originalSession,
      id: 'sess_newcontinuation1',
      title: '大管家接续 · gpu-box-1 · Claude Code',
      backend: 'claude',
      model: 'opus',
      backend_locked: false
    } as unknown as Session
    const createMock = vi.mocked(window.agentsDock.sessions.create).mockResolvedValue(created)
    const onOpenChange = vi.fn()

    render(<CaretakerContinuationDialog open onOpenChange={onOpenChange} link={{ scope: scopeA, binding, session: originalSession.id }} initialMemory={sampleMemory} />)

    fireEvent.change(screen.getByLabelText('目标 Agent'), { target: { value: 'claude' } })
    fireEvent.change(screen.getByLabelText('目标模型'), { target: { value: 'opus' } })
    fireEvent.click(screen.getByRole('button', { name: '创建接续聊天' }))

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1))
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({
      backend: 'claude',
      model: 'opus',
      cwd: '/home/yu',
      folder: 'General'
    }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    const state = useAppStore.getState()
    expect(state.selectedSessionId).toBe(created.id)
    expect(state.drafts[originalSession.id]).toBe('原始未发送草稿')
    expect(state.drafts[created.id]).toContain('已核对四处目录表层统计')
    expect(state.drafts[created.id]).toContain('未迁移完整原生聊天记录')

    const saved = readContinuationLink(scopeA, created.id)
    expect(saved?.originalSessionId).toBe(originalSession.id)
    expect(readContinuationLink(scopeB, created.id)).toBeNull()
  })

  it('cancels cleanly without creating any session', () => {
    const createMock = vi.mocked(window.agentsDock.sessions.create)
    const onOpenChange = vi.fn()
    render(<CaretakerContinuationDialog open onOpenChange={onOpenChange} link={{ scope: scopeA, binding, session: originalSession.id }} initialMemory={sampleMemory} />)
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(createMock).not.toHaveBeenCalled()
  })

  it('prevents duplicate chat creation on rapid double-click', async () => {
    let resolveCreate!: (s: Session) => void
    const createMock = vi.mocked(window.agentsDock.sessions.create).mockImplementation(
      () => new Promise<Session>(resolve => { resolveCreate = resolve })
    )
    render(<CaretakerContinuationDialog open onOpenChange={vi.fn()} link={{ scope: scopeA, binding, session: originalSession.id }} initialMemory={sampleMemory} />)
    const confirm = screen.getByRole('button', { name: '创建接续聊天' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1))
    await act(async () => {
      resolveCreate({ ...originalSession, id: 'sess_once', backend: 'claude' } as unknown as Session)
    })
    expect(createMock).toHaveBeenCalledTimes(1)
  })

  it('aborts cleanly if server profile switches mid-flight', async () => {
    vi.spyOn(caretakerChat, 'recoverChat').mockImplementation(async () => {
      useAppStore.setState({
        activeProfileId: scopeB.profileId,
        profileGeneration: scopeB.profileGeneration,
        profiles: [{ id: scopeB.profileId, name: 'WSL2', serverUrl: 'http://127.0.0.1:7850', serverIdentity: scopeB.serverIdentity } as never]
      })
      return sampleMemory
    })
    const createMock = vi.mocked(window.agentsDock.sessions.create)
    render(<CaretakerContinuationDialog open onOpenChange={vi.fn()} link={{ scope: scopeA, binding, session: originalSession.id }} initialMemory={sampleMemory} />)
    fireEvent.click(screen.getByRole('button', { name: '创建接续聊天' }))
    expect(await screen.findByText(/服务器已切换/)).toBeVisible()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('fails closed when original chat is archived or handoff is invalid', async () => {
    resetStore(scopeA, [{ ...originalSession, archived: true } as unknown as Session])
    const createMock = vi.mocked(window.agentsDock.sessions.create)
    render(<CaretakerContinuationDialog open onOpenChange={vi.fn()} link={{ scope: scopeA, binding, session: originalSession.id }} initialMemory={sampleMemory} />)
    fireEvent.click(screen.getByRole('button', { name: '创建接续聊天' }))
    expect(await screen.findByText(/已归档或不存在/)).toBeVisible()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('keeps original chat and draft untouched when session creation fails', async () => {
    vi.mocked(window.agentsDock.sessions.create).mockRejectedValue(new Error('network timeout'))
    render(<CaretakerContinuationDialog open onOpenChange={vi.fn()} link={{ scope: scopeA, binding, session: originalSession.id }} initialMemory={sampleMemory} />)
    fireEvent.click(screen.getByRole('button', { name: '创建接续聊天' }))
    expect(await screen.findByText(/创建接续聊天失败：network timeout/)).toBeVisible()
    expect(useAppStore.getState().drafts[originalSession.id]).toBe('原始未发送草稿')
  })

  it('persists return banner only on the matching server scope', () => {
    saveContinuationLink(scopeA, 'sess_cont_1', {
      originalSessionId: originalSession.id,
      host: 'gpu-box-1',
      version: 'maintenance-12-v1'
    })
    const { rerender } = render(<CaretakerMemory sessionId="sess_cont_1" />)
    expect(screen.getByText('接续自大管家原聊天')).toBeVisible()
    expect(screen.getByRole('button', { name: '回到原聊天' })).toBeVisible()

    // Switching to another server hides the banner
    act(() => { resetStore(scopeB) })
    rerender(<CaretakerMemory sessionId="sess_cont_1" />)
    expect(screen.queryByText('接续自大管家原聊天')).not.toBeInTheDocument()
  })

  it('builds honest continuation draft text', () => {
    const draft = buildContinuationDraft(sampleMemory, 'HP 3090 大管家')
    expect(draft).toContain('HP 3090 大管家')
    expect(draft).toContain('未迁移完整原生聊天记录')
    expect(draft).toContain('maintenance-12-v1')
  })
})
