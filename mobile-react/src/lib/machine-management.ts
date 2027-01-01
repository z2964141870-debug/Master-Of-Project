// Project markers are scan results. A repository can contain several and
// the manager may later classify them as dependencies, examples or outputs.
type Row = Record<string, unknown>
function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid management record')
  return value as Row
}
function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) throw new TypeError('Missing management records')
  return value.map(row)
}
function label(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}
function required(value: unknown): string {
  const result = label(value)
  if (!result) throw new TypeError('Missing management field')
  return result
}
function metric(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}
function readOnly(value: unknown) {
  const data = row(value)
  if (data.read_only !== true || data.version !== 1) throw new TypeError('Unsupported management snapshot')
  return data
}
function timestamp(value: unknown) {
  return Date.parse(label(value).replace(/(\.\d{3})\d+Z$/, '$1Z'))
}
function snapshot(value: unknown) {
  const data = readOnly(value)
  const time = timestamp(data.generated_at)
  if (!Number.isFinite(time)) throw new TypeError('Invalid management timestamp')
  return { data, time }
}

// Only the fixed memory handoff documents are available on mobile. Neither
// absolute server paths nor arbitrary evidence files become UI state.
const handoffPaths = ['00-index.md', '01-current-state.md', '02-active-plan.md', '03-handoff.md'] as const
type HandoffPath = typeof handoffPaths[number]
export function handoffPath(value: unknown): HandoffPath {
  const path = handoffPaths.find(path => path === value)
  if (!path) throw new TypeError('Invalid handoff document')
  return path
}

// Handoffs are plain text. Hide lines resembling credentials even if the
// manager accidentally includes one. Never forward report content to a viewer.
function previewText(value: string) {
  const sensitive = /(?:authorization|bearer\s+|(?:api[-_ ]?key|token|password|secret|密钥|令牌|密码)["']?\s*[:=：]|sk-[a-z0-9_-]{12,}|[a-f0-9]{64}|:\/\/[^\s/]+@)/i
  if (/-----BEGIN [^\r\n-]*PRIVATE KEY-----/.test(value)) return '•••'
  return value.split(/\r\n?|\n/).map(line => sensitive.test(line) ? '•••' : line).join('\n')
}

export function readManager(value: unknown) {
  const manager = row(readOnly(value).manager)
  if (typeof manager.configured !== 'boolean') throw new TypeError('Missing manager status')
  const files = manager.configured ? rows(manager.files ?? []) : []
  const documents = handoffPaths.flatMap(path => {
    const listed = files.filter(file => file.relative_path === path)
    if (listed.length !== 1) return []
    const { modified_at, size_bytes } = listed[0]
    // Older servers may expose only a phase or omit modification times.
    // Retain the status, but do not open documents without a version to match.
    const time = timestamp(modified_at)
    const size = metric(size_bytes)
    if (typeof modified_at !== 'string' || !Number.isFinite(time) || size === null || !Number.isSafeInteger(size)) return []
    return [{ path, modified: modified_at, time, size }]
  })
  return {
    configured: manager.configured, documents,
    phase: manager.configured ? previewText(label(manager.current_phase)) : '',
    next: manager.configured ? previewText(label(manager.next_action)) : '',
    evidence: metric(manager.evidence_count), history: metric(manager.history_count),
  }
}

export type Manager = ReturnType<typeof readManager>
export type Handoff = Manager['documents'][number]

export function readHandoff(value: unknown, document: Handoff) {
  const data = readOnly(value)
  if (handoffPath(data.relative_path) !== document.path || data.modified_at !== document.modified ||
      data.size_bytes !== document.size || typeof data.truncated !== 'boolean' || typeof data.content !== 'string' ||
      data.content.length > 256 * 1024) {
    throw new TypeError('Handoff changed or incomplete')
  }
  const limit = 12000
  const preview = previewText(data.content)
  return { text: preview.slice(0, limit), truncated: data.truncated || preview.length > limit }
}

export function readInventory(value: unknown) {
  const { data, time } = snapshot(value)
  const environment = row(data.environment ?? {})
  const manager = row(data.manager ?? {})
  const scan = row(data.scan)
  if (typeof scan.truncated !== 'boolean') throw new TypeError('Missing scan coverage')
  return {
    time, truncated: scan.truncated, hostname: label(row(data.machine).hostname),
    phase: previewText(label(manager.current_phase)), python: label(environment.python), cuda: label(environment.cuda),
    projects: rows(data.projects).map(project => ({
      path: required(project.path), name: required(project.name), kind: label(project.kind),
      branch: label(project.git_branch), category: label(project.category),
      markers: Array.isArray(project.markers) ? project.markers.map(label).filter(Boolean) : [],
      dirty: typeof project.dirty === 'boolean' ? project.dirty : null,
    })),
  }
}

export function readHardware(value: unknown) {
  const { data, time } = snapshot(value)
  const summary = row(data.summary)
  const gpus = rows(data.gpus).map(gpu => ({
    name: required(gpu.name), utilization: metric(gpu.utilization_percent),
    used: metric(gpu.memory_used_mib), total: metric(gpu.memory_total_mib), temperature: metric(gpu.temperature_c),
  }))
  return {
    time, gpus, load: metric(row(data.cpu).load1), memory: metric(row(data.memory).used_percent),
    driverMismatch: /driver\/library version mismatch|驱动与 NVML 库版本不匹配/i.test(label(data.reason)),
    training: gpus.length ? metric(summary.training_process_count) : null,
    idle: gpus.length ? metric(summary.idle_gpu_process_count) : null,
    dead: metric(summary.dead_process_count), blocked: metric(summary.blocked_process_count),
    processes: rows(data.processes).map(process => ({
      pid: metric(process.pid), cpu: metric(process.cpu_percent), vram: metric(process.gpu_memory_mib),
      command: label(process.command).split(/\s+/)[0].split(/[\\/]/).pop() || '—', status: ['training', 'active', 'idle', 'blocked', 'dead', 'stopped'].includes(label(process.status)) ? label(process.status) : 'unknown',
    })),
  }
}

export type Inventory = ReturnType<typeof readInventory>
export type Hardware = ReturnType<typeof readHardware>
export type Project = Inventory['projects'][number]

export function filterProjects(projects: Project[], query: string, changedOnly: boolean) {
  const needle = query.trim().toLowerCase()
  return projects.filter(project =>
    (!changedOnly || project.dirty === true) &&
    (!needle || [project.name, project.path, project.kind, project.branch, project.category, ...project.markers]
      .some(field => field.toLowerCase().includes(needle))))
}
