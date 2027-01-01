import type { ManagementManagerFile, ManagementManagerFileContent, WorkspaceProfileScope } from '@shared/types'
import { checkedText } from './management-draft'

export const deskDocuments = ['00-index.md', '01-current-state.md', '03-handoff.md'] as const
const maxBytes = 64 * 1024

// Excerpts are plain, attributed text. Never render links, task prompts, model
// settings, arbitrary Markdown, or turn claims in a memory file into approval.
const sensitive = /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]|(?:https?|wss?):\/\/|(?:\d{1,3}\.){3}\d{1,3}\b|[\w.+-]+@[\w.-]+\.[a-z]+|[a-f0-9]{32,}|[a-z0-9_+/=-]{56,}|\b(?:sk-|sess_|ghp_|bearer |accessToken)|(?:密钥|密码|令牌|secret|password|api[ _-]?key|token)\s*[:=：]|-----BEGIN|<\/?\w+[^>]*>|\]\(/i
const excerpt = (s?: string) => {
  if (!s || s.length > 300 || sensitive.test(s)) return
  return s.replace(/\s+/g, ' ').trim() || undefined
}
const lines = (s: string) => s.split(/\r?\n/).map(line => line.trim().replace(/^[-*+]\s+/, ''))
function field(rows: string[], ...labels: string[]) {
  for (const name of labels) {
    for (const line of rows) {
      if (!line.startsWith(name)) continue
      const match = line.slice(name.length).match(/^(?:\s*[:：·]\s*|\s+)(.+)$/)
      if (match) return match[1].trim()
    }
  }
}

function requireMatch(value: unknown): asserts value {
  if (!value) throw new Error('管家文档无法核实')
}
const evidencePath = /^evidence\/(?:[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\/){0,2}[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.(?:md|json|txt|yaml|yml|tsv)$/u

function evidenceLinks(rows: string[], files: ManagementManagerFile[]) {
  const references = new Set<string>()
  for (const line of rows) {
    const source = field([line], '回执', '证据', '证据入口') ?? (line.startsWith('evidence/') ? line : '')
    for (const token of source.split(/[\s（），。、,；;`]+/)) {
      if (token.length < 240 && evidencePath.test(token) && !sensitive.test(token)) references.add(token)
    }
  }
  // Resolve exact list entries only. A document cannot add paths to the UI.
  return [...references].flatMap(name => {
    const matches = files.filter(f => f.relative_path === name)
    return matches.length === 1 ? matches : []
  }).slice(0, 4)
}

const id = /^([\p{L}\p{N}_.-]{1,100})(?:$|[\s（(，,])/u
const versionTitle = /^#\s*(?:现状|交接|当前状态)\s*[（(]([\w.-]+-v\d+)[）)]/
const versionToken = /(?:^|\s)([a-zA-Z][\w.-]*-v\d+)(?=\s|$)/

export async function loadDesk(scope: WorkspaceProfileScope, host: string, caretaker: string | undefined, files: ManagementManagerFile[],
  reader?: (name: string) => Promise<ManagementManagerFileContent>) {
  const docs = deskDocuments.map(name => {
    const listed = files.filter(f => f.relative_path === name)
    requireMatch(listed.length === 1 && listed[0].size_bytes > 0 && listed[0].size_bytes <= maxBytes)
    return listed[0]
  })
  const [index, state, handoff] = await Promise.all(docs.map(async listed => {
    const file = await (reader ? reader(listed.relative_path) : window.agentsDock.management.managerFile(scope, listed.relative_path))
    const content = checkedText(file, listed.relative_path)
    requireMatch(file.read_only === true && file.modified_at === listed.modified_at && file.size_bytes === listed.size_bytes
      && new TextEncoder().encode(content).length === listed.size_bytes && content.trim().length > 0)
    return lines(content)
  }))
  const machine = index[0].match(/^#+ .*?\(`([^`]+)`\) 机器大管家记忆索引$/)?.[1]
  requireMatch(machine && machine.toLowerCase() === host.toLowerCase())
  const identity = field(index, '身份', '管家')?.match(id)?.[1]
  requireMatch(identity && !sensitive.test(identity) && (!caretaker || caretaker === identity))
  for (const document of [state, handoff]) {
    const owner = field(document, '身份', '管家')
    if (owner) requireMatch(owner.match(id)?.[1] === identity)
  }

  // The compact workstation format uses revision=… and Markdown headings.
  // Aligned plain text puts the revision in the title or the “最新” row.
  const versions = new Set([
    index.find(line => /revision=/.test(line))?.match(/revision=([\w.-]+-v\d+)/)?.[1],
    state[0].match(versionTitle)?.[1] ?? state[0].match(versionToken)?.[1],
    handoff[0].match(versionTitle)?.[1] ?? field(handoff, '最新')?.match(versionToken)?.[1]
  ].filter(Boolean))
  requireMatch(versions.size <= 1)
  const verified = field(state, '目录核对通过')
  const pending = state.findIndex(line => /^(仍待复核|待核实|尚待核实)$/.test(line))
  const summary = excerpt(field(state, '摘要', '现状', '已确认基线', '已核对', '已完成', '环境选择')
    ?? (verified ? '目录核对通过 · ' + verified : field(handoff, '最新', '承接')))
  const next = excerpt(field(handoff, '下一步', '唯一下一步') ?? field(index, '下一步', '唯一下一步'))
  const unknown = excerpt(field(state, '待核实', '仍待复核', '尚缺依据', '当前与上次成功', '保留未知')
    ?? (pending >= 0 ? state.slice(pending + 1).find(Boolean) : undefined))
  const limit = excerpt(field(handoff, '边界', '复核边界', '约束')
    ?? handoff.find(s => /^(?:禁止|不得)/.test(s)) ?? field(index, '边界', '范围'))
  return {
    identity, revision: excerpt([...versions][0]), summary, next, unknown, limit,
    evidence: evidenceLinks([...handoff, ...state, ...index], files),
    state: docs[1], handoff: docs[2], plan: files.find(f => f.relative_path === '02-active-plan.md')
  }
}
export type DeskReport = Awaited<ReturnType<typeof loadDesk>>
