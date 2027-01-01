import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, FlatList, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { ChevronDown, ChevronRight, RefreshCw, Server, X } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AgentServerClientUnvalidatedError, AgentServerRequestTimeoutError, ServerError } from '../api/AgentServerClient'
import { filterProjects, type Handoff, type Hardware, type Manager, type Project } from '../lib/machine-management'
import { client } from '../store/useAppStore'
import { useLanguageStore } from '../store/useLanguageStore'
import { fontWeight, radius, spacing, typography, usePalette } from '../theme'
import { Text, TextInput } from './AppText'
import { IconButton } from './ui'

function failure(error: unknown, zh: boolean) {
  if (error instanceof ServerError) {
    if ([404, 405, 501].includes(error.status)) return zh ? '此服务端未提供该接口，请升级服务端。' : 'This endpoint is unavailable. Update the server.'
    if (error.status === 403) return zh ? '当前连接没有查看权限。' : 'This connection lacks viewing permission.'
    if (error.status === 401) return zh ? '登录已失效，请重新连接。' : 'Authorization expired. Reconnect first.'
  }
  if (error instanceof AgentServerClientUnvalidatedError) return zh ? '请等待设备连接验证后刷新。' : 'Wait for connection verification, then refresh.'
  if (error instanceof AgentServerRequestTimeoutError) return zh ? '读取超时，请稍后刷新。' : 'Request timed out. Try refreshing later.'
  return zh ? '无法读取，请检查连接和服务端版本。' : 'Failed to load. Check the connection and server version.'
}

// Scoped to one mounted profile and one client. Each tab has its own request:
// refreshing GPU activity must not trigger another filesystem scan.
function useSnapshot<T>(read: (this: typeof client, signal?: AbortSignal) => Promise<T>, enabled = true) {
  const server = useRef(client).current
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<{ value?: T; error?: unknown; busy: boolean }>({ busy: true })
  useEffect(() => {
    if (!enabled) { setState({ busy: true }); return }
    const controller = new AbortController()
    const current = () => !controller.signal.aborted && client === server
    if (!current()) return
    setState({ busy: true })
    void read.call(server, controller.signal).then(
      value => { if (current()) setState({ value, busy: false }) },
      error => { if (current()) setState({ error, busy: false }) },
    )
    return () => controller.abort()
  }, [attempt, read, server, enabled])
  return { ...state, refresh: () => setAttempt(value => value + 1) }
}

function sampled(time: number) {
  return new Date(time).toLocaleString()
}
function number(value: number | null, unit = '') {
  return value === null ? '—' : String(Math.round(value * 10) / 10) + unit
}

// The sidebar keys this button by profile and generation. Removing it during
// server transitions unmounts the modal, clearing results and aborting both reads.
export function MachineManagementButton({ title, canOpen, dismissKeyboard }: {
  title: string
  canOpen: () => boolean
  dismissKeyboard: () => void
}) {
  const colors = usePalette()
  const label = useLanguageStore(state => state.locale === 'zh-CN' ? '机器管理' : 'Machine')
  const [open, setOpen] = useState(false)
  return <>
    <Pressable testID="sidebar-machine-management" accessibilityRole="button" accessibilityLabel={label}
      onPress={() => {
        if (!canOpen()) return
        dismissKeyboard()
        setOpen(true)
      }}
      style={({ pressed }) => [styles.managementAction, { backgroundColor: pressed ? colors.raised : colors.controlSurface, borderColor: colors.controlBorder }]}>
      <Server size={18} color={colors.blue} />
      <Text numberOfLines={1} style={[typography.label, { flexShrink: 1, color: colors.text, fontWeight: fontWeight.semibold }]}>{label}</Text>
    </Pressable>
    {open && <MachineManagement title={title} onClose={() => setOpen(false)} />}
  </>
}

