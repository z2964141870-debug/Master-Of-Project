import { chmodSync, linkSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalReview } from '../shared/management-review'
import { localReview, readOnlyReviewArchive, requestReviewUndo, reviewFile } from './management-review'

const run = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  const execFile = Object.assign(vi.fn(), { [promisify.custom]: run })
  return { execFile, default: { execFile } }
})

const head = 'review_' + 'a'.repeat(32)
const active = 'review_' + 'b'.repeat(32)
const target = 'review_' + 'c'.repeat(32)

function review(overrides: Partial<LocalReview> = {}): LocalReview {
  return {
    host: 'host-a', caretaker: 'manager-a', head, active, target, pending: null, canWithdraw: false,
    snapshot: {
      version: 'trial-2-v3', registryPath: 'evidence/phase-2-reconciliation-v3.json',
      previewPath: 'evidence/trial-2-v3/preview.json', registry: '{}', preview: '{}', task: '{}', receipt: '{}'
    },
    decisions: [], changes: null, ...overrides
  }
}

describe('local review binding', () => {
  it('requires a verified profile and separates hosts without exposing raw identifiers in the file name', () => {
    const root = join(tmpdir(), 'review')
    const scope = { profileId: '../profile', profileGeneration: 1, serverIdentity: 'host/a' }
    const file = reviewFile(root, scope)!
    expect(dirname(file)).toBe(root)
    expect(basename(file)).toMatch(/^review-[0-9a-f]{64}\.json$/)
    expect(reviewFile(root, { ...scope, profileGeneration: 2 })).toBe(file)
    expect(reviewFile(root, { ...scope, serverIdentity: 'host/b' })).not.toBe(file)
    expect(reviewFile(root, { ...scope, profileId: 'another' })).not.toBe(file)
    expect(reviewFile(root, { ...scope, profileId: '' })).toBeNull()
    expect(reviewFile(root, { ...scope, serverIdentity: null })).toBeNull()
  })
})

