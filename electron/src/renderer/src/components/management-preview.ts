import { z } from 'zod'
import type { ManagementManagerFileContent } from '@shared/types'
import { checkedText, type Draft } from './management-draft'
import { readReceipt, taskSchema } from './caretaker-review'

const text = z.string().refine(s => !!s.trim() && !s.includes('\0'))
const unique = (values: unknown[]) => new Set(values).size === values.length
const refs = z.array(text).refine(unique)
const status = z.enum(['verified', 'assumption', 'unknown'])
const number = z.number().int().positive()
const count = z.number().int().nonnegative()
const pathLabel = text.refine(s => s.startsWith('/') && !/[\x00-\x1f{}*?]|\/\/|\/(?:\.{1,2}|isolated-drill)(?:\/|$)|\/$/.test(s))
const scope = taskSchema.shape.scope.extend({
  roots: z.array(z.union([pathLabel, z.literal('/')])).min(1).refine(unique),
  excluded_directory_names: refs.optional(), skips_hidden_and_linked_directories: z.boolean().optional(),
  necessary_walk: z.object({ visited: count, depth_boundary_visits: count, permission_errors: count, other_errors: count }).strict().optional()
}).strict().refine(s => !s.excluded_directory_names || s.excluded_directory_names.length === s.excluded_directory_count)
const previewTask = taskSchema.extend({ scope })
const row = z.object({ path: pathLabel, markers: refs, dirty: z.boolean().nullable(), git_branch: text.nullable() }).strict()
const group = z.object({
  rows: text, primary_category: text, role: text, topic: text, basis: text, uncertainty: text,
  refs, role_status: status, topic_status: status
}).strict()
const link = z.object({ row: number, env: text, target: text, status, scope: text, basis: text }).strict()
const card = z.object({
  id: text, name: text, entry: pathLabel, refs, env_rows: z.array(number).refine(unique),
  progress: text, next: text, basis: text
}).strict()
const schema = z.object({
  schema_version: z.literal('starwharf.preview.v1'), host: text, caretaker_id: text, task_id: text,
  revision: text, registry_revision: text, response_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  scan_source: z.object({ generated_at: text, scope }).strict(),
  groups: z.array(group), rows: z.array(row).nonempty().max(500), environment: z.array(link),
  topic_cards: z.array(card).nonempty()
}).strict()

export const previewPath = /^evidence\/trial-\d+-v\d+\/preview\.json$/
export const evidenceLabel = { verified: '有依据', assumption: '推断', unknown: '未知' }
export type ReviewedRow = z.infer<typeof row> & { number: number; group: z.infer<typeof group> }
export type Preview = ReturnType<typeof parsePreview> & { effective?: boolean }

function inScope(path: string, scan: z.infer<typeof scope>) {
  return scan.roots.some(root => {
    if (path === root) return true
    const prefix = root === '/' ? root : root + '/'
    if (!path.startsWith(prefix)) return false
    const parts = path.slice(prefix.length).split('/')
    return parts.length <= scan.max_depth && parts.every(part =>
      !(scan.skips_hidden_and_linked_directories && part.startsWith('.')) && !scan.excluded_directory_names?.includes(part))
  })
}

// A row can describe multiple targets. Explicit topic labels take precedence
// over secondary registry references. No topic can be inferred from row alone.
function environmentIndex(environment: z.infer<typeof link>[], draft: Draft) {
  const topics = new Set(draft.summary.major_candidate_topics)
  const registered = new Map(draft.items.map(i => [i.id, i]))
  const tokens = (s: string) => s.split(/[\s:：/、,，;；()（）\[\]【】|+]+/u).filter(Boolean)
  return environment.map(relation => {
    const target = relation.target.trim()
    const names = tokens(target)
    const prefix = tokens(target.split(/[:：]/, 1)[0]).filter(id => topics.has(id))
    const explicit = prefix.length ? prefix : names.filter(id => topics.has(id))
    const owners = new Set(explicit)
    const registrations = new Set(names.filter(name => registered.has(name)))
    if (!owners.size) {
      for (const name of registrations) {
        const item = registered.get(name)
        if (!item) continue
        if (topics.has(item.candidate_topic)) owners.add(item.candidate_topic)
        else for (const ref of item.shared_references) if (topics.has(ref)) owners.add(ref)
      }
    }
    return { relation, owners, registrations }
  })
}

