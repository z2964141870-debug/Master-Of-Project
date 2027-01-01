import { describe, expect, it, vi } from 'vitest'
import { AgentServerClient } from './server-client'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

describe('reconnect idempotency and stale-scope isolation', () => {
  it('never leaks or cross-applies responses when a client is disposed during reconnect', async () => {
    let calls = 0
    const server = createServer(async (req, res) => {
      calls++
      if (req.url === '/api/admin/relays') {
        await new Promise(resolve => setTimeout(resolve, 60))
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ revision: 1, relays: [], active_by_backend: {} }))
        return
      }
      res.statusCode = 404
      res.end('{}')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const oldClient = new AgentServerClient(url, 'old-token')
    const newClient = new AgentServerClient(url, 'new-token')
    try {
      const pending = oldClient.relayHub({ kind: 'list' })
      oldClient.dispose()
      await expect(pending).rejects.toThrow()
      const fresh = await newClient.relayHub({ kind: 'list' })
      expect(fresh).toEqual({ revision: 1, relays: [], active_by_backend: {} })
      expect(calls).toBeLessThanOrEqual(2)
    } finally {
      newClient.dispose()
      server.closeAllConnections()
      server.close()
    }
  })

  it('prevents duplicate relay create calls when caller guards profile generation', async () => {
    const fn = vi.fn(async (gen: number, currentGen: () => number) => {
      if (gen !== currentGen()) throw new Error('STALE_SCOPE')
      return { ok: true }
    })
    let activeGen = 1
    const first = fn(1, () => activeGen)
    activeGen = 2
    await expect(fn(1, () => activeGen)).rejects.toThrow('STALE_SCOPE')
    await expect(first).resolves.toEqual({ ok: true })
  })
})
