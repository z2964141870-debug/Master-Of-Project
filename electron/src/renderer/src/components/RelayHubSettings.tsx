import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Pencil, Play, Plus, RefreshCw, Trash2, Zap } from 'lucide-react'
import {
  RELAY_BACKENDS,
  defaultRelayAuthHeader,
  defaultRelayProtocol,
  relayAuthHeadersFor,
  relayBackendLabel,
  relayProtocolsFor,
  relayStatusMessage,
  type RelayAuthHeader,
  type RelayBackend,
  type RelayProfile,
  type RelayProtocol
} from '@shared/relay-hub'
import type { CodexServerSettingsScope } from '@shared/types'
import { useLocale } from '../lib/i18n'

interface RelayHubSettingsProps {
  scope: CodexServerSettingsScope
  connected: boolean
  revision: number
  onApplied: () => void
}

interface FormState {
  editingId: string | null
  name: string
  backend: RelayBackend
  base_url: string
  api_key: string
  model: string
  protocol: RelayProtocol
  auth_header: RelayAuthHeader
  notes: string
}

function emptyForm(backend: RelayBackend = 'claude'): FormState {
  return {
    editingId: null,
    name: '',
    backend,
    base_url: '',
    api_key: '',
    model: '',
    protocol: defaultRelayProtocol(backend),
    auth_header: defaultRelayAuthHeader(backend),
    notes: ''
  }
}

