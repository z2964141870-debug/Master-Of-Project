import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { z } from 'zod'
import type { LocalReview } from '@shared/management-review'
import type { ManagementManagerFile, WorkspaceProfileScope } from '@shared/types'
import { checkedReview } from './LocalReview'
import { checkedReply, readReceipt, taskSchema } from './caretaker-review'
import { checkedText, revisionOrder } from './management-draft'

const path = /^evidence\/(maintenance-[1-9]\d{0,8}-v)([1-9]\d{0,8})\/task\.json$/
const folder = (revision: string) => 'evidence/' + revision + '/'
const siblings = ['task.json', 'receipt.json', 'reply.json']

// Listing is passive. An incomplete newer task must not hide a completed sample.
export function latestMaintenance(files: ManagementManagerFile[]): string | null {
  const paths = new Set(files.map(f => f.relative_path))
  const candidates: string[] = []
  for (const name of paths) {
    const match = path.exec(name)
    if (!match || Number(match[2]) < 3) continue
    const current = match[1] + match[2]
    const parent = match[1] + (Number(match[2]) - 1)
    if ([current, parent].every(dir => siblings.every(file => paths.has(folder(dir) + file)))
      && paths.has(folder(parent) + 'env-receipt.json')
      && paths.has(folder(match[1] + (Number(match[2]) - 2)) + 'receipt.json')) candidates.push(current)
  }
  return candidates.sort(revisionOrder)[0] ?? null
}

const unique = (values: unknown[]) => new Set(values).size === values.length
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const timestamp = z.iso.datetime({ offset: true })
const label = taskSchema.shape.host
const identity = taskSchema.pick({ host: true, caretaker_id: true, task_id: true, revision: true })
const task = taskSchema.extend({
  scope: taskSchema.shape.scope.catchall(z.unknown()),
  issued_at: timestamp, source_time: timestamp, source_session: label, input_sha256: digest,
  parent_response_sha256: digest, sample_sha256: digest.optional()
})
const receipt = identity.extend({
  conversation_id: label, finished_at: timestamp, rc: z.literal(0), status: z.literal('SUCCESS'),
  size: z.number().int().positive(), response_sha256: digest,
  step_types: z.tuple([z.literal('agent_response'), z.literal('user_input')]), error_categories: z.tuple([])
})
const text = z.string().min(1).max(512).refine(s => !!s.trim() && !/[\x00-\x08\x0b-\x1f\x7f]/.test(s))
const rowNumbers = z.array(z.number().int().positive()).min(1).max(32).refine(unique)
const preview = z.object({
  source: z.string().min(1), destination: z.null(), rationale: text, references: text, processes: text,
  conflicts: text, snapshot: text, rollback: text, stop: text
}).strict()
const proposal = z.object({ topic: label, rows: rowNumbers })
const common = identity.extend({ parent: label, organization_preview: preview })
const request = common.extend({
  environment_proposal: proposal.extend({ operation: z.literal('venv_directory_metadata') })
})
const response = common.extend({
  sample_digest: digest, questions: z.array(text.max(75)).max(2).refine(unique),
  environment_proposal: proposal.extend({ evidence: text, current: text, last_success: text, gaps: text })
})
const rowId = z.number().int().positive()
const followUpResponse = identity.extend({
  parent: label, sample_digest: digest,
  selection: z.object({
    topic: label, primary_row: rowId, retire_row: rowId, reason: text.max(190),
    entrypoint: text.max(130), runtime: text.max(130), next_check: text.max(130),
    stop: text.max(130), recovery: text.max(130)
  }).strict(),
  assignment: z.object({ item: label, path: z.string().min(1), topic: label, basis: text.max(150) }).strict()
})
const userDirection = /(?:^|[\s。；，：])用户(?:已)?(?:确认|指定|明确指定)/
export type MaintenanceChoice = Pick<z.infer<typeof followUpResponse>, 'revision' | 'selection' | 'assignment'> & {
  finishedAt: string
}
const packageName = z.string().regex(/^[a-z0-9_]{1,64}$/)
const distribution = z.object({
  name: packageName, version: z.string().regex(/^[0-9][a-zA-Z0-9_.+]{0,63}$/),
  editable_marker: z.boolean(), directory_mtime: timestamp
}).strict()
const layout = z.object({
  python_layout: z.string().regex(/^python3\.\d{1,2}$/),
  distributions: z.array(distribution).max(64).refine(ds => unique(ds.map(d => d.name + ':' + d.version)))
}).strict()
const row = z.object({
  basis: z.literal('directory names only'),
  layouts: z.array(layout).min(1).max(64).refine(ls => unique(ls.map(l => l.python_layout)))
}).strict()
const numberKey = z.string().regex(/^[1-9]\d{0,8}$/)
const sample = identity.extend({
  requested_by: digest, read_only: z.literal(true), started_at: timestamp, generated_at: timestamp,
  tool_sha256: digest, allowlist: z.array(packageName).min(1).max(32).refine(unique),
  paths: z.record(numberKey, z.string()), rows: z.record(numberKey, row),
  scope: z.literal('Only three venv lib directory names and directory timestamps. No config files, no project interpreter, no imports, no network.'),
  process_guard: z.literal('not requested, not performed, runtime unknown')
}).strict()

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error()
}

