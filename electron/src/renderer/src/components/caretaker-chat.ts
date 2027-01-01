import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { Session, WorkspaceProfileScope } from '@shared/types'
import type { LocalReview } from '@shared/management-review'
import { checkedReview } from './LocalReview'
import { checkedText } from './management-draft'
import { checkedReply, readReceipt, taskSchema } from './caretaker-review'
import { deskDocuments, loadDesk } from './caretaker-desk'

const fingerprint = (text: string) => bytesToHex(sha256(utf8ToBytes(text)))
const maintenance = /^maintenance-([1-9]\d{0,7})-v([1-9]\d{0,7})$/
const sessionId = /^sess_[a-f0-9]{16}$/
const ensure: (value: unknown) => asserts value = value => {
  if (!value) throw new Error('管家交接无法核实')
}

export function approvedChat(view: LocalReview | null) {
  if (!view?.active || !view.snapshot || view.pending) return null
  const last = view.decisions.findLast(d => d.action !== 'return')
  if (!last || last.revision !== view.active || last.version !== view.snapshot.version ||
    !['approve', 'rollback'].includes(last.action) ||
    !view.decisions.some(d => d.action === 'approve' && d.version === last.version)) return null
  const task = JSON.parse(view.snapshot.task)
  if ('source_session' in task || typeof task.source_session_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(task.source_session_sha256)) return null
  if (!checkedReview(view, view.host).index?.preview.effective) return null
  return { host: view.host, owner: view.caretaker, active: view.active, digest: String(task.source_session_sha256) }
}
export type ChatBinding = NonNullable<ReturnType<typeof approvedChat>>

export function findChat(binding: ChatBinding, sessions: Session[]) {
  const matches = sessions.filter(s => sessionId.test(s.id) && fingerprint(s.id) === binding.digest)
  const session = matches[0]
  return matches.length === 1 && !session.archived && session.backend === 'antigravity' ? session.id : null
}

export function sameChat(a: ChatBinding, b: ChatBinding | null) {
  return a.host === b?.host && a.owner === b.owner && a.active === b.active && a.digest === b.digest
}

// Resolve one published handoff rather than the newest task directory (it may still
// be running or returned). The local approval binds the chat, not the remote text.
export async function recoverChat(scope: WorkspaceProfileScope, binding: ChatBinding, session: string) {
  ensure(scope.serverIdentity && sessionId.test(session) && fingerprint(session) === binding.digest)
  const api = window.agentsDock.management
  const listed = await api.manager(scope)
  const files = listed.manager.files
  ensure(listed.version === 1 && listed.read_only === true && listed.manager.configured && files)
  const cache = new Map<string, string>()
  async function read(name: string) {
    const entries = files!.filter(f => f.relative_path === name)
    const f = entries[0]
    ensure(entries.length === 1 && f.size_bytes > 0 && f.size_bytes <= 262144 && f.modified_at && Number.isFinite(Date.parse(f.modified_at)))
    const file = await api.managerFile(scope, name)
    const text = checkedText(file, name)
    ensure(file.read_only === true && file.modified_at === f.modified_at && file.size_bytes === f.size_bytes && utf8ToBytes(text).length === f.size_bytes)
    cache.set(name, text)
    return file
  }
  const report = await loadDesk(scope, binding.host, binding.owner, files, read)
  const version = report.revision
  const match = version?.match(maintenance)
  ensure(match && version && report.summary && report.next && report.state.modified_at)
  const history = files.map(f => f.relative_path).filter(n => /^history\/\d{4}-\d\d-\d\d\.md$/.test(n)).sort().at(-1)
  ensure(history)
  const dir = 'evidence/' + version + '/'
  const plan = '02-active-plan.md'
  const [job, proof, result] = await Promise.all([
    read(dir + 'task.json'), read(dir + 'receipt.json'), read(dir + 'reply.json'), read(plan), read(history)
  ])
  const task = taskSchema.extend({ source_session: taskSchema.shape.host }).parse(JSON.parse(job.content))
  const receipt = readReceipt(JSON.parse(proof.content), task)
  ensure(receipt.completeIdentity && receipt.rc === 0 && receipt.status === 'SUCCESS' && receipt.response_sha256
    && task.revision === version && task.caretaker_id === binding.owner && task.host === binding.host
    && task.source_session === session && Date.parse(receipt.finished_at) <= Date.parse(report.state.modified_at) + 1000)
  const reply = checkedReply(JSON.parse(result.content), receipt)
  ensure(reply.revision === version && reply.task_id === task.task_id && reply.host === binding.host
    && reply.caretaker_id === binding.owner && reply.parent === task.parent)
  const memory = reply.memory
  for (const [key, name] of Object.entries({ index: deskDocuments[0], state: deskDocuments[1], handoff: deskDocuments[2], plan, history })) {
    const value = memory?.[key], actual = cache.get(name)?.trim()
    ensure(actual && typeof value === 'string' && new RegExp('(?:^|[^a-zA-Z0-9_-])' + version + '(?![a-zA-Z0-9_-])').test(value))
    ensure(key === 'history' ? (actual === value.trim() || actual.endsWith('\n' + value.trim())) : actual === value.trim())
  }
  return { host: binding.host, round: Number(match[1]), version, at: report.state.modified_at,
    summary: report.summary, next: report.next, unknown: report.unknown }
}
export type ChatMemory = Awaited<ReturnType<typeof recoverChat>>

export function handoffText(memory: ChatMemory) {
  return ['请按这份交接继续讨论。只作参考，不执行旧任务，不改文件、环境或训练。如有冲突请先指出。',
    '管家交接 · ' + memory.host + ' · ' + memory.version, '现状　' + memory.summary,
    '下一步　' + memory.next, ...(memory.unknown ? ['待核实　' + memory.unknown] : [])].join('\n')
}
