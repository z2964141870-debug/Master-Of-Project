import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LocalReview } from '@shared/management-review'
import type { ManagementManagerFile, Session, WorkspaceProfileScope } from '@shared/types'
import { approvedChat, findChat, handoffText, recoverChat, sameChat } from './caretaker-chat'
import { deskDocuments } from './caretaker-desk'
import { latestMaintenance, loadMaintenance } from './caretaker-maintenance'

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const scope = { profileId: 'test', serverIdentity: 'host-a', profileGeneration: 1 }
const at = (second: number) => '2026-01-01T00:00:' + String(second).padStart(2, '0') + 'Z'
const revision = (n: number) => 'maintenance-2-v' + n
const dir = (n: number) => 'evidence/' + revision(n) + '/'
const item = (relative_path: string, size_bytes = 1): ManagementManagerFile =>
  ({ path: relative_path, relative_path, size_bytes, modified_at: null })
const original = Object.getOwnPropertyDescriptor(window, 'agentsDock')
afterEach(() => {
  if (original) Object.defineProperty(window, 'agentsDock', original)
  else Reflect.deleteProperty(window, 'agentsDock')
})

function fixture() {
  const host = 'host-a', caretaker_id = 'fixture-agent', topic = 'TOPIC-1', root = '/work/demo'
  const source_session = 'isolated-session'
  const scan = { roots: ['/work'], max_depth: 2, max_projects: 10, excluded_directory_count: 1, truncated: false }
  const trial = { host, caretaker_id, task_id: 'trial', revision: 'phase-9-v1' }
  const registry = {
    ...trial, schema_version: 'starwharf.reconciliation.v2', revision: 'phase-7-v2',
    evidence_collected_at: at(1), snapshot_scope: { items_checked: 1 },
    summary: { total_items: 1, classified_non_pending_count: 1, pending_confirmation_count: 0,
      major_candidate_topics_count: 1, major_candidate_topics: [topic], primary_category_counts: { source: 1 },
      role_counts: { code: 1 }, evidence_level_counts: { verified: 1 } },
    items: [{ id: 'REF', path: root, primary_category: 'source', candidate_topic: topic, shared_references: [],
      role: 'code', evidence_level: 'verified', evidence_sources: ['fixture'], pending_confirmation: false,
      pending_reason: null, unknowns: [], deletable: false, git: { branch: null, dirty: null } }]
  }
  const paths = { '7': root + '/.venv', '8': root + '/.venv-alt' }
  const preview = {
    ...trial, schema_version: 'starwharf.preview.v1', registry_revision: registry.revision, response_sha256: hash('trial'),
    scan_source: { generated_at: at(1), scope: scan },
    rows: [{ path: root, markers: [], dirty: null, git_branch: null }],
    groups: [{ rows: '1', refs: ['REF'], topic, role: 'code', primary_category: 'source',
      basis: 'fixture', uncertainty: 'unknown', role_status: 'verified', topic_status: 'assumption' }],
    topic_cards: [{ id: topic, name: 'demo', entry: root, refs: ['REF'], env_rows: [7, 8],
      progress: 'unknown', next: 'review', basis: 'fixture' }],
    environment: ['venv:demo', 'venv:demo-alt'].map((env, n) => ({ env, row: 7 + n, status: 'verified',
      target: topic + ': project (REF)', basis: 'fixture', scope: 'layout' }))
  }
  const pinned = { ...trial, source_session, issued_at: at(2), parent: 'phase-8-v1', source_time: at(1),
    scope: scan, row_count: 1, request: 'private-text' }
  const ok = { status: 'SUCCESS', rc: 0 }
  const active = 'review_' + 'a'.repeat(32)
  const approved: LocalReview = {
    host, caretaker: caretaker_id, active, head: active, pending: null, target: null, canWithdraw: true, changes: null,
    decisions: [{ at: at(5), action: 'approve', version: trial.revision, revision: active, reason: 'fixture' }],
    snapshot: { registryPath: 'evidence/phase-7-reconciliation-v2.json', previewPath: 'evidence/trial-8-v1/preview.json',
      registry: JSON.stringify(registry), preview: JSON.stringify(preview), task: JSON.stringify(pinned),
      receipt: JSON.stringify({ ...trial, ...ok, finished_at: at(3), size: 5, response_sha256: hash('trial') }),
      version: trial.revision }
  }
  const id = (n: number) => ({ host, caretaker_id, task_id: 'maint', revision: revision(n) })
  const proof = (n: number, response: string, finished: number) => ({
    ...id(n), ...ok, step_types: ['agent_response', 'user_input'], error_categories: [],
    size: [...response].length, conversation_id: 'agent-' + n, response_sha256: hash(response),
    finished_at: at(finished)
  })
  const first = proof(1, 'initial', 6)
  const plan = { source: root, destination: null, rationale: 'plan', references: 'refs', processes: 'unknown',
    conflicts: 'none', snapshot: 'none', rollback: 'unknown', stop: 'on error' }
  const proposal = { rows: [7, 8], topic }
  const second = { ...id(2), parent: revision(1), organization_preview: plan,
    environment_proposal: { ...proposal, operation: 'venv_directory_metadata' } }
  const distribution = { name: 'sample', version: '1.0.0', editable_marker: true, directory_mtime: at(2) }
  const row = { basis: 'directory names only', layouts: [{ python_layout: 'python3.11', distributions: [distribution] }] }
  const sample = {
    ...id(2), read_only: true, paths, allowlist: ['sample'], rows: { 7: row, 8: row },
    started_at: at(9), generated_at: at(10), tool_sha256: hash('sampler'),
    scope: 'Only three venv lib directory names and directory timestamps. No config files, no project interpreter, no imports, no network.',
    process_guard: 'not requested, not performed, runtime unknown'
  }
  const third = { ...id(3), parent: revision(2), organization_preview: { ...plan }, questions: ['which?'],
    environment_proposal: { ...proposal, evidence: '目录 🔎', current: 'unknown', last_success: 'unknown',
      gaps: 'runtime', request: 'private-text' }, memory: { plan: 'private-text' } }
  const records = new Map<string, string>()
  const write = (path: string, data: unknown) => records.set(path, JSON.stringify(data))
  const generate = () => {
    write('evidence/trial-8-v1/task.json', pinned)
    write(dir(1) + 'receipt.json', first)
    const job = { source_session, scope: scan, source_time: at(4), row_count: 1, request: 'private-text' }
    const prior = JSON.stringify(second)
    write(dir(2) + 'task.json', { ...id(2), ...job, parent: revision(1), issued_at: at(7),
      parent_response_sha256: first.response_sha256, input_sha256: hash('input2') })
    write(dir(2) + 'receipt.json', proof(2, prior, 8))
    write(dir(2) + 'reply.json', { response: prior })
    const raw = JSON.stringify({ ...sample, requested_by: hash(prior) }, null, 2)
    records.set(dir(2) + 'env-receipt.json', raw)
    const body = JSON.stringify({ ...third, sample_digest: hash(raw) }) + '\n'
    write(dir(3) + 'task.json', { ...id(3), ...job, parent: revision(2), issued_at: at(11),
      parent_response_sha256: hash(prior), input_sha256: hash('input3'), sample_sha256: hash(raw) })
    write(dir(3) + 'receipt.json', proof(3, body, 12))
    write(dir(3) + 'reply.json', { response: body })
  }
  generate()
  const read = vi.fn(async (s: WorkspaceProfileScope, name: string) => {
    expect(s).toBe(scope)
    const content = records.get(name)!
    return { ...item(name, Buffer.byteLength(content)), content, version: 1, read_only: true, truncated: false }
  })
  Object.defineProperty(window, 'agentsDock', { configurable: true, value: { management: { managerFile: read } } })
  const list = () => Array.from(records, ([name, text]) => item(name, Buffer.byteLength(text)))
  const load = () => loadMaintenance(scope, host, list(), approved)
  return { load, read, approved, generate, records, write, list, pinned, preview, sample, second, third, registry }
}