describe.skipIf(process.platform === 'win32')('private review manifest', () => {
  let root: string
  let manifest: string

  beforeEach(() => {
    run.mockReset()
    root = mkdtempSync(join(tmpdir(), 'agentsdock-review-'))
    manifest = join(root, 'review.json')
    writeFileSync(manifest, '{}', { mode: 0o600 })
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('allows a missing manifest only for reads', async () => {
    rmSync(manifest)
    await expect(localReview(manifest, root)).resolves.toBeNull()
    await expect(localReview(manifest, root, review())).rejects.toThrow('配置不可用')
    expect(run).not.toHaveBeenCalled()
  })

  it('refuses non-private, oversized, linked or non-regular files before launching a helper', async () => {
    const unsafe = (path: string) => expect(localReview(path, root)).rejects.toThrow('配置不安全')
    await unsafe(root)
    chmodSync(manifest, 0o644)
    await unsafe(manifest)
    chmodSync(manifest, 0o600)
    truncateSync(manifest, 1048577)
    await unsafe(manifest)
    truncateSync(manifest, 0)
    const alias = join(root, 'alias')
    symlinkSync(manifest, alias)
    await unsafe(alias)
    linkSync(manifest, join(root, 'copy'))
    await unsafe(manifest)
    expect(run).not.toHaveBeenCalled()
  })

  it('refuses a private file owned by a different user', async () => {
    const otherUid = process.getuid!() + 1
    const owner = vi.spyOn(process, 'getuid').mockReturnValue(otherUid)
    try {
      await expect(localReview(manifest, root)).rejects.toThrow('配置不安全')
      expect(run).not.toHaveBeenCalled()
    } finally {
      owner.mockRestore()
    }
  })

  it('reads a single private file using isolated Python and a minimal environment', async () => {
    run.mockResolvedValue({ stdout: JSON.stringify(review()) })
    await expect(localReview(manifest, root)).resolves.toEqual(review())
    expect(run).toHaveBeenCalledExactlyOnceWith('/usr/bin/python3',
      ['-I', '-B', '-S', '-c', expect.stringContaining('management_review_panel'), root, manifest],
      { env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }, timeout: 10000, maxBuffer: 4 * 1024 * 1024 })
  })

  it('rejects malformed or unexpected data and redacts helper errors', async () => {
    run.mockRejectedValueOnce(new Error('private error ' + manifest))
      .mockResolvedValueOnce({ stdout: 'bad JSON ' + manifest })
      .mockResolvedValueOnce({ stdout: JSON.stringify({ ...review(), privatePath: manifest }) })
    for (let i = 0; i < 3; i++) {
      await expect(localReview(manifest, root)).rejects.toThrow(/^无法核实本机复核记录，请刷新后确认当前版本。$/)
    }
  })

  it.each([target, null])('binds the write to the displayed head, active revision and target %s', async previous => {
    const before = review({ target: previous, canWithdraw: !previous })
    const after = review({ head: 'review_' + 'd'.repeat(32), active: previous, target: null, snapshot: previous ? before.snapshot : null })
    run.mockResolvedValue({ stdout: JSON.stringify(after) })
    await expect(localReview(manifest, root, before)).resolves.toEqual(after)
    expect(run.mock.calls[0][1].slice(-7)).toEqual([manifest, 'undo', head, active, previous ?? 'none', before.host, before.caretaker])
  })

  it.each([review(), review({ head: target, host: 'host-b' }), review({ head: target, caretaker: 'manager-b' })])(
    'rejects an unchanged or mismatched helper response ($host, $caretaker, $head)', async result => {
      run.mockResolvedValue({ stdout: JSON.stringify(result) })
      await expect(localReview(manifest, root, review())).rejects.toThrow('无法核实')
    })
})

describe('read-only review archive', () => {
  const approved = { action: 'approve', at: '2026-12-31', reason: 'checked', version: 'trial-2-v3', revision: active } as const
  const draft = { ...approved, revision: head, version: 'trial-2-v4' }

  it.each([null, review(), review({ active: null, decisions: [approved] }),
    review({ pending: head, decisions: [approved] }), review({ snapshot: null, decisions: [approved] }),
    review({ decisions: [draft] }), review({ decisions: [{ ...approved, version: draft.version }] }),
    review({ decisions: [{ ...approved, action: 'rollback' }] }),
    review({ decisions: [approved, { ...draft, action: 'withdraw' }] })
  ])('omits missing, pending, unapproved, mismatched or revoked views (#%#)', view => {
    expect(readOnlyReviewArchive(view)).toBeNull()
  })

  it.each([target, null])('strips all undo controls without mutating the online view (target %s)', async previous => {
    const view = review({ decisions: [approved, { ...draft, action: 'return' }], target: previous, canWithdraw: !previous })
    const archive = readOnlyReviewArchive(view)
    expect(archive).toEqual({ ...view, head: null, target: null, canWithdraw: false })
    expect(view.head).toBe(head)
    expect(view.canWithdraw || view.target).toBeTruthy()
    const confirm = vi.fn()
    await expect(requestReviewUndo(archive, head, confirm, vi.fn(), vi.fn())).rejects.toThrow('复核版本已改变')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('allows a rollback only to a previously approved version', () => {
    const restored = review({ active: head, decisions: [approved, { ...approved, revision: head, action: 'rollback' }] })
    expect(readOnlyReviewArchive(restored)).toMatchObject({ active: head, head: null, target: null, canWithdraw: false })
  })
})

describe('native review undo confirmation', () => {
  it.each([null, review({ head: target }), review({ active: null }), review({ pending: target }),
    review({ snapshot: null }), review({ target: null })])('blocks unavailable or stale revisions before prompting (#%#)', async view => {
    const confirm = vi.fn()
    const undo = vi.fn()
    await expect(requestReviewUndo(view, head, confirm, vi.fn(), undo)).rejects.toThrow('复核版本已改变')
    expect(confirm).not.toHaveBeenCalled()
    expect(undo).not.toHaveBeenCalled()
  })

  it('keeps the original view on cancellation', async () => {
    const view = review()
    const undo = vi.fn()
    await expect(requestReviewUndo(view, head, async () => false, vi.fn(), undo)).resolves.toBe(view)
    expect(undo).not.toHaveBeenCalled()
  })

  it('does not write when the native dialog fails', async () => {
    const confirm = vi.fn().mockRejectedValue(new Error('dialog closed'))
    const undo = vi.fn()
    await expect(requestReviewUndo(review(), head, confirm, vi.fn(), undo)).rejects.toThrow('dialog closed')
    expect(undo).not.toHaveBeenCalled()
  })

  it.each([true, false])('checks scope before and after prompting, initially stale = %s', async initiallyStale => {
    let stale = initiallyStale
    const check = () => { if (stale) throw new Error('stale scope') }
    const confirm = vi.fn(async () => { stale = true; return true })
    const undo = vi.fn()
    await expect(requestReviewUndo(review(), head, confirm, check, undo)).rejects.toThrow('stale scope')
    expect(confirm).toHaveBeenCalledTimes(initiallyStale ? 0 : 1)
    expect(undo).not.toHaveBeenCalled()
  })

  it.each([target, null])('discloses the exact effect and writes once after native consent for %s', async previous => {
    const view = review({ target: previous, canWithdraw: !previous })
    const confirm = vi.fn(async (_message: string, _detail: string) => true)
    const undo = vi.fn().mockResolvedValue(null)
    await requestReviewUndo(view, head, confirm, vi.fn(), undo)
    expect(confirm).toHaveBeenCalledOnce()
    const [, detail] = confirm.mock.calls[0]
    for (const value of [view.host, view.caretaker, view.snapshot!.version, active, previous ?? '无生效版本']) {
      expect(detail).toContain(value)
    }
    expect(undo).toHaveBeenCalledExactlyOnceWith(view)
    expect(confirm).toHaveBeenCalledBefore(undo)
  })
})