function MachineManagement({ title, onClose }: { title: string; onClose: () => void }) {
  const colors = usePalette()
  const insets = useSafeAreaInsets()
  const zh = useLanguageStore(state => state.locale === 'zh-CN')
  const inventory = useSnapshot(client.managementInventory)
  const hardware = useSnapshot(client.managementHardware)
  const [page, setPage] = useState<'projects' | 'manager' | 'hardware'>('projects')
  const manager = useSnapshot(client.managementManager, page === 'manager')
  const [query, setQuery] = useState('')
  const [changed, setChanged] = useState(false)
  const [expanded, setExpanded] = useState<string>()
  const tab = page === 'manager' ? manager : page === 'hardware' ? hardware : inventory
  const projects = inventory.value?.projects ?? []
  const matches = filterProjects(projects, query, changed)
  const muted = [typography.caption, { color: colors.muted }]
  const head = [styles.head, { color: colors.text }]
  const error = !tab.busy && !tab.value
  return <Modal visible animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
    <View style={[styles.fill, { backgroundColor: colors.background, paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <View style={[styles.row, { padding: spacing.sm }]}>
        <IconButton icon={X} onPress={onClose} label="Close" testID="machine-close" />
        <View style={styles.fill}>
          <Text numberOfLines={1} style={[typography.title, { color: colors.text, fontWeight: fontWeight.semibold }]}>{title || (zh ? '当前设备' : 'Current device')}</Text>
          <Text style={muted}>{zh ? '机器管理 · 只读' : 'Machine · Read only'}</Text>
        </View>
        {tab.busy ? <ActivityIndicator style={{ width: 44 }} color={colors.blue} /> :
          <IconButton icon={RefreshCw} label="Refresh" testID="machine-refresh" onPress={tab.refresh} />}
      </View>
      <View style={[styles.tabs, { backgroundColor: colors.raised }]}>
        {([['projects', zh ? '项目目录' : 'Projects'], ['manager', zh ? '管家进展' : 'Manager'], ['hardware', zh ? '硬件与进程' : 'Hardware']] as const).map(([key, name]) => {
          const active = page === key
          return <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: active }} testID={'machine-' + key}
            style={[styles.tab, active && { backgroundColor: colors.surface }]} onPress={() => setPage(key)}>
            <Text style={[typography.label, { textAlign: 'center', color: active ? colors.text : colors.muted, fontWeight: fontWeight.semibold }]}>{name}</Text>
          </Pressable>
        })}
      </View>
      {tab.busy || error ? <Text accessibilityLiveRegion="polite" style={[typography.body, { margin: spacing.xl, color: error ? colors.orange : colors.muted }]}>
        {error ? failure(tab.error, zh) : zh ? '正在读取当前设备…' : 'Reading from this device…'}
      </Text> : page === 'manager' && manager.value ? <ManagerPanel data={manager.value} zh={zh} />
        : page === 'hardware' && hardware.value ? <HardwarePanel snapshot={hardware.value} zh={zh} /> :
        <FlatList
          data={matches} keyExtractor={item => item.path}
          keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
          contentContainerStyle={styles.content}
          ListHeaderComponent={<View style={styles.group}>
            <View style={styles.row}>
              <TextInput testID="machine-search" value={query} onChangeText={setQuery}
                placeholder={zh ? '搜索名称、路径、分支、标记' : 'Name, path, branch, marker'}
                autoCorrect={false} autoCapitalize="none" placeholderTextColor={colors.muted}
                style={[styles.search, { color: colors.text, backgroundColor: colors.surface, borderColor: colors.border }]} />
              {query.length > 0 && <IconButton icon={X} label="Clear" onPress={() => setQuery('')} />}
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: changed }} testID="machine-changed"
                onPress={() => setChanged(value => !value)} style={[styles.filter, { backgroundColor: changed ? colors.queued : colors.raised }]}>
                <Text style={[typography.label, { color: changed ? colors.orange : colors.text }]}>{changed ? '✓ ' : ''}{zh ? '有改动' : 'Changed'}</Text>
              </Pressable>
            </View>
            {inventory.value && <>
              <Text style={muted}>{[inventory.value.hostname, sampled(inventory.value.time)].filter(Boolean).join(' · ')}</Text>
              {inventory.value.phase ? <Text style={muted} numberOfLines={2}>{zh ? '管家自报 · ' : 'Manager report · '}{inventory.value.phase}</Text> : null}
              {inventory.value.python || inventory.value.cuda ? <Text style={muted} numberOfLines={3}>{zh ? '服务环境 · ' : 'Service environment · '}{[inventory.value.python, inventory.value.cuda].filter(Boolean).join(' · ')}</Text> : null}
              <Text style={head}>{zh ? '扫描命中' : 'Scan results'}　{matches.length} / {projects.length}</Text>
              <Text style={muted}>{zh ? '按目录计数，可能含依赖和示例，课题归属待核实。' : 'Directories may include dependencies and examples. Ownership is unverified.'}</Text>
              {inventory.value.truncated && <Text style={[typography.label, { color: colors.orange }]}>{zh ? '扫描已截断，搜索仅覆盖本次结果。' : 'Scan truncated. Search covers these results only.'}</Text>}
            </>}
          </View>}
          ListEmptyComponent={<Text style={muted}>{zh ? '没有匹配的目录。' : 'No matching directories.'}</Text>}
          renderItem={({ item }) => <ProjectRow project={item} zh={zh} expanded={item.path === expanded}
            toggle={() => setExpanded(item.path === expanded ? undefined : item.path)} />}
        />}
    </View>
  </Modal>
}