export function RelayHubSettings({ scope, connected, revision, onApplied }: RelayHubSettingsProps) {
  const zh = useLocale().startsWith('zh')
  const [relays, setRelays] = useState<RelayProfile[]>([])
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [status, setStatus] = useState<string>('')
  const [error, setError] = useState<string>('')
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState<FormState>(() => emptyForm('claude'))
  const [confirmHttpId, setConfirmHttpId] = useState<string | null>(null)
  const { profileId, profileGeneration } = scope

  const load = useCallback(async () => {
    if (!connected || !window.agentsDock.relayHub) return
    setLoading(true)
    setError('')
    try {
      const reply = await window.agentsDock.relayHub({ profileId, profileGeneration }, { kind: 'list' })
      if ('relays' in reply) setRelays(reply.relays)
    } catch {
      setError(zh ? '读取中转站列表失败，请确认服务端已更新。' : 'Failed to load relays.')
    } finally {
      setLoading(false)
    }
  }, [connected, profileId, profileGeneration, zh])

  useEffect(() => { void load() }, [load, revision])

  function startCreate(backend: RelayBackend = 'claude') {
    setForm(emptyForm(backend))
    setFormOpen(true)
    setStatus('')
    setError('')
  }

  function startEdit(relay: RelayProfile) {
    setForm({
      editingId: relay.id,
      name: relay.name,
      backend: relay.backend,
      base_url: relay.base_url,
      api_key: '',
      model: relay.model,
      protocol: relay.protocol,
      auth_header: relay.auth_header,
      notes: relay.notes
    })
    setFormOpen(true)
    setStatus('')
    setError('')
  }

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!window.agentsDock.relayHub) return
    setBusyId('form')
    setError('')
    setStatus('')
    try {
      if (form.editingId) {
        const res = await window.agentsDock.relayHub(scope, {
          kind: 'update',
          id: form.editingId,
          input: {
            name: form.name.trim(),
            base_url: form.base_url.trim(),
            ...(form.api_key.trim() ? { api_key: form.api_key.trim() } : {}),
            model: form.model.trim(),
            protocol: form.protocol,
            auth_header: form.auth_header,
            notes: form.notes.trim()
          }
        })
        if ('relay' in res) {
          setStatus(relayStatusMessage('updated', zh))
          setFormOpen(false)
          await load()
        }
      } else {
        const res = await window.agentsDock.relayHub(scope, {
          kind: 'create',
          input: {
            name: form.name.trim(),
            backend: form.backend,
            base_url: form.base_url.trim(),
            api_key: form.api_key.trim(),
            model: form.model.trim(),
            protocol: form.protocol,
            auth_header: form.auth_header,
            notes: form.notes.trim()
          }
        })
        if ('relay' in res) {
          setStatus(relayStatusMessage('created', zh))
          setFormOpen(false)
          await load()
        }
      }
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : (zh ? '保存失败，请检查地址和密钥。' : 'Save failed. Check URL and key.'))
    } finally {
      setBusyId(null)
    }
  }

  async function remove(relay: RelayProfile) {
    if (!window.agentsDock.relayHub) return
    setBusyId(relay.id)
    setError('')
    setStatus('')
    try {
      await window.agentsDock.relayHub(scope, { kind: 'delete', id: relay.id })
      setStatus(relayStatusMessage('deleted', zh))
      await load()
    } catch {
      setError(zh ? '删除失败，请重试。' : 'Delete failed.')
    } finally {
      setBusyId(null)
    }
  }

  async function probe(relay: RelayProfile) {
    if (!window.agentsDock.relayHub) return
    setBusyId(relay.id)
    setError('')
    setStatus('')
    try {
      const res = await window.agentsDock.relayHub(scope, { kind: 'test', id: relay.id })
      if ('status' in res) {
        setStatus(relayStatusMessage(res.status === 'verified' ? 'test_verified' : res.status, zh))
      }
    } catch {
      setStatus(relayStatusMessage('unavailable', zh))
    } finally {
      setBusyId(null)
    }
  }

  async function apply(relay: RelayProfile, confirmHttp = false) {
    if (!window.agentsDock.relayHub) return
    if (relay.insecure && !confirmHttp) {
      setConfirmHttpId(relay.id)
      return
    }
    setConfirmHttpId(null)
    setBusyId(relay.id)
    setError('')
    setStatus('')
    try {
      const res = await window.agentsDock.relayHub(scope, { kind: 'apply', id: relay.id, confirm_http: relay.insecure ? true : false })
      if ('status' in res) {
        setStatus(relayStatusMessage(res.status, zh))
        if (res.status === 'verified') {
          await load()
          onApplied()
        }
      }
    } catch {
      setStatus(relayStatusMessage('unavailable', zh))
    } finally {
      setBusyId(null)
    }
  }

  const protocols = relayProtocolsFor(form.backend)
  const authHeaders = relayAuthHeadersFor(form.backend, form.protocol)

  return (
    <section className="provider-group is-connected" aria-label={zh ? '中转站管理（大一统）' : 'Unified Relay Hub'} style={{ marginBottom: 14 }}>
      <div className="provider-group-body" style={{ display: 'grid', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <strong>{zh ? '中转站管理（大一统）' : 'Unified Relay Hub'}</strong>
            <div style={{ fontSize: 12, opacity: 0.75 }}>
              {zh ? '在Master Of Project里直接新增、修改、测活并一键切换中转站，无需再切去 CC Switch。' : 'Add, edit, test, and switch relays right inside Master Of Project.'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="quiet-button" disabled={loading || busyId !== null} onClick={() => void load()}>
              <RefreshCw size={14} className={loading ? 'spin' : ''} />{zh ? '刷新' : 'Refresh'}
            </button>
            <button type="button" className="primary-button" disabled={!connected || busyId !== null} onClick={() => startCreate('claude')}>
              <Plus size={14} />{zh ? '新增中转站' : 'Add Relay'}
            </button>
          </div>
        </div>

        {formOpen && (
          <form onSubmit={e => void save(e)} style={{ display: 'grid', gap: 8, padding: 12, borderRadius: 10, border: '1px solid var(--border, rgba(128,128,128,0.25))' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8 }}>
              <label className="provider-connection-field">
                <span>{zh ? '名称' : 'Name'}</span>
                <input required maxLength={100} value={form.name} placeholder={zh ? '例如：我的主力中转' : 'e.g. Primary Relay'}
                  onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
              </label>
              <label className="provider-connection-field">
                <span>{zh ? '后端' : 'Backend'}</span>
                <select value={form.backend} disabled={form.editingId !== null}
                  onChange={e => {
                    const backend = e.target.value as RelayBackend
                    setForm(f => ({ ...f, backend, protocol: defaultRelayProtocol(backend), auth_header: defaultRelayAuthHeader(backend) }))
                  }}>
                  {RELAY_BACKENDS.map(b => <option key={b} value={b}>{relayBackendLabel(b)}</option>)}
                </select>
              </label>
              <label className="provider-connection-field">
                <span>{zh ? '默认模型' : 'Model'}</span>
                <input value={form.model} placeholder={zh ? '例如：claude-sonnet-4-5' : 'e.g. claude-sonnet-4-5'}
                  onChange={e => setForm(f => ({ ...f, model: e.target.value }))} />
              </label>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
              <label className="provider-connection-field">
                <span>{zh ? '中转地址 (Base URL)' : 'Base URL'}</span>
                <input required value={form.base_url} placeholder="https://api.example.com"
                  onChange={e => setForm(f => ({ ...f, base_url: e.target.value }))} />
              </label>
              <label className="provider-connection-field">
                <span>{form.editingId ? (zh ? 'API Key（留空保持原密钥）' : 'API Key (leave blank to keep)') : 'API Key'}</span>
                <input type="password" required={form.editingId === null} value={form.api_key} placeholder={form.editingId ? '••••••••' : 'sk-...'}
                  onChange={e => setForm(f => ({ ...f, api_key: e.target.value }))} />
              </label>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
              <label className="provider-connection-field">
                <span>{zh ? '协议' : 'Protocol'}</span>
                <select value={form.protocol} onChange={e => {
                  const protocol = e.target.value as RelayProtocol
                  const validHeaders = relayAuthHeadersFor(form.backend, protocol)
                  setForm(f => ({ ...f, protocol, auth_header: validHeaders.includes(f.auth_header) ? f.auth_header : validHeaders[0] }))
                }}>
                  {protocols.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              </label>
              <label className="provider-connection-field">
                <span>{zh ? '鉴权方式' : 'Auth header'}</span>
                <select value={form.auth_header} onChange={e => setForm(f => ({ ...f, auth_header: e.target.value as RelayAuthHeader }))}>
                  {authHeaders.map(h => <option key={h} value={h}>{h}</option>)}
                </select>
              </label>
              <label className="provider-connection-field">
                <span>{zh ? '备注（可选）' : 'Notes (optional)'}</span>
                <input maxLength={200} value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} />
              </label>
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="quiet-button" onClick={() => setFormOpen(false)}>{zh ? '取消' : 'Cancel'}</button>
              <button type="submit" className="primary-button" disabled={busyId === 'form'}>
                {busyId === 'form' ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存中转站' : 'Save Relay')}
              </button>
            </div>
          </form>
        )}

        {relays.length === 0 ? (
          <small style={{ opacity: 0.72 }}>
            {loading ? (zh ? '正在读取…' : 'Loading…') : (zh ? '还没有在Master Of Project里自建中转站；点击右上角“新增中转站”即可开始。已有 CC Switch 源仍可在下方直接切换。' : 'No Master Of Project relays yet. Click Add Relay to create one. Existing CC Switch sources stay available below.')}
          </small>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            {relays.map(relay => (
              <div key={relay.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border, rgba(128,128,128,0.2))' }}>
                <div style={{ minWidth: 180 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong>{relay.name}</strong>
                    <small style={{ opacity: 0.75 }}>{relayBackendLabel(relay.backend)}</small>
                    {relay.active && <small style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: '#0f766e' }}><CheckCircle2 size={13} />{zh ? '当前使用' : 'Active'}</small>}
                    {relay.insecure && <small style={{ color: '#b45309' }}>{zh ? 'HTTP 明文' : 'HTTP'}</small>}
                  </div>
                  <small style={{ opacity: 0.72, overflowWrap: 'anywhere' }}>
                    {relay.host}{relay.model ? ` · ${relay.model}` : ''} · {relay.key_hint}
                  </small>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button type="button" className="quiet-button" disabled={busyId !== null} onClick={() => void probe(relay)}>
                    <Zap size={13} />{zh ? '测活' : 'Test'}
                  </button>
                  <button type="button" className="primary-button" disabled={busyId !== null} onClick={() => void apply(relay)}>
                    <Play size={13} />{zh ? '一键应用' : 'Apply'}
                  </button>
                  <button type="button" className="quiet-button" disabled={busyId !== null} aria-label={`${zh ? '编辑' : 'Edit'} ${relay.name}`} onClick={() => startEdit(relay)}>
                    <Pencil size={13} />
                  </button>
                  <button type="button" className="quiet-button" disabled={busyId !== null} aria-label={`${zh ? '删除' : 'Delete'} ${relay.name}`} onClick={() => void remove(relay)}>
                    <Trash2 size={13} />
                  </button>
                </div>
                {confirmHttpId === relay.id && (
                  <div role="alert" style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
                    <span>{zh ? `该地址使用 HTTP 明文传输密钥和对话（${relay.host}），确认继续应用？` : `HTTP sends keys in cleartext to ${relay.host}. Apply anyway?`}</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="quiet-button" onClick={() => setConfirmHttpId(null)}>{zh ? '取消' : 'Cancel'}</button>
                      <button type="button" className="primary-button" onClick={() => void apply(relay, true)}>{zh ? '确认应用' : 'Confirm'}</button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {error && <small role="alert" style={{ color: '#b91c1c' }}>{error}</small>}
        {status && <small role="status">{status}</small>}
      </div>
    </section>
  )
}
