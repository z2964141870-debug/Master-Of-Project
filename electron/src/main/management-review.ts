import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { localReviewSchema, type LocalReview } from '../shared/management-review'
import type { WorkspaceProfileScope } from '../shared/types'

const run = promisify(execFile)
const launch = 'import runpy,sys;sys.path.insert(0,sys.argv.pop(1));runpy.run_module("management_review_panel",run_name="__main__")'

export function reviewFile(userData: string, scope: WorkspaceProfileScope) {
  if (!scope.profileId || !scope.serverIdentity) return null
  const key = createHash('sha256').update(JSON.stringify([scope.profileId, scope.serverIdentity])).digest('hex')
  return join(userData, 'review-' + key + '.json')
}

export async function localReview(manifest: string, modules: string, undo?: LocalReview) {
  const info = await lstat(manifest).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' && !undo) return null
    throw new Error('本机复核配置不可用。')
  })
  if (!info) return null
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o600 ||
    info.size > 1048576) throw new Error('本机复核配置不安全。')
  const args = ['-I', '-B', '-S', '-c', launch, modules, manifest]
  if (undo) {
    if (!undo.head || !undo.active || undo.pending || !(undo.target || undo.canWithdraw)) throw new Error('当前无法撤销。')
    args.push('undo', undo.head, undo.active, undo.target ?? 'none', undo.host, undo.caretaker)
  }
  try {
    const { stdout } = await run('/usr/bin/python3', args, {
      env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }, timeout: 10000, maxBuffer: 4 * 1024 * 1024
    })
    const result = localReviewSchema.parse(JSON.parse(stdout))
    if (undo && (result.host !== undo.host || result.caretaker !== undo.caretaker || result.head === undo.head)) throw new Error()
    return result
  } catch {
    // Do not propagate child command lines, local paths or private data into IPC errors.
    throw new Error('无法核实本机复核记录，请刷新后确认当前版本。')
  }
}

/** Publish only the effective, reviewed snapshot. No draft or undo handle crosses this bridge. */
export function readOnlyReviewArchive(view: LocalReview | null): LocalReview | null {
  if (!view?.active || !view.snapshot || view.pending) return null
  // A returned draft leaves the prior approval in effect. Rollback creates
  // a fresh revision of a previously approved version.
  const decision = view.decisions.findLast(row => row.action !== 'return')
  if (decision?.revision !== view.active || decision.version !== view.snapshot.version ||
    !(decision.action === 'approve' || (decision.action === 'rollback' &&
      view.decisions.some(row => row.action === 'approve' && row.version === decision.version)))) return null
  return { ...view, head: null, target: null, canWithdraw: false }
}

export async function requestReviewUndo(
  view: LocalReview | null, expectedHead: string, confirm: (message: string, detail: string) => Promise<boolean>,
  checkScope: () => void, undo: (view: LocalReview) => Promise<LocalReview | null>
) {
  if (!view || view.head !== expectedHead || !view.active || view.pending || !view.snapshot || !(view.target || view.canWithdraw)) {
    throw new Error('复核版本已改变或没有可撤销的版本。')
  }
  const message = view.target ? '回到上一份已通过的索引？' : '撤回首次生效的索引？'
  const detail = [view.host + ' · ' + view.caretaker, '当前版本 ' + view.snapshot.version + ' · ' + view.active,
    view.target ? '恢复目标 ' + view.target : '撤回后无生效版本，历史记录仍可查。',
    '只修改本机审批台账，保留人工纠正。项目文件、环境与运行任务不受影响。'].join('\n')
  checkScope()
  const accepted = await confirm(message, detail)
  checkScope()
  if (!accepted) return view
  return undo(view)
}