const documentTitles = {
  '00-index.md': ['管家索引', 'Index'],
  '01-current-state.md': ['当前状态', 'Current state'],
  '02-active-plan.md': ['执行计划', 'Active plan'],
  '03-handoff.md': ['任务交接', 'Handoff'],
}

function HandoffPreview({ document, zh }: { document: Handoff; zh: boolean }) {
  const colors = usePalette()
  const read = useCallback(function (this: typeof client, signal?: AbortSignal) {
    return this.managementHandoff(document, signal)
  }, [document])
  const { value, busy, error } = useSnapshot(read)
  const muted = [typography.label, { color: colors.muted }]
  if (busy) return <Text style={muted}>{zh ? '正在读取文档…' : 'Loading document…'}</Text>
  if (!value) return <Text accessibilityLiveRegion="polite" style={[typography.label, { color: colors.orange }]}>
    {error instanceof TypeError || (error instanceof ServerError && error.status === 404)
      ? zh ? '文档已更新或不可用，请刷新管家进展。' : 'Document changed or unavailable. Refresh Manager.'
      : failure(error, zh)}
  </Text>
  return <>
    <Text style={[typography.body, { color: colors.text }]}>{value.text || (zh ? '文档为空。' : 'Empty document.')}</Text>
    {value.truncated && <Text style={muted}>{zh ? '仅显示开头部分，完整文档请在电脑查看。' : 'Partial preview. Read the full document on desktop.'}</Text>}
  </>
}

function ManagerPanel({ data, zh }: { data: Manager; zh: boolean }) {
  const colors = usePalette()
  const [selected, setSelected] = useState<Handoff>()
  const muted = [typography.label, { color: colors.muted }]
  const head = [styles.head, { color: colors.text }]
  return <ScrollView contentContainerStyle={styles.content}>
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Text style={head}>{zh ? '管家自报' : 'Manager report'}</Text>
      {!data.configured ? <Text style={muted}>{zh ? '管家待接入。仍可查看项目目录和硬件。' : 'Manager not connected. Projects and hardware remain available.'}</Text> : <>
        <Text style={[typography.body, { color: colors.text }]}>{data.phase || (zh ? '尚未报告阶段' : 'No phase reported')}</Text>
        <Text style={muted}>{data.next || (zh ? '尚未报告下一步' : 'No next action reported')}</Text>
        <Text style={muted}>{zh ? '证据文件 ' : 'Evidence files '}{number(data.evidence)}　{zh ? '历史文件 ' : 'History files '}{number(data.history)}</Text>
      </>}
    </View>
    {data.configured && <>
      <Text style={muted}>{zh ? '以下内容由管家提交。审批结果请在 Mac 复核台账查看。' : 'Submitted by the manager. Check approval status in the Mac review log.'}</Text>
      {!data.documents.length && <Text style={muted}>{zh ? '暂无可查看的交接文档。' : 'No handoff documents available.'}</Text>}
      {data.documents.map(doc => {
        const expanded = selected === doc
        const Arrow = expanded ? ChevronDown : ChevronRight
        return <View key={doc.path} style={[styles.card, { backgroundColor: colors.surface, borderColor: expanded ? colors.blue : colors.border }]}>
          <Pressable testID={'machine-doc-' + doc.path} accessibilityRole="button" accessibilityState={{ expanded }}
            onPress={() => setSelected(expanded ? undefined : doc)} style={[styles.row, { minHeight: 44 }]}>
            <View style={styles.fill}>
              <Text style={head}>{documentTitles[doc.path][zh ? 0 : 1]}</Text>
              <Text style={muted}>{sampled(doc.time)}</Text>
            </View>
            <Arrow size={16} color={colors.muted} />
          </Pressable>
          {expanded && <HandoffPreview document={doc} zh={zh} />}
        </View>
      })}
    </>}
  </ScrollView>
}

function ProjectRow({ project, expanded, toggle, zh }: { project: Project; expanded: boolean; toggle: () => void; zh: boolean }) {
  const colors = usePalette()
  const Arrow = expanded ? ChevronDown : ChevronRight
  const git = project.dirty === null ? (zh ? 'Git 未知' : 'Git unknown') : project.dirty ? (zh ? '有改动' : 'Changed') : (zh ? '干净' : 'Clean')
  return <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={toggle}
    style={[styles.card, { backgroundColor: colors.surface, borderColor: expanded ? colors.blue : colors.border }]}>
    <View style={styles.row}>
      <Text style={[styles.head, styles.fill, { color: colors.text }]} numberOfLines={expanded ? undefined : 1}>{project.name}</Text>
      <Text style={[typography.caption, { color: project.dirty === null ? colors.muted : project.dirty ? colors.orange : colors.green }]}>{git}</Text>
      <Arrow size={16} color={colors.muted} />
    </View>
    <Text numberOfLines={expanded ? undefined : 1} ellipsizeMode="middle" style={[typography.label, { color: colors.muted }]}>{project.path}</Text>
    {expanded && <>
      <Text style={[typography.label, { color: colors.text }]}>{[project.kind, project.category, project.branch].filter(Boolean).join(' · ')}</Text>
      <Text style={[typography.caption, { color: colors.muted }]}>{project.markers.join(' · ')}</Text>
    </>}
  </Pressable>
}

