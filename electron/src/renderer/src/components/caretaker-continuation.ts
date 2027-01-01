import type { WorkspaceProfileScope } from '@shared/types'
import { handoffText, type ChatMemory } from './caretaker-chat'

const STORAGE_KEY = 'starwharf:caretaker-continuations:v1'
const MAX_ENTRIES = 100

export interface CaretakerContinuationLink {
  originalSessionId: string
  host: string
  version: string
  createdAt: string
}

type StoredMap = Record<string, CaretakerContinuationLink>

function storageKey(scope: WorkspaceProfileScope, sessionId: string): string | null {
  if (!scope.profileId || !scope.serverIdentity || !sessionId) return null
  return `${scope.profileId}::${scope.serverIdentity}::${sessionId}`
}

function readAll(): StoredMap {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: StoredMap = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue
      const item = v as Partial<CaretakerContinuationLink>
      if (
        typeof item.originalSessionId === 'string' && item.originalSessionId &&
        typeof item.host === 'string' && item.host &&
        typeof item.version === 'string' && item.version &&
        typeof item.createdAt === 'string' && item.createdAt
      ) {
        out[k] = {
          originalSessionId: item.originalSessionId,
          host: item.host,
          version: item.version,
          createdAt: item.createdAt
        }
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeAll(map: StoredMap): void {
  try {
    const entries = Object.entries(map)
      .sort((a, b) => Date.parse(b[1].createdAt) - Date.parse(a[1].createdAt))
      .slice(0, MAX_ENTRIES)
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    // Ignore storage quota/disabled errors; the continuation chat itself still works.
  }
}

export function saveContinuationLink(
  scope: WorkspaceProfileScope,
  continuationSessionId: string,
  link: Omit<CaretakerContinuationLink, 'createdAt'>
): void {
  const key = storageKey(scope, continuationSessionId)
  if (!key) return
  const all = readAll()
  all[key] = { ...link, createdAt: new Date().toISOString() }
  writeAll(all)
}

export function readContinuationLink(
  scope: WorkspaceProfileScope | null | undefined,
  sessionId: string
): CaretakerContinuationLink | null {
  if (!scope) return null
  const key = storageKey(scope, sessionId)
  if (!key) return null
  return readAll()[key] ?? null
}

export function buildContinuationDraft(
  memory: ChatMemory,
  originalTitle: string
): string {
  const header = [
    `【接续自大管家原聊天：${originalTitle || memory.host}（仅带入交接摘要，未迁移完整原生聊天记录）】`,
    `请先核对以下交接信息后再继续协助讨论，不要直接执行旧任务或修改文件/环境/训练。`
  ].join('\n')
  return `${header}\n\n${handoffText(memory)}`
}