const keys = identity.keyof().options
type Identity = z.infer<typeof identity>
function same(actual: Identity, expected: Identity) {
  return keys.every(k => actual[k] === expected[k])
}

function validateReply<T extends Identity & { parent: string }>(documents: string[], schema: z.ZodType<T>) {
  const t = task.parse(JSON.parse(documents[0]))
  const r = receipt.parse(JSON.parse(documents[1]))
  readReceipt(r, t)
  const reply = schema.parse(checkedReply(JSON.parse(documents[2]), r))
  check(same(reply, t) && reply.parent === t.parent && Date.parse(t.source_time) <= Date.parse(t.issued_at))
  return { t, r, reply }
}

async function load(scope: WorkspaceProfileScope, host: string, files: ManagementManagerFile[], approved: LocalReview) {
  const revision = latestMaintenance(files)
  check(revision && approved.active && approved.snapshot && approved.host === host)
  const { index } = checkedReview(approved, host)
  check(index?.preview.effective)
  const decision = approved.decisions.find(d => d.revision === approved.active && d.action === 'approve')
  check(decision?.version === approved.snapshot.version)
  const pinned = taskSchema.extend({ source_session: label.optional() }).parse(JSON.parse(approved.snapshot.task))
  const [, prefix, version] = path.exec(folder(revision) + 'task.json')!
  const parent = prefix + (Number(version) - 1)
  const previous = prefix + (Number(version) - 2)
  async function read(name: string) {
    const listed = files.filter(f => f.relative_path === name)
    check(listed.length === 1)
    const file = await window.agentsDock.management.managerFile(scope, name)
    const content = checkedText(file, name)
    check(file.read_only === true && file.size_bytes === listed[0].size_bytes && file.modified_at === listed[0].modified_at
      && file.size_bytes === utf8ToBytes(content).length && file.size_bytes <= 262144)
    return content
  }
  // The minimal native snapshot may omit the source session. Resolve it only
  // from the pinned trial's own matching task, never from a maintenance reply.
  async function source() {
    if (pinned.source_session) return pinned.source_session
    const raw = await read(approved.snapshot!.previewPath.replace(/preview\.json$/, 'task.json'))
    const trial = taskSchema.extend({ source_session: label }).parse(JSON.parse(raw))
    check(same(trial, pinned) && trial.parent === pinned.parent && trial.source_time === pinned.source_time
      && trial.issued_at === pinned.issued_at && trial.row_count === pinned.row_count
      && JSON.stringify(trial.scope) === JSON.stringify(pinned.scope))
    return trial.source_session
  }
  const records = (dir: string) => Promise.all(siblings.map(file => read(folder(dir) + file)))
  const [child, prior, raw, first, session] = await Promise.all([
    records(revision), records(parent), read(folder(parent) + 'env-receipt.json'),
    read(folder(previous) + 'receipt.json'), source()
  ])
  const current = validateReply(child, response)
  const priorRecord = validateReply(prior, request)
  const before = receipt.parse(JSON.parse(first))
  const observed = sample.parse(JSON.parse(raw))
  const { t, r, reply } = current
  const priorTask = priorRecord.t
  const priorReceipt = priorRecord.r
  const sampleDigest = bytesToHex(sha256(utf8ToBytes(raw)))
  check(t.host === host && t.caretaker_id === approved.caretaker && t.revision === revision && t.parent === parent
    && same(priorTask, { ...t, revision: parent }) && priorTask.parent === previous
    && same(before, { ...t, revision: previous }) && same(observed, priorTask)
    && session === t.source_session && session === priorTask.source_session
    && unique([session, before.conversation_id, priorReceipt.conversation_id, r.conversation_id])
    && priorTask.parent_response_sha256 === before.response_sha256
    && t.parent_response_sha256 === priorReceipt.response_sha256 && observed.requested_by === priorReceipt.response_sha256
    && t.sample_sha256 === sampleDigest && reply.sample_digest === sampleDigest
    && t.source_time === priorTask.source_time && t.row_count === priorTask.row_count && t.row_count === pinned.row_count
    && JSON.stringify(t.scope) === JSON.stringify(priorTask.scope)
    && JSON.stringify(taskSchema.shape.scope.parse(t.scope)) === JSON.stringify(pinned.scope))
  const times = [pinned.source_time, t.source_time, before.finished_at, priorTask.issued_at, priorReceipt.finished_at,
    observed.started_at, observed.generated_at, t.issued_at, r.finished_at].map(s => Date.parse(s))
  check(times.every((n, i) => !i || (i === 1 || i === 6 ? n >= times[i - 1] : n > times[i - 1]))
    && Date.parse(decision.at) < Date.parse(before.finished_at))
  const { topic, rows: ids, ...environment } = reply.environment_proposal
  const requested = priorRecord.reply.environment_proposal
  const card = index.preview.cards.get(topic)
  check(card && requested.topic === topic && JSON.stringify(ids) === JSON.stringify(requested.rows)
    && Object.keys(observed.paths).length === ids.length && Object.keys(observed.rows).length === ids.length
    && unique(Object.values(observed.paths)))
  const rows = ids.map(id => {
    const path = observed.paths[id]
    const entry = observed.rows[id]
    check(path && entry && card.env_rows.includes(id))
    // Environment row IDs are not scan positions or registry item IDs.
    // Resolve through an explicit verified link, including a named venv suffix.
    const root = path.slice(0, path.lastIndexOf('/'))
    const name = path.slice(root.length + 1)
    const project = index.draft.items.find(i => i.path === root)
    check(project && card.refs.includes(project.id) && /^\.venv(?:-[\w.]+)?$/.test(name))
    const expected = 'venv:' + root.split('/').at(-1) + name.slice('.venv'.length)
    check(card.links.some(link => link.row === id && link.status === 'verified' && link.env === expected
      && index.preview.projectLinks.get(root)?.includes(link)))
    for (const layer of entry.layouts) {
      check(layer.distributions.every(d => observed.allowlist.includes(d.name)
        && Date.parse(d.directory_mtime) <= Date.parse(observed.generated_at)))
    }
    return { id, path, layouts: entry.layouts }
  })
  const preview = reply.organization_preview
  const sourceRow = index.preview.paths.get(preview.source)
  check(sourceRow && preview.source === priorRecord.reply.organization_preview.source
    && index.draft.items.some(i => i.path === preview.source && sourceRow.group.refs.includes(i.id)))
  // A decision starts a new task. Follow only the direct next round, never
  // a similarly named file, a draft, or a remote claim of reviewer approval.
  const next = 'maintenance-' + (Number(prefix.slice('maintenance-'.length, -2)) + 1) + '-v1'
  const followUp = async (): Promise<MaintenanceChoice | null | undefined> => {
    if (!path.test(folder(next) + 'task.json')) return
    const listed = siblings.map(name => files.some(f => f.relative_path === folder(next) + name))
    if (!listed.some(Boolean)) return
    if (!listed.every(Boolean)) return null
    try {
      const documents = await records(next)
      const { t: job, r: proof, reply: answer } = validateReply(documents, followUpResponse)
      check(job.revision === next && job.parent === t.revision && job.task_id !== t.task_id
        && job.host === t.host && job.caretaker_id === t.caretaker_id && job.source_session === session
        && job.source_time === t.source_time && job.row_count === t.row_count
        && JSON.stringify(job.scope) === JSON.stringify(t.scope)
        && job.parent_response_sha256 === r.response_sha256
        && job.sample_sha256 === sampleDigest && answer.sample_digest === sampleDigest
        && Date.parse(job.issued_at) > Date.parse(r.finished_at)
        && unique([session, before.conversation_id, priorReceipt.conversation_id, r.conversation_id, proof.conversation_id]))
      const { selection, assignment } = answer
      const primary = rows.find(row => row.id === selection.primary_row)
      const retiring = rows.find(row => row.id === selection.retire_row)
      // Two environments of one project, not two repositories sharing a topic.
      check(selection.topic === topic && primary && retiring && primary !== retiring
        && primary.path.slice(0, primary.path.lastIndexOf('/')) === retiring.path.slice(0, retiring.path.lastIndexOf('/')))
      // This direction may resolve a missing association on the old topic card.
      // It does not rewrite the approved index or apply to any sibling path.
      check(assignment.path === preview.source && sourceRow.group.refs.includes(assignment.item)
        && index.draft.items.some(item => item.id === assignment.item && item.path === assignment.path)
        && index.preview.cards.has(assignment.topic)
        && userDirection.test(job.request) && userDirection.test(assignment.basis))
      return { revision: next, finishedAt: proof.finished_at, selection, assignment }
    } catch {
      // A partial upload or stale receipt must not invalidate the underlying sample.
      return null
    }
  }
  const choice = await followUp()
  return { revision, parent, finishedAt: r.finished_at, sampledAt: observed.generated_at, topic, rows,
    environment, preview, questions: choice ? [] : reply.questions, allowlist: observed.allowlist, sampleDigest,
    sourceRow: sourceRow.number, choice }
}

export type Maintenance = Awaited<ReturnType<typeof load>>

export async function loadMaintenance(scope: WorkspaceProfileScope, host: string,
  files: ManagementManagerFile[], approved: LocalReview): Promise<Maintenance> {
  try {
    return await load(scope, host, files, approved)
  } catch {
    throw new Error('维护任务、采样或生效索引不匹配，请刷新后核对。')
  }
}
