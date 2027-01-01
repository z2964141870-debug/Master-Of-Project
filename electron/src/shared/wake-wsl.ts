export interface WakeServerResult {
  ok: boolean
  message: string
  state?: string
}

const SSH_HOST_RE = /^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,127}$/
const WSL_DISTRO_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

export function validateWakeSshHost(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (!SSH_HOST_RE.test(trimmed)) {
    throw new Error('SSH 唤醒主机格式无效，仅允许字母、数字及 . _ @ -，且不能以 - 开头。')
  }
  return trimmed
}

export function validateWakeWslDistro(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (!WSL_DISTRO_RE.test(trimmed)) {
    throw new Error('WSL 发行版名称格式无效，仅允许字母、数字及 . _ -，且不能以 - 开头。')
  }
  return trimmed
}

export function safeWakeSshHost(value: unknown): string | null {
  try { return validateWakeSshHost(value) } catch { return null }
}

export function safeWakeWslDistro(value: unknown): string | null {
  try { return validateWakeWslDistro(value) } catch { return null }
}
