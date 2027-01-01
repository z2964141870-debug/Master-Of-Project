import { useEffect, useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import { ccLabel, ccMessage, type CCSource } from '../lib/cc-switch'
import { client } from '../store/useAppStore'
import { useLanguageStore } from '../store/useLanguageStore'
import { radius, spacing, typography, usePalette } from '../theme'
import { Text } from './AppText'

export function CCSwitchSettings({ revision, applied, backend, nativeReady }: { backend: CCSource['backend']; nativeReady: boolean; revision: number; applied: () => void }) {
  const colors = usePalette()
  const zh = useLanguageStore(state => state.locale === 'zh-CN')
  const [native, setNative] = useState(false)
  const [usingNative, setUsingNative] = useState(false)
  const agent = { codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode' }[backend]
  const [choices, setChoices] = useState<CCSource[]>([])
  const [source, setSource] = useState<CCSource>()
  const [status, setStatus] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const mounted = useRef(false)
  const server = useRef(client).current
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (saving) return
    let cancelled = false
    setLoading(true)
    setSource(undefined)
    setChoices([])
    void server.ccSwitch().then(reply => {
      if (!cancelled && 'choices' in reply) {
        const list = reply.choices.filter(item => item.backend === backend)
        setChoices(list)
        setNative(reply.defaults?.[backend] === 'default')
        setUsingNative(reply.defaults?.[backend] === 'default')
        setSource(list.find(item => item.active))
      }
    }).catch(() => { if (!cancelled) setStatus('unavailable') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [backend, refresh, revision, saving, server])

  async function apply() {
    if ((!source && !native) || saving || loading || client !== server) return
    setSaving(true)
    setStatus('')
    try {
      const reply = await server.ccSwitch({ id: source?.id ?? 'native', backend, confirm_http: source?.insecure ?? false, scope: 'all_chats' })
      if (mounted.current && 'status' in reply) {
        setStatus(reply.status)
        if (['verified', 'native'].includes(reply.status)) applied()
      }
    } catch { if (mounted.current) setStatus('unavailable') }
    finally { if (mounted.current) setSaving(false) }
  }

  const button = { backgroundColor: colors.raised, padding: spacing.md, borderRadius: radius.md, minHeight: 44 }
  const caption = [typography.caption, { color: colors.muted }]
  const label = [typography.label, { color: colors.text }]
  return <View style={{ gap: spacing.sm }}>
      <Text style={caption}>{zh ? `影响这台服务器上所有 ${agent} 聊天。新来源可能收到历史上下文，验证或迁移可能产生费用。` : `All ${agent} chats on this server will switch. Previous context may be shared. Charges may apply.`}</Text>
      <Pressable testID="cc-native" accessibilityRole="radio" accessibilityState={{ checked: native }} disabled={saving || loading}
        style={{ ...button, borderWidth: 1, borderColor: native ? colors.green : colors.border }}
        onPress={() => { setNative(true); setSource(undefined); setStatus('') }}>
        <Text style={label}>{usingNative ? '✓ ' : ''}{backend === 'opencode' ? 'OpenCode CLI' : zh ? '官方登录 / 原生 CLI' : 'Official login / native CLI'}</Text>
      </Pressable>
      {native && <Text style={caption}>{zh ? '沿用服务端 CLI 配置，可能包含中转站。请先确认已登录。' : 'Uses the server CLI configuration, including any relay. Check login first.'}</Text>}
      <Pressable testID="cc-switch-refresh" accessibilityRole="button" disabled={loading || saving} style={button} onPress={() => { setRefresh(n => n + 1); setStatus('') }}>
        <Text style={label}>{loading ? '…' : zh ? '刷新来源' : 'Refresh sources'}</Text>
      </Pressable>
      {choices.map(item => <Pressable key={item.id} accessibilityRole="radio" accessibilityState={{ checked: source?.id === item.id }} disabled={saving}
        style={{ ...button, borderWidth: 1, borderColor: source?.id === item.id ? colors.green : colors.border }}
        onPress={() => { setNative(false); setSource(item); setStatus('') }}>
        <Text style={label}>{item.active ? '✓ ' : ''}{ccLabel(item)}</Text>
      </Pressable>)}
      {!choices.length && !loading && !status && <Text style={caption}>{zh ? '没有可用的 API 配置' : 'No compatible API profiles'}</Text>}
      {(source || native) && <>
        {source?.insecure && <Text style={label}>{zh ? 'HTTP 明文传输密钥和对话，目标为 ' : 'HTTP sends the key and conversation in cleartext to '}{source.host}</Text>}
        <Text style={caption}>{zh ? '验证可能产生少量 API 费用。密钥保存在服务端。' : 'Verification may incur API charges. The key stays on this server.'}</Text>
        <Pressable testID="cc-switch-apply" accessibilityRole="button" disabled={saving || loading || (native && !nativeReady)} style={button} onPress={() => void apply()}>
          <Text style={label}>{saving ? '…' : zh ? `应用到所有 ${agent} 聊天${source?.insecure ? '（HTTP）' : ''}` : `Apply to all ${agent} chats`}</Text>
        </Pressable>
      </>}
      {!!status && <Text style={label}>{ccMessage(status, zh)}</Text>}
  </View>
}