// Never apply historic row numbers to the current scan. Both order and membership can change.
export function parsePreview(path: string, files: ManagementManagerFileContent[], draft: Draft) {
  const read = (index: number, name: string) => JSON.parse(checkedText(files[index], path.replace(/preview\.json$/, name)))
  const data = schema.parse(read(0, 'preview.json'))
  const task = previewTask.parse(read(1, 'task.json'))
  const receipt = readReceipt(read(2, 'receipt.json'), task)
  const check = (valid: boolean) => { if (!valid) throw new Error('补证记录与关联任务或登记不一致。') }
  check(previewPath.test(path) && draft.host === data.host && draft.caretaker_id === data.caretaker_id
    && data.registry_revision === draft.revision && receipt.completeIdentity && receipt.rc === 0 && receipt.size > 0
    && receipt.status === 'SUCCESS' && receipt.response_sha256 === data.response_sha256
    && (['host', 'task_id', 'revision', 'caretaker_id'] as const).every(key => task[key] === data[key])
    && data.scan_source.generated_at === task.source_time && data.rows.length === task.row_count
    && data.rows.length <= task.scope.max_projects && JSON.stringify(data.scan_source.scope) === JSON.stringify(task.scope))
  const ids = new Map(draft.items.map(i => [i.id, i]))
  const exact = new Map(draft.items.map(i => [i.path, i.id]))
  const targets = environmentIndex(data.environment, draft)
  const envRows = new Set(data.environment.map(e => e.row))
  const cards = new Map(data.topic_cards.map(c => {
    check(draft.summary.major_candidate_topics.includes(c.id) && c.refs.every(id => {
      const item = ids.get(id)
      return !!item && (item.candidate_topic === c.id || item.shared_references.includes(c.id))
    }) && c.refs.some(id => ids.get(id)?.path === c.entry) && c.env_rows.every(n => envRows.has(n)))
    const candidates = targets.filter(t => c.env_rows.includes(t.relation.row))
    const links = candidates.filter(t => t.owners.has(c.id)).map(t => t.relation)
    const unresolved = candidates.filter(t => !t.owners.size).length
    return [c.id, { ...c, links, unresolved }]
  }))
  check(cards.size === data.topic_cards.length && cards.size === draft.summary.major_candidate_topics.length)
  // Project evidence requires an explicit registry ID in a target. A topic
  // can span unrelated repositories and the entry point is not a default.
  const projectLinks = new Map<string, z.infer<typeof link>[]>()
  for (const { relation, owners, registrations } of targets) {
    for (const id of registrations) {
      const item = ids.get(id)!
      if (![item.candidate_topic, ...item.shared_references].some(topic =>
        owners.has(topic) && cards.get(topic)?.env_rows.includes(relation.row))) continue
      const links = projectLinks.get(item.path) ?? []
      links.push(relation)
      projectLinks.set(item.path, links)
    }
  }
  const rows: ReviewedRow[] = []
  const paths = new Map<string, ReviewedRow>()
  for (const g of data.groups) {
    check(g.refs.every(id => ids.has(id)))
    let count = 0, changed = false
    for (const range of g.rows.split(',')) {
      check(/^\d{1,9}(-\d{1,9})?$/.test(range))
      const [first, last = first] = range.split('-').map(Number)
      check(first > 0 && last >= first && last <= data.rows.length)
      for (let n = first; n <= last; n++) {
        const source = data.rows[n - 1]
        const ref = exact.get(source.path)
        check(!paths.has(source.path) && (!ref || g.refs.includes(ref)) && inScope(source.path, task.scope))
        const item = { ...source, number: n, group: g }
        paths.set(source.path, item)
        rows[n - 1] = item
        changed ||= source.dirty === true
        count++
      }
    }
    check(!changed || count === 1)
  }
  check(paths.size === data.rows.length)
  return { cards, rows, paths, projectLinks, environment: data.environment, revision: data.revision, sampled: task.source_time,
    finished: receipt.finished_at, truncated: task.scope.truncated }
}
