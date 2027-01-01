export type RelayBackend = 'claude' | 'codex' | 'opencode' | 'gemini'
export type RelayProtocol = 'anthropic' | 'responses' | 'chat_completions' | 'gemini'
export type RelayAuthHeader = 'bearer' | 'x-api-key' | 'x-goog-api-key'

export interface RelayProfile {
  id: string
  name: string
  backend: RelayBackend
  base_url: string
  host: string
  insecure: boolean
  has_api_key: boolean
  key_hint: string
  model: string
  protocol: RelayProtocol
  auth_header: RelayAuthHeader
  notes: string
  updated_at: string
  active: boolean
}

export interface RelayListReply {
  revision: number
  relays: RelayProfile[]
  active_by_backend: Partial<Record<RelayBackend, string>>
}

export interface RelayDraftInput {
  name: string
  backend: RelayBackend
  base_url: string
  api_key?: string
  model: string
  protocol?: RelayProtocol
  auth_header?: RelayAuthHeader
  notes?: string
}

export type RelayAction =
  | { kind: 'list' }
  | { kind: 'create'; input: RelayDraftInput }
  | { kind: 'update'; id: string; input: Partial<RelayDraftInput> }
  | { kind: 'delete'; id: string }
  | { kind: 'test'; id: string }
  | { kind: 'apply'; id: string; confirm_http: boolean }

export type RelayReply =
  | RelayListReply
  | { revision: number; relay: RelayProfile }
  | { revision: number; deleted: boolean }
  | { status: string }

export const RELAY_BACKENDS: RelayBackend[] = ['claude', 'codex', 'opencode', 'gemini']

export function relayBackendLabel(backend: RelayBackend): string {
  return { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', gemini: 'Gemini' }[backend]
}

export function defaultRelayProtocol(backend: RelayBackend): RelayProtocol {
  return {
    claude: 'anthropic',
    codex: 'responses',
    opencode: 'chat_completions',
    gemini: 'gemini'
  }[backend] as RelayProtocol
}

export function defaultRelayAuthHeader(backend: RelayBackend): RelayAuthHeader {
  return backend === 'gemini' ? 'x-goog-api-key' : 'bearer'
}

export function relayProtocolsFor(backend: RelayBackend): RelayProtocol[] {
  if (backend === 'claude') return ['anthropic']
  if (backend === 'codex') return ['responses']
  if (backend === 'gemini') return ['gemini']
  return ['chat_completions', 'responses', 'anthropic']
}

export function relayAuthHeadersFor(backend: RelayBackend, protocol: RelayProtocol): RelayAuthHeader[] {
  if (backend === 'gemini' || protocol === 'gemini') return ['x-goog-api-key']
  if (protocol === 'anthropic') return ['bearer', 'x-api-key']
  return ['bearer']
}

export function relayStatusMessage(status: string, zh: boolean): string {
  switch (status) {
    case 'verified':
      return zh ? '测活通过。已应用到对应后端的所有聊天。' : 'Check passed. Applied to all chats for this backend.'
    case 'test_verified':
      return zh ? '测活通过，这个中转站可用。' : 'Check passed. Relay is reachable and authorized.'
    case 'created':
      return zh ? '已新增中转站。' : 'Relay added.'
    case 'updated':
      return zh ? '已保存修改。' : 'Relay updated.'
    case 'deleted':
      return zh ? '已删除中转站。' : 'Relay deleted.'
    case 'authentication_failed':
      return zh ? '密钥验证失败，请检查 API Key。' : 'Authentication failed. Check the API key.'
    case 'rate_limited':
      return zh ? '中转站限流了，稍后再试。' : 'Rate limited by relay. Try again later.'
    case 'model_unavailable':
      return zh ? '模型或接口路径不对，请检查。' : 'Check the model name and base URL.'
    case 'changed':
      return zh ? '配置刚有变动，请刷新后重试。' : 'Configuration changed. Refresh and try again.'
    case 'unavailable':
      return zh ? '连不上中转站，未切换。' : 'Relay unreachable. Nothing was switched.'
    default:
      return zh ? '检查未通过，未切换。' : 'Check failed. Nothing was switched.'
  }
}

export function validateRelayId(id: string): string {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)) {
    throw new Error('RELAY_ID_INVALID')
  }
  return id
}
