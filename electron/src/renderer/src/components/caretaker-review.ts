import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { z } from 'zod'

const timestamp = z.string().refine(s => Number.isFinite(Date.parse(s)))
const label = z.string().regex(/^[\p{L}\d_.-]{1,100}$/u)
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const identity = z.object({ host: label, caretaker_id: label, task_id: label, revision: label })
const keys = identity.keyof().options
export const taskSchema = identity.extend({
  parent: label, issued_at: timestamp, source_time: timestamp, row_count: count,
  scope: z.object({
    roots: z.array(z.string()), max_depth: count, max_projects: count,
    excluded_directory_count: count, truncated: z.boolean()
  }),
  request: z.string().trim().min(1)
})
const digest = z.string().regex(/^[\da-f]{64}$/i)
const receiptSchema = identity.partial().extend({
  finished_at: timestamp, rc: z.number().int(), status: z.string().nullable(), size: count,
  response_sha256: digest.optional()
})
export type Task = z.infer<typeof taskSchema>
export type Receipt = z.infer<typeof receiptSchema>

export function readReceipt(value: unknown, task: Task) {
  const r = receiptSchema.parse(value)
  if (Date.parse(r.finished_at) < Date.parse(task.issued_at)
    || keys.some(k => r[k] !== undefined && task[k] !== r[k])) throw new Error()
  return { ...r, completeIdentity: keys.every(k => r[k] !== undefined) }
}

export function isParentTask(value: unknown, task: Task) {
  const previous = taskSchema.parse(value)
  return keys.every(k => previous[k] === (k === 'revision' ? task.parent : task[k]))
    && previous.revision !== task.revision && Date.parse(previous.issued_at) <= Date.parse(task.issued_at)
}

// The prompt can contain private instructions and project paths. Only render fixed labels.
const requirements: [RegExp, string][] = [
  [/^清单对账/, '逐项核对扫描编号'],
  [/^清单数量/, '补充归属证据，分开评估角色和课题'],
  [/^分类质量/, '核实分类和仓库边界'],
  [/^环境/, '区分环境实证、推断和未知项'],
  [/^查对父层/, '核对父目录和额外登记项'],
  [/^(请恢复|交接)/, '恢复交接并说明差异与缺口']
]
export function requestSummary(s: string) {
  return Array.from(s.matchAll(/^\s*(\d{1,3})[.、)]\s*([^\n]+)/gm), ([, number, title]) =>
    number + '. ' + (requirements.find(([pattern]) => pattern.test(title))?.[1] ?? '请核对该项返工要求'))
}

const groups = z.array(z.object({ rows: z.string().min(1) }))
const levels = z.array(z.enum(['V', 'A', 'U']))
const replySchema = identity.extend({
  parent: label.optional(),
  environment: z.array(z.object({ status: z.enum(['verified', 'assumption', 'unknown']) }))
})
const correction = identity.extend({
  parent: label, group_updates: groups.min(1), groups: z.never().optional(),
  environment: z.never().optional(), levels: z.never().optional(),
  scan_request: z.record(z.string(), z.unknown()).nullable(), changes: z.unknown(), handoff: z.unknown()
})
const full = replySchema.extend({
  groups, group_updates: z.never().optional(), pending_review: z.array(z.unknown()),
  inferred_parents: z.array(z.unknown()), extra_items: z.array(z.unknown())
})
const patch = replySchema.extend({
  parent: label, groups: z.never().optional(), group_updates: groups,
  levels: z.object({ role_status: levels, topic_status: levels }), topic_cards: z.array(z.unknown())
})

// Merge intervals instead of expanding potentially huge ranges from a remote file.
function coverage(rows: z.infer<typeof groups>, count: number) {
  const ranges = rows.flatMap(group => group.rows.split(',').map(part => {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part.trim())
    if (!match) throw new Error()
    const first = Number(match[1]), last = Number(match[2] ?? match[1])
    if (first < 1 || last < first || last > count) throw new Error()
    return { first, last }
  })).sort((a, b) => a.first - b.first)
  let end = 0, covered = 0, overlap = false
  for (const { first, last } of ranges) {
    if (first <= end) overlap = true
    covered += Math.max(0, last - Math.max(end, first - 1))
    end = Math.max(end, last)
  }
  return '编号覆盖 ' + covered + '/' + count + ' · 缺 ' + (count - covered) + ' 条 · ' + (overlap ? '存在重复' : '无重复')
}

