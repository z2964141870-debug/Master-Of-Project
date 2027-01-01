import { z } from 'zod'
import type { ManagementManagerFileContent } from '@shared/types'

const text = z.string().trim().min(1)
const labels = z.array(text)
const count = z.number().int().nonnegative()
const counts = z.record(text, count)
const trial = { isolated_test: z.literal(false).optional() }
const row = z.object({
  ...trial,
  id: text, path: z.string().min(1), primary_category: text, candidate_topic: text,
  shared_references: labels, role: text, evidence_level: text,
  evidence_sources: labels, pending_confirmation: z.boolean(),
  pending_reason: z.string().nullable(), unknowns: labels, deletable: z.literal(false),
  git: z.object({ branch: z.string().nullable(), dirty: z.string().nullable() })
})
const schema = z.object({
  ...trial,
  schema_version: z.enum(['starwharf.reconciliation.v1', 'starwharf.reconciliation.v2']),
  revision: text, task_id: text, caretaker_id: text, host: text,
  evidence_collected_at: text.refine(s => Number.isFinite(Date.parse(s))),
  snapshot_scope: z.object({ items_checked: count, baseline_truncated_at_depth_6: count.optional() }),
  summary: z.object({
    total_items: count, classified_non_pending_count: count, pending_confirmation_count: count,
    major_candidate_topics_count: count, major_candidate_topics: labels,
    primary_category_counts: counts, role_counts: counts, evidence_level_counts: counts,
    isolated_test_items_mixed_in_real_list: z.literal(0).optional()
  }),
  items: z.array(row)
})
export type DraftEntry = z.infer<typeof row>
export type Draft = z.infer<typeof schema>
export const revisionFile = /^evidence\/phase-(\d+)-reconciliation-v(\d+)\.json$/
export const revisionOrder = (a: string, b: string) => b.localeCompare(a, 'en', { numeric: true })

export function checkedText(file: ManagementManagerFileContent, path: string) {
  if (file.relative_path !== path || file.version !== 1 || !file.read_only || file.truncated !== false)
    throw new Error('文件不完整或来源不匹配，请在管家成果中核对。')
  return file.content
}

export function parseDraft(file: ManagementManagerFileContent, path: string, host: string, owner?: string): Draft {
  const match = revisionFile.exec(path)
  const parsed = schema.safeParse(JSON.parse(checkedText(file, path)))
  if (!parsed.success || !match) throw new Error('管家提交的格式不受支持。')
  const draft = parsed.data
  const { items, summary: s } = draft
  if (!host || draft.host !== host || (owner && owner !== draft.caretaker_id)
      || draft.revision !== 'phase-' + match[1] + '-v' + match[2])
    throw new Error('机器、管家或版本不匹配，已拒绝载入。')
  const unique = (values: string[]) => new Set(values).size === values.length
  const totalsMatch = (key: 'primary_category' | 'role' | 'evidence_level', expected: Record<string, number>) => {
    const map = new Map<string, number>()
    for (const item of items) map.set(item[key], (map.get(item[key]) ?? 0) + 1)
    return Object.keys(expected).length === map.size && [...map].every(([k, n]) => expected[k] === n)
  }
  const pending = items.filter(i => i.pending_confirmation).length
  if (items.length !== s.total_items || items.length !== draft.snapshot_scope.items_checked
      || pending !== s.pending_confirmation_count || items.length - pending !== s.classified_non_pending_count
      || !unique(items.map(i => i.id)) || !unique(items.map(i => i.path))
      || !unique(s.major_candidate_topics) || s.major_candidate_topics_count !== s.major_candidate_topics.length
      || s.major_candidate_topics.some(id => !items.some(i => i.candidate_topic === id || i.shared_references.includes(id)))
      || !totalsMatch('primary_category', s.primary_category_counts)
      || !totalsMatch('role', s.role_counts) || !totalsMatch('evidence_level', s.evidence_level_counts)
      || items.some(i => !i.path.startsWith('/') || i.path.endsWith('/') || /[\x00-\x1f]/.test(i.path) || /\/(?:\.{1,2}|isolated-drill)(?:\/|$)|\/\//.test(i.path)
        || i.id.startsWith('ISO-') || (draft.schema_version.endsWith('.v2') && /[{}*?]/.test(i.path))))
    throw new Error('登记条目、分类汇总或隔离边界校验失败。')
  return draft
}

// These are narrative annotations from the caretaker, never assignment rules.
// Only accept labelled rows from that caretaker's own evidence table.
export function topicNotes(markdown: string, draft: Draft) {
  const result = new Map<string, { name: string; links: string; environment: string }>()
  if (!markdown.split('\n').slice(0, 8).some(line => line.includes('`' + draft.caretaker_id + '`'))) return result
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('|')) continue
    const cells = line.split('|').slice(1, -1).map(s => s.replace(/\*\*|`/g, '').trim())
    if (cells.length !== 6 || !draft.summary.major_candidate_topics.includes(cells[0]) || !cells[1]) continue
    const [id, name, links, environment] = cells
    result.set(id, { name, links, environment })
  }
  return result
}

export function diffDraft(before: Draft, after: Draft) {
  const previous = new Map(before.items.map(i => [i.path, i]))
  const current = new Map(after.items.map(i => [i.path, i]))
  const changes: { item: DraftEntry; reason: string }[] = []
  for (const item of after.items) {
    const old = previous.get(item.path)
    if (!old) changes.push({ item, reason: '新增登记' })
    else {
      const fields = (['candidate_topic','primary_category','role','pending_confirmation','shared_references','evidence_level','pending_reason','evidence_sources','unknowns','git','id'] as const)
      const names = ['课题','主分类','角色','待确认','共享','证据等级','原因','依据','未知项','Git','编号']
      const reason = fields.flatMap((k, idx) => JSON.stringify(old[k]) === JSON.stringify(item[k]) ? [] :
        [names[idx] + '　' + JSON.stringify(old[k]) + ' → ' + JSON.stringify(item[k])]).join(' · ')
      if (reason) changes.push({ item, reason })
    }
  }
  for (const item of before.items) if (!current.has(item.path)) changes.push({ item, reason: '移出登记，磁盘状态未知' })
  return changes
}
