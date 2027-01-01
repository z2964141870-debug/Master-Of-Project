import { it, expect } from 'vitest'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { AgentServerClient } from './server-client'
import { validateCodexProviderURL } from '../shared/codex-provider'

it('loads new sources on refresh and posts only a scoped choice with HTTP acknowledgement', async () => {
  let requests = 0
  const choice = { id: 'a'.repeat(64), backend: 'codex', host: 'demo.invalid', name: 'Relay', model: 'demo', active: false, insecure: true }
  const server = createServer(async (req, res) => {
    expect(req.headers['x-agentsdock-token']).toBe('synthetic-admin')
    expect(req.url).toBe('/api/admin/cc-switch')
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET') {
      res.end(JSON.stringify({ choices: requests++ ? [{ ...choice, api_key: 'discard-me' }] : [] }))
    } else {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      expect(JSON.parse(Buffer.concat(chunks).toString())).toEqual({ id: choice.id, confirm_http: true, backend: 'codex', scope: 'all_chats' })
      res.end(JSON.stringify({ status: 'verified', api_key: 'discard-me' }))
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const client = new AgentServerClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'synthetic-admin')
  try {
    expect(await client.ccSwitch()).toEqual({ defaults: {}, choices: [] })
    expect(await client.ccSwitch()).toEqual({ defaults: {}, choices: [choice] })
    expect(await client.ccSwitch({ id: choice.id, confirm_http: true, backend: 'codex', scope: 'all_chats' })).toEqual({ status: 'verified' })
    await expect(client.ccSwitch({ id: '../', confirm_http: true, backend: 'codex', scope: 'all_chats' })).rejects.toThrow()
    expect(() => validateCodexProviderURL('http://demo.invalid')).toThrow()
  } finally { client.dispose(); server.closeAllConnections(); server.close() }
})