function evidence(values: string[]) {
  return '有依据 ' + values.filter(s => s === 'V' || s === 'verified').length
    + ' · 推断 ' + values.filter(s => s === 'A' || s === 'assumption').length
    + ' · 未知 ' + values.filter(s => s === 'U' || s === 'unknown').length
}

export function checkedReply(value: unknown, receipt: Receipt) {
  const { response } = z.object({ response: z.string() }).parse(value)
  if ([...response].length !== receipt.size || (receipt.response_sha256
    && bytesToHex(sha256(utf8ToBytes(response))) !== receipt.response_sha256.toLowerCase())) throw new Error()
  return JSON.parse(response)
}

export function replySummary(value: unknown, task: Task, receipt: Receipt) {
  const reply = z.union([full, patch, correction]).parse(checkedReply(value, receipt))
  if (keys.some(k => reply[k] !== task[k]) || (reply.parent !== undefined && reply.parent !== task.parent)) throw new Error()
  if ('scan_request' in reply) {
    const rows = reply.group_updates.map(g => g.rows)
    if (new Set(rows).size !== rows.length) throw new Error()
    return ['证据更正 · 修订 ' + rows.length + ' 组 · 沿用上版环境与课题卡',
      coverage(reply.group_updates, task.row_count).split(' · ')[0].replace('编号覆盖', '更正涉及'),
      reply.scan_request ? '管家提出重扫请求，是否执行请核对采集回执。' : '未提出重扫请求。']
  }
  const env = '环境关系 ' + reply.environment.length + ' 条 · ' + evidence(reply.environment.map(e => e.status))
  if (reply.group_updates) {
    const { role_status, topic_status } = reply.levels
    if (role_status.length !== topic_status.length) throw new Error()
    return [
      '增量补证 · 修订 ' + reply.group_updates.length + ' 组 · 课题档案 ' + reply.topic_cards.length + ' 份，不替代已登记清单。',
      '角色 · ' + evidence(role_status), '课题 · ' + evidence(topic_status), env
    ]
  }
  return [
    '分组 ' + reply.groups.length + ' 组 · ' + coverage(reply.groups, task.row_count),
    '待查回应 ' + reply.pending_review.length + ' 项 · 推断父目录 ' + reply.inferred_parents.length + ' 个 · 额外登记 ' + reply.extra_items.length + ' 项',
    env
  ]
}

const walk = z.object({ visited: count, depth_boundary_visits: count, permission_errors: count, other_errors: count })
const auditTask = taskSchema.extend({
  parent_response_sha256: digest, scan_sha256: digest.optional(),
  scope: taskSchema.shape.scope.extend({ necessary_walk: walk.optional() })
})
const scanReceipt = taskSchema.shape.scope.extend({
  old_generated_at: timestamp, new_started: timestamp, new_generated_at: timestamp,
  requested_by: digest, scanner_sha256: digest, scan_sha256: digest.optional()
})
const absolute = z.string().regex(/^\/(?!\/)/).refine(p => !/[\x00-\x1f]|\/\/|\/(?:\.{1,2}|isolated-drill)(?:\/|$)|\/$/.test(p))
const changes = z.array(z.union([absolute, z.object({ path: absolute }).transform(item => item.path)]))
const auditBody = identity.extend({
  parent: label,
  audit: z.object({
    previous_count: count, current_count: count, added: changes, missing: changes, changed: changes,
    dirty_old_row_ids: z.array(count.positive()), need_reclassify: z.boolean(), corrections: z.array(z.unknown()),
    scan_receipt: scanReceipt, necessary_files: z.object({ matches: z.array(z.unknown()), walk_stats: walk })
  }),
  fixture: z.unknown()
})