const statuses: Record<string, string> = { training: '疑似训练', idle: '低负载', dead: '疑似残留', blocked: '阻塞', active: '运行', stopped: '暂停', unknown: '未知' }

function HardwarePanel({ snapshot: data, zh }: { snapshot: Hardware; zh: boolean }) {
  const colors = usePalette()
  const muted = [typography.label, { color: colors.muted }]
  const head = [styles.head, { color: colors.text }]
  const card = [styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]
  return <ScrollView contentContainerStyle={styles.content}>
    <Text style={muted}>{zh ? '采样于 ' : 'Sampled '}{sampled(data.time)}</Text>
    <View style={card}>
      <Text style={head}>{zh ? '内存 ' : 'RAM '}{number(data.memory, '%')}　{zh ? '1 分钟负载 ' : '1 min load '}{number(data.load)}</Text>
      <Text style={muted}>{zh ? '疑似残留 ' : 'Possibly stale '}{number(data.dead)}　{zh ? '阻塞 ' : 'Blocked '}{number(data.blocked)}</Text>
    </View>
    {data.gpus.length ? <>
      {data.gpus.map((gpu, index) => <View key={index} style={card}>
        <Text style={head}>{gpu.name} · {number(gpu.utilization, '%')}</Text>
        <Text style={muted}>{zh ? '显存 ' : 'VRAM '}{number(gpu.used)} / {number(gpu.total)} MiB　{number(gpu.temperature, '°C')}</Text>
      </View>)}
      <Text style={muted}>{zh ? '疑似训练 ' : 'Possible training '}{number(data.training)}　{zh ? '低负载 GPU 进程 ' : 'Low GPU usage '}{number(data.idle)}</Text>
    </> : <Text style={[typography.label, { color: colors.orange }]}>
      {data.driverMismatch ? (zh ? '驱动与 NVML 库版本不匹配。' : 'Driver / NVML version mismatch. ') : ''}
      {zh ? 'GPU 数据不可用，训练状态未知。' : 'GPU data unavailable. Training status unknown.'}
    </Text>}
    <Text style={head}>{zh ? '采样进程' : 'Sampled processes'} · {data.processes.length}</Text>
    <Text style={muted}>{zh ? '单次采样仅供参考，请刷新复核异常。' : 'This is one sample. Refresh to verify suspicious processes.'}</Text>
    {data.processes.map((process, index) => <View key={index} style={card}>
      <View style={styles.row}>
        <Text style={[head, styles.fill]} numberOfLines={1}>{process.command}</Text>
        <Text style={muted}>{zh ? statuses[process.status] || '未知' : process.status === 'training' ? 'Possible training' : process.status === 'dead' ? 'Possibly stale' : process.status}</Text>
      </View>
      <Text style={muted}>PID {process.pid ?? '—'} · CPU {number(process.cpu, '%')} · GPU {number(process.vram, ' MiB')}</Text>
    </View>)}
  </ScrollView>
}

const styles = StyleSheet.create({
  managementAction: { height: 46, flexShrink: 1, marginHorizontal: spacing.sm, paddingHorizontal: spacing.md, gap: spacing.sm, borderRadius: radius.round, borderWidth: 1, flexDirection: 'row', alignItems: 'center' },
  fill: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  head: { ...typography.body, fontWeight: fontWeight.semibold },
  tabs: { marginHorizontal: spacing.lg, flexDirection: 'row', padding: spacing.xs, borderRadius: radius.sheet },
  tab: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sheet - spacing.xs },
  content: { padding: spacing.lg, gap: spacing.sm },
  group: { gap: spacing.sm, paddingBottom: spacing.xs },
  search: { ...typography.body, flex: 1, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.md, minHeight: 46 },
  filter: { borderRadius: radius.md, minHeight: 46, paddingHorizontal: spacing.md, justifyContent: 'center' },
  card: { borderRadius: radius.sheet, borderWidth: 1, padding: spacing.md, gap: spacing.xs },
})