const nextDir = 'evidence/maintenance-3-v1/'
function withChoice() {
  const data = fixture()
  const { records, write, registry, preview, approved } = data
  // The historical registry knows the exact source row, but the target card
  // has not yet been updated to include this new assignment.
  registry.items.push({ ...registry.items[0], id: 'OTHER', candidate_topic: 'SECOND', path: '/work/other' })
  registry.snapshot_scope.items_checked = 2
  Object.assign(registry.summary, { total_items: 2, classified_non_pending_count: 2, major_candidate_topics_count: 2,
    major_candidate_topics: ['TOPIC-1', 'SECOND'], role_counts: { code: 2 }, primary_category_counts: { source: 2 },
    evidence_level_counts: { verified: 2 } })
  preview.topic_cards.push({ ...preview.topic_cards[0], id: 'SECOND', name: 'other',
    entry: '/work/other', refs: ['OTHER'], env_rows: [] })
  approved.snapshot!.registry = JSON.stringify(registry)
  approved.snapshot!.preview = JSON.stringify(preview)
  const parent = JSON.parse(records.get(dir(3) + 'receipt.json')!)
  const previous = JSON.parse(records.get(dir(3) + 'task.json')!)
  const identity = { host: parent.host, caretaker_id: parent.caretaker_id, task_id: 'follow-up', revision: 'maintenance-3-v1' }
  const job = { ...previous, ...identity, parent: revision(3), parent_response_sha256: parent.response_sha256,
    input_sha256: hash('input4'), issued_at: at(13), request: '用户已确认单条方向，private-text' }
  const answer = { ...identity, parent: revision(3), sample_digest: previous.sample_sha256,
    selection: { topic: 'TOPIC-1', primary_row: 8, retire_row: 7, reason: 'match',
      entrypoint: 'old', runtime: 'unknown', next_check: 'check', stop: 'always', recovery: 'plan' },
    assignment: { item: 'REF', path: '/work/demo', topic: 'SECOND', basis: '用户指定单条归属' },
    memory: { index: 'private-text' }, approved: true }
  function submit() {
    const response = JSON.stringify(answer)
    write(nextDir + 'task.json', job)
    write(nextDir + 'receipt.json', { ...parent, ...identity, finished_at: at(14), size: [...response].length,
      response_sha256: hash(response), conversation_id: 'agent-4' })
    write(nextDir + 'reply.json', { response })
  }
  submit()
  return { ...data, job, answer, submit }
}