// Only the execution receipt binds this replay to a reply. Never infer that a
// proposed undo was performed, or equate the scanner hash with the snapshot.
const replayReceipt = identity.extend({
  kind: z.literal('isolated-replay'), version: z.literal(1), parent: label, response_sha256: digest,
  scan_sha256: digest, stable_rows: digest, real_activation: z.literal(false),
  runs: count.positive(), restored_count: count.positive(), trial_count: count.positive(),
  restored_topic: label,
  events: z.tuple([z.literal('submit'), z.literal('approve'), z.literal('correct'), z.literal('approve'),
    z.literal('submit'), z.literal('approve'), z.literal('rollback')])
})
const proposal = z.object({
  isolated: z.literal(true), undo: z.object({ target: z.literal('prior_corrected') }),
  items: z.array(z.object({ path: absolute, topic: label, candidate_topic: label })),
  conflicts: z.array(z.object({ path: absolute, human_locked_topic: label }))
})

export function auditSummary(dir: string, host: string, input: unknown, ack: unknown, result: unknown) {
  const task = auditTask.parse(input)
  const receipt = readReceipt(ack, task)
  if (task.host !== host || task.revision !== dir || !receipt.completeIdentity || receipt.rc !== 0
    || receipt.status !== 'SUCCESS' || !receipt.response_sha256) throw new Error()
  const body = auditBody.parse(checkedReply(result, receipt))
  const audit = body.audit
  const scan = audit.scan_receipt
  const stats = audit.necessary_files.walk_stats
  const changed = [...audit.added, ...audit.missing, ...audit.changed]
  const dirty = audit.dirty_old_row_ids
  const common = audit.previous_count - audit.missing.length
  if (keys.some(k => body[k] !== task[k]) || body.parent !== task.parent
    || scan.requested_by !== task.parent_response_sha256 || scan.new_generated_at !== task.source_time
    || Date.parse(scan.old_generated_at) > Date.parse(scan.new_started)
    || Date.parse(scan.new_started) > Date.parse(task.source_time) || Date.parse(task.source_time) > Date.parse(task.issued_at)
    || !scan.roots.length || JSON.stringify(scan.roots) !== JSON.stringify(task.scope.roots)
    || (['max_depth', 'max_projects', 'excluded_directory_count', 'truncated'] as const).some(k => scan[k] !== task.scope[k])
    || (task.scope.necessary_walk && JSON.stringify(stats) !== JSON.stringify(task.scope.necessary_walk))
    || (task.scan_sha256 && scan.scan_sha256 && task.scan_sha256 !== scan.scan_sha256)
    || task.row_count !== audit.current_count || task.row_count > scan.max_projects
    || common < audit.changed.length || common + audit.added.length !== audit.current_count
    || new Set(changed).size !== changed.length || changed.some(path => !scan.roots.some(root =>
      root === '/' || path === root || path.startsWith(root + '/')))
    || dirty.length > common || new Set(dirty).size !== dirty.length || dirty.some(n => n > audit.previous_count)) throw new Error()
  return {
    task, receipt, scan, audit, stats,
    replay(value: unknown) {
      const proof = replayReceipt.parse(value)
      const sample = proposal.parse(body.fixture)
      const locked = sample.conflicts.find(c => c.human_locked_topic === proof.restored_topic)
      if (keys.some(k => proof[k] !== task[k]) || proof.parent !== task.parent || proof.response_sha256 !== receipt.response_sha256
        || (task.scan_sha256 && task.scan_sha256 !== proof.scan_sha256)
        || (scan.scan_sha256 && scan.scan_sha256 !== proof.scan_sha256)
        || proof.trial_count !== sample.items.length || proof.restored_count > proof.trial_count
        || new Set(sample.items.map(item => item.path)).size !== proof.trial_count
        || !locked || !sample.items.some(i => i.path === locked.path && i.topic === locked.human_locked_topic && i.topic === i.candidate_topic)) throw new Error()
      return '隔离撤销演练 · 回放 ' + proof.runs + ' 次 · 试用 ' + proof.trial_count + ' 条 → 恢复人工纠正后的 ' + proof.restored_count + ' 条'
    }
  }
}
