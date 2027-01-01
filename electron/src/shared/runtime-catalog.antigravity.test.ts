import { describe, expect, it } from 'vitest'
import { runtimeCatalogOptions } from './runtime-catalog'
import { formatTurnSendError, isServerConnectionError, isTurnSendTimeoutOrConnectionError } from './connection-error'
import type { RuntimeCatalog } from './types'

describe('Antigravity runtime catalog model deduplication', () => {
  const baseCatalog = (models: Array<{ value: string; label: string }>): RuntimeCatalog => ({
    backends: {
      claude: { available: true, models: [], efforts: [] },
      codex: { available: true, models: [], efforts: [] },
      antigravity: {
        available: true,
        default_model: 'auto',
        models,
        efforts: []
      }
    }
  })

  it('deduplicates Auto when backend returns only auto', () => {
    const opts = runtimeCatalogOptions(
      baseCatalog([{ value: 'auto', label: 'Auto' }]),
      'antigravity',
      'models',
      'auto'
    )
    expect(opts).toEqual([{ value: '', label: 'Auto' }])
  })

  it('keeps single Auto plus all real models when catalog has 23+ models', () => {
    const opts = runtimeCatalogOptions(
      baseCatalog([
        { value: 'auto', label: 'Auto' },
        { value: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
        { value: 'gemini-4-neon-xhigh', label: 'Gemini Neon (XHigh)' }
      ]),
      'antigravity',
      'models',
      'gemini-4-neon-high'
    )
    expect(opts.map(o => o.value)).toEqual(['', 'gemini-4-neon-high', 'gemini-4-neon-xhigh'])
    expect(opts[0].label).toBe('Auto')
    expect(opts.filter(o => o.label.toLowerCase().includes('auto'))).toHaveLength(1)
  })

  it('does not append locked auto item when current model is auto', () => {
    const opts = runtimeCatalogOptions(
      baseCatalog([{ value: 'gemini-4-neon-high', label: 'Gemini Neon (High)' }]),
      'antigravity',
      'models',
      'auto'
    )
    expect(opts.some(o => o.locked)).toBe(false)
    expect(opts.map(o => o.value)).toEqual(['', 'gemini-4-neon-high'])
  })
})

describe('friendly turn send failure formatting', () => {
  it('formats timeout and socket errors into one clear localized message', () => {
    for (const raw of [
      'TypeError: fetch failed (UND_ERR_CONNECT_TIMEOUT)',
      'Failed to fetch',
      'The server is still accepting this message. Your draft is retained; retry the same message to check its acceptance safely.',
      'Request timed out',
      'read ECONNRESET'
    ]) {
      expect(isTurnSendTimeoutOrConnectionError(raw)).toBe(true)
      const zh = formatTurnSendError(raw, 'zh-CN')
      expect(zh).toContain('草稿已保留')
      expect(zh).toContain('未自动重发')
      expect(isServerConnectionError(zh)).toBe(true)

      const en = formatTurnSendError(raw, 'en')
      expect(en).toContain('draft is preserved')
      expect(en).toContain('not auto-resent')
      expect(isServerConnectionError(en)).toBe(true)
    }
  })

  it('leaves non-network provider errors unchanged', () => {
    const msg = 'Model rejected request: invalid parameter'
    expect(isTurnSendTimeoutOrConnectionError(msg)).toBe(false)
    expect(formatTurnSendError(msg, 'zh-CN')).toBe(msg)
  })
})
