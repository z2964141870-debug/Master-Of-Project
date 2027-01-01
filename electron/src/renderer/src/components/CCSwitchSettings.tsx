import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { ccLabel, ccMessage, type CCSource } from '@shared/cc-switch'
import type { CodexServerSettingsScope } from '@shared/types'
import { useLocale } from '../lib/i18n'

export function CCSwitchSettings({ scope, revision, applied, backend, nativeReady }: {
  scope: CodexServerSettingsScope; backend: CCSource['backend']; nativeReady: boolean; revision: number; applied: () => void
}) {
  const zh = useLocale().startsWith('zh')
  const [native, setNative] = useState(false)
  const agent = { codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode' }[backend]
  const [choices, setChoices] = useState<CCSource[]>([])
  const [id, setId] = useState('')
  const [status, setStatus] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const mounted = useRef(false)
  const source = choices.find(item => item.id === id)
  const { profileId, profileGeneration } = scope
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (saving) return
    let cancelled = false
    setLoading(true)
    setChoices([])
    setId('')
    void window.agentsDock.ccSwitch!({ profileId, profileGeneration }).then(result => {
      if (!cancelled && 'choices' in result) {
        const list = result.choices.filter(item => item.backend === backend)
        setChoices(list)
        setNative(result.defaults?.[backend] === 'default')
        setId(result.defaults?.[backend] === 'default' ? 'native' : list.find(item => item.active)?.id ?? '')
      }
    }).catch(() => { if (!cancelled) setStatus('unavailable') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [backend, profileId, profileGeneration, revision, refresh, saving])

  async function apply() {
    if ((!source && id !== 'native') || saving || loading) return
    setSaving(true)
    setStatus('')
    try {
      const reply = await window.agentsDock.ccSwitch!(scope, { id, backend, confirm_http: source?.insecure ?? false, scope: 'all_chats' })
      if (mounted.current && 'status' in reply) {
        setStatus(reply.status)
        if (['verified', 'native'].includes(reply.status)) applied()
      }
    } catch { if (mounted.current) setStatus('unavailable') }
    finally { if (mounted.current) setSaving(false) }
  }

  const label = backend === 'opencode' ? (zh ? '原生 OpenCode' : 'Native OpenCode') : (zh ? '官方登录 / 原生 CLI' : 'Official login / native CLI')
  return <section className="provider-connection" aria-label={agent + ' · CC Switch'} style={{ display: 'grid', gap: 10, minWidth: 0 }}>
    <label className="provider-connection-field">
      <strong>{agent} · {zh ? '选择来源' : 'Choose source'}</strong>
      <select aria-label={agent + ' · CC Switch'} disabled={loading || saving} value={id}
        onChange={event => { setId(event.target.value); setStatus('') }}>
        <option value="" disabled>{loading ? (zh ? '正在读取…' : 'Loading…') : zh ? '选择官方登录或中转站' : 'Select login or relay'}</option>
        <option value="native">{native ? '✓ ' : ''}{label}{!nativeReady ? (zh ? '（请检查登录）' : ' (check login)') : ''}</option>
        <optgroup label="CC Switch">
          {choices.map(item => <option key={item.id} value={item.id}>{item.active ? '✓ ' : ''}{ccLabel(item)}</option>)}
        </optgroup>
      </select>
    </label>
    {id === 'native' && <small>{zh ? '沿用服务端 CLI 的登录与配置。如果 CLI 已配置中转站，流量仍会经过它。' : 'Uses the server CLI login and configuration, including any relay set there.'}</small>}
    {source?.insecure && <small role="alert" style={{ color: 'var(--text)', overflowWrap: 'anywhere' }}>{zh ? 'HTTP 明文传输密钥和对话，目标为 ' : 'HTTP sends the key and conversation in cleartext to '}{source.host}</small>}
    <small>{zh ? `影响这台服务器上所有 ${agent} 聊天。后续请求可能把历史上下文发给新来源，验证或迁移可能产生费用。` : `Affects all ${agent} chats on this server. The new provider may receive previous context. Checking or migrating may incur charges.`}</small>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      <button type="button" className="quiet-button" disabled={loading || saving} onClick={() => { setStatus(''); setRefresh(n => n + 1) }}><RefreshCw size={14} />{zh ? '刷新来源' : 'Refresh sources'}</button>
      <button type="button" className="primary-button" disabled={!id || loading || saving || (id === 'native' && !nativeReady)} onClick={() => void apply()}>
        {saving ? (zh ? '应用中…' : 'Applying…') : zh ? `应用到所有 ${agent} 聊天${source?.insecure ? '（HTTP）' : ''}` : `Apply to all ${agent} chats${source?.insecure ? ' (HTTP)' : ''}`}
      </button>
    </div>
    {status && <small role="status">{ccMessage(status, zh)}</small>}
  </section>
}
