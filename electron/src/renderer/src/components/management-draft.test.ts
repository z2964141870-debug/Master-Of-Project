import { describe, expect, it } from 'vitest'
import type { ManagementManagerFileContent } from '@shared/types'
import { checkedText, diffDraft, parseDraft, revisionOrder, topicNotes, type Draft } from './management-draft'

const path = 'evidence/phase-5-reconciliation-v2.json'
function sample(): Draft {
  return {
    schema_version: 'starwharf.reconciliation.v2', revision: 'phase-5-v2',
    task_id: 'trial', host: 'alpha', caretaker_id: 'caretaker-a', evidence_collected_at: '2026-12-01T00:00:00Z',
    snapshot_scope: { items_checked: 2 },
    summary: {
      total_items: 2, classified_non_pending_count: 2, pending_confirmation_count: 0,
      major_candidate_topics_count: 1, major_candidate_topics: ['T1'],
      primary_category_counts: { source: 2 }, role_counts: { repository: 2 }, evidence_level_counts: { inferred: 2 }
    },
    items: ['left', 'right'].map(id => ({
      id, path: '/work/' + id + '/demo', primary_category: 'source', candidate_topic: 'T1',
      shared_references: [], role: 'repository', evidence_level: 'inferred', evidence_sources: ['Git'],
      pending_confirmation: false, pending_reason: null, unknowns: [], deletable: false,
      git: { branch: 'main', dirty: null }
    }))
  }
}

function file(data: Draft): ManagementManagerFileContent {
  const content = JSON.stringify(data)
  return { relative_path: path, content, version: 1, read_only: true, modified_at: null, size_bytes: content.length, truncated: false }
}

describe('manager draft validation', () => {
  it('preserves same names at distinct paths and sorts revisions numerically', () => {
    expect(parseDraft(file(sample()), path, 'alpha')).toEqual(sample())
    expect([path, path.replace('v2', 'v10')].sort(revisionOrder)[0]).toContain('v10.json')
  })

  it('rejects incomplete and mismatched submissions', () => {
    const record = file(sample())
    expect(() => checkedText({ ...record, truncated: true }, path)).toThrow()
    expect(() => checkedText(record, 'different')).toThrow()
    expect(() => parseDraft(record, path, 'beta')).toThrow()
    expect(() => parseDraft(record, path, 'alpha', 'other')).toThrow()
    expect(() => parseDraft(file({ ...sample(), revision: 'phase-5-v1' }), path, 'alpha')).toThrow()
  })

  it.each([
    ['/work/right/demo'], ['/work/../secret'], ['/work/isolated-drill/demo'], ['/work/{a,b}'], ['/work/demo/'], ['/work//demo']
  ])('rejects duplicated or invalid path %s', value => {
    const data = sample()
    data.items[0].path = value
    expect(() => parseDraft(file(data), path, 'alpha')).toThrow()
  })

  it('verifies counts, identities and rehearsal boundaries independently', () => {
    for (const change of [
      (d: Draft) => { d.summary.role_counts.repository = 1 },
      (d: Draft) => { d.snapshot_scope.items_checked = 3 },
      (d: Draft) => { d.items[0].pending_confirmation = true },
      (d: Draft) => { d.items[0].id = d.items[1].id },
      (d: Draft) => { d.summary.major_candidate_topics = ['other'] },
      (d: Draft) => { Object.assign(d.items[0], { isolated_test: true }) },
      (d: Draft) => { Object.assign(d, { isolated_test: true }) }
    ]) {
      const data = sample()
      change(data)
      expect(() => parseDraft(file(data), path, 'alpha')).toThrow()
    }
  })

  it('only attaches narrative notes from the same caretaker', () => {
    const note = '|T1|Alpha|demo|env|a|b|'
    expect(topicNotes('`caretaker-a`\n' + note, sample()).get('T1')?.environment).toBe('env')
    expect(topicNotes('`caretaker-b`\n' + note, sample()).size).toBe(0)
  })

  it('compares by full path and separates removal from filesystem deletion', () => {
    const before = sample()
    const after = sample()
    expect(diffDraft(before, after)).toEqual([])
    after.items[0].role = 'dependency'
    after.items[1].path = '/work/other/demo'
    expect(diffDraft(before, after).map(c => c.reason)).toEqual([
      expect.stringContaining('角色'), '新增登记', '移出登记，磁盘状态未知'
    ])
  })
})