describe('read-only caretaker maintenance', () => {
  it('resolves exactly one next-round response against the prior sample and original source, not stale topic refs', async () => {
    const { read, load, list } = withChoice()
    expect(latestMaintenance(list())).toBe(revision(3))
    const result = await load()
    expect(result.choice).toMatchObject({ revision: 'maintenance-3-v1', selection: { primary_row: 8, retire_row: 7 },
      assignment: { item: 'REF', topic: 'SECOND' } })
    expect(result.questions).toEqual([])
    expect(JSON.stringify(result)).not.toMatch(/private-text|approved|isolated-session|conversation_id/)
    expect(read).toHaveBeenCalledTimes(11)
  })

  it('retains the original report on missing, stale, duplicated, truncated or mismatched successor evidence', async () => {
    const edits: ((d: ReturnType<typeof withChoice>) => void)[] = [
      d => { d.records.delete(nextDir + 'reply.json') },
      d => { d.records.set(nextDir + 'reply.json', '{"response":"{}"}') },
      d => { d.records.set(nextDir + 'receipt.json', '{}') },
      d => { d.job.host = 'other'; d.submit() },
      d => { d.job.source_session = 'other'; d.submit() },
      d => { d.job.issued_at = at(10); d.submit() },
      d => { d.job.parent_response_sha256 = hash('other'); d.submit() },
      d => { d.job.sample_sha256 = hash('other'); d.submit() },
      d => { d.job.scope.extra = true; d.submit() },
      d => { d.job.request = '未经用户确认'; d.submit() },
      d => { d.answer.sample_digest = hash('other'); d.submit() },
      d => { d.answer.parent = revision(1); d.submit() },
      d => { d.answer.assignment.item = 'OTHER'; d.submit() },
      d => { d.answer.assignment.topic = 'unknown'; d.submit() },
      d => { d.answer.assignment.path = '/work/other'; d.submit() },
      d => { d.answer.assignment.basis = '未经用户确认'; d.submit() },
      d => { d.answer.selection.topic = 'SECOND'; d.submit() },
      d => { d.answer.selection.primary_row = 7; d.submit() },
      d => { d.answer.selection.retire_row = 9; d.submit() },
      d => { d.write(nextDir + 'receipt.json', { ...JSON.parse(d.records.get(nextDir + 'receipt.json')!), conversation_id: 'agent-2' }) }
    ]
    for (const edit of edits) {
      const data = withChoice()
      edit(data)
      await expect(data.load()).resolves.toMatchObject({ choice: null, questions: ['which?'], sourceRow: 1 })
    }
    const { list, records, read, approved, load } = withChoice()
    const files = list()
    const result = await loadMaintenance(scope, approved.host, [...files, files.at(-1)!], approved)
    expect(result.choice).toBeNull()
    const get = read.getMockImplementation()!
    read.mockImplementation(async (s, name) => ({ ...await get(s, name), truncated: name === nextDir + 'reply.json' }))
    expect((await load()).choice).toBeNull()
    read.mockImplementation(get)
    const name = nextDir + 'task.json'
    records.set(name, records.get(name)! + ' ')
    expect((await loadMaintenance(scope, approved.host, files, approved)).choice).toBeNull()
  })

  it('refuses another project even with a verified link to the same topic', async () => {
    const data = withChoice()
    const { approved, preview, registry, sample, generate, job, answer, submit, records, load } = data
    registry.items[1].shared_references = ['TOPIC-1'] as never[]
    preview.topic_cards[0].refs.push('OTHER')
    Object.assign(preview.environment[1], { env: 'venv:other', target: 'TOPIC-1: project (OTHER)' })
    approved.snapshot!.registry = JSON.stringify(registry)
    approved.snapshot!.preview = JSON.stringify(preview)
    sample.paths[8] = '/work/other/.venv'
    generate()
    job.sample_sha256 = answer.sample_digest = JSON.parse(records.get(dir(3) + 'task.json')!).sample_sha256
    job.parent_response_sha256 = JSON.parse(records.get(dir(3) + 'receipt.json')!).response_sha256
    submit()
    await expect(load()).resolves.toMatchObject({ choice: null, questions: ['which?'] })
  })
  it('selects the newest complete numeric revision without fetching, even with an unfinished successor', () => {
    const { list, read } = fixture()
    const files = list()
    expect(latestMaintenance(files)).toBe(revision(3))
    const newer = files.map(f => item(f.relative_path.replace(/-v([123])\//, (_, n) => '-v' + (Number(n) + 7) + '/')))
    expect(latestMaintenance([...files, ...newer, item(dir(11) + 'task.json')])).toBe(revision(10))
    expect(latestMaintenance(files.map(f => item('../' + f.relative_path)))).toBeNull()
    expect(latestMaintenance(files.filter(f => !f.relative_path.includes('env-receipt')))).toBeNull()
    expect(latestMaintenance(files.filter(f => !f.relative_path.startsWith(dir(1))))).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('matches the approved environment links independently of scan row positions and omits private text', async () => {
    const { load, read } = fixture()
    const result = await load()
    expect(result.sourceRow).toBe(1)
    expect(result.rows.map(i => [i.id, i.path])).toEqual([[7, '/work/demo/.venv'], [8, '/work/demo/.venv-alt']])
    expect(result.environment.evidence).toContain('🔎')
    expect(JSON.stringify(result)).not.toMatch(/private-text|isolated-session|conversation_id/)
    expect(read).toHaveBeenCalledTimes(8)
  })

  it('can recover an omitted source session only from the exact task behind the approved snapshot', async () => {
    const { load, read, pinned, approved, write } = fixture()
    approved.snapshot!.task = JSON.stringify({ ...pinned, source_session: undefined })
    await expect(load()).resolves.toMatchObject({ revision: revision(3) })
    expect(read).toHaveBeenCalledTimes(9)
    write('evidence/trial-8-v1/task.json', { ...pinned, revision: 'other' })
    await expect(load()).rejects.toThrow('维护任务')
  })

  it('rejects missing approval before making a request', async () => {
    const { load, read, approved } = fixture()
    approved.active = null
    await expect(load()).rejects.toThrow('维护任务')
    expect(read).not.toHaveBeenCalled()
  })

  it.each([
    [3, 'task', 'source_session', 'changed'], [2, 'task', 'host', 'other'], [3, 'task', 'row_count', 2],
    [3, 'task', 'parent_response_sha256', hash('wrong')], [2, 'task', 'issued_at', at(1)],
    [2, 'receipt', 'conversation_id', 'agent-3'], [1, 'receipt', 'response_sha256', hash('wrong')],
    [3, 'receipt', 'caretaker_id', 'other'], [2, 'receipt', 'task_id', 'wrong'],
    [3, 'receipt', 'finished_at', at(9)], [3, 'receipt', 'rc', 1], [2, 'receipt', 'status', 'FAIL'],
    [2, 'receipt', 'error_categories', ['blocked']], [3, 'receipt', 'step_types', ['unexpected']],
    [3, 'receipt', 'size', 1], [3, 'task', 'sample_sha256', hash('wrong')], [3, 'reply', 'response', '{}']
  ] as const)('rejects a mismatched v%i %s field %s', async (n, file, key, value) => {
    const { records, write, load } = fixture()
    const name = dir(n) + file + '.json'
    write(name, { ...JSON.parse(records.get(name)!), [key]: value })
    await expect(load()).rejects.toThrow('维护任务')
  })

  it('checks the original sampler bytes, including whitespace', async () => {
    const { records, load } = fixture()
    const name = dir(2) + 'env-receipt.json'
    records.set(name, records.get(name)! + '\n')
    await expect(load()).rejects.toThrow('维护任务')
  })

  it('rejects conflicting evidence even when both responses and sample digests are regenerated', async () => {
    const changes: ((data: ReturnType<typeof fixture>) => void)[] = [
      d => { d.sample.paths[7] = '/work/demo/.venv-mismatch' },
      d => { d.sample.paths[8] = '/work/other/.venv-alt' },
      d => { d.sample.paths[7] = d.sample.paths[8] },
      d => { d.sample.allowlist = ['other'] },
      d => { d.sample.allowlist.push('sample') },
      d => { d.sample.rows[7].layouts[0].distributions[0].directory_mtime = at(11) },
      d => { d.sample.started_at = at(6) },
      d => { d.sample.generated_at = at(12) },
      d => { d.sample.read_only = false },
      d => { d.sample.scope = 'unexpected scope' },
      d => { d.second.environment_proposal.operation = 'blocked' },
      d => { d.third.environment_proposal.topic = 'another' },
      d => { d.third.environment_proposal.rows = [7, 9] },
      d => { d.third.organization_preview.source = '/work/unknown' },
      d => { Object.assign(d.third.organization_preview, { destination: '/tmp/unused' }) },
      d => { d.third.parent = revision(1) }
    ]
    for (const change of changes) {
      const data = fixture()
      change(data)
      data.generate()
      await expect(data.load()).rejects.toThrow('维护任务')
    }
  })

  it('refuses inference-only links even when the topic and path match', async () => {
    const { approved, preview, load } = fixture()
    preview.environment[1].status = 'assumption'
    approved.snapshot!.preview = JSON.stringify(preview)
    await expect(load()).rejects.toThrow('维护任务')
  })

  it('redacts read errors and refuses metadata changes after listing', async () => {
    const { load, read, list, approved, records } = fixture()
    read.mockRejectedValueOnce(new Error('private-text'))
    await expect(load()).rejects.toThrow(/^维护任务、采样或生效索引不匹配，请刷新后核对。$/)
    const stale = list()
    records.set(dir(3) + 'receipt.json', records.get(dir(3) + 'receipt.json') + ' ')
    await expect(loadMaintenance(scope, approved.host, stale, approved)).rejects.toThrow('维护任务')
  })
})

const chatId = 'sess_' + 'a'.repeat(16)
const otherChat = 'sess_' + 'b'.repeat(16)
const homeChat: Session = { id: chatId, backend: 'antigravity', title: 'fixture' }
const published = 'maintenance-3-v1'
const docs = {
  index: deskDocuments[0], state: deskDocuments[1], handoff: deskDocuments[2],
  plan: '02-active-plan.md', history: 'history/2026-01-01.md'
}
const evidence = ['task.json', 'receipt.json', 'reply.json'].map(f => nextDir + f)

function chatFixture() {
  const data = withChoice()
  const { approved, pinned, records, read, job, answer } = data
  const safe = { ...pinned, source_session: undefined, source_session_sha256: hash(chatId), request: '本机复核' }
  approved.snapshot!.task = JSON.stringify(safe)
  const binding = { host: approved.host, owner: approved.caretaker, active: approved.active!, digest: hash(chatId) }
  job.source_session = chatId
  const memory = {
    index: '# 示例 (`host-a`) 机器大管家记忆索引\n身份：fixture-agent\nrevision=' + published,
    state: '# 现状（' + published + '）\n摘要：已核对目录 🔎\n待核实：运行状态',
    handoff: '# 交接（' + published + '）\n管家：fixture-agent\n下一步：确认依据',
    plan: '# 计划 ' + published + '\nprivate-text',
    history: '已发布 ' + published
  }
  Object.assign(answer, { memory })
  function publish() {
    data.submit()
    for (const key of Object.keys(docs) as (keyof typeof docs)[]) records.set(docs[key], memory[key] + '\n')
  }
  publish()
  const file = read.getMockImplementation()!
  const managerFile = vi.fn(async (s: WorkspaceProfileScope, name: string) => ({
    ...await file(s, name), modified_at: at(15)
  }))
  const snapshot = () => ({ version: 1, read_only: true, manager: { configured: true,
    files: data.list().map(f => ({ ...f, modified_at: at(15) as string | null })) } })
  const manager = vi.fn(async (s: WorkspaceProfileScope) => {
    expect(s).toBe(scope)
    return snapshot()
  })
  Object.defineProperty(window, 'agentsDock', { configurable: true, value: { management: { manager, managerFile } } })
  const recover = () => recoverChat(scope, binding, chatId)
  return { ...data, safe, binding, publish, memory, snapshot, manager, managerFile, recover }
}

describe('caretaker chat binding', () => {
  it('only binds an effective local approval, including a return after approval and a real restoration', () => {
    const { approved, binding, manager } = chatFixture()
    expect(approvedChat(approved)).toEqual(binding)
    const original = approved.decisions[0], next = 'review_' + 'b'.repeat(32)
    approved.decisions.push({ ...original, action: 'return', version: 'phase-9-v2', revision: next })
    expect(approvedChat(approved)).toEqual(binding)
    approved.active = 'review_' + 'c'.repeat(32)
    approved.decisions.push({ ...original, action: 'rollback', revision: approved.active })
    expect(approvedChat(approved)).toEqual({ ...binding, active: approved.active })
    expect(manager).not.toHaveBeenCalled()
  })

  it('rejects draft, withdrawn, mismatched and unapproved rollback records', () => {
    const { approved } = chatFixture()
    const d = approved.decisions[0]
    expect(approvedChat(null)).toBeNull()
    const invalid: Partial<LocalReview>[] = [
      { active: null }, { snapshot: null }, { pending: d.revision }, { decisions: [] },
      { decisions: [{ ...d, version: 'phase-9-v2' }] }, { decisions: [{ ...d, revision: 'review_' + 'c'.repeat(32) }] },
      { decisions: [{ ...d, action: 'return' }] }, { decisions: [d, { ...d, action: 'withdraw' }] },
      { decisions: [{ ...d, version: 'another' }, { ...d, action: 'rollback' }] }
    ]
    for (const edit of invalid) expect(approvedChat({ ...approved, ...edit })).toBeNull()
  })

  it('requires the redacted local source fingerprint and validates the pinned host and caretaker', () => {
    const { approved, safe, manager, managerFile } = chatFixture()
    for (const patch of [
      { source_session_sha256: undefined, source_session: chatId }, { source_session_sha256: hash(chatId).toUpperCase() },
      { source_session_sha256: hash(chatId).slice(1) }, { source_session_sha256: [hash(chatId)] },
      { source_session: otherChat }
    ]) {
      approved.snapshot!.task = JSON.stringify({ ...safe, ...patch })
      expect(approvedChat(approved)).toBeNull()
    }
    approved.snapshot!.task = JSON.stringify(safe)
    expect(() => approvedChat({ ...approved, host: 'host-b' })).toThrow()
    expect(() => approvedChat({ ...approved, caretaker: 'other-agent' })).toThrow()
    expect(manager).not.toHaveBeenCalled()
    expect(managerFile).not.toHaveBeenCalled()
  })

  it('matches only one live Antigravity id, never the title, native id, archive, duplicate or a different backend', () => {
    const { binding } = chatFixture()
    const decoy = { ...homeChat, id: otherChat, title: chatId, session_id: chatId }
    const archive = { ...homeChat, archived: true }
    expect(findChat(binding, [decoy, homeChat])).toBe(chatId)
    const invalid: Session[][] = [[], [decoy], [archive], [homeChat, homeChat], [archive, homeChat],
      [homeChat, archive], [{ ...homeChat, backend: 'codex' }]]
    for (const rows of invalid) expect(findChat(binding, rows)).toBeNull()
    for (const id of [chatId + '1', chatId.toUpperCase(), 'isolated-session']) {
      expect(findChat({ ...binding, digest: hash(id) }, [{ ...homeChat, id }])).toBeNull()
    }
  })

  it('invalidates a stale result after any machine, owner, revision or digest change', () => {
    const { binding } = chatFixture()
    expect(sameChat(binding, { ...binding })).toBe(true)
    expect(sameChat(binding, null)).toBe(false)
    for (const key of Object.keys(binding)) expect(sameChat(binding, { ...binding, [key]: 'other' })).toBe(false)
  })
})

describe('published caretaker chat handoff', () => {
  it('recovers exactly the published round despite older history and a newer draft, with a review-only draft', async () => {
    const { approved, records, memory, manager, managerFile } = chatFixture()
    records.set('history/2025-12-31.md', 'older private-text')
    records.set(docs.history, 'older maintenance-2-v3\n' + memory.history + '\n')
    records.set('evidence/maintenance-4-v1/task.json', 'unpublished private-text')
    const binding = approvedChat(approved)!
    const restored = await recoverChat(scope, binding, findChat(binding, [homeChat])!)
    expect(restored).toEqual({ host: 'host-a', round: 3, version: published, at: at(15),
      summary: '已核对目录 🔎', next: '确认依据', unknown: '运行状态' })
    expect(manager).toHaveBeenCalledExactlyOnceWith(scope)
    expect(managerFile.mock.calls.map(([, name]) => name).sort()).toEqual([...Object.values(docs), ...evidence].sort())
    const draft = handoffText(restored)
    expect(draft).toContain('只作参考')
    expect(draft).toContain('不执行旧任务')
    expect(draft).toContain('不改文件、环境或训练')
    expect(draft.split('\n').slice(1)).toEqual(['管家交接 · host-a · ' + published, '现状　已核对目录 🔎', '下一步　确认依据', '待核实　运行状态'])
    expect(draft).not.toMatch(/private-text|sess_|agent-4|approved|fixture-agent|\/work\//)
    expect(handoffText({ ...restored, unknown: undefined })).not.toContain('待核实')
  })

  it('does not read anything for a missing server or another source session, even with a matching malformed id', async () => {
    const { binding, manager, managerFile } = chatFixture()
    await expect(recoverChat({ ...scope, serverIdentity: null }, binding, chatId)).rejects.toThrow()
    await expect(recoverChat(scope, binding, otherChat)).rejects.toThrow()
    await expect(recoverChat(scope, { ...binding, digest: hash('isolated-session') }, 'isolated-session')).rejects.toThrow()
    expect(manager).not.toHaveBeenCalled()
    expect(managerFile).not.toHaveBeenCalled()
  })

  it('rejects inconsistent machine and owner identities even when new receipts match the rewritten response', async () => {
    const edits: ((d: ReturnType<typeof chatFixture>) => void)[] = [
      d => { d.binding.host = 'host-b' }, d => { d.binding.owner = 'other' },
      d => { d.memory.index = d.memory.index.replace('host-a', 'host-b') },
      d => { d.memory.handoff = d.memory.handoff.replace('fixture-agent', 'other') },
      d => { d.memory.state = d.memory.state.replace(published, revision(3)) },
      d => { d.job.source_session = otherChat }, d => { d.job.host = 'host-b' },
      d => { d.answer.host = 'host-b' }, d => { d.answer.caretaker_id = 'other' },
      d => { d.answer.parent = revision(1) }, d => { d.answer.task_id = 'other' }, d => { d.answer.revision = revision(3) }
    ]
    for (const edit of edits) {
      const data = chatFixture()
      edit(data)
      data.publish()
      await expect(data.recover()).rejects.toThrow()
    }
  })

  it.each(['history', 'plan'] as const)('does not confuse v10 with v1 in the receipt-bound %s excerpt', async key => {
    const { memory, publish, recover } = chatFixture()
    memory[key] = memory[key].replace(published, published + '0')
    publish()
    await expect(recover()).rejects.toThrow()
  })

  it('requires the newest history file to end at an exact full-line handoff, with no fallback', async () => {
    for (const edit of ['prefix', 'suffix', 'newer']) {
      const { records, memory, recover } = chatFixture()
      if (edit === 'newer') records.set('history/2026-01-02.md', 'other')
      else records.set(docs.history, edit === 'prefix' ? 'other ' + memory.history : memory.history + '\nother')
      await expect(recover()).rejects.toThrow()
    }
  })

  it.each([...Object.values(docs), ...evidence])('rejects missing, duplicated or altered %s', async name => {
    const { records, snapshot, manager, recover } = chatFixture()
    const copy = snapshot()
    copy.manager.files.push(copy.manager.files.find(f => f.relative_path === name)!)
    manager.mockResolvedValueOnce(copy)
    await expect(recover()).rejects.toThrow()
    const original = records.get(name)!
    records.delete(name)
    await expect(recover()).rejects.toThrow()
    records.set(name, name.endsWith('.json') ? '{}' : original + 'changed')
    await expect(recover()).rejects.toThrow()
  })

  it('rejects untrusted listing and file metadata, including invalid size, version, source and timestamps', async () => {
    const { recover, manager, managerFile, snapshot } = chatFixture()
    for (const edit of [{ version: 2 }, { read_only: false }, { manager: { ...snapshot().manager, configured: false } }]) {
      manager.mockResolvedValueOnce({ ...snapshot(), ...edit })
      await expect(recover()).rejects.toThrow()
    }
    expect(managerFile).not.toHaveBeenCalled()
    for (const edit of [{ size_bytes: 0 }, { size_bytes: 262145 }, { modified_at: null }, { modified_at: 'invalid' }]) {
      const listing = snapshot()
      Object.assign(listing.manager.files.find(f => f.relative_path === docs.plan)!, edit)
      manager.mockResolvedValueOnce(listing)
      await expect(recover()).rejects.toThrow()
    }
    const read = managerFile.getMockImplementation()!
    for (const edit of [{ relative_path: docs.state }, { size_bytes: 1 }, { version: 2 }, { truncated: true },
      { modified_at: at(16) }, { read_only: false }, { content: 'short' }]) {
      managerFile.mockImplementation(async (s, name) => ({ ...await read(s, name), ...(name === docs.plan ? edit : {}) }))
      await expect(recover()).rejects.toThrow()
    }
  })

  it('verifies successful receipts, complete identity, chronology, exact length and response digest', async () => {
    const { records, write, recover } = chatFixture()
    const receipt = JSON.parse(records.get(evidence[1])!)
    for (const edit of [{ status: 'FAIL' }, { rc: 1 }, { host: undefined }, { task_id: 'other' },
      { finished_at: at(12) }, { finished_at: at(17) }, { size: 1 }, { response_sha256: undefined },
      { response_sha256: hash('some other response') }]) {
      write(evidence[1], { ...receipt, ...edit })
      await expect(recover()).rejects.toThrow()
    }
    write(evidence[1], receipt)
    records.set(evidence[2], records.get(evidence[2])!.replace('private-text', 'edited--text'))
    await expect(recover()).rejects.toThrow()
  })

  it('omits unsafe optional text and rejects unsafe required excerpts even if the response is consistent', async () => {
    const { memory, publish, recover } = chatFixture()
    memory.state = memory.state.replace('运行状态', chatId)
    publish()
    expect(handoffText(await recover())).not.toMatch(/sess_|待核实/)
    memory.handoff = memory.handoff.replace('确认依据', '<b>private-text</b>')
    publish()
    await expect(recover()).rejects.toThrow()
  })
})
