export interface CCSource {
  id: string
  backend: 'codex' | 'claude' | 'opencode'
  name: string
  host: string
  model: string
  active: boolean
  insecure: boolean
}

export type CCAgent = CCSource['backend']
export type CCApply = { id: string; backend: CCAgent; confirm_http: boolean; scope: 'all_chats' }
export type CCReply = { choices: CCSource[]; defaults: Partial<Record<CCAgent, string>> } | { status: string }

export function ccRequest(input?: CCApply) {
  if (input === undefined) return { method: 'GET' }
  if (!input || typeof input.id !== 'string' || !/^(native|[a-f0-9]{64})$/.test(input.id)
    || input.scope !== 'all_chats' || !['codex', 'claude', 'opencode'].includes(input.backend)
    || typeof input.confirm_http !== 'boolean') throw new Error('CC_SWITCH_INVALID')
  return { method: 'POST', body: JSON.stringify({ id: input.id, backend: input.backend, confirm_http: input.confirm_http, scope: 'all_chats' }) }
}

export function ccReply(value: unknown, applying: boolean): CCReply {
  const data = value as Record<string, unknown>
  if (applying) {
    if (typeof data?.status !== 'string' || !/^[a-z_]{1,32}$/.test(data.status)) throw new Error('CC_SWITCH_RESPONSE')
    return { status: data.status }
  }
  if (!Array.isArray(data?.choices) || data.choices.length > 512) throw new Error('CC_SWITCH_RESPONSE')
  const defaults: Partial<Record<CCAgent, string>> = {}
  for (const backend of ['codex', 'claude', 'opencode'] as const) {
    const mode = (data.defaults as Record<string, unknown> | undefined)?.[backend]
    if (mode === 'custom' || mode === 'default') defaults[backend] = mode
  }
  return { defaults, choices: data.choices.map(({ id, backend, name, host, model, active, insecure }: CCSource) => {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || !['codex', 'claude', 'opencode'].includes(backend)
      || typeof active !== 'boolean' || typeof insecure !== 'boolean'
      || ![name, host, model].every(field => typeof field === 'string' && field.length > 0 && field.length <= 2048))
      throw new Error('CC_SWITCH_RESPONSE')
    return { id, backend, name, host, model, active, insecure }
  }) }
}

export function ccLabel(source: CCSource) {
  return [source.name, source.model, source.host].join(' · ')
}

export function ccMessage(status: string, zh: boolean) {
  switch (status) {
    case 'native':
    case 'verified': return zh ? '已应用到此 Agent 的所有聊天。运行中的任务会在空闲后切换。' : 'Applied to all chats for this agent. Busy chats switch when idle.'
    case 'changed': return zh ? '配置已变动，请刷新后重新选择。' : 'Source changed. Refresh and select again.'
    case 'authentication_failed': return zh ? '密钥验证失败，请在 CC Switch 里检查。' : 'Authentication failed. Check the key in CC Switch.'
    case 'rate_limited': return zh ? '服务商限流，请稍后重试。' : 'Rate limited. Try again later.'
    case 'model_unavailable': return zh ? '请检查模型和接口路径。' : 'Check the model and endpoint path.'
    case 'unavailable': return zh ? '无法确认结果，请刷新查看。' : 'Could not confirm. Refresh to check.'
    default: return zh ? '连接或协议检查失败，未切换。' : 'Connection check failed. Source unchanged.'
  }
}
